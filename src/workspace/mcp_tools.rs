//! The MCP tools (port of the Electron app's mcp.js): they run in the editor, so files open in
//! a tab are read and edited there (unsaved text included, undoable with Ctrl+Z), and every
//! change shows a notification.

use std::path::{Path, PathBuf};

use gpui_kit::component::{WindowExt, input::RopeExt};
use gpui_kit::*;
use serde_json::{Value, json};

use super::{Workspace, git, search};
use crate::{lsp, mcp, tools};

type Res = Result<String, String>;

const SKIP: &[&str] = &["node_modules", ".git", "_Index"];

fn arg_str(a: &Value, k: &str) -> Option<String> {
    a.get(k).and_then(Value::as_str).map(str::to_string)
}
fn arg_u(a: &Value, k: &str) -> Option<usize> {
    a.get(k).and_then(Value::as_u64).map(|v| v as usize)
}
fn arg_b(a: &Value, k: &str) -> bool {
    a.get(k).and_then(Value::as_bool).unwrap_or(false)
}

fn glob_re(g: &str) -> Option<regex::Regex> {
    let mut re = String::from("(?i)(^|/)");
    let mut chars = g.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.peek() == Some(&'*') => {
                chars.next();
                re.push_str(".*");
            }
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            c => re.push_str(&regex::escape(&c.to_string())),
        }
    }
    re.push('$');
    regex::Regex::new(&re).ok()
}

impl Workspace {
    /// Starts (or restarts / stops) the MCP server from the settings.
    pub(super) fn start_mcp(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.mcp_server = None;
        self.mcp_error = None;
        let cfg = mcp::load_config();
        *self.mcp_token.lock().unwrap() = cfg.token.clone();
        self.mcp_cfg = cfg.clone();
        if !cfg.enabled {
            cx.notify();
            return;
        }
        let (tx, rx) = smol::channel::unbounded::<mcp::Event>();
        match mcp::start(cfg.port, self.mcp_token.clone(), tx) {
            Ok(s) => self.mcp_server = Some(s),
            Err(e) => {
                self.mcp_error = Some(e);
                cx.notify();
                return;
            }
        }
        self._mcp_loop = Some(cx.spawn_in(window, async move |this, cx| {
            while let Ok(ev) = rx.recv().await {
                match ev {
                    mcp::Event::Connected(client) => {
                        let _ = this.update(cx, |this, cx| {
                            this.mcp_client = Some(client);
                            cx.notify();
                        });
                    }
                    mcp::Event::Call(call) => {
                        let task = this.update_in(cx, |this, window, cx| {
                            this.mcp_calls += 1;
                            this.mcp_call(&call.name, &call.args, window, cx)
                        });
                        let res = match task {
                            Ok(t) => t.await,
                            Err(_) => Err("Umbra is closing.".into()),
                        };
                        let _ = call.reply.send(res);
                    }
                }
            }
        }));
        cx.notify();
    }

    pub(super) fn mcp_configure(&mut self, f: impl FnOnce(&mut mcp::Config), window: &mut Window, cx: &mut Context<Self>) {
        let mut c = mcp::load_config();
        f(&mut c);
        mcp::save_config(&c);
        self.start_mcp(window, cx);
    }

    fn mcp_notify(&self, verb: &str, what: &str, window: &mut Window, cx: &mut Context<Self>) {
        let who = self.mcp_client.clone().unwrap_or_else(|| "AI".into());
        window.push_notification(format!("{who} {verb} {what}"), cx);
    }

    /// A project-relative path ("src/a.luau") → absolute, refusing anything outside the folder.
    fn mcp_path(&self, p: &str) -> Result<(PathBuf, String), String> {
        let Some(root) = self.root.clone() else {
            return Err("No folder is open in Umbra. Ask the user to open their project folder (File → Open Folder).".into());
        };
        let mut s = p.replace('\\', "/").trim().to_string();
        let root_s = root.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
        let abs_like = s.starts_with('/') || (s.len() > 2 && s.as_bytes()[1] == b':');
        if abs_like {
            if s.eq_ignore_ascii_case(&root_s) {
                s.clear();
            } else if s.to_lowercase().starts_with(&format!("{}/", root_s.to_lowercase())) {
                s = s[root_s.len() + 1..].to_string();
            } else {
                return Err(format!(
                    "\"{p}\" is outside the open folder ({}).",
                    root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
                ));
            }
        }
        let s = s.trim_start_matches("./").trim_matches('/').to_string();
        let s = if s == "." { String::new() } else { s };
        if s.split('/').any(|seg| seg == "..") {
            return Err("Paths may not contain \"..\".".into());
        }
        let mut abs = root.clone();
        for seg in s.split('/').filter(|x| !x.is_empty()) {
            abs.push(seg);
        }
        Ok((abs, s))
    }

    fn doc_ix(&self, abs: &Path) -> Option<usize> {
        self.docs.iter().position(|d| d.path.as_deref() == Some(abs))
    }

    /// Text of a file: the open tab's (possibly unsaved) text, or the file on disk.
    fn mcp_read(&self, abs: &Path, rel: &str, cx: &App) -> Result<String, String> {
        if let Some(ix) = self.doc_ix(abs) {
            return Ok(self.docs[ix].editor.read(cx).value().to_string());
        }
        if abs.is_dir() {
            return Err(format!("\"{rel}\" is a folder."));
        }
        let bytes = std::fs::read(abs).map_err(|_| format!("\"{rel}\" was not found."))?;
        if bytes.iter().take(8000).any(|b| *b == 0) {
            return Err(format!("\"{rel}\" is a binary file."));
        }
        Ok(String::from_utf8_lossy(&bytes).to_string())
    }

    /// Writes a file: through the open tab (undoable) and to disk.
    fn mcp_write(&mut self, abs: &Path, text: String, window: &mut Window, cx: &mut Context<Self>) -> Result<bool, String> {
        if let Some(ix) = self.doc_ix(abs) {
            let ed = self.docs[ix].editor.clone();
            Self::replace_all_text(&ed, text, window, cx);
            self.write_doc(ix, cx)?;
            return Ok(false);
        }
        let created = !abs.exists();
        if let Some(parent) = abs.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(abs, text).map_err(|e| e.to_string())?;
        if created {
            self.refresh_tree(cx);
        }
        Ok(created)
    }

    pub(super) fn mcp_call(&mut self, name: &str, a: &Value, window: &mut Window, cx: &mut Context<Self>) -> Task<Res> {
        let ready = |r: Res| Task::ready(r);
        match name {
            "get_workspace" => ready(self.mcp_get_workspace(cx)),
            "list_files" => {
                let (abs, rel) = match self.mcp_path(&arg_str(a, "path").unwrap_or_default()) {
                    Ok(x) => x,
                    Err(e) => return ready(Err(e)),
                };
                let pattern = arg_str(a, "pattern");
                let recursive = a.get("recursive").and_then(Value::as_bool).unwrap_or(true);
                let root = self.root.clone().unwrap();
                cx.background_spawn(async move { list_files(&root, &abs, &rel, pattern, recursive) })
            }
            "read_file" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    let text = self.mcp_read(&abs, &rel, cx)?;
                    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
                    let s = arg_u(a, "start_line").unwrap_or(1).max(1);
                    let e = arg_u(a, "end_line").unwrap_or(lines.len()).min(lines.len());
                    let width = e.to_string().len();
                    let body: Vec<String> = (s..=e.max(s.saturating_sub(1)))
                        .filter(|i| *i <= lines.len() && *i >= 1)
                        .map(|i| format!("{i:>width$}\t{}", lines[i - 1]))
                        .collect();
                    let unsaved = self.doc_ix(&abs).is_some_and(|ix| self.docs[ix].dirty);
                    Ok(format!(
                        "{rel} ({} lines{}{}) — each line is prefixed with its number and a tab:\n{}",
                        lines.len(),
                        if unsaved { ", has unsaved changes in the editor" } else { "" },
                        if s > 1 || e < lines.len() { format!(", showing {s}-{e}") } else { String::new() },
                        body.join("\n")
                    ))
                })();
                ready(r)
            }
            "write_file" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    if rel.is_empty() {
                        return Err("A file path is required.".to_string());
                    }
                    let content = arg_str(a, "content").unwrap_or_default();
                    let n = content.split('\n').count();
                    let created = self.mcp_write(&abs, content, window, cx)?;
                    self.mcp_notify(if created { "created" } else { "wrote" }, &rel, window, cx);
                    Ok(format!("{} {rel} ({n} lines).", if created { "Created" } else { "Wrote" }))
                })();
                ready(r)
            }
            "edit_file" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    let text = self.mcp_read(&abs, &rel, cx)?;
                    let mut find = arg_str(a, "old_text").unwrap_or_default();
                    if find.is_empty() {
                        return Err("old_text is empty.".into());
                    }
                    let mut count = text.matches(&find).count();
                    if count == 0 && text.contains("\r\n") {
                        let alt = find.replace("\r\n", "\n").replace('\n', "\r\n");
                        if text.contains(&alt) {
                            find = alt;
                            count = text.matches(&find).count();
                        }
                    }
                    if count == 0 {
                        let squash = |s: &str| regex::Regex::new(r"[ \t]+").unwrap().replace_all(s, " ").to_string();
                        let loose = squash(&text).contains(&squash(&find));
                        return Err(format!(
                            "old_text was not found in {rel}.{}",
                            if loose {
                                " It matches if spaces/tabs are ignored: copy the exact indentation from read_file (tabs vs spaces)."
                            } else {
                                " Read the file again to get the current text."
                            }
                        ));
                    }
                    let all = arg_b(a, "replace_all");
                    if count > 1 && !all {
                        return Err(format!(
                            "old_text appears {count} times in {rel}. Add more surrounding context so it is unique, or set replace_all."
                        ));
                    }
                    let new = arg_str(a, "new_text").unwrap_or_default();
                    let first_line = text[..text.find(&find).unwrap()].matches('\n').count() + 1;
                    let out = if all { text.replace(&find, &new) } else { text.replacen(&find, &new, 1) };
                    self.mcp_write(&abs, out, window, cx)?;
                    self.mcp_notify("edited", &rel, window, cx);
                    let n = if all { count } else { 1 };
                    Ok(format!("Edited {rel}: replaced {n} occurrence{} (first at line {first_line}).", if n == 1 { "" } else { "s" }))
                })();
                ready(r)
            }
            "delete_path" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    if rel.is_empty() {
                        return Err("Refusing to delete the whole project folder.".into());
                    }
                    if !abs.exists() {
                        return Err(format!("\"{rel}\" was not found."));
                    }
                    trash::delete(&abs).map_err(|e| e.to_string())?;
                    while let Some(ix) = self.docs.iter().position(|d| d.path.as_ref().is_some_and(|p| p.starts_with(&abs))) {
                        self.close_doc(ix, true, window, cx);
                    }
                    self.refresh_tree(cx);
                    self.mcp_notify("deleted", &rel, window, cx);
                    Ok(format!("Deleted {rel} (moved to the {}).", if cfg!(windows) { "Recycle Bin" } else { "Trash" }))
                })();
                ready(r)
            }
            "rename_path" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    let new_name = arg_str(a, "new_name").unwrap_or_default();
                    if new_name.is_empty() || new_name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
                        return Err("new_name must be a plain file or folder name.".into());
                    }
                    if !abs.exists() {
                        return Err(format!("\"{rel}\" was not found."));
                    }
                    let to = abs.with_file_name(&new_name);
                    if to.exists() {
                        return Err(format!("{new_name} already exists there."));
                    }
                    std::fs::rename(&abs, &to).map_err(|e| e.to_string())?;
                    for d in self.docs.iter_mut() {
                        if let Some(p) = d.path.clone().filter(|p| p.starts_with(&abs)) {
                            d.path = Some(to.join(p.strip_prefix(&abs).unwrap()));
                        }
                    }
                    self.refresh_tree(cx);
                    self.mcp_notify("renamed", &format!("{rel} → {new_name}"), window, cx);
                    let new_rel = match rel.rsplit_once('/') {
                        Some((dir, _)) => format!("{dir}/{new_name}"),
                        None => new_name,
                    };
                    Ok(format!("Renamed {rel} to {new_rel}."))
                })();
                ready(r)
            }
            "search" => {
                let Some(root) = self.root.clone() else { return ready(Err("No folder is open in Umbra.".into())) };
                let q = search::Query {
                    text: arg_str(a, "query").unwrap_or_default(),
                    case: arg_b(a, "case_sensitive"),
                    word: false,
                    regex: arg_b(a, "regex"),
                };
                let include: Vec<String> =
                    arg_str(a, "include").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                let max = arg_u(a, "max_results").unwrap_or(200).min(2000);
                cx.background_spawn(async move {
                    let (files, _, _) = search::search_files(&root, &q, &[], &[]).map_err(|e| format!("Invalid search: {e}"))?;
                    let mut out = Vec::new();
                    let mut file_hits = 0;
                    for f in files {
                        let rel = f.rel.replace('\\', "/");
                        if !include.is_empty() && !include.iter().any(|i| rel.to_lowercase().contains(&i.to_lowercase())) {
                            continue;
                        }
                        file_hits += 1;
                        for h in &f.hits {
                            if out.len() >= max {
                                break;
                            }
                            out.push(format!("{rel}:{}: {}", h.line + 1, h.preview.trim().chars().take(240).collect::<String>()));
                        }
                        if out.len() >= max {
                            break;
                        }
                    }
                    Ok(if out.is_empty() {
                        "No matches.".into()
                    } else {
                        format!(
                            "{}{} matches in {file_hits} files:\n{}",
                            out.len(),
                            if out.len() >= max { "+" } else { "" },
                            out.join("\n")
                        )
                    })
                })
            }
            "get_diagnostics" => ready(self.mcp_diagnostics(arg_str(a, "path"))),
            "get_type_info" => self.mcp_type_info(a, cx),
            "get_editor_state" => ready(Ok(self.mcp_editor_state(cx))),
            "open_in_editor" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    let ix = self.open_path(abs, true, window, cx).ok_or_else(|| format!("Couldn't open {rel}."))?;
                    if let Some(line) = arg_u(a, "line") {
                        let col = arg_u(a, "column").unwrap_or(1).max(1) - 1;
                        let pos = lsp_types::Position { line: (line.max(1) - 1) as u32, character: col as u32 };
                        self.docs[ix].editor.update(cx, |e, cx| e.set_cursor_position(pos, window, cx));
                    }
                    Ok(format!("Opened {rel}{}.", arg_u(a, "line").map(|l| format!(" at line {l}")).unwrap_or_default()))
                })();
                ready(r)
            }
            "format_file" => {
                let r = (|| {
                    let (abs, rel) = self.mcp_path(&arg_str(a, "path").unwrap_or_default())?;
                    let ix = self.open_path(abs, false, window, cx).ok_or_else(|| format!("Couldn't open {rel}."))?;
                    match self.formatted(ix, cx) {
                        Some(text) => {
                            let ed = self.docs[ix].editor.clone();
                            Self::replace_all_text(&ed, text, window, cx);
                            self.write_doc(ix, cx)?;
                            self.mcp_notify("formatted", &rel, window, cx);
                            Ok(format!("Formatted and saved {rel}."))
                        }
                        None => Ok(format!("{rel} is already formatted (or Umbra has no formatter for this file type).")),
                    }
                })();
                ready(r)
            }
            "git_status" => {
                let Some(root) = self.root.clone() else { return ready(Err("No folder is open in Umbra.".into())) };
                cx.background_spawn(async move {
                    let st = git::read_status(&root);
                    if st.repo_root.is_none() {
                        return Ok("This folder isn't a git repository.".into());
                    }
                    let list = |l: &[git::Change]| l.iter().map(|c| format!("{} {}", c.code, c.rel)).collect::<Vec<_>>();
                    Ok(serde_json::to_string_pretty(&json!({
                        "branch": st.branch, "upstream": st.upstream, "ahead": st.ahead, "behind": st.behind, "merging": st.merging,
                        "staged": list(&st.staged), "changes": list(&st.changes), "conflicts": list(&st.conflicts),
                    }))
                    .unwrap())
                })
            }
            "git_diff" => {
                let Some(root) = self.root.clone() else { return ready(Err("No folder is open in Umbra.".into())) };
                let path = arg_str(a, "path");
                let staged = arg_b(a, "staged");
                cx.background_spawn(async move {
                    let mut args = vec!["diff", "--no-color"];
                    if staged {
                        args.push("--cached");
                    }
                    if let Some(p) = path.as_deref() {
                        args.push("--");
                        args.push(p);
                    }
                    let out = git::git(&root, &args)?;
                    Ok(if out.trim().is_empty() { "No differences.".into() } else { out.chars().take(200_000).collect() })
                })
            }
            "git_log" => {
                let Some(root) = self.root.clone() else { return ready(Err("No folder is open in Umbra.".into())) };
                let n = arg_u(a, "max_count").unwrap_or(20).clamp(1, 200).to_string();
                cx.background_spawn(async move { git::git(&root, &["log", "-n", &n, "--date=short", "--format=%h %ad %an: %s"]) })
            }
            "git_commit" => {
                let Some(root) = self.root.clone() else { return ready(Err("No folder is open in Umbra.".into())) };
                let msg = arg_str(a, "message").unwrap_or_default();
                if msg.trim().is_empty() {
                    return ready(Err("A commit message is required.".into()));
                }
                let all = arg_b(a, "stage_all");
                let task = cx.background_spawn(async move {
                    if all {
                        git::git(&root, &["add", "-A"])?;
                    }
                    git::git(&root, &["commit", "-m", &msg])
                });
                cx.spawn(async move |this, cx| {
                    let r = task.await;
                    let _ = this.update(cx, |this, cx| this.git_refresh(cx));
                    r
                })
            }
            "rojo_status" => ready(Ok(self.mcp_rojo_status())),
            "rojo_serve" => {
                if self.rojo.serve.is_none() {
                    self.toggle_serve(window, cx);
                }
                ready(Ok(if self.rojo.serve.is_some() {
                    "Rojo is starting. In Roblox Studio open the Plugins tab → Rojo → Connect (localhost, port 34872).".into()
                } else {
                    "Couldn't start Rojo. Call rojo_status / rojo_get_logs for details.".into()
                }))
            }
            "rojo_stop" => {
                let was = self.rojo.serve.is_some();
                self.stop_serve();
                cx.notify();
                ready(Ok(if was { "Stopped rojo serve." } else { "Rojo wasn't serving." }.into()))
            }
            "rojo_build" => {
                let (Some(root), Some(tool)) = (self.root.clone(), self.rojo.tool.clone()) else {
                    return ready(Err("Rojo isn't available for this folder.".into()));
                };
                let output = arg_str(a, "output").unwrap_or_default();
                if output.contains("..") {
                    return ready(Err("Paths may not contain \"..\".".into()));
                }
                let project = arg_str(a, "project").or_else(|| lsp::project_file(&root)).unwrap_or_else(|| "default.project.json".into());
                let task = cx.background_spawn(async move {
                    if let Some(parent) = root.join(&output).parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    let out = tools::command(&tool.path)
                        .args(["build", &project, "-o", &output])
                        .current_dir(&root)
                        .output()
                        .map_err(|e| e.to_string())?;
                    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
                    if out.status.success() { Ok(format!("Built {output}.\n{text}")) } else { Err(text) }
                });
                cx.spawn(async move |this, cx| {
                    let r = task.await;
                    let _ = this.update(cx, |this, cx| this.refresh_tree(cx));
                    r
                })
            }
            "rojo_get_logs" => {
                let n = arg_u(a, "max_lines").unwrap_or(100).clamp(1, 1000);
                let log = &self.rojo.log;
                let from = log.len().saturating_sub(n);
                ready(Ok(if log.is_empty() {
                    "(no output yet)".into()
                } else {
                    log[from..].iter().map(|l| l.to_string()).collect::<Vec<_>>().join("\n")
                }))
            }
            other => ready(Err(format!("Unknown tool: {other}"))),
        }
    }

    fn mcp_get_workspace(&self, cx: &App) -> Res {
        let Some(root) = self.root.clone() else {
            return Ok(
                json!({ "folderOpen": false, "message": "No folder is open. Ask the user to open their project folder." }).to_string()
            );
        };
        let rel = |p: &Path| p.strip_prefix(&root).unwrap_or(p).to_string_lossy().replace('\\', "/");
        let projects: Vec<String> = std::fs::read_dir(&root)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| e.file_name().to_str().filter(|n| n.ends_with(".project.json")).map(str::to_string))
            .collect();
        let tabs: Vec<Value> = self
            .docs
            .iter()
            .filter(|d| !d.is_page())
            .map(|d| json!({ "path": d.path.as_deref().map(rel).unwrap_or_else(|| d.title()), "unsaved": d.dirty }))
            .collect();
        let active = self.active.and_then(|i| self.docs.get(i)).and_then(|d| d.path.as_deref().map(rel));
        let _ = cx;
        Ok(serde_json::to_string_pretty(&json!({
            "folderOpen": true,
            "name": root.file_name().map(|n| n.to_string_lossy().to_string()),
            "path": root,
            "fileCount": all_files(&self.nodes).len(),
            "projectType": { "rojoProjects": projects, "robloxTs": tools::is_roblox_ts(&root) },
            "openTabs": tabs,
            "activeFile": active,
            "rojo": serde_json::from_str::<Value>(&self.mcp_rojo_status()).unwrap_or(Value::Null),
            "conventions": "Rojo: *.server.luau = Script, *.client.luau = LocalScript, *.luau = ModuleScript, init.luau turns its folder into that script.",
        }))
        .unwrap())
    }

    fn mcp_rojo_status(&self) -> String {
        let projects: Vec<String> = self.root.as_ref().and_then(|r| lsp::project_file(r)).into_iter().collect();
        serde_json::to_string_pretty(&json!({
            "installed": self.rojo.tool.is_some(),
            "version": self.rojo.tool.as_ref().map(|t| t.version.clone()),
            "source": self.rojo.tool.as_ref().map(|t| t.source),
            "projectFiles": projects,
            "serving": self.rojo.serve.is_some(),
            "port": self.rojo.port,
            "compilerWatching": self.syncback.rbxtsc.is_some(),
            "howToConnect": self.rojo.serve.is_some().then(|| format!("In Roblox Studio open the Plugins tab → Rojo → Connect (address localhost, port {}).", self.rojo.port.clone().unwrap_or_else(|| "34872".into()))),
        }))
        .unwrap()
    }

    fn mcp_editor_state(&self, cx: &App) -> String {
        let root = self.root.clone().unwrap_or_default();
        let rel = |p: &Path| p.strip_prefix(&root).unwrap_or(p).to_string_lossy().replace('\\', "/");
        let d = self.active.and_then(|i| self.docs.get(i));
        let (file, cursor, selection) = match d.filter(|d| !d.is_page()) {
            Some(d) => {
                let e = d.editor.read(cx);
                let pos = e.cursor_position();
                let sel = e.selected_text().to_string();
                (
                    d.path.as_deref().map(rel).or_else(|| Some(d.title())),
                    Some(json!({ "line": pos.line + 1, "column": pos.character + 1 })),
                    sel,
                )
            }
            None => (d.map(|d| d.title()), None, String::new()),
        };
        serde_json::to_string_pretty(&json!({
            "activeFile": file,
            "cursor": cursor,
            "selectedText": if selection.is_empty() { Value::Null } else { Value::String(selection.chars().take(20_000).collect()) },
            "openTabs": self.docs.iter().map(|d| json!({ "path": d.path.as_deref().map(rel).unwrap_or_else(|| d.title()), "unsaved": d.dirty })).collect::<Vec<_>>(),
        }))
        .unwrap()
    }

    fn mcp_diagnostics(&self, path: Option<String>) -> Res {
        let Some(root) = self.root.clone() else { return Err("No folder is open in Umbra.".into()) };
        let want = match path {
            Some(p) => Some(self.mcp_path(&p)?.0),
            None => None,
        };
        let rel = |p: &Path| p.strip_prefix(&root).unwrap_or(p).to_string_lossy().replace('\\', "/");
        let mut out: Vec<(String, u32, u32, String, String)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (p, list) in &self.all_problems() {
            if want.as_ref().is_some_and(|w| !same_path(w, p)) {
                continue;
            }
            seen.insert(p.clone());
            for d in list {
                let sev = match d.severity {
                    Some(lsp_types::DiagnosticSeverity::ERROR) => "error",
                    Some(lsp_types::DiagnosticSeverity::WARNING) => "warning",
                    _ => continue,
                };
                out.push((
                    rel(p),
                    d.range.start.line + 1,
                    d.range.start.character + 1,
                    sev.into(),
                    format!("{} [{}]", d.message, d.source.clone().unwrap_or_else(|| "luau".into())),
                ));
            }
        }
        // Luau files luau-lsp hasn't reported on: Umbra's own syntax check.
        let files: Vec<PathBuf> = match &want {
            Some(w) => vec![w.clone()],
            None => {
                all_files(&self.nodes).into_iter().filter(|p| p.extension().is_some_and(|e| e == "luau" || e == "lua")).take(800).collect()
            }
        };
        for f in files {
            if seen.iter().any(|s| same_path(s, &f)) || !f.extension().is_some_and(|e| e == "luau" || e == "lua") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&f) else { continue };
            for d in crate::luau_core::analyze(&text).diagnostics {
                out.push((rel(&f), d.range.line + 1, d.range.col + 1, "error".into(), format!("{} [luau]", d.message)));
            }
        }
        out.sort();
        if out.is_empty() {
            return Ok(match want {
                Some(w) => format!("No problems in {}.", rel(&w)),
                None => "No problems found.".into(),
            });
        }
        Ok(out.into_iter().map(|(p, l, c, s, m)| format!("{p}:{l}:{c} {s}: {m}")).collect::<Vec<_>>().join("\n"))
    }

    fn mcp_type_info(&mut self, a: &Value, cx: &mut Context<Self>) -> Task<Res> {
        let (abs, rel) = match self.mcp_path(&arg_str(a, "path").unwrap_or_default()) {
            Ok(x) => x,
            Err(e) => return Task::ready(Err(e)),
        };
        if !abs.extension().is_some_and(|e| e == "luau" || e == "lua") {
            return Task::ready(Err("Type info is available for .lua / .luau files.".into()));
        }
        let text = match self.mcp_read(&abs, &rel, cx) {
            Ok(t) => t,
            Err(e) => return Task::ready(Err(e)),
        };
        let line = arg_u(a, "line").unwrap_or(1).max(1) - 1;
        let col = arg_u(a, "column").unwrap_or(1).max(1) - 1;
        if let Some(client) = self.lsp.clone().filter(|c| c.is_ready()) {
            let uri = lsp::file_uri(&abs);
            client.sync(&uri, &text);
            let fut = client.request(
                "textDocument/hover",
                json!({ "textDocument": { "uri": uri }, "position": { "line": line, "character": col } }),
                std::time::Duration::from_secs(10),
            );
            return cx.background_spawn(async move {
                let v = fut.await.map_err(|e| e.to_string())?;
                let s = match &v["contents"] {
                    Value::String(s) => s.clone(),
                    Value::Object(o) => o.get("value").and_then(Value::as_str).unwrap_or("").to_string(),
                    Value::Array(a) => a
                        .iter()
                        .map(|x| x.as_str().map(str::to_string).unwrap_or_else(|| x["value"].as_str().unwrap_or("").to_string()))
                        .collect::<Vec<_>>()
                        .join("\n"),
                    _ => String::new(),
                };
                Ok(if s.trim().is_empty() { "No type information at that position.".into() } else { s })
            });
        }
        // Without luau-lsp: the built-in Roblox API.
        let rope = gpui_kit::component::input::Rope::from(text.as_str());
        let offset = rope.position_to_offset(&lsp_types::Position { line: line as u32, character: col as u32 });
        Task::ready(Ok(match crate::roblox_api::hover_at(&text, offset) {
            Some((n, e)) => {
                format!("{}{}", crate::roblox_api::display(&n, &e), if e.doc.is_empty() { String::new() } else { format!("\n{}", e.doc) })
            }
            None => "No type information at that position (luau-lsp is off, so only the Roblox API is known).".into(),
        }))
    }

    pub(super) fn render_mcp_settings(&self, cx: &mut Context<Self>) -> AnyElement {
        use gpui_kit::component::{
            ActiveTheme, Sizable,
            button::{Button, ButtonVariants as _},
            h_flex,
            switch::Switch,
            v_flex,
        };
        use gpui_kit::prelude::FluentBuilder as _;
        let theme = cx.theme().clone();
        let c = &self.mcp_cfg;
        let running = self.mcp_server.is_some();
        let url = format!("http://127.0.0.1:{}/mcp", c.port);
        let code = |id: &'static str, text: String| {
            let t2 = text.clone();
            v_flex()
                .gap_1()
                .child(
                    div()
                        .p_2()
                        .rounded(theme.radius)
                        .bg(theme.secondary)
                        .font_family(theme.mono_font_family.clone())
                        .text_xs()
                        .children(text.lines().map(|l| div().child(l.to_string())).collect::<Vec<_>>()),
                )
                .child(h_flex().child(Button::new(id).outline().xsmall().label("Copy").on_click(move |_, window, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(t2.clone()));
                    window.push_notification("Copied.", cx);
                })))
        };
        let status = if running {
            format!(
                "● Running at {url} (only reachable from this computer){}",
                self.mcp_client.as_ref().map(|n| format!(" · connected: {n}")).unwrap_or_default()
            )
        } else if c.enabled {
            format!("● Not running: {}", self.mcp_error.clone().unwrap_or_else(|| "starting…".into()))
        } else {
            "○ Turned off".into()
        };
        let port = c.port;
        v_flex()
            .gap_2()
            .text_sm()
            .child(
                h_flex()
                    .gap_2()
                    .child(div().flex_1().text_xs().text_color(theme.muted_foreground).child(
                        "Lets AI apps like Claude Code and Claude Desktop read and edit files in your open project, see errors and types, open files for you, use git and run Rojo.",
                    ))
                    .child(Switch::new("mcp-on").small().checked(c.enabled).on_click(cx.listener(|this, v: &bool, window, cx| {
                        let v = *v;
                        this.mcp_configure(|c| c.enabled = v, window, cx)
                    }))),
            )
            .child(div().text_xs().text_color(if running { theme.green } else if c.enabled { theme.red } else { theme.muted_foreground }).child(status))
            .child(
                h_flex()
                    .gap_1()
                    .text_xs()
                    .child(div().flex_1().child(format!("Port {port}")))
                    .child(Button::new("mcp-port-dn").ghost().xsmall().label("−").on_click(cx.listener(move |this, _, w, cx| this.mcp_configure(|c| c.port = (port - 1).max(1024), w, cx))))
                    .child(Button::new("mcp-port-up").ghost().xsmall().label("+").on_click(cx.listener(move |this, _, w, cx| this.mcp_configure(|c| c.port = port.saturating_add(1), w, cx)))),
            )
            .when(c.enabled, |el| {
                el.child(div().pt_1().text_xs().font_weight(FontWeight::SEMIBOLD).child("Claude Code: run once in a terminal"))
                    .child(code("mcp-cc", mcp::claude_code_cmd(c.port, &c.token)))
                    .child(div().pt_1().text_xs().font_weight(FontWeight::SEMIBOLD).child("Claude Desktop"))
                    .child(div().text_xs().text_color(theme.muted_foreground).child(
                        "Settings → Developer → Edit Config, merge this into claude_desktop_config.json, save and restart Claude Desktop:",
                    ))
                    .child(code("mcp-cd", mcp::claude_desktop_json()))
                    .child(div().pt_1().text_xs().font_weight(FontWeight::SEMIBOLD).child("Other apps (Cursor, VS Code, …): Streamable HTTP"))
                    .child(code("mcp-other", format!("URL:    {url}\nHeader: Authorization: Bearer {}", c.token)))
                    .child(
                        h_flex().gap_2().child(Button::new("mcp-newtoken").outline().xsmall().label("New Token").on_click(cx.listener(|this, _, window, cx| {
                            this.mcp_configure(|c| c.token = mcp::new_token(), window, cx);
                            window.push_notification("New MCP token: give your AI apps the new setup command.", cx);
                        }))),
                    )
                    .child(div().text_xs().text_color(theme.muted_foreground).child(format!(
                        "{} tools: see the project, tabs and selection; list, read, search, create, edit, rename and delete files (deletes go to the {}); problems and Luau types; open and format files; git status, diff, log and commit; start/stop Rojo, build, read Rojo output. Edits to open files can be undone with Ctrl+Z.",
                        mcp::tools().as_array().map(|a| a.len()).unwrap_or(0),
                        if cfg!(windows) { "Recycle Bin" } else { "Trash" }
                    )))
            })
            .into_any_element()
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    if cfg!(windows) { a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase() } else { a == b }
}

fn list_files(root: &Path, dir: &Path, rel: &str, pattern: Option<String>, recursive: bool) -> Res {
    if !dir.exists() {
        return Err(format!("\"{rel}\" was not found."));
    }
    if !dir.is_dir() {
        return Err(format!("\"{rel}\" is a file."));
    }
    let re = pattern.as_deref().filter(|p| p.contains(['*', '?'])).and_then(|p| glob_re(&p.replace('\\', "/")));
    let mut out: Vec<String> = Vec::new();
    fn walk(root: &Path, d: &Path, recursive: bool, pattern: &Option<String>, re: &Option<regex::Regex>, out: &mut Vec<String>) {
        let mut entries: Vec<_> = std::fs::read_dir(d).into_iter().flatten().flatten().collect();
        entries.sort_by_key(|e| (!e.path().is_dir(), e.file_name().to_string_lossy().to_lowercase()));
        for e in entries {
            if out.len() >= 3000 {
                return;
            }
            let p = e.path();
            let rel = p.strip_prefix(root).unwrap_or(&p).to_string_lossy().replace('\\', "/");
            let name = e.file_name().to_string_lossy().to_string();
            if p.is_dir() {
                if pattern.is_none() {
                    out.push(format!("{rel}/"));
                }
                if recursive && !SKIP.contains(&name.as_str()) {
                    walk(root, &p, recursive, pattern, re, out);
                }
            } else {
                let ok = match (pattern, re) {
                    (None, _) => true,
                    (Some(_), Some(re)) => re.is_match(&rel),
                    (Some(p), None) => rel.to_lowercase().contains(&p.to_lowercase()),
                };
                if ok {
                    out.push(rel);
                }
            }
        }
    }
    walk(root, dir, recursive, &pattern, &re, &mut out);
    Ok(if out.is_empty() {
        "(no files)".into()
    } else {
        format!("{}{}", out.join("\n"), if out.len() >= 3000 { "\n… (truncated at 3000 entries)" } else { "" })
    })
}

/// Every file the Explorer knows about.
fn all_files(nodes: &[super::Node]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for n in nodes {
        match &n.children {
            Some(c) => out.extend(all_files(c)),
            None => out.push(n.path.clone()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn globs_and_listing() {
        assert!(glob_re("*.luau").unwrap().is_match("src/server/a.luau"));
        assert!(!glob_re("*.luau").unwrap().is_match("src/a.lua"));
        assert!(glob_re("src/**/*.lua*").unwrap().is_match("src/x/y/z.luau"));
        let d = std::env::temp_dir().join(format!("umbra-mcp-ls-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("src/server")).unwrap();
        std::fs::create_dir_all(d.join("node_modules/x")).unwrap();
        std::fs::write(d.join("src/server/a.server.luau"), "").unwrap();
        std::fs::write(d.join("node_modules/x/b.luau"), "").unwrap();
        std::fs::write(d.join("README.md"), "").unwrap();
        let all = list_files(&d, &d, "", None, true).unwrap();
        assert!(all.contains("src/server/a.server.luau") && all.contains("node_modules/") && !all.contains("b.luau"));
        assert_eq!(list_files(&d, &d, "", Some("*.luau".into()), true).unwrap(), "src/server/a.server.luau");
        assert_eq!(list_files(&d, &d, "", Some("readme".into()), true).unwrap(), "README.md");
        let _ = std::fs::remove_dir_all(&d);
    }
}
