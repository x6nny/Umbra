//! Rojo extras, ported from the Electron app's rojo.js and syncback-backup.js:
//! - Sync back (Studio → files) with `rojo syncback` (Rojo 7.7+): pick the place file, preview
//!   what changes, back up everything it touches (the last 5 backups are kept), undo, and sync
//!   back automatically whenever Studio saves the place while Rojo is serving.
//! - Build to .rbxl or .rbxlx, generate sourcemap.json.
//! - Start Rojo automatically, and run `rbxtsc -w` next to it in roblox-ts projects.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};

use gpui_kit::component::{
    ActiveTheme, Disableable as _, Sizable, WindowExt,
    button::{Button, ButtonVariant, ButtonVariants as _},
    h_flex,
    notification::Notification,
    switch::Switch,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};
use serde::{Deserialize, Serialize};

use super::Workspace;
use crate::{lsp, settings::data_dir, tools};

const KEEP_BACKUPS: usize = 5;

/// Per-project sync back choices (kept in settings, keyed by folder).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SyncbackCfg {
    pub file: Option<PathBuf>,
    pub auto: bool,
    /// The user said yes once; later automatic runs that remove nothing don't ask.
    pub confirmed: bool,
}

#[derive(Clone, Debug)]
pub struct LastSync {
    pub time: SystemTime,
    pub writes: usize,
    pub removes: usize,
    pub backup: Option<String>,
}

#[derive(Default)]
pub struct SyncbackState {
    pub running: bool,
    pub again: Option<bool>,
    pub last: Option<LastSync>,
    pub error: Option<String>,
    /// mtime of the place file the last time we looked.
    pub seen: Option<SystemTime>,
    pub paused_notice: bool,
    pub _watch: Option<Task<()>>,
    /// `rbxtsc -w` running next to `rojo serve`.
    pub rbxtsc: Option<Arc<Mutex<std::process::Child>>>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Preview {
    pub writes: Vec<String>,
    pub removes: Vec<String>,
    pub write_count: usize,
    pub remove_count: usize,
}

fn strip_ansi(s: &str) -> String {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\x1b\[[0-9;]*[A-Za-z]").unwrap());
    RE.replace_all(s, "").to_string()
}

/// Parses `rojo syncback --dry-run --list`.
pub fn parse_syncback(out: &str) -> Preview {
    let out = strip_ansi(out);
    let mut p = Preview::default();
    for l in out.lines() {
        let t = l.trim();
        if let Some(rest) = t.strip_prefix("Writing ") {
            p.writes.push(rest.trim().to_string());
        } else if let Some(rest) = t.strip_prefix("Removing ") {
            p.removes.push(rest.trim().to_string());
        }
    }
    static SUM: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)Would write (\d+) files?/folders? and remove (\d+)").unwrap());
    match SUM.captures(&out) {
        Some(c) => {
            p.write_count = c[1].parse().unwrap_or(0);
            p.remove_count = c[2].parse().unwrap_or(0);
        }
        None => {
            p.write_count = p.writes.len();
            p.remove_count = p.removes.len();
        }
    }
    p
}

/// "7.7.0" or newer.
pub fn can_syncback(version: &str) -> bool {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(\d+)\.(\d+)\.(\d+)").unwrap());
    let Some(c) = RE.captures(version) else { return false };
    let v: Vec<u32> = (1..=3).map(|i| c[i].parse().unwrap_or(0)).collect();
    (v[0], v[1], v[2]) >= (7, 7, 0)
}

fn inside(root: &Path, p: &Path) -> bool {
    p.strip_prefix(root).is_ok_and(|r| !r.as_os_str().is_empty())
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            copy_tree(&e.path(), &to.join(e.file_name()))?;
        }
    } else {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(from, to)?;
    }
    Ok(())
}

fn remove_any(p: &Path) {
    let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
}

fn backups_dir() -> PathBuf {
    data_dir().join("syncback-backups")
}

/// Copies every path syncback will touch into a new backup; returns its id.
pub fn backup(root: &Path, paths: &[String], base: &Path) -> std::io::Result<String> {
    let mut abs: Vec<PathBuf> = paths.iter().map(|p| root.join(p)).filter(|p| inside(root, p)).collect();
    abs.sort();
    abs.dedup();
    // A folder that exists already covers everything under it.
    let mut kept: Vec<PathBuf> = Vec::new();
    for p in abs {
        if kept.iter().any(|k| p.starts_with(k) && k.is_dir()) {
            continue;
        }
        kept.push(p);
    }
    let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut id = format!("{stamp:015}");
    let mut n = 1;
    while base.join(&id).exists() {
        id = format!("{stamp:015}-{n}");
        n += 1;
    }
    let dir = base.join(&id);
    std::fs::create_dir_all(dir.join("files"))?;
    let (mut existed, mut created) = (Vec::new(), Vec::new());
    for p in kept {
        let rel = p.strip_prefix(root).unwrap().to_string_lossy().to_string();
        if p.exists() {
            copy_tree(&p, &dir.join("files").join(&rel))?;
            existed.push(rel);
        } else {
            created.push(rel);
        }
    }
    let manifest = serde_json::json!({ "id": id, "root": root, "existed": existed, "created": created });
    std::fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&manifest)?)?;
    // Keep the newest few.
    let mut ids: Vec<String> = std::fs::read_dir(base)?.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    ids.sort();
    for old in ids.iter().take(ids.len().saturating_sub(KEEP_BACKUPS)) {
        let _ = std::fs::remove_dir_all(base.join(old));
    }
    Ok(id)
}

/// Puts a backup back: removes what syncback created, restores what it changed.
pub fn restore(id: &str, base: &Path) -> Result<(usize, usize), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Bad backup id".into());
    }
    let dir = base.join(id);
    let m: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("manifest.json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let root = PathBuf::from(m["root"].as_str().unwrap_or_default());
    let list = |k: &str| {
        m[k].as_array().cloned().unwrap_or_default().into_iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>()
    };
    let mut created = list("created");
    created.sort_by_key(|s| std::cmp::Reverse(s.len()));
    for rel in &created {
        let p = root.join(rel);
        if inside(&root, &p) {
            remove_any(&p);
        }
    }
    let existed = list("existed");
    for rel in &existed {
        let p = root.join(rel);
        if !inside(&root, &p) {
            continue;
        }
        remove_any(&p);
        copy_tree(&dir.join("files").join(rel), &p).map_err(|e| e.to_string())?;
    }
    Ok((existed.len(), created.len()))
}

fn run_rojo(tool: &Path, root: &Path, args: &[String]) -> Result<String, String> {
    let out = tools::command(tool).args(args).current_dir(root).stdin(std::process::Stdio::null()).output().map_err(|e| e.to_string())?;
    let text = strip_ansi(&format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)));
    if out.status.success() { Ok(text) } else { Err(text.trim().to_string()) }
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

impl Workspace {
    fn sb_key(&self) -> Option<String> {
        self.root.as_ref().map(|r| r.to_string_lossy().to_string())
    }

    pub(super) fn sb_cfg(&self) -> SyncbackCfg {
        self.sb_key().and_then(|k| self.settings.syncback.get(&k).cloned()).unwrap_or_default()
    }

    fn sb_set(&mut self, f: impl FnOnce(&mut SyncbackCfg), cx: &mut Context<Self>) {
        let Some(k) = self.sb_key() else { return };
        f(self.settings.syncback.entry(k).or_default());
        self.settings.save();
        self.watch_place(cx);
        cx.notify();
    }

    pub(super) fn sb_choose_place(&mut self, then_sync: bool, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("Use This Place File".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(p) = paths.into_iter().next() else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                if ext != "rbxl" && ext != "rbxlx" {
                    window.push_notification(Notification::warning("Choose a place file (.rbxl or .rbxlx) saved from Studio."), cx);
                    return;
                }
                this.sb_set(
                    |c| {
                        c.file = Some(p.clone());
                        c.confirmed = false;
                    },
                    cx,
                );
                if then_sync {
                    this.sync_back(false, window, cx);
                }
            });
        })
        .detach();
    }

    pub(super) fn sb_toggle_auto(&mut self, on: bool, cx: &mut Context<Self>) {
        self.sb_set(|c| c.auto = on, cx);
    }

    /// Checks the place file every 2 seconds while automatic sync back is on.
    pub(super) fn watch_place(&mut self, cx: &mut Context<Self>) {
        let cfg = self.sb_cfg();
        let (Some(file), true) = (cfg.file.clone(), cfg.auto) else {
            self.syncback._watch = None;
            return;
        };
        self.syncback.seen = std::fs::metadata(&file).and_then(|m| m.modified()).ok();
        self.syncback._watch = Some(cx.spawn(async move |this, cx| {
            loop {
                smol::Timer::after(Duration::from_secs(2)).await;
                let f = file.clone();
                let m = cx.background_spawn(async move { std::fs::metadata(&f).and_then(|m| m.modified()).ok() }).await;
                let Ok(go) = this.update(cx, |this, _| {
                    let changed = m.is_some() && m != this.syncback.seen;
                    if changed {
                        this.syncback.seen = m;
                    }
                    changed
                }) else {
                    break;
                };
                if go {
                    // Studio writes the file in pieces: let it finish.
                    smol::Timer::after(Duration::from_millis(800)).await;
                    let _ = this.update(cx, |this, cx| this.on_place_saved(cx));
                }
            }
        }));
    }

    fn on_place_saved(&mut self, cx: &mut Context<Self>) {
        let cfg = self.sb_cfg();
        let name = cfg.file.as_deref().map(file_name).unwrap_or_default();
        if self.rojo.serve.is_none() {
            // Without live sync Studio may not have your latest file edits; syncing back would undo them.
            self.rojo_log(format!(
                "[umbra] {name} was saved, but Rojo isn't serving, so it wasn't synced back. Start serving, or use Sync Back Now."
            ));
            if !self.syncback.paused_notice {
                self.syncback.paused_notice = true;
                self.pending_notice =
                    Some(Notification::warning("Studio saved the place, but automatic sync back only runs while Rojo is serving."));
            }
            cx.notify();
            return;
        }
        self.syncback.paused_notice = false;
        self.rojo_log(format!("[umbra] {name} saved in Studio: syncing back…"));
        self.pending_auto_sync = true;
        cx.notify();
    }

    /// Sync Back Now (or an automatic run): preview, confirm, back up, write.
    pub(super) fn sync_back(&mut self, auto: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.syncback.running {
            self.syncback.again = Some(auto);
            return;
        }
        let cfg = self.sb_cfg();
        let Some(file) = cfg.file.clone() else {
            if !auto {
                self.sb_choose_place(true, window, cx);
            }
            return;
        };
        let Some(root) = self.root.clone() else { return };
        let Some(project) = lsp::project_file(&root) else {
            window.push_notification(Notification::error("No *.project.json file in this folder."), cx);
            return;
        };
        let Some(tool) = self.rojo.tool.clone() else {
            window.push_notification(Notification::warning("Install Rojo first (Rojo panel)."), cx);
            return;
        };
        if !can_syncback(&tool.version) {
            window.push_notification(Notification::warning(format!("Sync back needs Rojo 7.7 or newer. You have {}.", tool.version)), cx);
            return;
        }
        self.syncback.running = true;
        self.syncback.error = None;
        self.rojo_log(format!("> rojo syncback {project} --input {} --dry-run --list", file.display()));
        let args: Vec<String> = vec!["syncback".into(), project, "--input".into(), file.to_string_lossy().to_string()];
        let (t2, r2, a2) = (tool.path.clone(), root.clone(), args.clone());
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            let res = cx
                .background_spawn(async move {
                    let mut a = a2.clone();
                    a.extend(["--dry-run".into(), "--list".into()]);
                    run_rojo(&t2, &r2, &a)
                })
                .await;
            let _ = this.update_in(cx, |this, window, cx| match res {
                Err(e) => this.sync_back_failed(e, window, cx),
                Ok(out) => {
                    let p = parse_syncback(&out);
                    if p.write_count == 0 && p.remove_count == 0 {
                        this.sync_back_finished(cx);
                        if !auto {
                            window
                                .push_notification(format!("Nothing to sync back: the project already matches {}.", file_name(&file)), cx);
                        }
                        return;
                    }
                    let must_ask = !auto || !this.sb_cfg().confirmed || p.remove_count > 0;
                    if must_ask {
                        this.confirm_sync_back(p, file.clone(), tool.path.clone(), root.clone(), args.clone(), auto, window, cx);
                    } else {
                        this.run_sync_back(p, tool.path.clone(), root.clone(), args.clone(), auto, window, cx);
                    }
                }
            });
        })
        .detach();
    }

    #[allow(clippy::too_many_arguments)]
    fn confirm_sync_back(
        &mut self,
        p: Preview,
        file: PathBuf,
        tool: PathBuf,
        root: PathBuf,
        args: Vec<String>,
        auto: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let view = cx.entity().downgrade();
        let view2 = view.clone();
        let title = if auto { "Studio saved the place: sync back?" } else { "Sync back from Studio?" };
        let mut msg = format!(
            "Rojo will write what's in {} into this project: {} file{}/folders to write",
            file_name(&file),
            p.write_count,
            if p.write_count == 1 { "" } else { "s" }
        );
        if p.remove_count > 0 {
            msg.push_str(&format!(" and {} to remove (they're not in Studio):", p.remove_count));
        } else {
            msg.push('.');
        }
        let removes: Vec<String> = p.removes.iter().take(12).map(|r| format!("− {r}")).collect();
        let more = p.removes.len().saturating_sub(12);
        let danger = p.remove_count > 0;
        window.open_alert_dialog(cx, move |dialog, _, cx| {
            let (view, view2, p, tool, root, args) = (view.clone(), view2.clone(), p.clone(), tool.clone(), root.clone(), args.clone());
            let muted = gpui_kit::component::ActiveTheme::theme(cx).muted_foreground;
            dialog
                .title(title)
                .child(
                    v_flex()
                        .gap_1()
                        .text_sm()
                        .child(msg.clone())
                        .children(removes.iter().map(|r| div().text_xs().font_family("monospace").child(r.clone())))
                        .when(more > 0, |el| el.child(div().text_xs().text_color(muted).child(format!("…and {more} more"))))
                        .child(
                            div()
                                .pt_1()
                                .text_xs()
                                .text_color(muted)
                                .child("Umbra backs up everything it changes first, so you can undo it from the Rojo panel."),
                        ),
                )
                .confirm()
                .ok_text(if danger { "Sync Back and Remove" } else { "Sync Back" })
                .when(danger, |d| d.ok_variant(ButtonVariant::Danger))
                .on_ok(move |_, window, cx| {
                    let (p, tool, root, args) = (p.clone(), tool.clone(), root.clone(), args.clone());
                    let _ = view.update(cx, |this, cx| {
                        this.sb_set(|c| c.confirmed = true, cx);
                        this.run_sync_back(p, tool, root, args, auto, window, cx);
                    });
                    true
                })
                .on_cancel(move |_, _, cx| {
                    let _ = view2.update(cx, |this, cx| {
                        this.rojo_log("[umbra] sync back cancelled");
                        this.sync_back_finished(cx);
                    });
                    true
                })
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn run_sync_back(
        &mut self,
        p: Preview,
        tool: PathBuf,
        root: PathBuf,
        args: Vec<String>,
        auto: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.rojo_log(format!("> rojo {} --non-interactive", args.join(" ")));
        let base = backups_dir();
        cx.spawn_in(window, async move |this, cx| {
            let paths: Vec<String> = p.writes.iter().chain(&p.removes).cloned().collect();
            let res = cx
                .background_spawn(async move {
                    let id = backup(&root, &paths, &base).map_err(|e| format!("Couldn't back up the project before syncing back: {e}"))?;
                    let mut a = args.clone();
                    a.push("--non-interactive".into());
                    run_rojo(&tool, &root, &a).map(|out| (id, out))
                })
                .await;
            let _ = this.update_in(cx, |this, window, cx| match res {
                Err(e) => this.sync_back_failed(e, window, cx),
                Ok((id, out)) => {
                    this.rojo_log(out);
                    this.syncback.last =
                        Some(LastSync { time: SystemTime::now(), writes: p.write_count, removes: p.remove_count, backup: Some(id) });
                    this.after_files_changed(window, cx);
                    window.push_notification(
                        Notification::success(format!(
                            "Synced back from Studio: {} written{}.",
                            p.write_count,
                            if p.remove_count > 0 { format!(", {} removed", p.remove_count) } else { String::new() }
                        )),
                        cx,
                    );
                    let _ = auto;
                    this.sync_back_finished(cx);
                }
            });
        })
        .detach();
    }

    fn sync_back_failed(&mut self, e: String, window: &mut Window, cx: &mut Context<Self>) {
        self.rojo_log(format!("[umbra] sync back failed: {e}"));
        self.syncback.error = Some(e.lines().last().unwrap_or(&e).to_string());
        window.push_notification(Notification::error(e).title("Sync back failed"), cx);
        self.sync_back_finished(cx);
    }

    fn sync_back_finished(&mut self, cx: &mut Context<Self>) {
        self.syncback.running = false;
        if let Some(auto) = self.syncback.again.take() {
            self.pending_auto_sync = auto;
            if !auto {
                self.pending_manual_sync = true;
            }
        }
        cx.notify();
    }

    /// Reloads the tree, open files and the language server after files changed on disk.
    fn after_files_changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let paths: Vec<PathBuf> = self.docs.iter().filter_map(|d| d.path.clone()).collect();
        self.reload_changed(&paths, window, cx);
        self.refresh_tree(cx);
        self.git_refresh(cx);
    }

    pub(super) fn undo_sync_back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.syncback.last.as_ref().and_then(|l| l.backup.clone()) else { return };
        let view = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let (view, id) = (view.clone(), id.clone());
            dialog
                .title("Undo sync back?")
                .description("Put the project files back the way they were before the last sync back from Studio?")
                .confirm()
                .ok_text("Undo")
                .on_ok(move |_, window, cx| {
                    let id = id.clone();
                    let _ = view.update(cx, |this, cx| match restore(&id, &backups_dir()) {
                        Ok((restored, removed)) => {
                            this.rojo_log(format!("[umbra] undid sync back: restored {restored}, removed {removed}"));
                            this.syncback.last = None;
                            this.after_files_changed(window, cx);
                            window.push_notification("Sync back undone.", cx);
                        }
                        Err(e) => window.push_notification(Notification::error(e).title("Couldn't undo the sync back"), cx),
                    });
                    true
                })
        });
    }

    pub(super) fn rojo_build(&mut self, ext: &str, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(root), Some(tool)) = (self.root.clone(), self.rojo.tool.clone()) else {
            window.push_notification("Rojo isn't available for this folder.", cx);
            return;
        };
        let project = lsp::project_file(&root).unwrap_or_else(|| "default.project.json".into());
        let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "build".into());
        self.settings.rojo_build_format = ext.to_string();
        self.settings.save();
        self.run_task("rojo build", tool.path, vec!["build".into(), project, "-o".into(), format!("{name}.{ext}")], cx);
    }

    pub(super) fn rojo_sourcemap(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(root), Some(tool)) = (self.root.clone(), self.rojo.tool.clone()) else {
            window.push_notification("Rojo isn't available for this folder.", cx);
            return;
        };
        let project = lsp::project_file(&root).unwrap_or_else(|| "default.project.json".into());
        self.run_task("rojo sourcemap", tool.path, vec!["sourcemap".into(), project, "-o".into(), "sourcemap.json".into()], cx);
    }

    /// Starts `npx rbxtsc -w` next to Rojo in roblox-ts projects (when the setting is on).
    pub(super) fn start_rbxtsc(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if !self.settings.rojo_with_rbxtsc || self.syncback.rbxtsc.is_some() || !tools::is_roblox_ts(&root) {
            return;
        }
        self.rojo_log("> npx rbxtsc -w");
        let child = tools::node_tool("npx")
            .args(["rbxtsc", "-w"])
            .current_dir(&root)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        match child {
            Ok(mut child) => {
                for out in [
                    child.stdout.take().map(|o| Box::new(o) as Box<dyn std::io::Read + Send>),
                    child.stderr.take().map(|o| Box::new(o) as Box<dyn std::io::Read + Send>),
                ]
                .into_iter()
                .flatten()
                {
                    let tx = self.events.clone();
                    std::thread::spawn(move || {
                        use std::io::BufRead;
                        for l in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                            let _ = tx.try_send(super::AppEvent::RojoLine(format!("[rbxtsc] {}", strip_ansi(&l))));
                        }
                    });
                }
                self.syncback.rbxtsc = Some(Arc::new(Mutex::new(child)));
            }
            Err(e) => self.rojo_log(format!("[umbra] couldn't start rbxtsc: {e} (is Node.js installed?)")),
        }
        cx.notify();
    }

    pub(super) fn render_sync_card(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let cfg = self.sb_cfg();
        let version = self.rojo.tool.as_ref().map(|t| t.version.clone()).unwrap_or_default();
        let ok = can_syncback(&version);
        let running = self.syncback.running;
        let muted = theme.muted_foreground;
        v_flex()
            .gap_1p5()
            .p_2()
            .rounded(theme.radius)
            .border_1()
            .border_color(theme.border)
            .text_xs()
            .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).child("Two-way sync"))
            .child(div().font_weight(FontWeight::SEMIBOLD).child("Script edits, live"))
            .child(div().text_color(muted).child(
                "In Studio, open the Rojo plugin's settings and turn on Two-Way Sync. Script edits made in Studio are saved to your files and Umbra reloads them.",
            ))
            .child(div().pt_1().font_weight(FontWeight::SEMIBOLD).child("Everything, when you save in Studio"))
            .child(div().text_color(muted).child("Rojo's sync back brings new scripts, parts, models and properties from a place file into this project."))
            .when(!ok, |el| {
                el.child(div().text_color(theme.warning).child(format!(
                    "Sync back needs Rojo 7.7 or newer. You have {version}.{}",
                    if self.rojo.tool.as_ref().is_some_and(|t| t.source == "Umbra") {
                        " Update it with Install Rojo."
                    } else {
                        " Raise the Rojo version where it's installed (rokit.toml / aftman.toml / foreman.toml) and install it again."
                    }
                )))
            })
            .child(
                h_flex()
                    .gap_1()
                    .child(div().text_color(muted).child("Place file"))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .overflow_hidden()
                            .text_ellipsis()
                            .whitespace_nowrap()
                            .font_family(theme.mono_font_family.clone())
                            .child(cfg.file.as_deref().map(file_name).unwrap_or_else(|| "none yet".into())),
                    )
                    .child(
                        Button::new("sb-choose")
                            .ghost()
                            .xsmall()
                            .label(if cfg.file.is_some() { "Change…" } else { "Choose…" })
                            .on_click(cx.listener(|this, _, window, cx| this.sb_choose_place(false, window, cx))),
                    ),
            )
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Switch::new("sb-auto")
                            .small()
                            .checked(cfg.auto)
                            .disabled(cfg.file.is_none() || !ok)
                            .on_click(cx.listener(|this, v: &bool, _, cx| this.sb_toggle_auto(*v, cx))),
                    )
                    .child(div().flex_1().min_w_0().child("Sync back every time Studio saves this file (while Rojo is serving)")),
            )
            .child(
                h_flex()
                    .gap_1()
                    .child(
                        Button::new("sb-now")
                            .outline()
                            .small()
                            .flex_1()
                            .label(if running { "Syncing…" } else { "Sync Back Now" })
                            .loading(running)
                            .disabled(!ok || running)
                            .on_click(cx.listener(|this, _, window, cx| this.sync_back(false, window, cx))),
                    )
                    .when(self.syncback.last.as_ref().is_some_and(|l| l.backup.is_some()), |el| {
                        el.child(
                            Button::new("sb-undo")
                                .outline()
                                .small()
                                .flex_1()
                                .label("Undo")
                                .tooltip("Undo the last sync back")
                                .disabled(running)
                                .on_click(cx.listener(|this, _, window, cx| this.undo_sync_back(window, cx))),
                        )
                    }),
            )
            .when_some(self.syncback.last.clone(), |el, last| {
                let mins = last.time.elapsed().map(|d| d.as_secs() / 60).unwrap_or(0);
                el.child(div().text_color(muted).child(format!(
                    "Last sync back {}: {} written{}.",
                    if mins == 0 { "just now".to_string() } else { format!("{mins} min ago") },
                    last.writes,
                    if last.removes > 0 { format!(", {} removed", last.removes) } else { String::new() }
                )))
            })
            .when_some(self.syncback.error.clone(), |el, e| el.child(div().text_color(theme.danger).child(e)))
            .child(div().text_color(muted).child(
                "In Studio, save the place to this file with File → Save to File. If you opened the place from the file, Ctrl+S saves to it.",
            ))
            .into_any_element()
    }

    pub(super) fn stop_rbxtsc(&mut self) {
        if let Some(c) = self.syncback.rbxtsc.take() {
            tools::kill_tree(&mut c.lock().unwrap());
            self.rojo_log("[umbra] stopped rbxtsc");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn parses_syncback_and_versions() {
        let out = "\x1b[32mWriting\x1b[0m src/server/New.server.luau\nWriting src/shared/Thing\nRemoving src/old.luau\nWould write 2 files/folders and remove 1 file/folder";
        let p = parse_syncback(out);
        assert_eq!(p.writes, ["src/server/New.server.luau", "src/shared/Thing"]);
        assert_eq!(p.removes, ["src/old.luau"]);
        assert_eq!((p.write_count, p.remove_count), (2, 1));
        assert!(can_syncback("Rojo 7.7.0-rc.1"));
        assert!(can_syncback("7.10.2"));
        assert!(!can_syncback("7.4.4"));
    }

    #[::core::prelude::v1::test]
    fn backup_and_restore() {
        let tmp = std::env::temp_dir().join(format!("umbra-sb-{}", std::process::id()));
        let root = tmp.join("proj");
        let base = tmp.join("backups");
        std::fs::create_dir_all(root.join("src/shared")).unwrap();
        std::fs::write(root.join("src/a.luau"), "old a").unwrap();
        std::fs::write(root.join("src/shared/b.luau"), "old b").unwrap();
        let id =
            backup(&root, &["src/a.luau".into(), "src/shared".into(), "src/shared/b.luau".into(), "src/new.luau".into()], &base).unwrap();
        // syncback writes
        std::fs::write(root.join("src/a.luau"), "new a").unwrap();
        std::fs::remove_dir_all(root.join("src/shared")).unwrap();
        std::fs::write(root.join("src/new.luau"), "created").unwrap();
        let (restored, removed) = restore(&id, &base).unwrap();
        assert_eq!((restored, removed), (2, 1));
        assert_eq!(std::fs::read_to_string(root.join("src/a.luau")).unwrap(), "old a");
        assert_eq!(std::fs::read_to_string(root.join("src/shared/b.luau")).unwrap(), "old b");
        assert!(!root.join("src/new.luau").exists());
        for _ in 0..6 {
            backup(&root, &["src/a.luau".into()], &base).unwrap();
        }
        assert_eq!(std::fs::read_dir(&base).unwrap().count(), KEEP_BACKUPS);
        assert!(restore("../x", &base).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
