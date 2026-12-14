//! Selene (linting) and StyLua (formatting), each switched on in Settings. Umbra uses the copy
//! from Rokit / Aftman / Foreman / PATH, or downloads the latest release the first time.
//!
//! Selene runs on the editor's text (stdin) a moment after you stop typing; its warnings join
//! luau-lsp's in the editor and in Problems. With no selene.toml in the project, Umbra lints with
//! Roblox's standard library. StyLua formats on save and with Format Document, using the project's
//! stylua.toml if there is one.

use std::{
    collections::BTreeMap,
    io::Write as _,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use gpui_kit::component::{WindowExt as _, notification::Notification};
use gpui_kit::*;

use super::Workspace;

#[derive(Default)]
pub struct LintState {
    pub selene: Option<PathBuf>,
    pub stylua: Option<PathBuf>,
    /// Selene's warnings per file.
    pub diags: BTreeMap<PathBuf, Vec<lsp_types::Diagnostic>>,
    /// Tools being found or downloaded.
    pub installing: Vec<&'static str>,
    /// Why a tool couldn't be found or downloaded.
    pub error: Option<String>,
    /// The pending lint per tab (debounced).
    tasks: BTreeMap<usize, Task<()>>,
}

/// Runs `program args` with `input` on stdin; (exit ok, stdout, stderr). Blocking.
fn run_with_stdin(program: &Path, args: &[&str], cwd: &Path, input: &str) -> Result<(bool, String, String), String> {
    let mut child = crate::tools::command(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let input = input.to_string();
    // Written from another thread: a big file could fill the pipe before we read the output.
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let _ = writer.join();
    Ok((out.status.success(), String::from_utf8_lossy(&out.stdout).to_string(), String::from_utf8_lossy(&out.stderr).to_string()))
}

/// The config Selene uses when the project has none: Roblox's standard library.
fn default_selene_config() -> Option<PathBuf> {
    let dir = crate::settings::data_dir().join("selene");
    std::fs::create_dir_all(&dir).ok()?;
    let file = dir.join("selene.toml");
    if !file.exists() {
        std::fs::write(&file, "std = \"roblox\"\n").ok()?;
    }
    Some(file)
}

/// Selene's `--display-style=json2` output → diagnostics. Parse errors are left to luau-lsp.
pub fn parse_selene(out: &str, text: &str) -> Vec<lsp_types::Diagnostic> {
    let pos_of = |byte: usize| {
        let before = &text[..byte.min(text.len())];
        let line = before.matches('\n').count() as u32;
        let col = before.rsplit('\n').next().unwrap_or("").encode_utf16().count() as u32;
        lsp_types::Position { line, character: col }
    };
    let mut items = Vec::new();
    for line in out.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        if v["type"].as_str() != Some("Diagnostic") {
            continue;
        }
        let code = v["code"].as_str().unwrap_or("").to_string();
        if code == "parse_error" {
            continue;
        }
        let span = &v["primary_label"]["span"];
        let at = |l: &str, c: &str, b: &str| match (span[l].as_u64(), span[c].as_u64()) {
            (Some(l), Some(c)) => lsp_types::Position { line: l as u32, character: c as u32 },
            _ => pos_of(span[b].as_u64().unwrap_or(0) as usize),
        };
        let (start, mut end) = (at("start_line", "start_column", "start"), at("end_line", "end_column", "end"));
        if end == start {
            end.character += 1;
        }
        let severity = match v["severity"].as_str() {
            Some("Error") => lsp_types::DiagnosticSeverity::ERROR,
            Some("Warning") => lsp_types::DiagnosticSeverity::WARNING,
            _ => lsp_types::DiagnosticSeverity::INFORMATION,
        };
        let mut message = v["message"].as_str().unwrap_or("").to_string();
        let label = v["primary_label"]["message"].as_str().unwrap_or("");
        if !label.is_empty() {
            message = format!("{message}: {label}");
        }
        for note in v["notes"].as_array().into_iter().flatten().filter_map(|n| n.as_str()) {
            message.push_str(&format!("\n{note}"));
        }
        items.push(lsp_types::Diagnostic {
            range: lsp_types::Range { start, end },
            severity: Some(severity),
            code: (!code.is_empty()).then_some(lsp_types::NumberOrString::String(code)),
            source: Some("selene".into()),
            message,
            ..Default::default()
        });
    }
    items
}

impl Workspace {
    /// The copy of `tool` (selene, stylua) to use, if found yet. The first call looks for one,
    /// downloading it when there is none.
    fn lint_tool(&mut self, tool: &'static str, cx: &mut Context<Self>) -> Option<PathBuf> {
        let have = match tool {
            "selene" => self.lint.selene.clone(),
            _ => self.lint.stylua.clone(),
        };
        if have.is_some() {
            return have;
        }
        if self.lint.installing.contains(&tool) {
            return None;
        }
        self.lint.installing.push(tool);
        let root = self.root.clone();
        let job = cx.background_spawn(async move {
            match crate::tools::find(tool, root.as_deref()) {
                Some(t) => Ok(t.path),
                None => crate::tools::install(tool).map(|t| t.path).map_err(|e| e.to_string()),
            }
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.lint.installing.retain(|t| *t != tool);
                match res {
                    Ok(path) => {
                        this.lint.error = None;
                        match tool {
                            "selene" => this.lint.selene = Some(path),
                            _ => this.lint.stylua = Some(path),
                        }
                        if tool == "selene" {
                            this.lint_all_open(cx);
                        }
                    }
                    Err(e) => this.lint.error = Some(format!("Couldn't get {tool}: {e}")),
                }
                cx.notify();
            });
        })
        .detach();
        None
    }

    /// Lints a tab with Selene shortly after it changes (if Selene is on).
    pub(super) fn schedule_lint(&mut self, ix: usize, delay: Duration, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get(ix) else { return };
        if !self.settings.selene || !d.is_luau() || d.is_page() {
            return;
        }
        let Some(path) = d.path.clone() else { return };
        let id = d.id;
        let text = d.editor.read(cx).value().to_string();
        let Some(selene) = self.lint_tool("selene", cx) else { return };
        let root = self.root.clone().unwrap_or_else(|| path.parent().map(Path::to_path_buf).unwrap_or_default());
        let task = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(delay).await;
            let job = cx.background_spawn(async move {
                let mut args = vec!["--display-style=json2", "--no-summary"];
                let config = (!root.join("selene.toml").exists()).then(default_selene_config).flatten();
                let config = config.map(|c| c.to_string_lossy().to_string());
                if let Some(c) = &config {
                    args.push("--config");
                    args.push(c);
                }
                args.push("-");
                run_with_stdin(&selene, &args, &root, &text).map(|(_, out, _)| parse_selene(&out, &text))
            });
            let Ok(items) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                if items.is_empty() {
                    this.lint.diags.remove(&path);
                } else {
                    this.lint.diags.insert(path.clone(), items);
                }
                if let Some(ix) = this.docs.iter().position(|d| d.id == id) {
                    this.reapply_diagnostics(ix, cx);
                }
                this.lint.tasks.remove(&id);
                cx.notify();
            });
        });
        self.lint.tasks.insert(id, task);
    }

    /// Finds or downloads StyLua ahead of the first save.
    pub(super) fn prefetch_stylua(&mut self, cx: &mut Context<Self>) {
        let _ = self.lint_tool("stylua", cx);
    }

    pub(super) fn lint_all_open(&mut self, cx: &mut Context<Self>) {
        for ix in 0..self.docs.len() {
            self.schedule_lint(ix, Duration::ZERO, cx);
        }
    }

    /// Selene switched off: its warnings go away.
    pub(super) fn clear_lints(&mut self, cx: &mut Context<Self>) {
        let paths: Vec<PathBuf> = self.lint.diags.keys().cloned().collect();
        self.lint.diags.clear();
        self.lint.tasks.clear();
        for p in paths {
            if let Some(ix) = self.docs.iter().position(|d| d.path.as_ref() == Some(&p)) {
                self.reapply_diagnostics(ix, cx);
            }
        }
        cx.notify();
    }

    /// Shows a tab's diagnostics again (luau-lsp's or Umbra's own, plus Selene's).
    pub(super) fn reapply_diagnostics(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get(ix) else { return };
        if d.lsp_attached {
            let items = d.path.as_ref().and_then(|p| self.diags.get(p)).cloned().unwrap_or_default();
            self.apply_diagnostics(ix, items, cx);
        } else {
            self.builtin_diagnostics(ix, cx);
        }
    }

    /// Selene's warnings for a file, to add to the others.
    pub(super) fn lint_diags_for(&self, path: Option<&PathBuf>) -> Vec<lsp_types::Diagnostic> {
        path.and_then(|p| self.lint.diags.get(p)).cloned().unwrap_or_default()
    }

    /// Every problem: luau-lsp's and Selene's, per file.
    pub(super) fn all_problems(&self) -> BTreeMap<PathBuf, Vec<lsp_types::Diagnostic>> {
        let mut all = self.diags.clone();
        for (p, list) in &self.lint.diags {
            all.entry(p.clone()).or_default().extend(list.iter().cloned());
        }
        all
    }

    /// The text StyLua makes of a tab, if StyLua is on (None: off, not ready, or unchanged).
    /// Blocking, but StyLua takes milliseconds.
    pub(super) fn stylua_format(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) -> Option<Option<String>> {
        let d = self.docs.get(ix)?;
        if !self.settings.stylua || !d.is_luau() {
            return None;
        }
        let path = d.path.clone();
        let text = d.editor.read(cx).value().to_string();
        let Some(stylua) = self.lint_tool("stylua", cx) else {
            window.push_notification("Getting StyLua… Formatting works once it's ready.", cx);
            return Some(None);
        };
        let root = self.root.clone().or_else(|| path.as_ref().and_then(|p| p.parent().map(Path::to_path_buf))).unwrap_or_default();
        let mut args: Vec<String> = vec!["--search-parent-directories".into()];
        if let Some(p) = &path {
            args.push("--stdin-filepath".into());
            args.push(p.to_string_lossy().to_string());
        }
        args.push("-".into());
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        match run_with_stdin(&stylua, &args, &root, &text) {
            Ok((true, out, _)) if !out.is_empty() => Some((out != text).then_some(out)),
            Ok((_, _, err)) => {
                let msg = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("StyLua couldn't format this file").trim().to_string();
                window.push_notification(Notification::warning(format!("StyLua: {msg}")), cx);
                Some(None)
            }
            Err(e) => {
                window.push_notification(Notification::error(format!("Couldn't run StyLua: {e}")), cx);
                Some(None)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn selene_output() {
        let text = "local unused = 1\nprint(foo)\n";
        let out = r#"{"type":"Diagnostic","severity":"Warning","code":"unused_variable","message":"unused is assigned a value, but never used","primary_label":{"span":{"start":6,"start_line":0,"start_column":6,"end":12,"end_line":0,"end_column":12},"message":""},"notes":[],"secondary_labels":[]}
{"type":"Diagnostic","severity":"Error","code":"undefined_variable","message":"`foo` is not defined","primary_label":{"span":{"start":23,"end":26},"message":""},"notes":["try defining it first"],"secondary_labels":[]}
{"type":"Diagnostic","severity":"Error","code":"parse_error","message":"bad","primary_label":{"span":{"start":0,"end":1},"message":""},"notes":[],"secondary_labels":[]}
{"type":"Summary","errors":1,"warnings":1,"parse_errors":0}"#;
        let d = parse_selene(out, text);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].range.start, lsp_types::Position { line: 0, character: 6 });
        assert_eq!(d[0].range.end, lsp_types::Position { line: 0, character: 12 });
        assert_eq!(d[0].severity, Some(lsp_types::DiagnosticSeverity::WARNING));
        assert_eq!(d[0].source.as_deref(), Some("selene"));
        // Byte offsets only (older output): line and column worked out from the text.
        assert_eq!(d[1].range.start, lsp_types::Position { line: 1, character: 6 });
        assert!(d[1].message.contains("try defining it first"));
    }
}
