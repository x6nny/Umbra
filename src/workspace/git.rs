//! Git source control, ported from the Electron app's git.js: changes (staged / unstaged /
//! untracked), stage, unstage, discard, commit, push, pull, sync, fetch, branches, stash,
//! recent commits, and a diff page for any change.

use std::{path::PathBuf, sync::Arc};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Selectable as _, Sizable, WindowExt,
    button::{Button, ButtonVariant, ButtonVariants as _},
    h_flex,
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    notification::Notification,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{AppEvent, Page, Workspace};
use crate::tools;

#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    /// Path relative to the repository root, with forward slashes.
    pub rel: String,
    pub orig: Option<String>,
    /// M modified, A added, D deleted, R renamed, U untracked, ! conflict.
    pub code: char,
}

#[derive(Clone, Debug)]
pub struct Commit {
    pub short: String,
    pub author: String,
    pub time: i64,
    pub subject: String,
    pub refs: String,
}

#[derive(Clone, Debug, Default)]
pub struct Status {
    pub repo_root: Option<PathBuf>,
    pub branch: Option<String>,
    pub detached: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub initial: bool,
    pub staged: Vec<Change>,
    pub changes: Vec<Change>,
    pub conflicts: Vec<Change>,
    pub commits: Vec<Commit>,
    pub branches: Vec<String>,
    pub remotes: Vec<String>,
    pub has_git: bool,
    /// The commit HEAD points at (None before the first commit).
    pub head: Option<String>,
    /// A merge is in progress (MERGE_HEAD exists).
    pub merging: bool,
    /// Ignored paths relative to the repository root (directories end with `/`).
    pub ignored: Vec<String>,
}

pub struct GitState {
    pub status: Status,
    pub checked: bool,
    pub busy: Option<String>,
    pub log: Vec<SharedString>,
    pub message: Entity<TextareaState>,
    pub show_commits: bool,
    /// Explorer path → status letter (M, A, D, R, U, ! conflict); folders get their children's.
    pub marks: std::rc::Rc<std::collections::HashMap<SharedString, char>>,
    /// Absolute ignored paths (directories end with the separator).
    pub ignored: std::rc::Rc<Vec<String>>,
    /// The commit expanded in the Commits list, and its files.
    pub open_commit: Option<String>,
    pub commit_files: Vec<Change>,
    refreshing: bool,
    refresh_again: bool,
}

impl GitState {
    pub fn new(window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let message = cx.new(|cx| TextareaState::new(window, cx).auto_grow(1, 8).placeholder("Message (Ctrl+Enter to commit)"));
        Self {
            status: Status::default(),
            checked: false,
            busy: None,
            log: Vec::new(),
            message,
            show_commits: true,
            marks: Default::default(),
            ignored: Default::default(),
            open_commit: None,
            commit_files: Vec::new(),
            refreshing: false,
            refresh_again: false,
        }
    }
}

fn git_cmd(root: &std::path::Path) -> std::process::Command {
    let mut c = tools::command("git");
    c.current_dir(root).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0").stdin(std::process::Stdio::null());
    c
}

/// Runs git; Ok(stdout) or Err(the useful part of stderr).
pub fn git(root: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let out = git_cmd(root).args(args).output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound { "Git is not installed. Get it from git-scm.com.".to_string() } else { e.to_string() }
    })?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).to_string();
        let msg = err.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("hint:")).collect::<Vec<_>>().join("\n");
        Err(if msg.is_empty() { stdout.trim().to_string() } else { msg })
    }
}

/// Parses `git status --porcelain=v2 --branch -z --untracked-files=all`.
pub fn parse_status(out: &str, st: &mut Status) {
    let mut parts = out.split('\0').peekable();
    while let Some(entry) = parts.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(h) = entry.strip_prefix("# ") {
            let (k, v) = h.split_once(' ').unwrap_or((h, ""));
            match k {
                "branch.oid" => {
                    st.initial = v == "(initial)";
                    st.head = (!st.initial).then(|| v.to_string());
                }
                "branch.head" => {
                    st.detached = v == "(detached)";
                    st.branch = (!st.detached).then(|| v.to_string());
                }
                "branch.upstream" => st.upstream = Some(v.to_string()),
                "branch.ab" => {
                    for p in v.split(' ') {
                        if let Some(n) = p.strip_prefix('+') {
                            st.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = p.strip_prefix('-') {
                            st.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = entry.as_bytes()[0];
        match kind {
            b'1' | b'2' => {
                let fields: Vec<&str> = entry.splitn(if kind == b'1' { 9 } else { 10 }, ' ').collect();
                let xy = fields.get(1).copied().unwrap_or("..");
                let path = fields.last().copied().unwrap_or("").to_string();
                let orig = if kind == b'2' { parts.next().map(str::to_string) } else { None };
                let x = xy.chars().next().unwrap_or('.');
                let y = xy.chars().nth(1).unwrap_or('.');
                let norm = |c: char| match c {
                    'T' => 'M',
                    'C' => 'A',
                    c => c,
                };
                if x != '.' {
                    st.staged.push(Change { rel: path.clone(), orig: orig.clone(), code: norm(x) });
                }
                if y != '.' {
                    st.changes.push(Change { rel: path, orig, code: norm(y) });
                }
            }
            b'u' => {
                let path = entry.splitn(11, ' ').last().unwrap_or("").to_string();
                st.conflicts.push(Change { rel: path, orig: None, code: '!' });
            }
            b'?' => st.changes.push(Change { rel: entry[2..].to_string(), orig: None, code: 'U' }),
            _ => {}
        }
    }
}

/// Reads the whole repository state. Blocking.
pub fn read_status(folder: &std::path::Path) -> Status {
    let mut st = Status::default();
    let Ok(top) = git(folder, &["rev-parse", "--show-toplevel"]) else {
        st.has_git = git(folder, &["--version"]).is_ok();
        return st;
    };
    st.has_git = true;
    let root = PathBuf::from(top.trim());
    if let Ok(out) = git(&root, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]) {
        parse_status(&out, &mut st);
    }
    if !st.initial {
        if let Ok(out) = git(&root, &["log", "-n", "30", "--format=%h%x1f%an%x1f%at%x1f%s%x1f%D%x1e"]) {
            for rec in out.split('\x1e') {
                let f: Vec<&str> = rec.trim_matches('\n').split('\x1f').collect();
                if f.len() >= 5 {
                    st.commits.push(Commit {
                        short: f[0].into(),
                        author: f[1].into(),
                        time: f[2].parse().unwrap_or(0),
                        subject: f[3].into(),
                        refs: f[4].into(),
                    });
                }
            }
        }
    }
    if let Ok(out) = git(&root, &["branch", "--format=%(refname:short)"]) {
        st.branches = out.lines().map(str::to_string).filter(|l| !l.is_empty()).collect();
    }
    st.merging = git(&root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok();
    if let Ok(out) = git(&root, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]) {
        st.ignored = out.split('\0').filter(|l| !l.is_empty()).take(5000).map(str::to_string).collect();
    }
    if let Ok(out) = git(&root, &["remote"]) {
        st.remotes = out.lines().map(str::to_string).filter(|l| !l.is_empty()).collect();
    }
    st.repo_root = Some(root);
    st
}

/// `root` + a repository-relative path, spelled like the Explorer's ids.
pub fn abs_key(root: &std::path::Path, rel: &str) -> String {
    let mut s = root.to_string_lossy().to_string();
    if !s.ends_with('/') && !s.ends_with('\\') {
        s.push('/');
    }
    s.push_str(rel);
    if cfg!(windows) { s.replace('/', "\\") } else { s }
}

/// The Explorer's status letters and ignored paths for a status.
pub fn explorer_marks(st: &Status) -> (std::collections::HashMap<SharedString, char>, Vec<String>) {
    let mut marks = std::collections::HashMap::new();
    let Some(root) = &st.repo_root else { return (marks, Vec::new()) };
    let rank = |c: char| match c {
        '!' => 4,
        'D' => 3,
        'M' | 'R' => 2,
        _ => 1,
    };
    let root_key = abs_key(root, "");
    let root_key = root_key.trim_end_matches(['/', '\\']).to_string();
    for c in st.conflicts.iter().chain(&st.changes).chain(&st.staged) {
        let key = abs_key(root, &c.rel);
        let mut cur = std::path::PathBuf::from(&key);
        let mut first = true;
        loop {
            let k: SharedString = cur.to_string_lossy().to_string().into();
            let code = if first {
                c.code
            } else if c.code == 'U' || c.code == 'A' {
                'U'
            } else {
                c.code
            };
            let e = marks.entry(k).or_insert(code);
            if rank(code) > rank(*e) {
                *e = code;
            }
            first = false;
            if !cur.pop() || cur.to_string_lossy().len() <= root_key.len() {
                break;
            }
        }
    }
    let ignored = st.ignored.iter().map(|r| abs_key(root, r)).collect();
    (marks, ignored)
}

pub fn is_ignored(ignored: &[String], id: &str) -> bool {
    ignored.iter().any(|p| {
        let dir = p.trim_end_matches(['/', '\\']);
        if dir.len() != p.len() { id == dir || id.starts_with(p.as_str()) } else { id == p }
    })
}

pub fn mark_color(m: char, theme: &gpui_kit::component::Theme) -> Hsla {
    match m {
        'U' | 'A' => theme.green,
        'D' | '!' => theme.red,
        _ => theme.yellow.blend(theme.sidebar_foreground.opacity(0.35)),
    }
}

fn ago(ts: i64) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let s = (now - ts).max(0);
    match s {
        0..60 => "now".into(),
        60..3600 => format!("{}m", s / 60),
        3600..86400 => format!("{}h", s / 3600),
        86400..2_592_000 => format!("{}d", s / 86400),
        2_592_000..31_536_000 => format!("{}mo", s / 2_592_000),
        _ => format!("{}y", s / 31_536_000),
    }
}

// ---------------------------------------------------------------------------------------------
// Diffs

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineKind {
    Same,
    Added,
    Removed,
    Gap,
}

#[derive(Clone)]
pub struct DiffLine {
    pub kind: LineKind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: SharedString,
}

pub struct DiffPage {
    pub title: String,
    pub path: Option<PathBuf>,
    pub lines: Arc<Vec<DiffLine>>,
    /// Rows of the side-by-side view: indexes into `lines` for the left and right column.
    pub pairs: Arc<Vec<(Option<u32>, Option<u32>)>>,
    pub added: usize,
    pub removed: usize,
}

impl DiffPage {
    pub fn new(title: String, path: Option<PathBuf>, old: &str, new: &str) -> Self {
        let (lines, added, removed) = diff_lines(old, new);
        let pairs = pair_lines(&lines);
        Self { title, path, lines: Arc::new(lines), pairs: Arc::new(pairs), added, removed }
    }
}

/// Lines up a unified diff in two columns: removed lines on the left next to the lines
/// that replaced them on the right.
pub fn pair_lines(lines: &[DiffLine]) -> Vec<(Option<u32>, Option<u32>)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        match lines[i].kind {
            LineKind::Same | LineKind::Gap => {
                out.push((Some(i as u32), Some(i as u32)));
                i += 1;
            }
            _ => {
                let mut rem = Vec::new();
                let mut add = Vec::new();
                while i < lines.len() && matches!(lines[i].kind, LineKind::Removed | LineKind::Added) {
                    if lines[i].kind == LineKind::Removed {
                        rem.push(i as u32)
                    } else {
                        add.push(i as u32)
                    }
                    i += 1;
                }
                for k in 0..rem.len().max(add.len()) {
                    out.push((rem.get(k).copied(), add.get(k).copied()));
                }
            }
        }
    }
    out
}

/// What `git init` puts in a new repository's .gitignore.
pub const ROBLOX_GITIGNORE: &str = "# Wally / pesde packages
Packages/
ServerPackages/
DevPackages/
roblox_packages/
roblox_server_packages/
lune_packages/
luau_packages/

# roblox-ts
node_modules/
out/
include/

# Rojo / Studio
sourcemap.json
*.rbxl.lock
*.rbxlx.lock

# OS
.DS_Store
Thumbs.db
";

/// `git show --name-status -z` output → changes.
pub fn parse_name_status(out: &str) -> Vec<Change> {
    let mut list = Vec::new();
    let mut parts = out.split('\0').filter(|p| !p.is_empty());
    while let Some(code) = parts.next() {
        let c = code.chars().next().unwrap_or('M');
        if c == 'R' || c == 'C' {
            let (Some(from), Some(to)) = (parts.next(), parts.next()) else { break };
            list.push(Change { rel: to.to_string(), orig: Some(from.to_string()), code: if c == 'C' { 'A' } else { 'R' } });
        } else if let Some(path) = parts.next() {
            list.push(Change { rel: path.to_string(), orig: None, code: if c == 'T' { 'M' } else { c } });
        }
    }
    list
}

/// A unified diff with 3 lines of context around each change.
pub fn diff_lines(old: &str, new: &str) -> (Vec<DiffLine>, usize, usize) {
    let diff = similar::TextDiff::from_lines(old, new);
    let mut out = Vec::new();
    let (mut added, mut removed) = (0, 0);
    for (gi, group) in diff.grouped_ops(3).iter().enumerate() {
        if gi > 0 {
            out.push(DiffLine { kind: LineKind::Gap, old: None, new: None, text: "⋯".into() });
        }
        for op in group {
            for change in diff.iter_changes(op) {
                let kind = match change.tag() {
                    similar::ChangeTag::Equal => LineKind::Same,
                    similar::ChangeTag::Insert => {
                        added += 1;
                        LineKind::Added
                    }
                    similar::ChangeTag::Delete => {
                        removed += 1;
                        LineKind::Removed
                    }
                };
                let text = change.value().trim_end_matches(['\n', '\r']).replace('\t', "    ");
                out.push(DiffLine {
                    kind,
                    old: change.old_index().map(|i| i as u32 + 1),
                    new: change.new_index().map(|i| i as u32 + 1),
                    text: text.into(),
                });
            }
        }
    }
    (out, added, removed)
}

impl Workspace {
    pub(super) fn git_subscriptions(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<Subscription> {
        let msg = self.git.message.clone();
        vec![cx.subscribe_in(&msg, window, |_this: &mut Self, _, _ev: &InputEvent, _window, _cx| {})]
    }

    pub(super) fn git_log(&mut self, line: impl Into<String>) {
        for l in line.into().lines() {
            if !l.trim().is_empty() {
                self.git.log.push(l.to_string().into());
            }
        }
        let n = self.git.log.len();
        if n > 1000 {
            self.git.log.drain(..n - 1000);
        }
    }

    /// Re-reads the repository state in the background.
    pub(super) fn git_refresh(&mut self, _cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if self.git.refreshing {
            self.git.refresh_again = true;
            return;
        }
        self.git.refreshing = true;
        let tx = self.events.clone();
        std::thread::spawn(move || {
            let st = read_status(&root);
            let _ = tx.try_send(AppEvent::GitStatus(Box::new(st)));
        });
    }

    pub(super) fn on_git_status(&mut self, st: Status, cx: &mut Context<Self>) {
        let head_moved = !self.git.checked || st.head != self.git.status.head || st.repo_root != self.git.status.repo_root;
        let (marks, ignored) = explorer_marks(&st);
        self.git.marks = std::rc::Rc::new(marks);
        self.git.ignored = std::rc::Rc::new(ignored);
        self.git.status = st;
        if head_moved {
            self.reload_git_bases(cx);
        }
        self.git.checked = true;
        self.git.refreshing = false;
        if std::mem::take(&mut self.git.refresh_again) {
            self.git_refresh(cx);
        }
        cx.notify();
    }

    /// Runs a git command in the background, logs it, then refreshes.
    pub(super) fn git_run(&mut self, label: &str, args: Vec<String>, reload: bool, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone().or_else(|| self.root.clone()) else { return };
        if self.git.busy.is_some() {
            return;
        }
        self.git.busy = Some(label.to_string());
        self.git_log(format!("> git {}", args.join(" ")));
        let tx = self.events.clone();
        let label = label.to_string();
        std::thread::spawn(move || {
            let a: Vec<&str> = args.iter().map(String::as_str).collect();
            let out = git_cmd(&root).args(&a).output();
            let (ok, text) = match out {
                Ok(o) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
                Err(e) => (false, e.to_string()),
            };
            let _ = tx.try_send(AppEvent::GitDone { label, ok, output: text, reload });
        });
        cx.notify();
    }

    pub(super) fn on_git_done(&mut self, label: String, ok: bool, output: String, window: &mut Window, cx: &mut Context<Self>) {
        self.git.busy = None;
        self.git_log(output.clone());
        let identity =
            output.contains("Please tell me who you are") || output.contains("empty ident") || output.contains("Author identity unknown");
        if !ok && label == "Commit" && identity {
            self.git_ask_identity(window, cx);
        } else if !ok && label == "Merge" && output.contains("CONFLICT") {
            window.push_notification(
                Notification::warning("Fix the conflicts in the files under Merge Changes, stage them, then commit. Or abort the merge.")
                    .title("Merge conflicts"),
                cx,
            );
        } else if !ok {
            let msg = output
                .lines()
                .filter(|l| !l.trim().is_empty() && !l.starts_with("hint:") && !l.starts_with('>'))
                .take(4)
                .collect::<Vec<_>>()
                .join("\n");
            window.push_notification(Notification::error(msg).title(format!("{label} failed")), cx);
        } else if label == "Commit" {
            self.git.message.update(cx, |m, cx| m.set_value("", window, cx));
        }
        self.git_refresh(cx);
        cx.notify();
    }

    fn git_paths(list: &[Change]) -> Vec<String> {
        list.iter().map(|c| c.rel.clone()).collect()
    }

    pub(super) fn git_stage(&mut self, list: Vec<Change>, cx: &mut Context<Self>) {
        let mut args = vec!["add".to_string(), "-A".into(), "--".into()];
        args.extend(Self::git_paths(&list));
        self.git_run("Stage", args, false, cx);
    }

    pub(super) fn git_unstage(&mut self, list: Vec<Change>, cx: &mut Context<Self>) {
        if self.git.status.initial {
            let mut args = vec!["rm".to_string(), "--cached".into(), "-r".into(), "-q".into(), "--".into()];
            args.extend(Self::git_paths(&list));
            self.git_run("Unstage", args, false, cx);
        } else {
            let mut args = vec!["restore".to_string(), "--staged".into(), "--".into()];
            args.extend(Self::git_paths(&list));
            self.git_run("Unstage", args, false, cx);
        }
    }

    pub(super) fn git_discard(&mut self, list: Vec<Change>, window: &mut Window, cx: &mut Context<Self>) {
        if list.is_empty() {
            return;
        }
        let what = if list.len() == 1 { list[0].rel.clone() } else { format!("{} files", list.len()) };
        let untracked = list.iter().any(|c| c.code == 'U');
        let this = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let (this, list) = (this.clone(), list.clone());
            dialog
                .title(format!("Discard changes to {what}?"))
                .description(if untracked {
                    "New files are deleted. This can't be undone."
                } else {
                    "Your changes are lost. This can't be undone."
                })
                .confirm()
                .ok_text("Discard")
                .ok_variant(ButtonVariant::Danger)
                .on_ok(move |_, _, cx| {
                    let list = list.clone();
                    let _ = this.update(cx, |this, cx| {
                        let Some(root) = this.git.status.repo_root.clone() else { return };
                        for c in list.iter().filter(|c| c.code == 'U') {
                            let p = root.join(&c.rel);
                            let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                        }
                        let tracked: Vec<String> = list.iter().filter(|c| c.code != 'U').map(|c| c.rel.clone()).collect();
                        if tracked.is_empty() {
                            this.git_refresh(cx);
                        } else {
                            let mut args = vec!["restore".to_string(), "--worktree".into(), "--".into()];
                            args.extend(tracked);
                            this.git_run("Discard", args, true, cx);
                        }
                    });
                    true
                })
        });
    }

    pub(super) fn git_commit(&mut self, amend: bool, window: &mut Window, cx: &mut Context<Self>) {
        let msg = self.git.message.read(cx).value().trim().to_string();
        let st = &self.git.status;
        if msg.is_empty() && !amend {
            window.push_notification(Notification::warning("Write a commit message first."), cx);
            return;
        }
        if st.staged.is_empty() && st.changes.is_empty() && !amend {
            window.push_notification("There's nothing to commit.", cx);
            return;
        }
        // Like VS Code's smart commit: nothing staged → commit everything.
        let all = st.staged.is_empty();
        let Some(root) = st.repo_root.clone() else { return };
        if self.git.busy.is_some() {
            return;
        }
        self.git.busy = Some("Committing".into());
        let tx = self.events.clone();
        std::thread::spawn(move || {
            let mut log = String::new();
            if all {
                if let Err(e) = git(&root, &["add", "-A"]) {
                    let _ = tx.try_send(AppEvent::GitDone { label: "Commit".into(), ok: false, output: e, reload: false });
                    return;
                }
                log.push_str("> git add -A\n");
            }
            let mut args = vec!["commit"];
            if amend {
                args.push("--amend");
                if msg.is_empty() {
                    args.push("--no-edit");
                }
            }
            if !msg.is_empty() {
                args.push("-m");
                args.push(&msg);
            }
            log.push_str(&format!("> git {}\n", args.join(" ")));
            let out = git_cmd(&root).args(&args).output();
            let (ok, text) = match out {
                Ok(o) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
                Err(e) => (false, e.to_string()),
            };
            let _ = tx.try_send(AppEvent::GitDone { label: "Commit".into(), ok, output: format!("{log}{text}"), reload: false });
        });
        cx.notify();
    }

    fn git_push(&mut self, cx: &mut Context<Self>) {
        let st = &self.git.status;
        match (&st.upstream, &st.branch) {
            (Some(_), _) => self.git_run("Push", vec!["push".into()], false, cx),
            (None, Some(b)) => {
                let remote = st.remotes.iter().find(|r| *r == "origin").or(st.remotes.first()).cloned();
                match remote {
                    Some(r) => {
                        let b = b.clone();
                        self.git_run("Publish", vec!["push".into(), "-u".into(), r, b], false, cx)
                    }
                    None => self.git_log("[umbra] this repository has no remote to push to. Add one with: git remote add origin <url>"),
                }
            }
            _ => {}
        }
    }

    fn git_sync(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone() else { return };
        if self.git.busy.is_some() {
            return;
        }
        self.git.busy = Some("Syncing".into());
        let tx = self.events.clone();
        std::thread::spawn(move || {
            let mut text = String::from("> git pull --no-rebase\n");
            let mut ok = true;
            match git(&root, &["pull", "--no-rebase"]) {
                Ok(o) => text.push_str(&o),
                Err(e) => {
                    ok = false;
                    text.push_str(&e);
                }
            }
            if ok {
                text.push_str("> git push\n");
                match git(&root, &["push"]) {
                    Ok(o) => text.push_str(&o),
                    Err(e) => {
                        ok = false;
                        text.push_str(&e);
                    }
                }
            }
            let _ = tx.try_send(AppEvent::GitDone { label: "Sync".into(), ok, output: text, reload: true });
        });
        cx.notify();
    }

    fn git_new_branch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.prompt_name("New branch name", "", window, cx, |this, name, _, cx| {
            let name = name.replace(' ', "-");
            this.git_run("Create branch", vec!["checkout".into(), "-b".into(), name], true, cx);
        });
    }

    /// Opens a diff page for a change.
    pub(super) fn git_open_diff(&mut self, c: Change, staged: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone() else { return };
        let abs = root.join(&c.rel);
        let orig = c.orig.clone().unwrap_or_else(|| c.rel.clone());
        // Staged: HEAD → index. Unstaged: index → working tree.
        let old = match (staged, c.code) {
            (_, 'U') | (true, 'A') => String::new(),
            (true, _) => git(&root, &["show", &format!("HEAD:{orig}")]).unwrap_or_default(),
            (false, _) => {
                git(&root, &["show", &format!(":{orig}")]).or_else(|_| git(&root, &["show", &format!("HEAD:{orig}")])).unwrap_or_default()
            }
        };
        let new = match (staged, c.code) {
            (_, 'D') => String::new(),
            (true, _) => git(&root, &["show", &format!(":{}", c.rel)]).unwrap_or_default(),
            (false, _) => self
                .docs
                .iter()
                .find(|d| d.path.as_ref() == Some(&abs))
                .map(|d| d.editor.read(cx).value().to_string())
                .or_else(|| std::fs::read_to_string(&abs).ok())
                .unwrap_or_default(),
        };
        let name = c.rel.rsplit('/').next().unwrap_or(&c.rel).to_string();
        let title = format!(
            "{name} ({})",
            if staged {
                "Staged"
            } else if c.code == 'U' {
                "Untracked"
            } else {
                "Working Tree"
            }
        );
        let page = Page::Diff(DiffPage::new(title.clone(), (c.code != 'D').then_some(abs), &old, &new));
        self.open_page(title, page, window, cx);
    }

    /// Opens a diff page for one file of a commit (its first parent → the commit).
    fn git_open_commit_diff(&mut self, commit: String, c: Change, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone() else { return };
        let orig = c.orig.clone().unwrap_or_else(|| c.rel.clone());
        let old = if c.code == 'A' { String::new() } else { git(&root, &["show", &format!("{commit}^:{orig}")]).unwrap_or_default() };
        let new = if c.code == 'D' { String::new() } else { git(&root, &["show", &format!("{commit}:{}", c.rel)]).unwrap_or_default() };
        let name = c.rel.rsplit('/').next().unwrap_or(&c.rel).to_string();
        let title = format!("{name} ({commit})");
        let abs = root.join(&c.rel);
        let page = Page::Diff(DiffPage::new(title.clone(), abs.exists().then_some(abs), &old, &new));
        self.open_page(title, page, window, cx);
    }

    fn git_toggle_commit(&mut self, short: String, cx: &mut Context<Self>) {
        if self.git.open_commit.as_deref() == Some(short.as_str()) {
            self.git.open_commit = None;
            self.git.commit_files.clear();
        } else if let Some(root) = self.git.status.repo_root.clone() {
            let out = git(&root, &["show", "--name-status", "--format=", "-z", "-m", "--first-parent", &short]).unwrap_or_default();
            self.git.commit_files = parse_name_status(&out);
            self.git.open_commit = Some(short);
        }
        cx.notify();
    }

    /// `git init`, plus a .gitignore for Roblox projects if there isn't one.
    pub(super) fn git_init(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let ignore = root.join(".gitignore");
        if !ignore.exists() {
            let _ = std::fs::write(&ignore, ROBLOX_GITIGNORE);
            self.refresh_tree(cx);
        }
        self.git_run("Initialize", vec!["init".into()], false, cx);
    }

    /// Asks for a URL and a parent folder, clones into it, then offers to open it.
    pub(super) fn git_clone(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.prompt_name("Repository URL (https://github.com/owner/repo.git)", "", window, cx, |_this, url, window, cx| {
            let rx = cx.prompt_for_paths(PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some("Clone Here".into()),
            });
            cx.spawn_in(window, async move |this, cx| {
                let Ok(Ok(Some(paths))) = rx.await else { return };
                let Some(parent) = paths.into_iter().next() else { return };
                let name = url
                    .trim_end_matches(['/', '\\'])
                    .rsplit(['/', '\\', ':'])
                    .next()
                    .unwrap_or("repo")
                    .trim_end_matches(".git")
                    .to_string();
                let name = if name.is_empty() { "repo".to_string() } else { name };
                let dest = parent.join(&name);
                let _ = this.update(cx, |this, cx| {
                    this.git.busy = Some("Cloning".into());
                    this.git_log(format!("> git clone {url} {}", dest.display()));
                    cx.notify();
                });
                let (url2, dest2) = (url.clone(), dest.clone());
                let res = cx.background_spawn(async move { git(&parent, &["clone", &url2, &dest2.to_string_lossy()]) }).await;
                let _ = this.update_in(cx, |this, window, cx| {
                    this.git.busy = None;
                    match res {
                        Ok(out) => {
                            this.git_log(out);
                            let dest = dest.clone();
                            let view = cx.entity().downgrade();
                            window.open_alert_dialog(cx, move |dialog, _, _| {
                                let (view, dest) = (view.clone(), dest.clone());
                                dialog
                                    .title("Repository cloned")
                                    .description(format!("Cloned into {}. Open it now?", dest.display()))
                                    .confirm()
                                    .ok_text("Open")
                                    .cancel_text("Not Now")
                                    .on_ok(move |_, window, cx| {
                                        let d = dest.clone();
                                        let _ = view.update(cx, |this, cx| this.open_folder(d, window, cx));
                                        true
                                    })
                            });
                        }
                        Err(e) => {
                            this.git_log(e.clone());
                            window.push_notification(Notification::error(e).title("Clone failed"), cx);
                        }
                    }
                    cx.notify();
                });
            })
            .detach();
        });
    }

    fn git_merge(&mut self, branch: String, cx: &mut Context<Self>) {
        self.git_run("Merge", vec!["merge".into(), "--no-edit".into(), branch], true, cx);
    }

    pub(super) fn git_merge_abort(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.git.status.merging {
            window.push_notification("There's no merge in progress.", cx);
            return;
        }
        let view = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let view = view.clone();
            dialog
                .title("Abort the merge?")
                .description("Stop the merge and go back to how things were before it.")
                .confirm()
                .ok_text("Abort Merge")
                .ok_variant(ButtonVariant::Danger)
                .on_ok(move |_, _, cx| {
                    let _ = view.update(cx, |this, cx| this.git_run("Abort merge", vec!["merge".into(), "--abort".into()], true, cx));
                    true
                })
        });
    }

    fn git_delete_branch(&mut self, branch: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone() else { return };
        self.git_log(format!("> git branch -d {branch}"));
        match git(&root, &["branch", "-d", &branch]) {
            Ok(out) => {
                self.git_log(out);
                window.push_notification(format!("Deleted branch {branch}."), cx);
                self.git_refresh(cx);
            }
            Err(e) if e.contains("not fully merged") => {
                let view = cx.entity().downgrade();
                window.open_alert_dialog(cx, move |dialog, _, _| {
                    let (view, b) = (view.clone(), branch.clone());
                    dialog
                        .title(format!("Delete {branch}?"))
                        .description("This branch has commits that aren't merged anywhere. They are lost if you delete it.")
                        .confirm()
                        .ok_text("Delete")
                        .ok_variant(ButtonVariant::Danger)
                        .on_ok(move |_, _, cx| {
                            let b = b.clone();
                            let _ =
                                view.update(cx, |this, cx| this.git_run("Delete branch", vec!["branch".into(), "-D".into(), b], false, cx));
                            true
                        })
                });
            }
            Err(e) => {
                self.git_log(e.clone());
                window.push_notification(Notification::error(e).title("Delete branch failed"), cx);
            }
        }
    }

    /// Adds an untracked path to the root .gitignore.
    fn git_ignore(&mut self, c: Change, cx: &mut Context<Self>) {
        let Some(root) = self.git.status.repo_root.clone() else { return };
        let p = root.join(".gitignore");
        let mut text = std::fs::read_to_string(&p).unwrap_or_default();
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push('/');
        text.push_str(&c.rel);
        text.push('\n');
        let _ = std::fs::write(&p, text);
        self.git_refresh(cx);
    }

    /// Asks for the name and email Git needs for commits, saves them globally, then commits.
    fn git_ask_identity(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let name = cx.new(|cx| InputState::new(window, cx).placeholder("Your Name"));
        let email = cx.new(|cx| InputState::new(window, cx).placeholder("you@example.com"));
        name.update(cx, |i, cx| i.focus(window, cx));
        let view = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, cx| {
            let (name, email, view) = (name.clone(), email.clone(), view.clone());
            dialog
                .title("Who are you?")
                .child(
                    v_flex()
                        .gap_2()
                        .text_sm()
                        .child(div().text_color(cx.theme().muted_foreground).child(
                            "Git needs a name and email for your commits (saved in your global Git config). Use your GitHub email to link commits to your account.",
                        ))
                        .child(Input::new(&name))
                        .child(Input::new(&email)),
                )
                .confirm()
                .ok_text("Save and Commit")
                .on_ok(move |_, window, cx| {
                    let n = name.read(cx).value().trim().to_string();
                    let e = email.read(cx).value().trim().to_string();
                    if n.is_empty() || e.is_empty() {
                        return false;
                    }
                    let _ = view.update(cx, |this, cx| {
                        let root = this.git.status.repo_root.clone().or_else(|| this.root.clone()).unwrap_or_default();
                        let r = git(&root, &["config", "--global", "user.name", &n]).and_then(|_| git(&root, &["config", "--global", "user.email", &e]));
                        match r {
                            Ok(_) => this.git_commit(false, window, cx),
                            Err(err) => window.push_notification(Notification::error(err), cx),
                        }
                    });
                    true
                })
        });
    }

    fn change_row(&self, ix: usize, c: &Change, staged: bool, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let (name, dir) = match c.rel.rsplit_once('/') {
            Some((d, n)) => (n.to_string(), d.to_string()),
            None => (c.rel.clone(), String::new()),
        };
        let color = match c.code {
            'A' | 'U' => theme.green,
            'D' => theme.red,
            '!' => theme.magenta,
            'R' => theme.cyan,
            _ => theme.yellow,
        };
        let (c1, c2, c3, c4, c5) = (c.clone(), c.clone(), c.clone(), c.clone(), c.clone());
        let group: SharedString = format!("git-row-{}-{ix}", if staged { "s" } else { "c" }).into();
        h_flex()
            .id((if staged { "g-staged" } else { "g-change" }, ix))
            .group(group.clone())
            .h(px(22.))
            .pl_5()
            .pr_2()
            .gap_1p5()
            .text_sm()
            .cursor_pointer()
            .hover(|s| s.bg(theme.list_hover))
            .child(Icon::new(super::file_icon(&name)).xsmall().text_color(theme.muted_foreground))
            .child(div().when(c.code == 'D', |d| d.line_through()).child(name))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .overflow_hidden()
                    .text_ellipsis()
                    .whitespace_nowrap()
                    .text_xs()
                    .text_color(theme.muted_foreground)
                    .child(dir),
            )
            .child(
                h_flex()
                    .gap_0p5()
                    .invisible()
                    .group_hover(group, |s| s.visible())
                    .when(!staged && c.code == 'U', |el| {
                        el.child(Button::new(("g-ignore", ix)).ghost().xsmall().icon(Lucide::EyeOff).tooltip("Add to .gitignore").on_click(
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.git_ignore(c5.clone(), cx)
                            }),
                        ))
                    })
                    .when(!staged, |el| {
                        el.child(Button::new(("g-discard", ix)).ghost().xsmall().icon(Lucide::Undo2).tooltip("Discard Changes").on_click(
                            cx.listener(move |this, _, window, cx| {
                                cx.stop_propagation();
                                this.git_discard(vec![c1.clone()], window, cx)
                            }),
                        ))
                        .child(
                            Button::new(("g-stage", ix)).ghost().xsmall().icon(Lucide::Plus).tooltip("Stage Changes").on_click(
                                cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.git_stage(vec![c2.clone()], cx)
                                }),
                            ),
                        )
                    })
                    .when(staged, |el| {
                        el.child(Button::new(("g-unstage", ix)).ghost().xsmall().icon(Lucide::Minus).tooltip("Unstage Changes").on_click(
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.git_unstage(vec![c4.clone()], cx)
                            }),
                        ))
                    }),
            )
            .child(div().w(px(12.)).text_xs().font_weight(FontWeight::BOLD).text_color(color).child(c.code.to_string()))
            .on_click(cx.listener(move |this, _, window, cx| this.git_open_diff(c3.clone(), staged, window, cx)))
    }

    fn section_header(&self, title: &str, count: usize, cx: &mut Context<Self>) -> Div {
        let theme = cx.theme();
        h_flex()
            .h(px(24.))
            .mt_1()
            .px_2()
            .gap_1()
            .text_xs()
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(theme.muted_foreground)
            .child(div().flex_1().child(title.to_uppercase()))
            .child(div().px_1p5().rounded_full().bg(theme.secondary).child(format!("{count}")))
    }

    pub(super) fn render_git(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let st = &self.git.status;
        let header = Self::panel_header("Source Control", cx);
        if self.root.is_none() {
            return v_flex()
                .size_full()
                .child(header)
                .child(div().px_3().text_sm().text_color(theme.muted_foreground).child("Open a folder to use source control."))
                .into_any_element();
        }
        if !self.git.checked {
            return v_flex()
                .size_full()
                .child(header)
                .child(div().px_3().text_sm().text_color(theme.muted_foreground).child("Reading the repository…"))
                .into_any_element();
        }
        if !st.has_git {
            return v_flex()
                .size_full()
                .child(header)
                .child(
                    v_flex()
                        .px_3()
                        .gap_2()
                        .text_sm()
                        .text_color(theme.muted_foreground)
                        .child("Git isn't installed, or Umbra can't find it.")
                        .child(
                            Button::new("git-download")
                                .outline()
                                .small()
                                .label("Download Git")
                                .on_click(|_, _, cx| cx.open_url("https://git-scm.com/downloads")),
                        ),
                )
                .into_any_element();
        }
        if st.repo_root.is_none() {
            return v_flex()
                .size_full()
                .child(header)
                .child(
                    v_flex()
                        .px_3()
                        .gap_2()
                        .text_sm()
                        .text_color(theme.muted_foreground)
                        .child("This folder isn't a Git repository yet.")
                        .child(
                            Button::new("git-init")
                                .primary()
                                .small()
                                .w_full()
                                .label("Initialize Repository")
                                .on_click(cx.listener(|this, _, _, cx| this.git_init(cx))),
                        )
                        .child(
                            Button::new("git-clone")
                                .outline()
                                .small()
                                .w_full()
                                .label("Clone Repository…")
                                .on_click(cx.listener(|this, _, window, cx| this.git_clone(window, cx))),
                        )
                        .child(div().text_xs().child(
                            "Initializing also adds a .gitignore for Roblox projects (packages, sourcemap.json, roblox-ts output).",
                        )),
                )
                .into_any_element();
        }
        let busy = self.git.busy.clone();
        let branch = st.branch.clone().unwrap_or_else(|| "detached".into());
        let branches = st.branches.clone();
        let current = st.branch.clone();
        let merging = st.merging;
        let view = cx.entity().downgrade();
        let sync_label = match (st.upstream.is_some(), st.ahead, st.behind) {
            (false, _, _) if !st.remotes.is_empty() => "Publish Branch".to_string(),
            (true, 0, 0) => "Sync".to_string(),
            (true, a, b) => format!(
                "Sync {}{}",
                if b > 0 { format!("↓{b} ") } else { String::new() },
                if a > 0 { format!("↑{a}") } else { String::new() }
            ),
            _ => String::new(),
        };
        let staged = st.staged.clone();
        let changes = st.changes.clone();
        let conflicts = st.conflicts.clone();
        let staged_all = staged.clone();
        let changes_all = changes.clone();
        let changes_discard = changes.clone();
        let total = staged.len() + changes.len() + conflicts.len();

        let mut body = v_flex().gap_1().pb_4();
        body = body.child(
            v_flex()
                .px_2()
                .gap_1p5()
                .child(
                    div()
                        .key_context("CommitMessage")
                        .on_action(cx.listener(|this, _: &crate::actions::GitCommit, window, cx| this.git_commit(false, window, cx)))
                        .child(Textarea::new(&self.git.message).small()),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .child(
                            Button::new("git-commit")
                                .primary()
                                .small()
                                .flex_1()
                                .icon(Lucide::Check)
                                .label(if staged.is_empty() && !changes.is_empty() { "Commit All" } else { "Commit" })
                                .loading(busy.as_deref() == Some("Committing"))
                                .disabled(busy.is_some() || total == 0)
                                .on_click(cx.listener(|this, _, window, cx| this.git_commit(false, window, cx))),
                        )
                        .child(Button::new("git-more").outline().small().icon(Lucide::Ellipsis).dropdown_menu(
                            move |menu: PopupMenu, _, _| {
                                let v = view.clone();
                                let item = |label: &'static str, f: fn(&mut Workspace, &mut Window, &mut Context<Workspace>)| {
                                    let v = v.clone();
                                    PopupMenuItem::new(label).on_click(move |_, window, cx| {
                                        let _ = v.update(cx, |this, cx| f(this, window, cx));
                                    })
                                };
                                menu.item(item("Pull", |t, _, cx| t.git_run("Pull", vec!["pull".into(), "--no-rebase".into()], true, cx)))
                                    .item(item("Push", |t, _, cx| t.git_push(cx)))
                                    .item(item("Fetch", |t, _, cx| t.git_run("Fetch", vec!["fetch".into(), "--prune".into()], false, cx)))
                                    .separator()
                                    .item(item("Commit (Amend)", |t, w, cx| t.git_commit(true, w, cx)))
                                    .item(item("Undo Last Commit", |t, _, cx| {
                                        t.git_run("Undo commit", vec!["reset".into(), "--soft".into(), "HEAD~1".into()], false, cx)
                                    }))
                                    .separator()
                                    .item(item("Stash Changes", |t, _, cx| {
                                        t.git_run("Stash", vec!["stash".into(), "push".into(), "--include-untracked".into()], true, cx)
                                    }))
                                    .item(item("Pop Stash", |t, _, cx| {
                                        t.git_run("Pop stash", vec!["stash".into(), "pop".into()], true, cx)
                                    }))
                                    .separator()
                                    .item(item("Show Git Output", |t, _, cx| {
                                        t.bottom = Some(super::bottom::BottomTab::Output);
                                        t.output_log = super::bottom::OutputLog::Git;
                                        cx.notify();
                                    }))
                            },
                        )),
                )
                .when(!sync_label.is_empty(), |el| {
                    el.child(
                        Button::new("git-sync")
                            .outline()
                            .small()
                            .w_full()
                            .icon(if st.upstream.is_some() { Lucide::RefreshCw } else { Lucide::CloudUpload })
                            .label(sync_label.clone())
                            .loading(matches!(busy.as_deref(), Some("Syncing") | Some("Publish") | Some("Push") | Some("Pull")))
                            .disabled(busy.is_some())
                            .on_click(cx.listener(
                                |this, _, _, cx| {
                                    if this.git.status.upstream.is_some() { this.git_sync(cx) } else { this.git_push(cx) }
                                },
                            )),
                    )
                }),
        );
        if st.merging {
            body = body.child(
                h_flex()
                    .mx_2()
                    .mt_1()
                    .p_2()
                    .gap_2()
                    .rounded(theme.radius)
                    .bg(theme.warning.opacity(0.12))
                    .text_xs()
                    .child(Icon::new(Lucide::GitMerge).xsmall())
                    .child(div().flex_1().child(if conflicts.is_empty() {
                        "Merging. Commit to finish."
                    } else {
                        "Merging. Fix the conflicts, stage them, then commit."
                    }))
                    .child(
                        Button::new("git-abort-merge")
                            .outline()
                            .xsmall()
                            .label("Abort Merge")
                            .on_click(cx.listener(|this, _, window, cx| this.git_merge_abort(window, cx))),
                    ),
            );
        }
        if !conflicts.is_empty() {
            body = body.child(self.section_header("Merge Changes", conflicts.len(), cx));
            for (i, c) in conflicts.iter().enumerate() {
                body = body.child(self.change_row(10_000 + i, c, false, cx));
            }
        }
        if !staged.is_empty() {
            body = body.child(
                self.section_header("Staged Changes", staged.len(), cx).child(
                    Button::new("g-unstage-all")
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Minus)
                        .tooltip("Unstage All")
                        .on_click(cx.listener(move |this, _, _, cx| this.git_unstage(staged_all.clone(), cx))),
                ),
            );
            for (i, c) in staged.iter().enumerate() {
                body = body.child(self.change_row(i, c, true, cx));
            }
        }
        body = body.child(self.section_header("Changes", changes.len(), cx).when(!changes.is_empty(), |h| {
            h.child(
                Button::new("g-discard-all")
                    .ghost()
                    .xsmall()
                    .icon(Lucide::Undo2)
                    .tooltip("Discard All Changes")
                    .on_click(cx.listener(move |this, _, window, cx| this.git_discard(changes_discard.clone(), window, cx))),
            )
            .child(
                Button::new("g-stage-all")
                    .ghost()
                    .xsmall()
                    .icon(Lucide::Plus)
                    .tooltip("Stage All Changes")
                    .on_click(cx.listener(move |this, _, _, cx| this.git_stage(changes_all.clone(), cx))),
            )
        }));
        if changes.is_empty() {
            body = body.child(div().px_5().text_xs().text_color(theme.muted_foreground).child("No changes."));
        }
        for (i, c) in changes.iter().enumerate() {
            body = body.child(self.change_row(i, c, false, cx));
        }
        if !st.commits.is_empty() {
            let open = self.git.show_commits;
            body = body.child(
                h_flex()
                    .id("g-h-commits")
                    .h(px(24.))
                    .mt_2()
                    .px_2()
                    .gap_1()
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(theme.muted_foreground)
                    .cursor_pointer()
                    .child(Icon::new(if open { Lucide::ChevronDown } else { Lucide::ChevronRight }).xsmall())
                    .child("COMMITS")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.git.show_commits = !this.git.show_commits;
                        cx.notify();
                    })),
            );
            if open {
                for (i, c) in st.commits.iter().enumerate() {
                    let refs = c.refs.replace("HEAD -> ", "");
                    let expanded = self.git.open_commit.as_deref() == Some(c.short.as_str());
                    let short = c.short.clone();
                    body = body.child(
                        h_flex()
                            .id(("g-commit", i))
                            .h(px(22.))
                            .pl_2()
                            .pr_2()
                            .gap_1p5()
                            .text_sm()
                            .cursor_pointer()
                            .hover(|s| s.bg(theme.list_hover))
                            .on_click(cx.listener(move |this, _, _, cx| this.git_toggle_commit(short.clone(), cx)))
                            .child(
                                Icon::new(if expanded { Lucide::ChevronDown } else { Lucide::ChevronRight })
                                    .xsmall()
                                    .text_color(theme.muted_foreground),
                            )
                            .child(Icon::new(Lucide::GitCommitHorizontal).xsmall().text_color(theme.muted_foreground))
                            .child(div().flex_1().min_w_0().overflow_hidden().text_ellipsis().whitespace_nowrap().child(c.subject.clone()))
                            .when(!refs.is_empty(), |el| {
                                el.child(
                                    div()
                                        .flex_none()
                                        .px_1p5()
                                        .rounded(theme.radius)
                                        .bg(theme.secondary)
                                        .text_xs()
                                        .child(refs.split(", ").next().unwrap_or("").to_string()),
                                )
                            })
                            .child(div().flex_none().text_xs().text_color(theme.muted_foreground).child(ago(c.time)))
                            .tooltip({
                                let tip = format!("{} · {} · {}", c.short, c.author, c.subject);
                                move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx)
                            }),
                    );
                    if expanded {
                        if self.git.commit_files.is_empty() {
                            body = body
                                .child(div().pl(px(44.)).h(px(22.)).text_xs().text_color(theme.muted_foreground).child("No file changes."));
                        }
                        for (j, f) in self.git.commit_files.iter().enumerate() {
                            let (name, dir) = match f.rel.rsplit_once('/') {
                                Some((d, n)) => (n.to_string(), d.to_string()),
                                None => (f.rel.clone(), String::new()),
                            };
                            let color = match f.code {
                                'A' => theme.green,
                                'D' => theme.red,
                                'R' => theme.cyan,
                                _ => theme.yellow,
                            };
                            let (short, fc) = (c.short.clone(), f.clone());
                            body = body.child(
                                h_flex()
                                    .id(("g-cfile", j))
                                    .h(px(22.))
                                    .pl(px(44.))
                                    .pr_2()
                                    .gap_1p5()
                                    .text_sm()
                                    .cursor_pointer()
                                    .hover(|s| s.bg(theme.list_hover))
                                    .child(Icon::new(super::file_icon(&name)).xsmall().text_color(theme.muted_foreground))
                                    .child(div().when(f.code == 'D', |d| d.line_through()).child(name))
                                    .child(
                                        div()
                                            .flex_1()
                                            .min_w_0()
                                            .overflow_hidden()
                                            .text_ellipsis()
                                            .whitespace_nowrap()
                                            .text_xs()
                                            .text_color(theme.muted_foreground)
                                            .child(dir),
                                    )
                                    .child(
                                        div()
                                            .w(px(12.))
                                            .text_xs()
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(color)
                                            .child(f.code.to_string()),
                                    )
                                    .on_click(cx.listener(move |this, _, window, cx| {
                                        this.git_open_commit_diff(short.clone(), fc.clone(), window, cx)
                                    })),
                            );
                        }
                    }
                }
            }
        }

        let view2 = cx.entity().downgrade();
        v_flex()
            .size_full()
            .child(
                header.child(
                    h_flex()
                        .gap_0p5()
                        .child(Button::new("git-branch").ghost().xsmall().icon(Lucide::GitBranch).label(branch).dropdown_menu(
                            move |menu: PopupMenu, window, cx| {
                                let mut m = menu.scrollable(true).max_h(px(360.));
                                {
                                    let v = view2.clone();
                                    m = m.item(PopupMenuItem::new("Create New Branch…").on_click(move |_, window, cx| {
                                        let _ = v.update(cx, |this, cx| this.git_new_branch(window, cx));
                                    }));
                                }
                                let others: Vec<String> =
                                    branches.iter().filter(|b| current.as_deref() != Some(b.as_str())).cloned().collect();
                                if !others.is_empty() {
                                    let (v1, v2, o1, o2) = (view2.clone(), view2.clone(), others.clone(), others.clone());
                                    let into = current.clone().unwrap_or_else(|| "HEAD".into());
                                    m = m
                                        .submenu(format!("Merge Into {into}"), window, cx, move |mut sm, _, _| {
                                            for b in &o1 {
                                                let (v, n) = (v1.clone(), b.clone());
                                                sm = sm.item(PopupMenuItem::new(b.clone()).on_click(move |_, _, cx| {
                                                    let n = n.clone();
                                                    let _ = v.update(cx, |this, cx| this.git_merge(n, cx));
                                                }));
                                            }
                                            sm
                                        })
                                        .submenu("Delete Branch", window, cx, move |mut sm, _, _| {
                                            for b in &o2 {
                                                let (v, n) = (v2.clone(), b.clone());
                                                sm = sm.item(PopupMenuItem::new(b.clone()).on_click(move |_, window, cx| {
                                                    let n = n.clone();
                                                    let _ = v.update(cx, |this, cx| this.git_delete_branch(n, window, cx));
                                                }));
                                            }
                                            sm
                                        });
                                }
                                if merging {
                                    let v = view2.clone();
                                    m = m.item(PopupMenuItem::new("Abort Merge").on_click(move |_, window, cx| {
                                        let _ = v.update(cx, |this, cx| this.git_merge_abort(window, cx));
                                    }));
                                }
                                m = m.separator();
                                for b in &branches {
                                    let v = view2.clone();
                                    let name = b.clone();
                                    m = m.item(PopupMenuItem::new(b.clone()).checked(current.as_deref() == Some(b.as_str())).on_click(
                                        move |_, _, cx| {
                                            let n = name.clone();
                                            let _ = v.update(cx, |this, cx| this.git_run("Checkout", vec!["checkout".into(), n], true, cx));
                                        },
                                    ));
                                }
                                m
                            },
                        ))
                        .child(
                            Button::new("git-refresh")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::RefreshCw)
                                .tooltip("Refresh")
                                .on_click(cx.listener(|this, _, _, cx| this.git_refresh(cx))),
                        ),
                ),
            )
            .child(div().id("git-scroll").flex_1().min_h_0().overflow_y_scroll().child(body))
            .into_any_element()
    }

    pub(super) fn render_diff_page(&self, page: &DiffPage, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let lines = page.lines.clone();
        let path = page.path.clone();
        let side = self.settings.diff_side_by_side;
        let n = if side { page.pairs.len() } else { lines.len() };
        let mono = theme.mono_font_family.clone();
        let size = theme.mono_font_size;
        let pairs = page.pairs.clone();
        let side_list = uniform_list("diff-pairs", n, move |range, _, cx| {
            let theme = cx.theme().clone();
            let cell = |ix: Option<u32>, left: bool| {
                let l = ix.map(|i| &lines[i as usize]);
                let (bg, num) = match l {
                    Some(l) if l.kind == LineKind::Removed => (theme.red.opacity(0.14), l.old),
                    Some(l) if l.kind == LineKind::Added => (theme.green.opacity(0.14), l.new),
                    Some(l) if l.kind == LineKind::Gap => (theme.secondary, None),
                    Some(l) => (theme.transparent, if left { l.old } else { l.new }),
                    None => (theme.muted.opacity(0.35), None),
                };
                h_flex()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .bg(bg)
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .child(
                        div()
                            .w(px(44.))
                            .flex_none()
                            .text_right()
                            .pr_2()
                            .text_color(theme.muted_foreground)
                            .child(num.map(|n| n.to_string()).unwrap_or_default()),
                    )
                    .child(div().child(l.map(|l| l.text.clone()).unwrap_or_default()))
            };
            range
                .map(|i| {
                    let (a, b) = pairs[i];
                    h_flex().w_full().h(px(20.)).child(cell(a, true)).child(div().w(px(1.)).h_full().bg(theme.border)).child(cell(b, false))
                })
                .collect()
        })
        .flex_1()
        .min_h_0()
        .font_family(mono.clone())
        .text_size(size);
        let lines = page.lines.clone();
        let list = uniform_list("diff-lines", n, move |range, _, cx| {
            let theme = cx.theme().clone();
            range
                .map(|i| {
                    let l = &lines[i];
                    let (bg, mark) = match l.kind {
                        LineKind::Added => (theme.green.opacity(0.14), "+"),
                        LineKind::Removed => (theme.red.opacity(0.14), "-"),
                        LineKind::Gap => (theme.secondary, ""),
                        LineKind::Same => (theme.transparent, " "),
                    };
                    let num = |n: Option<u32>| {
                        div()
                            .w(px(44.))
                            .flex_none()
                            .text_right()
                            .pr_2()
                            .text_color(theme.muted_foreground)
                            .child(n.map(|n| n.to_string()).unwrap_or_default())
                    };
                    h_flex()
                        .w_full()
                        .h(px(20.))
                        .bg(bg)
                        .whitespace_nowrap()
                        .child(num(l.old))
                        .child(num(l.new))
                        .child(div().w(px(16.)).flex_none().text_color(theme.muted_foreground).child(mark))
                        .child(div().child(l.text.clone()))
                })
                .collect()
        })
        .flex_1()
        .min_h_0()
        .font_family(mono)
        .text_size(size);
        v_flex()
            .size_full()
            .bg(theme.background)
            .child(
                h_flex()
                    .h(px(36.))
                    .flex_none()
                    .px_3()
                    .gap_3()
                    .border_b_1()
                    .border_color(theme.border)
                    .text_sm()
                    .child(Icon::new(Lucide::FileDiff).small())
                    .child(page.title.clone())
                    .child(div().text_color(theme.green).child(format!("+{}", page.added)))
                    .child(div().text_color(theme.red).child(format!("-{}", page.removed)))
                    .child(div().flex_1())
                    .child(
                        Button::new("diff-mode")
                            .ghost()
                            .xsmall()
                            .icon(Lucide::Columns2)
                            .selected(side)
                            .tooltip(if side { "Show Inline" } else { "Show Side by Side" })
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.settings.diff_side_by_side = !this.settings.diff_side_by_side;
                                this.settings.save();
                                cx.notify();
                            })),
                    )
                    .when_some(path, |el, p| {
                        el.child(Button::new("diff-open").outline().xsmall().icon(Lucide::File).label("Open File").on_click(cx.listener(
                            move |this, _, window, cx| {
                                this.open_path(p.clone(), true, window, cx);
                            },
                        )))
                    }),
            )
            .when(n == 0, |el| el.child(div().p_4().text_sm().text_color(theme.muted_foreground).child("No differences.")))
            .map(|el| if side { el.child(side_list) } else { el.child(list) })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn porcelain() {
        let out = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa bbb src/a.luau\0\
1 A. N... 000000 100644 100644 000 ccc src/new.luau\0\
2 R. N... 100644 100644 100644 aaa aaa R100 src/b.luau\0src/old.luau\0\
? notes.md\0";
        let mut st = Status::default();
        parse_status(out, &mut st);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!((st.ahead, st.behind), (2, 1));
        assert_eq!(st.changes.len(), 2);
        assert_eq!(st.changes[0], Change { rel: "src/a.luau".into(), orig: None, code: 'M' });
        assert_eq!(st.changes[1].code, 'U');
        assert_eq!(st.staged.len(), 2);
        assert_eq!(st.staged[1].orig.as_deref(), Some("src/old.luau"));
        assert_eq!(st.staged[1].code, 'R');
    }

    #[::core::prelude::v1::test]
    fn side_by_side_and_name_status() {
        let (lines, _, _) = diff_lines("a\nb\nc\n", "a\nB\nB2\nc\n");
        let p = pair_lines(&lines);
        let kinds: Vec<_> = p.iter().map(|(a, b)| (a.map(|i| lines[i as usize].kind), b.map(|i| lines[i as usize].kind))).collect();
        assert_eq!(kinds[1], (Some(LineKind::Removed), Some(LineKind::Added)));
        assert_eq!(kinds[2], (None, Some(LineKind::Added)));
        let ch = parse_name_status("M\0src/a.luau\0R100\0old.luau\0new.luau\0D\0gone.luau\0");
        assert_eq!(ch.len(), 3);
        assert_eq!((ch[1].code, ch[1].orig.as_deref(), ch[1].rel.as_str()), ('R', Some("old.luau"), "new.luau"));
        assert!(is_ignored(&["/r/Packages/".into()], "/r/Packages/x/init.luau"));
        assert!(is_ignored(&["/r/Packages/".into()], "/r/Packages"));
        assert!(!is_ignored(&["/r/Packages/".into()], "/r/PackagesX"));
    }

    #[::core::prelude::v1::test]
    fn diffs() {
        let (lines, a, r) = diff_lines("a\nb\nc\n", "a\nB\nc\nd\n");
        assert_eq!((a, r), (2, 1));
        assert!(lines.iter().any(|l| l.kind == LineKind::Removed && l.text.as_ref() == "b"));
    }

    #[::core::prelude::v1::test]
    fn real_repo() {
        let d = std::env::temp_dir().join(format!("umbra-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        git(&d, &["init", "-q", "-b", "main"]).unwrap();
        git(&d, &["config", "user.email", "t@t"]).unwrap();
        git(&d, &["config", "user.name", "t"]).unwrap();
        std::fs::write(d.join("a.luau"), "print(1)\n").unwrap();
        let st = read_status(&d);
        assert!(st.initial);
        assert_eq!(st.changes[0].code, 'U');
        git(&d, &["add", "-A"]).unwrap();
        git(&d, &["commit", "-q", "-m", "first"]).unwrap();
        std::fs::write(d.join("a.luau"), "print(2)\n").unwrap();
        let st = read_status(&d);
        assert_eq!(st.commits[0].subject, "first");
        assert_eq!(st.changes[0].code, 'M');
        assert_eq!(st.branches, ["main"]);
        let _ = std::fs::remove_dir_all(&d);
    }
}
