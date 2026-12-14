//! luau-lsp client: JSON-RPC over stdio, Roblox type definitions + docs, Roblox's live Luau
//! FFlags, the new-solver switch, and a Rojo sourcemap (Rojo's, or Umbra's own when Rojo
//! can't make one) so `require(game.ReplicatedStorage.Packages.X)` resolves.
//!
//! The client is `Send + Sync`; the editor's providers call into it from the UI thread and
//! await responses on background executors. Server notifications that the UI needs
//! (diagnostics, status) arrive on a channel the workspace drains.

use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicI64, Ordering},
    },
    time::{Duration, Instant},
};

use anyhow::{Result, anyhow};
use gpui_kit::component::input::{CompletionProvider, DefinitionProvider, HoverProvider, Rope, RopeExt};
use gpui_kit::{App, AppContext as _, Task, Window};
use lsp_types::{
    CompletionContext, CompletionItem, CompletionResponse, CompletionTextEdit, GotoDefinitionResponse, Hover, InsertTextFormat,
    LocationLink,
};
use serde_json::{Value, json};

use crate::{settings::Settings, sourcemap, tools};

const DAY: Duration = Duration::from_secs(24 * 3600);
const SECURITY: &str = "PluginSecurity";

#[derive(Debug, Clone)]
pub enum LspEvent {
    /// Short status for the status bar ("starting", "ready", ...), and a longer detail.
    Status {
        state: LspState,
        detail: String,
    },
    Diagnostics {
        uri: String,
        items: Vec<lsp_types::Diagnostic>,
    },
    Log(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LspState {
    Off,
    Starting,
    Ready,
    Error,
}

#[derive(Debug, Clone, Default)]
pub struct SourcemapInfo {
    pub project: Option<String>,
    /// "Rojo" or "Umbra"
    pub source: Option<&'static str>,
    pub instances: usize,
    pub reason: Option<String>,
}

struct Doc {
    version: i32,
    hash: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerKind {
    Luau,
    TypeScript,
}

pub struct LspClient {
    pub kind: ServerKind,
    pub root: PathBuf,
    #[allow(dead_code)]
    pub version: String,
    pub new_solver: bool,
    pub auto_import: bool,
    pub sourcemap: Mutex<SourcemapInfo>,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    watcher: Mutex<Option<Child>>,
    next_id: AtomicI64,
    pending: Mutex<HashMap<i64, smol::channel::Sender<Result<Value>>>>,
    docs: Mutex<HashMap<String, Doc>>,
    ready: AtomicBool,
    events: smol::channel::Sender<LspEvent>,
    resolve_support: AtomicBool,
}

fn hash_str(s: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

pub fn file_uri(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from(if s.starts_with('/') { "file://" } else { "file:///" });
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b':' if out.len() <= 10 => out.push(':'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    // luau-lsp (like VS Code) uses lower-case, percent-encoded drive letters: file:///c%3A/...
    if cfg!(windows) && out.len() > 9 && out.as_bytes()[9] == b':' {
        let drive = out[8..9].to_ascii_lowercase();
        out = format!("file:///{drive}%3A{}", &out[10..]);
    }
    out
}

pub fn uri_to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    let mut bytes = Vec::new();
    let b = rest.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&rest[i + 1..i + 3], 16) {
                bytes.push(v);
                i += 3;
                continue;
            }
        }
        bytes.push(b[i]);
        i += 1;
    }
    let s = String::from_utf8_lossy(&bytes).to_string();
    if cfg!(windows) {
        let mut p = s.trim_start_matches('/').replace('/', "\\");
        // Drive letters come back lower-case (file:///c%3A/...); match the file system's C:\.
        if p.as_bytes().get(1) == Some(&b':') {
            p = p[..1].to_ascii_uppercase() + &p[1..];
        }
        Some(PathBuf::from(p))
    } else {
        Some(PathBuf::from(s))
    }
}

/// Roblox's current Luau FFlags (what Studio runs with), like the VS Code extension's `fflags.sync`.
fn roblox_flags() -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    let Ok(p) = tools::cached(&["https://clientsettingscdn.roblox.com/v2/settings/application/PCDesktopClient"], "fflags.json", DAY) else {
        return out;
    };
    let Ok(text) = std::fs::read_to_string(p) else { return out };
    let Ok(j) = serde_json::from_str::<Value>(&text) else { return out };
    if let Some(all) = j["applicationSettings"].as_object() {
        for (k, v) in all {
            for prefix in ["FFlag", "FInt", "DFFlag", "DFInt"] {
                if let Some(name) = k.strip_prefix(prefix) {
                    if name.starts_with("Luau") && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                        let val = match v {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        out.insert(name.to_string(), Value::String(val));
                    }
                }
            }
        }
    }
    out
}

/// Picks the Rojo project file: default.project.json, else the first *.project.json.
pub fn project_file(root: &Path) -> Option<String> {
    for f in ["default.project.json", "default.project.jsonc"] {
        if root.join(f).exists() {
            return Some(f.to_string());
        }
    }
    let mut names: Vec<String> = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".project.json") || n.ends_with(".project.jsonc"))
        .collect();
    names.sort();
    names.into_iter().next()
}

fn language_id(uri: &str) -> &'static str {
    let u = uri.to_ascii_lowercase();
    if u.ends_with(".tsx") {
        "typescriptreact"
    } else if u.ends_with(".ts") {
        "typescript"
    } else if u.ends_with(".jsx") || u.ends_with(".js") {
        "javascript"
    } else {
        "luau"
    }
}

/// Strips LSP snippet syntax (`${1:name}`, `$0`) down to plain text.
fn plain_snippet(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\\' && i + 1 < c.len() {
            out.push(c[i + 1]);
            i += 2;
        } else if c[i] == '$' && i + 1 < c.len() && c[i + 1].is_ascii_digit() {
            i += 1;
            while i < c.len() && c[i].is_ascii_digit() {
                i += 1;
            }
        } else if c[i] == '$' && i + 1 < c.len() && c[i + 1] == '{' {
            i += 2;
            while i < c.len() && c[i].is_ascii_digit() {
                i += 1;
            }
            if i < c.len() && (c[i] == ':' || c[i] == '|') {
                i += 1;
            }
            let mut depth = 0;
            while i < c.len() {
                if c[i] == '{' {
                    depth += 1;
                } else if c[i] == '}' {
                    if depth == 0 {
                        break;
                    }
                    depth -= 1;
                }
                if c[i] != '|' && c[i] != ',' || depth > 0 {
                    out.push(c[i]);
                }
                i += 1;
            }
            i += 1;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

impl LspClient {
    /// Blocking: finds or installs luau-lsp, fetches definitions, builds the sourcemap and
    /// initializes the server. Run it on a background thread.
    pub fn start(root: PathBuf, settings: &Settings, events: smol::channel::Sender<LspEvent>) -> Result<Arc<Self>> {
        let status = |state, d: &str| {
            let _ = events.try_send(LspEvent::Status { state, detail: d.to_string() });
        };
        let log = |s: String| {
            let _ = events.try_send(LspEvent::Log(s));
        };
        status(LspState::Starting, "Finding luau-lsp…");
        let bin = match tools::find("luau-lsp", Some(&root)) {
            Some(t) => t,
            None => {
                status(LspState::Starting, "Downloading luau-lsp…");
                tools::install("luau-lsp")?
            }
        };
        log(format!("[umbra] luau-lsp {} ({})", bin.version, bin.source));
        status(LspState::Starting, "Updating Roblox type definitions…");
        let defs = tools::cached(
            &[
                &format!("https://luau-lsp.pages.dev/type-definitions/globalTypes.{SECURITY}.d.luau"),
                &format!("https://raw.githubusercontent.com/JohnnyMorganz/luau-lsp/main/scripts/globalTypes.{SECURITY}.d.luau"),
            ],
            &format!("globalTypes.{SECURITY}.d.luau"),
            DAY,
        )?;
        let docs = tools::cached(
            &[
                "https://luau-lsp.pages.dev/api-docs/en-us.json",
                "https://raw.githubusercontent.com/JohnnyMorganz/luau-lsp/main/scripts/api-docs/en-us.json",
            ],
            "api-docs.json",
            DAY,
        )
        .ok();
        if let Some(d) = docs.clone() {
            let defs = defs.clone();
            std::thread::spawn(move || crate::lsp_docs::load(&d, &defs));
        }
        let mut fflags = roblox_flags();
        fflags.insert("LuauSolverV2".into(), json!(if settings.new_solver { "true" } else { "false" }));

        let (stdin, stdout, stderr, child) = {
            let launch = |legacy: bool| -> Result<Child> {
                let mut c = tools::command(&bin.path);
                c.arg("lsp");
                if legacy {
                    c.arg(format!("--definitions={}", defs.display()));
                } else {
                    c.arg(format!("--definitions:@roblox={}", defs.display()));
                }
                // No --docs: luau-lsp would keep the whole 7 MB file in memory (~45 MB). Umbra
                // adds the docs to hovers and completions itself (lsp_docs.rs).
                c.arg("--no-flags-enabled");
                c.current_dir(&root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                Ok(c.spawn()?)
            };
            let t0 = Instant::now();
            let mut child = launch(false)?;
            // luau-lsp before 1.20 only knows --definitions=PATH: if it dies at once, retry.
            std::thread::sleep(Duration::from_millis(400));
            if let Ok(Some(code)) = child.try_wait() {
                if !code.success() && t0.elapsed() < Duration::from_secs(4) {
                    log("[umbra] retrying with the older --definitions= syntax".into());
                    child = launch(true)?;
                }
            }
            let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
            let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
            let stderr = child.stderr.take();
            (stdin, stdout, stderr, child)
        };

        let client =
            Self::attach(ServerKind::Luau, root.clone(), bin.version.clone(), settings, child, stdin, stdout, stderr, events.clone());

        status(LspState::Starting, "Mapping your Rojo project…");
        client.start_sourcemap();

        status(LspState::Starting, "Starting luau-lsp…");
        client.initialize(json!({ "fflags": fflags }))?;
        client.notify("workspace/didChangeConfiguration", json!({ "settings": client.config() }));
        client.ready.store(true, Ordering::SeqCst);
        let solver = if settings.new_solver { " · new solver" } else { "" };
        status(LspState::Ready, &format!("luau-lsp {}{solver}", bin.version));
        Ok(client)
    }

    #[allow(clippy::too_many_arguments)]
    fn attach(
        kind: ServerKind,
        root: PathBuf,
        version: String,
        settings: &Settings,
        child: Child,
        stdin: ChildStdin,
        stdout: std::process::ChildStdout,
        stderr: Option<std::process::ChildStderr>,
        events: smol::channel::Sender<LspEvent>,
    ) -> Arc<Self> {
        let client = Arc::new(Self {
            kind,
            root,
            version,
            new_solver: settings.new_solver,
            auto_import: settings.auto_import,
            sourcemap: Mutex::new(SourcemapInfo::default()),
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            watcher: Mutex::new(None),
            next_id: AtomicI64::new(1),
            pending: Mutex::new(HashMap::new()),
            docs: Mutex::new(HashMap::new()),
            ready: AtomicBool::new(false),
            events: events.clone(),
            resolve_support: AtomicBool::new(false),
        });
        {
            let c = client.clone();
            std::thread::spawn(move || c.read_loop(stdout));
        }
        if let Some(err) = stderr {
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    let _ = events.try_send(LspEvent::Log(line));
                }
            });
        }
        client
    }

    /// The LSP handshake.
    fn initialize(&self, init_options: Value) -> Result<Value> {
        let root_uri = file_uri(&self.root);
        let name = self.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let res = smol::block_on(self.request(
            "initialize",
            json!({
                "processId": std::process::id(),
                "clientInfo": { "name": "Umbra" },
                "locale": "en-us",
                "rootPath": self.root.to_string_lossy(),
                "rootUri": root_uri,
                "workspaceFolders": [{ "uri": root_uri, "name": name }],
                "capabilities": {
                    "workspace": { "configuration": true, "workspaceFolders": true, "applyEdit": false,
                        "workspaceEdit": { "documentChanges": true },
                        "didChangeConfiguration": { "dynamicRegistration": true },
                        "didChangeWatchedFiles": { "dynamicRegistration": true } },
                    "window": { "workDoneProgress": true },
                    "textDocument": {
                        "synchronization": { "dynamicRegistration": false, "didSave": true, "willSave": false },
                        "completion": {
                            "contextSupport": true,
                            "completionItem": { "snippetSupport": false, "documentationFormat": ["markdown", "plaintext"],
                                "deprecatedSupport": true, "insertReplaceSupport": true, "labelDetailsSupport": true,
                                "resolveSupport": { "properties": ["documentation", "detail"] } },
                            "completionItemKind": { "valueSet": (1..=25).collect::<Vec<_>>() }
                        },
                        "hover": { "contentFormat": ["markdown", "plaintext"] },
                        "signatureHelp": { "signatureInformation": { "documentationFormat": ["markdown", "plaintext"], "parameterInformation": { "labelOffsetSupport": true }, "activeParameterSupport": true } },
                        "definition": { "linkSupport": true },
                        "references": {},
                        "rename": { "prepareSupport": false },
                        "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
                        "colorProvider": {},
                        "publishDiagnostics": { "relatedInformation": false, "versionSupport": false, "tagSupport": { "valueSet": [1, 2] } }
                    }
                },
                "initializationOptions": init_options
            }),
            Duration::from_secs(60),
        ))?;
        if res["capabilities"]["completionProvider"]["resolveProvider"].as_bool() == Some(true) {
            self.resolve_support.store(true, Ordering::SeqCst);
        }
        self.notify("initialized", json!({}));
        Ok(res)
    }

    /// Starts typescript-language-server for a roblox-ts project. Blocking.
    pub fn start_typescript(root: PathBuf, settings: &Settings, events: smol::channel::Sender<LspEvent>) -> Result<Arc<Self>> {
        let status = |state, d: &str| {
            let _ = events.try_send(LspEvent::Status { state, detail: d.to_string() });
        };
        status(LspState::Starting, "Finding the TypeScript language server…");
        let (node, cli) = tools::typescript_server(&root, |m| status(LspState::Starting, m))?;
        let mut c = tools::command(&node);
        c.arg(&cli).arg("--stdio").current_dir(&root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = c.spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
        let stderr = child.stderr.take();
        let client =
            Self::attach(ServerKind::TypeScript, root, "typescript".into(), settings, child, stdin, stdout, stderr, events.clone());
        client.initialize(json!({ "preferences": { "includeCompletionsForModuleExports": true, "includeCompletionsWithInsertText": true, "importModuleSpecifierPreference": "relative" } }))?;
        client.ready.store(true, Ordering::SeqCst);
        status(LspState::Ready, "TypeScript (roblox-ts)");
        Ok(client)
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    fn config(&self) -> Value {
        let project = self.sourcemap.lock().unwrap().project.clone().unwrap_or_else(|| "default.project.json".into());
        json!({
            "luau-lsp": {
                "platform": { "type": "roblox" },
                "types": { "roblox": true, "roblox_security_level": SECURITY },
                "sourcemap": { "enabled": true, "autogenerate": false, "rojoProjectFile": project,
                    "sourcemapFile": "sourcemap.json", "includeNonScripts": true },
                "diagnostics": { "includeDependents": true, "workspace": false, "strictDatamodelTypes": false },
                "completion": { "enabled": true, "autocompleteEnd": false, "addParentheses": false,
                    "addTabstopAfterParentheses": false, "fillCallArguments": false, "suggestImports": self.auto_import,
                    "imports": { "enabled": self.auto_import, "suggestServices": true, "suggestRequires": true,
                        "requireStyle": "auto", "separateGroupsWithLine": false, "ignoreGlobs": ["**/_Index/**"] },
                    "showPropertiesOnMethodCall": false, "enableFragmentAutocomplete": false },
                "hover": { "enabled": true, "showTableKinds": false, "multilineFunctionDefinitions": false,
                    "strictDatamodelTypes": true, "includeStringLength": true },
                "signatureHelp": { "enabled": true },
                "inlayHints": { "parameterNames": "none", "variableTypes": false, "parameterTypes": false, "functionReturnTypes": false },
                "require": { "mode": "relativeToFile", "directoryAliases": {}, "fileAliases": {} },
                "index": { "enabled": true, "maxFiles": 10000 },
                "ignoreGlobs": ["**/_Index/**"],
                "fflags": { "enableByDefault": false, "enableNewSolver": self.new_solver, "sync": true, "override": {} }
            }
        })
    }

    fn config_for(&self, section: Option<&str>) -> Value {
        if self.kind != ServerKind::Luau {
            return Value::Null;
        }
        let mut v = self.config();
        if let Some(sec) = section {
            for k in sec.split('.') {
                v = v.get(k).cloned().unwrap_or(Value::Null);
            }
        }
        v
    }

    /// Runs `rojo sourcemap` once (then `--watch`), or writes Umbra's own sourcemap.
    fn start_sourcemap(&self) {
        let mut info = SourcemapInfo { project: project_file(&self.root), ..Default::default() };
        let Some(project) = info.project.clone() else {
            info.reason = Some("no *.project.json in this folder".into());
            *self.sourcemap.lock().unwrap() = info;
            return;
        };
        let args = ["sourcemap", project.as_str(), "--include-non-scripts", "--output", "sourcemap.json"];
        if let Some(rojo) = tools::find("rojo", Some(&self.root)) {
            let once = tools::command(&rojo.path).args(args).current_dir(&self.root).stdin(Stdio::null()).output();
            match once {
                Ok(o) if o.status.success() => {
                    info.source = Some("Rojo");
                    if let Ok(w) = tools::command(&rojo.path)
                        .args(args)
                        .arg("--watch")
                        .current_dir(&self.root)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                    {
                        *self.watcher.lock().unwrap() = Some(w);
                    }
                }
                Ok(o) => {
                    let err = String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("").to_string();
                    let _ = self.events.try_send(LspEvent::Log(format!("[umbra] rojo sourcemap failed: {err}")));
                    info.reason = Some(format!("Rojo {} couldn't read the project", rojo.version));
                }
                Err(e) => info.reason = Some(e.to_string()),
            }
        } else {
            info.reason = Some("Rojo not found".into());
        }
        if info.source.is_none() {
            match self.write_own_sourcemap(&project) {
                Ok(n) => {
                    info.source = Some("Umbra");
                    info.instances = n;
                }
                Err(e) => info.reason = Some(e.to_string()),
            }
        } else if let Ok(t) = std::fs::read_to_string(self.root.join("sourcemap.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&t) {
                info.instances = sourcemap::count_instances(&v);
            }
        }
        *self.sourcemap.lock().unwrap() = info;
    }

    fn write_own_sourcemap(&self, project: &str) -> Result<usize> {
        let sm = sourcemap::generate(&self.root, project)?;
        let text = serde_json::to_string(&sm)?;
        let path = self.root.join("sourcemap.json");
        if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
            std::fs::write(&path, text)?;
        }
        Ok(sourcemap::count_instances(&sm))
    }

    /// Called after files change on disk: regenerates Umbra's own sourcemap (Rojo's
    /// `--watch` handles its own) and tells the server.
    pub fn files_changed(&self, paths: &[PathBuf]) {
        let own = self.sourcemap.lock().unwrap().source == Some("Umbra");
        if own {
            if let Some(project) = self.sourcemap.lock().unwrap().project.clone() {
                if let Ok(n) = self.write_own_sourcemap(&project) {
                    self.sourcemap.lock().unwrap().instances = n;
                }
            }
        }
        let mut changes: Vec<Value> = paths.iter().map(|p| json!({ "uri": file_uri(p), "type": 2 })).collect();
        changes.push(json!({ "uri": file_uri(&self.root.join("sourcemap.json")), "type": 2 }));
        self.notify("workspace/didChangeWatchedFiles", json!({ "changes": changes }));
    }

    fn write(&self, msg: &Value) -> Result<()> {
        let body = serde_json::to_vec(msg)?;
        let mut guard = self.stdin.lock().unwrap();
        let w = guard.as_mut().ok_or_else(|| anyhow!("luau-lsp is not running"))?;
        w.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes())?;
        w.write_all(&body)?;
        w.flush()?;
        Ok(())
    }

    pub fn notify(&self, method: &str, params: Value) {
        let _ = self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> impl std::future::Future<Output = Result<Value>> + use<> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = smol::channel::bounded(1);
        self.pending.lock().unwrap().insert(id, tx);
        let sent = self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        async move {
            sent?;
            let timer = async {
                smol::Timer::after(timeout).await;
                Err(anyhow!("luau-lsp timed out"))
            };
            smol::future::or(async { rx.recv().await.map_err(|_| anyhow!("luau-lsp stopped"))? }, timer).await
        }
    }

    fn read_loop(self: Arc<Self>, stdout: impl Read) {
        let mut r = BufReader::new(stdout);
        loop {
            let mut len = 0usize;
            loop {
                let mut line = String::new();
                match r.read_line(&mut line) {
                    Ok(0) | Err(_) => return self.on_exit(),
                    Ok(_) => {}
                }
                let line = line.trim();
                if line.is_empty() {
                    break;
                }
                if let Some(v) = line.strip_prefix("Content-Length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; len];
            if r.read_exact(&mut body).is_err() {
                return self.on_exit();
            }
            let Ok(msg) = serde_json::from_slice::<Value>(&body) else { continue };
            self.dispatch(msg);
        }
    }

    fn on_exit(&self) {
        self.ready.store(false, Ordering::SeqCst);
        for (_, tx) in self.pending.lock().unwrap().drain() {
            let _ = tx.try_send(Err(anyhow!("luau-lsp stopped")));
        }
        let was_running = self.stdin.lock().unwrap().take().is_some();
        if was_running {
            let _ = self.events.try_send(LspEvent::Status {
                state: LspState::Error,
                detail: "luau-lsp stopped. Restart it from the status bar or Settings.".into(),
            });
        }
    }

    fn dispatch(&self, msg: Value) {
        let method = msg.get("method").and_then(|m| m.as_str()).map(str::to_string);
        let id = msg.get("id").cloned();
        match (method, id) {
            // Response to one of our requests.
            (None, Some(id)) => {
                let Some(id) = id.as_i64() else { return };
                if let Some(tx) = self.pending.lock().unwrap().remove(&id) {
                    let res = if let Some(err) = msg.get("error") {
                        Err(anyhow!("{}", err["message"].as_str().unwrap_or("request failed")))
                    } else {
                        Ok(msg.get("result").cloned().unwrap_or(Value::Null))
                    };
                    let _ = tx.try_send(res);
                }
            }
            // Request from the server.
            (Some(method), Some(id)) => {
                let result = match method.as_str() {
                    "workspace/configuration" => Value::Array(
                        msg["params"]["items"]
                            .as_array()
                            .map(|items| items.iter().map(|it| self.config_for(it["section"].as_str())).collect())
                            .unwrap_or_default(),
                    ),
                    _ => Value::Null,
                };
                let _ = self.write(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
            }
            // Notification.
            (Some(method), None) => match method.as_str() {
                "textDocument/publishDiagnostics" => {
                    let uri = msg["params"]["uri"].as_str().unwrap_or("").to_string();
                    let items: Vec<lsp_types::Diagnostic> =
                        serde_json::from_value(msg["params"]["diagnostics"].clone()).unwrap_or_default();
                    let _ = self.events.try_send(LspEvent::Diagnostics { uri, items });
                }
                "window/logMessage" | "window/showMessage" => {
                    let text = msg["params"]["message"].as_str().unwrap_or("").to_string();
                    let _ = self.events.try_send(LspEvent::Log(text));
                }
                _ => {}
            },
            _ => {}
        }
    }

    /// Opens or updates a document on the server; does nothing if the text is unchanged.
    pub fn sync(&self, uri: &str, text: &str) {
        if !self.is_ready() {
            return;
        }
        let h = hash_str(text);
        let mut docs = self.docs.lock().unwrap();
        match docs.get_mut(uri) {
            Some(d) if d.hash == h => {}
            Some(d) => {
                d.version += 1;
                d.hash = h;
                let v = d.version;
                drop(docs);
                self.notify(
                    "textDocument/didChange",
                    json!({ "textDocument": { "uri": uri, "version": v }, "contentChanges": [{ "text": text }] }),
                );
            }
            None => {
                docs.insert(uri.to_string(), Doc { version: 1, hash: h });
                drop(docs);
                self.notify(
                    "textDocument/didOpen",
                    json!({ "textDocument": { "uri": uri, "languageId": language_id(uri), "version": 1, "text": text } }),
                );
            }
        }
    }

    pub fn did_save(&self, uri: &str) {
        self.notify("textDocument/didSave", json!({ "textDocument": { "uri": uri } }));
    }

    pub fn close(&self, uri: &str) {
        if self.docs.lock().unwrap().remove(uri).is_some() {
            self.notify("textDocument/didClose", json!({ "textDocument": { "uri": uri } }));
        }
    }

    /// Stops the server and Rojo's sourcemap watcher.
    pub fn shutdown(&self) {
        self.ready.store(false, Ordering::SeqCst);
        let _ = self.write(&json!({ "jsonrpc": "2.0", "id": 0, "method": "shutdown" }));
        self.notify("exit", Value::Null);
        self.stdin.lock().unwrap().take();
        if let Some(mut c) = self.child.lock().unwrap().take() {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                tools::kill_tree(&mut c);
            });
        }
        if let Some(mut w) = self.watcher.lock().unwrap().take() {
            tools::kill_tree(&mut w);
        }
    }
}

/// The editor's IntelliSense providers for one document, backed by the shared client.
pub struct LuauProvider {
    pub client: Arc<LspClient>,
    pub uri: String,
    /// Indentation for one level ("    " or "\t"), used to expand snippets.
    pub indent_unit: String,
    /// Snippets offered by the last completion request: (inserted text, cursor offset in it).
    /// The workspace moves the cursor to `$0` once one of them is accepted.
    pub snippet_hits: Arc<std::sync::Mutex<Vec<(String, usize)>>>,
}

impl LuauProvider {
    fn position(&self, rope: &Rope, offset: usize) -> Value {
        let p = rope.offset_to_position(offset);
        json!({ "line": p.line, "character": p.character })
    }
}

impl CompletionProvider for LuauProvider {
    fn completions(
        &self,
        rope: &Rope,
        offset: usize,
        _trigger: CompletionContext,
        _window: &mut Window,
        cx: &mut App,
    ) -> Task<Result<CompletionResponse>> {
        if !self.client.is_ready() {
            return Task::ready(Ok(CompletionResponse::Array(vec![])));
        }
        self.client.sync(&self.uri, &rope.to_string());
        // The word being typed; the editor's own "query" can span `obj:` and more.
        let word_len: usize = rope.chars_at(offset).reversed().take_while(|c| c.is_alphanumeric() || *c == '_').map(char::len_utf8).sum();
        let start = offset - word_len;
        let prefix = rope.slice(start..offset).to_string();
        let before = rope.chars_at(start).reversed().next();
        let ctx = match before {
            Some(c @ ('.' | ':' | '"' | '/' | '@')) if prefix.is_empty() => {
                json!({ "triggerKind": 2, "triggerCharacter": c.to_string() })
            }
            _ => json!({ "triggerKind": 1 }),
        };
        let range = lsp_types::Range { start: rope.offset_to_position(start), end: rope.offset_to_position(offset) };
        let snippets = snippet_items(rope, offset, start, &prefix, range, &self.uri, &self.indent_unit, &self.snippet_hits);
        let text = rope.to_string();
        let fut = self.client.request(
            "textDocument/completion",
            json!({ "textDocument": { "uri": self.uri }, "position": self.position(rope, offset), "context": ctx }),
            Duration::from_secs(10),
        );
        // `obj.` / `obj:`: obj's type picks the docs for the members.
        let receiver = matches!(before, Some('.' | ':')).then(|| receiver_before(rope, start)).flatten();
        let receiver_hover = receiver.as_ref().map(|(_, at)| {
            self.client.request(
                "textDocument/hover",
                json!({ "textDocument": { "uri": self.uri }, "position": self.position(rope, *at) }),
                Duration::from_secs(10),
            )
        });
        cx.background_spawn(async move {
            let v = fut.await?;
            if v.is_null() {
                return Ok(CompletionResponse::Array(prepare_items(snippets, &prefix, range, None)));
            }
            let mut items = match serde_json::from_value::<CompletionResponse>(v)? {
                CompletionResponse::Array(a) => a,
                CompletionResponse::List(l) => l.items,
            };
            if let Some(docs) = crate::lsp_docs::get() {
                let recv_type = match receiver_hover {
                    Some(rh) => rh.await.ok().and_then(|v| v["contents"]["value"].as_str().and_then(crate::lsp_docs::type_name)),
                    None => None,
                };
                add_completion_docs(&mut items, &docs, recv_type.as_deref(), receiver.as_ref().map(|(n, _)| n.as_str()));
            }
            items.extend(snippets);
            Ok(CompletionResponse::Array(prepare_items(items, &prefix, range, Some(&text))))
        })
    }

    fn is_completion_trigger(&self, _offset: usize, new_text: &str, _cx: &mut App) -> bool {
        new_text.chars().any(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | ':' | '"' | '/' | '@'))
    }
}

/// The identifier before a `.` / `:` that ends just before `start`, and the offset of its last
/// character (for a hover there).
fn receiver_before(rope: &Rope, start: usize) -> Option<(String, usize)> {
    let sep_len = 1;
    let end = start.checked_sub(sep_len)?;
    let mut chars = rope.chars_at(end).reversed();
    let mut name = String::new();
    let mut len = 0;
    for c in chars.by_ref() {
        if c.is_alphanumeric() || c == '_' {
            name.insert(0, c);
            len += c.len_utf8();
        } else {
            // `foo().Bar` / `a[1].B`: luau-lsp can still say the type at the closing bracket.
            if name.is_empty() && matches!(c, ')' | ']') {
                return Some((String::new(), end - c.len_utf8()));
            }
            break;
        }
    }
    let last = name.chars().last().map(char::len_utf8).unwrap_or(1);
    (len > 0).then(|| (name, end - last))
}

/// The word at `offset` and, after `obj.` / `obj:`, the receiver.
fn word_and_receiver(rope: &Rope, offset: usize) -> (String, Option<(String, usize)>) {
    let is_w = |c: char| c.is_alphanumeric() || c == '_';
    let back: usize = rope.chars_at(offset).reversed().take_while(|c| is_w(*c)).map(char::len_utf8).sum();
    let fwd: usize = rope.chars_at(offset).take_while(|c| is_w(*c)).map(char::len_utf8).sum();
    let start = offset - back;
    let word = rope.slice(start..offset + fwd).to_string();
    let receiver = matches!(rope.chars_at(start).reversed().next(), Some('.' | ':')).then(|| receiver_before(rope, start)).flatten();
    (word, receiver)
}

/// Fills in the docs luau-lsp leaves empty (it runs without its docs file).
fn add_completion_docs(items: &mut [CompletionItem], docs: &crate::lsp_docs::Docs, recv_type: Option<&str>, recv_name: Option<&str>) {
    let empty = |i: &CompletionItem| match &i.documentation {
        None => true,
        Some(lsp_types::Documentation::String(s)) => s.is_empty(),
        Some(lsp_types::Documentation::MarkupContent(m)) => m.value.is_empty(),
    };
    for item in items.iter_mut().filter(|i| empty(i)) {
        let label = item.label.as_str();
        // Methods say their class first: "(Players) -> {Player}".
        let from_detail = item.detail.as_deref().and_then(|d| d.strip_prefix('(')).and_then(|d| d.split([',', ')']).next()).map(str::trim);
        let doc = match (recv_type, recv_name) {
            (None, None) => docs.global(label),
            _ => from_detail
                .filter(|c| c.chars().all(|ch| ch.is_alphanumeric() || ch == '_') && c.chars().next().is_some_and(|ch| ch.is_uppercase()))
                .and_then(|c| docs.member(c, label))
                .or_else(|| recv_type.and_then(|t| docs.member(t, label)))
                .or_else(|| recv_name.filter(|n| !n.is_empty()).and_then(|n| docs.member(n, label))),
        };
        if let Some(d) = doc {
            item.documentation =
                Some(lsp_types::Documentation::MarkupContent(lsp_types::MarkupContent { kind: lsp_types::MarkupKind::Markdown, value: d }));
        }
    }
}

/// Umbra's snippets for the word being typed (not after `obj.` / `obj:` or in a string), and
/// what each inserts (so the workspace can put the cursor at `$0` once one is accepted).
#[allow(clippy::too_many_arguments)]
pub fn snippet_items(
    rope: &Rope,
    offset: usize,
    start: usize,
    prefix: &str,
    range: lsp_types::Range,
    uri: &str,
    indent_unit: &str,
    snippet_hits: &std::sync::Mutex<Vec<(String, usize)>>,
) -> Vec<CompletionItem> {
    let before = rope.chars_at(start).reversed().next();
    let mut snippets = Vec::new();
    let member = matches!(before, Some('.' | ':' | '"' | '\'' | '`' | '/' | '@'));
    let luau_doc = uri.ends_with(".luau") || uri.ends_with(".lua");
    if luau_doc && !prefix.is_empty() && !member {
        let line = rope.offset_to_position(offset).line as usize;
        let line_start = rope.line_start_offset(line);
        let indent: String = rope.slice(line_start..offset).to_string().chars().take_while(|c| *c == ' ' || *c == '\t').collect();
        let mut hits = Vec::new();
        for sn in crate::snippets::SNIPPETS {
            let (text, caret) = crate::snippets::expand(sn.body, &indent, indent_unit);
            hits.push((text.clone(), caret));
            snippets.push(CompletionItem {
                label: sn.label.to_string(),
                kind: Some(lsp_types::CompletionItemKind::SNIPPET),
                detail: Some(sn.doc.to_string()),
                documentation: Some(lsp_types::Documentation::MarkupContent(lsp_types::MarkupContent {
                    kind: lsp_types::MarkupKind::Markdown,
                    value: format!("```luau\n{}\n```", crate::snippets::expand(sn.body, "", "    ").0),
                })),
                sort_text: Some(format!("~{}", sn.label)),
                text_edit: Some(CompletionTextEdit::Edit(lsp_types::TextEdit { range, new_text: text })),
                ..Default::default()
            });
        }
        *snippet_hits.lock().unwrap() = hits;
    } else {
        snippet_hits.lock().unwrap().clear();
    }
    snippets
}

/// Filters and orders luau-lsp's items for the word being typed (LSP servers leave
/// filtering to the client) and makes each item replace exactly that word.
pub fn prepare_items(items: Vec<CompletionItem>, prefix: &str, range: lsp_types::Range, text: Option<&str>) -> Vec<CompletionItem> {
    let p = prefix.to_lowercase();
    let mut scored: Vec<(u8, String, CompletionItem)> = items
        .into_iter()
        .filter_map(|mut item| {
            let key = item.filter_text.clone().unwrap_or_else(|| item.label.clone()).to_lowercase();
            let rank = if p.is_empty() || key.starts_with(&p) {
                0
            } else if key.contains(&p) {
                1
            } else {
                let mut it = key.chars();
                if p.chars().all(|c| it.any(|k| k == c)) { 2 } else { return None }
            };
            if item.insert_text_format == Some(InsertTextFormat::SNIPPET) {
                item.insert_text = item.insert_text.map(|t| plain_snippet(&t));
                match &mut item.text_edit {
                    Some(CompletionTextEdit::Edit(e)) => e.new_text = plain_snippet(&e.new_text),
                    Some(CompletionTextEdit::InsertAndReplace(e)) => e.new_text = plain_snippet(&e.new_text),
                    None => {}
                }
                item.insert_text_format = Some(InsertTextFormat::PLAIN_TEXT);
            }
            if item.text_edit.is_none() {
                let new_text = item.insert_text.take().unwrap_or_else(|| item.label.clone());
                item.text_edit = Some(CompletionTextEdit::Edit(lsp_types::TextEdit { range, new_text }));
            }
            if let Some(text) = text {
                merge_additional_edits(&mut item, text);
            }
            // The menu paints `filter_text.len()` characters of the label as the match.
            item.filter_text = Some(if rank == 0 { prefix.to_string() } else { String::new() });
            let sort = item.sort_text.clone().unwrap_or_else(|| item.label.clone());
            Some((rank, sort, item))
        })
        .collect();
    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    scored.truncate(300);
    scored.into_iter().map(|(_, _, i)| i).collect()
}

/// Byte offset of an LSP position (UTF-16 columns) in `text`.
fn lsp_offset(text: &str, pos: lsp_types::Position) -> Option<usize> {
    let mut line_start = 0;
    for _ in 0..pos.line {
        line_start += text[line_start..].find('\n')? + 1;
    }
    let line = &text[line_start..];
    let mut units = 0;
    for (i, c) in line.char_indices() {
        if units >= pos.character || c == '\n' {
            return Some(line_start + i);
        }
        units += c.len_utf16() as u32;
    }
    Some(text.len())
}

/// The editor only applies an item's main edit. Auto-import items also carry an edit that adds
/// `local X = require(...)` / `game:GetService(...)` near the top; fold it into the main edit
/// (replacing from the import line to the cursor with the same text plus the import), so
/// accepting the item does both, as one undo step.
fn merge_additional_edits(item: &mut CompletionItem, text: &str) {
    let Some(mut adds) = item.additional_text_edits.take().filter(|a| !a.is_empty()) else { return };
    let (main_range, main_text) = match &item.text_edit {
        Some(CompletionTextEdit::Edit(e)) => (e.range, e.new_text.clone()),
        Some(CompletionTextEdit::InsertAndReplace(e)) => (e.replace, e.new_text.clone()),
        None => return,
    };
    adds.sort_by_key(|e| (e.range.start.line, e.range.start.character));
    let (Some(main_start), Some(main_end)) = (lsp_offset(text, main_range.start), lsp_offset(text, main_range.end)) else { return };
    let mut out = String::new();
    let mut cur = None;
    for e in &adds {
        let (Some(a), Some(b)) = (lsp_offset(text, e.range.start), lsp_offset(text, e.range.end)) else { return };
        if b > main_start || cur.is_some_and(|c| a < c) {
            return;
        }
        if let Some(c) = cur {
            out.push_str(&text[c..a]);
        }
        cur.get_or_insert(a);
        out.push_str(&e.new_text);
        cur = Some(b);
    }
    let Some(c) = cur else { return };
    out.push_str(&text[c..main_start]);
    out.push_str(&main_text);
    let start = adds[0].range.start;
    let _ = main_end;
    item.text_edit =
        Some(CompletionTextEdit::Edit(lsp_types::TextEdit { range: lsp_types::Range { start, end: main_range.end }, new_text: out }));
}

impl HoverProvider for LuauProvider {
    fn hover(&self, rope: &Rope, offset: usize, _window: &mut Window, cx: &mut App) -> Task<Result<Option<Hover>>> {
        // An asset id (rbxassetid://…): its preview instead of the string's type.
        if let Some(task) = crate::asset_preview::hover(rope, offset, cx) {
            return task;
        }
        if !self.client.is_ready() {
            return Task::ready(Ok(None));
        }
        self.client.sync(&self.uri, &rope.to_string());
        let fut = self.client.request(
            "textDocument/hover",
            json!({ "textDocument": { "uri": self.uri }, "position": self.position(rope, offset) }),
            Duration::from_secs(10),
        );
        // For `obj.Prop` luau-lsp only says the property's type: the docs need obj's type.
        let (word, receiver) = word_and_receiver(rope, offset);
        let receiver_hover = receiver.as_ref().map(|(_, at)| {
            self.client.request(
                "textDocument/hover",
                json!({ "textDocument": { "uri": self.uri }, "position": self.position(rope, *at) }),
                Duration::from_secs(10),
            )
        });
        cx.background_spawn(async move {
            let v = fut.await?;
            if v.is_null() {
                return Ok(None);
            }
            let mut hover: lsp_types::Hover = serde_json::from_value(v)?;
            if let (Some(docs), lsp_types::HoverContents::Markup(m)) = (crate::lsp_docs::get(), &mut hover.contents) {
                use crate::lsp_docs::Subject;
                let mut doc = match crate::lsp_docs::subject(&m.value) {
                    Some(Subject::Member(c, n)) => docs.member(&c, &n),
                    Some(Subject::Global(n)) => docs.global(&n),
                    Some(Subject::Type(t)) => docs.global(&t),
                    None => None,
                };
                if doc.is_none() && !word.is_empty() {
                    match (receiver, receiver_hover) {
                        (Some((recv_name, _)), Some(rh)) => {
                            let ty = rh.await.ok().and_then(|v| v["contents"]["value"].as_str().and_then(crate::lsp_docs::type_name));
                            doc = ty.and_then(|t| docs.member(&t, &word)).or_else(|| docs.member(&recv_name, &word));
                        }
                        _ => doc = docs.global(&word),
                    }
                }
                if let Some(d) = doc {
                    m.value = crate::lsp_docs::with_docs(&m.value, &d);
                }
            }
            Ok(Some(hover))
        })
    }
}

impl DefinitionProvider for LuauProvider {
    fn definitions(&self, rope: &Rope, offset: usize, _window: &mut Window, cx: &mut App) -> Task<Result<Vec<LocationLink>>> {
        if !self.client.is_ready() {
            return Task::ready(Ok(vec![]));
        }
        self.client.sync(&self.uri, &rope.to_string());
        let fut = self.client.request(
            "textDocument/definition",
            json!({ "textDocument": { "uri": self.uri }, "position": self.position(rope, offset) }),
            Duration::from_secs(10),
        );
        cx.background_spawn(async move {
            let v = fut.await?;
            if v.is_null() {
                return Ok(vec![]);
            }
            let resp: GotoDefinitionResponse = serde_json::from_value(v)?;
            let to_link = |l: lsp_types::Location| LocationLink {
                origin_selection_range: None,
                target_uri: l.uri,
                target_range: l.range,
                target_selection_range: l.range,
            };
            Ok(match resp {
                GotoDefinitionResponse::Scalar(l) => vec![to_link(l)],
                GotoDefinitionResponse::Array(a) => a.into_iter().map(to_link).collect(),
                GotoDefinitionResponse::Link(l) => l,
            })
        })
    }
}

#[allow(dead_code)]
fn _assert_send_sync() {
    fn f<T: Send + Sync>() {}
    f::<LspClient>();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snippets() {
        assert_eq!(plain_snippet("print(${1:value})$0"), "print(value)");
        assert_eq!(plain_snippet("foo($1)"), "foo()");
    }
    #[test]
    fn items() {
        let r = lsp_types::Range::default();
        let mk = |l: &str| CompletionItem { label: l.into(), ..Default::default() };
        let out = prepare_items(vec![mk("Fire"), mk("Connect"), mk("new"), mk("Disconnect")], "con", r, None);
        let labels: Vec<_> = out.iter().map(|i| i.label.as_str()).collect();
        assert_eq!(labels, ["Connect", "Disconnect"]);
        match &out[0].text_edit {
            Some(CompletionTextEdit::Edit(e)) => assert_eq!(e.new_text, "Connect"),
            _ => panic!(),
        }
    }

    #[test]
    fn auto_import_merge() {
        let text = "--!strict\nlocal x = 1\nPla";
        let pos = |line, character| lsp_types::Position { line, character };
        let mut item = CompletionItem {
            label: "Players".into(),
            text_edit: Some(CompletionTextEdit::Edit(lsp_types::TextEdit {
                range: lsp_types::Range { start: pos(2, 0), end: pos(2, 3) },
                new_text: "Players".into(),
            })),
            additional_text_edits: Some(vec![lsp_types::TextEdit {
                range: lsp_types::Range { start: pos(1, 0), end: pos(1, 0) },
                new_text: "local Players = game:GetService(\"Players\")\n".into(),
            }]),
            ..Default::default()
        };
        merge_additional_edits(&mut item, text);
        let Some(CompletionTextEdit::Edit(e)) = &item.text_edit else { panic!() };
        assert_eq!(e.range.start, pos(1, 0));
        assert_eq!(e.range.end, pos(2, 3));
        assert_eq!(e.new_text, "local Players = game:GetService(\"Players\")\nlocal x = 1\nPlayers");
        let applied = format!("{}{}", &text[..lsp_offset(text, e.range.start).unwrap()], e.new_text);
        assert_eq!(applied, "--!strict\nlocal Players = game:GetService(\"Players\")\nlocal x = 1\nPlayers");
    }

    #[test]
    fn uris() {
        let p = if cfg!(windows) { PathBuf::from(r"C:\a b\x.luau") } else { PathBuf::from("/a b/x.luau") };
        let u = file_uri(&p);
        assert_eq!(uri_to_path(&u).unwrap(), p);
    }
}
