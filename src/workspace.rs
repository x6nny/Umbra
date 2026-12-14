//! The Umbra window: activity bar, side panels (Explorer, Search, Source Control, Packages,
//! Rojo, Settings), tabs, the code editor with luau-lsp IntelliSense, a Markdown preview with
//! clickable checkboxes, the bottom panel (Problems, Output), the status bar and the command
//! palette.

mod bottom;
mod colors;
mod editing;
mod git;
mod groups;
mod gutter;
mod keybindings;
mod linting;
mod mcp_tools;
mod package_explorer;
mod package_page;
mod rojo_extra;
mod search;
mod splash;
mod terminal_panel;
mod theme_editor;
mod updates;
mod wally;

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    rc::Rc,
    sync::{Arc, Mutex},
    time::Duration,
};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Sizable, Theme, TitleBar, WindowExt,
    button::{Button, ButtonVariants as _},
    h_flex,
    highlighter::{Diagnostic, DiagnosticSeverity},
    input::{Editor, EditorState, Input, InputEvent, InputState, LineDecorationCollection, Position, RopeExt, TabSize},
    list::ListItem,
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    notification::Notification,
    resizable::{h_resizable, resizable_panel, v_resizable},
    switch::Switch,
    tab::{Tab, TabBar},
    text::{TaskToggleEvent, TextView},
    tree::{TreeEvent, TreeItem, TreeState, tree},
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};
use notify::Watcher as _;

pub use rojo_extra::SyncbackCfg;
pub use wally::{Summary as PkgSummary, Version as PkgVersion, cmp_version as cmp_pkg_version};

use crate::{
    actions::*,
    lsp::{self, LspClient, LspEvent, LspState, LuauProvider},
    project,
    settings::{Settings, data_dir},
    tools,
};

// ---------------------------------------------------------------------------------------------
// Documents

#[derive(Clone, Copy, PartialEq, Eq)]
enum MdMode {
    Edit,
    Split,
    Preview,
}

struct Doc {
    id: usize,
    path: Option<PathBuf>,
    untitled: usize,
    editor: Entity<EditorState>,
    lang: &'static str,
    saved_hash: u64,
    dirty: bool,
    md: MdMode,
    errors: usize,
    warnings: usize,
    lsp_attached: bool,
    /// Snippets offered by the last completion (see LuauProvider::snippet_hits).
    snippets: Option<Arc<Mutex<Vec<(String, usize)>>>>,
    /// A page (package details, a diff) shown in this tab instead of the editor.
    page: Option<Page>,
    page_title: String,
    /// The file at HEAD, for the Git gutter markers.
    git_base: Option<Arc<String>>,
    gutter: gutter::Marks,
    gutter_collection: Option<LineDecorationCollection>,
    _gutter_task: Option<Task<()>>,
    _subs: Vec<Subscription>,
    _autosave: Option<Task<()>>,
    /// The editor group (split) the tab is in.
    group: usize,
    /// Set when the tab was dragged out into a window of its own.
    detached: Option<AnyWindowHandle>,
}

pub(crate) enum Page {
    Package(String),
    Diff(git::DiffPage),
    Shortcuts,
    ThemeEditor,
    PackageAuthor,
    PackageExplorer,
}

impl Page {
    fn same(&self, other: &Page) -> bool {
        match (self, other) {
            (Page::Package(a), Page::Package(b)) => a == b,
            (Page::Diff(a), Page::Diff(b)) => a.title == b.title,
            (Page::Shortcuts, Page::Shortcuts) => true,
            (Page::ThemeEditor, Page::ThemeEditor) => true,
            (Page::PackageAuthor, Page::PackageAuthor) => true,
            (Page::PackageExplorer, Page::PackageExplorer) => true,
            _ => false,
        }
    }
}

impl Doc {
    fn is_page(&self) -> bool {
        self.page.is_some()
    }
    fn title(&self) -> String {
        if self.page.is_some() {
            return self.page_title.clone();
        }
        match &self.path {
            Some(p) => p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            None => format!("Untitled-{}", self.untitled),
        }
    }
    fn is_luau(&self) -> bool {
        self.lang == "luau"
    }
    fn is_markdown(&self) -> bool {
        self.lang == "markdown"
    }
}

fn hash_text(s: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

/// Highlighter language for a file.
fn language_for(path: Option<&Path>) -> &'static str {
    let Some(p) = path else { return "luau" };
    let name = p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if name.ends_with(".project.json") || name == "sourcemap.json" {
        return "json";
    }
    match ext.as_str() {
        "luau" | "lua" => "luau",
        "md" | "markdown" => "markdown",
        "json" | "jsonc" | "luaurc" | "code-workspace" => "json",
        "toml" | "lock" if name.ends_with(".toml") || name == "wally.lock" || name == "rokit.toml" => "toml",
        "toml" => "toml",
        "ts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "yml" | "yaml" => "yaml",
        "sh" | "bash" => "bash",
        _ => "text",
    }
}

fn language_label(lang: &str) -> &'static str {
    match lang {
        "luau" => "Luau",
        "markdown" => "Markdown",
        "json" => "JSON",
        "toml" => "TOML",
        "typescript" => "TypeScript",
        "tsx" => "TypeScript JSX",
        "javascript" => "JavaScript",
        "yaml" => "YAML",
        "bash" => "Shell",
        _ => "Plain Text",
    }
}

fn file_icon(name: &str) -> Lucide {
    let l = name.to_ascii_lowercase();
    if l.ends_with(".project.json") {
        Lucide::Boxes
    } else if l.ends_with(".server.luau") || l.ends_with(".server.lua") {
        Lucide::Server
    } else if l.ends_with(".client.luau") || l.ends_with(".client.lua") {
        Lucide::Monitor
    } else if l.ends_with(".luau") || l.ends_with(".lua") {
        Lucide::FileCode
    } else if l.ends_with(".md") {
        Lucide::BookOpenText
    } else if l.ends_with(".json") || l.ends_with(".toml") || l.ends_with(".lock") {
        Lucide::Braces
    } else {
        Lucide::File
    }
}

// ---------------------------------------------------------------------------------------------
// File tree

#[derive(Clone)]
struct Node {
    path: PathBuf,
    name: String,
    children: Option<Vec<Node>>,
}

const HIDDEN: &[&str] = &[".git", ".DS_Store", "Thumbs.db", "desktop.ini"];

fn scan(dir: &Path, depth: usize, budget: &mut usize) -> Vec<Node> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let name = e.file_name().to_string_lossy().to_string();
        if HIDDEN.contains(&name.as_str()) {
            continue;
        }
        let path = e.path();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let children = if is_dir {
            Some(if depth < 24 && name != "node_modules" { scan(&path, depth + 1, budget) } else { Vec::new() })
        } else {
            None
        };
        out.push(Node { path, name, children });
    }
    out.sort_by(|a, b| b.children.is_some().cmp(&a.children.is_some()).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

fn flatten_files(nodes: &[Node], root: &Path, out: &mut Vec<(String, PathBuf)>) {
    for n in nodes {
        match &n.children {
            Some(c) => flatten_files(c, root, out),
            None => out.push((n.path.strip_prefix(root).unwrap_or(&n.path).to_string_lossy().replace('\\', "/"), n.path.clone())),
        }
    }
}

fn to_items(nodes: &[Node], expanded: &HashSet<SharedString>) -> Vec<TreeItem> {
    nodes
        .iter()
        .map(|n| {
            let id: SharedString = n.path.to_string_lossy().to_string().into();
            let open = expanded.contains(&id);
            let item = TreeItem::new(id, n.name.clone());
            match &n.children {
                Some(c) => item.children(to_items(c, expanded)).expanded(open),
                None => item,
            }
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Palette

#[derive(Clone, Copy, PartialEq, Eq)]
enum PaletteMode {
    Files,
    Commands,
    Themes,
    Symbols,
}

struct Palette {
    mode: PaletteMode,
    input: Entity<InputState>,
    selected: usize,
    results: Vec<(SharedString, SharedString, usize)>,
    _subs: Vec<Subscription>,
}

/// Subsequence match; higher is better, None if it doesn't match.
fn fuzzy(query: &str, text: &str) -> Option<i64> {
    if query.is_empty() {
        return Some(0);
    }
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let mut score = 0i64;
    let mut ti = 0;
    let mut last = None;
    for qc in query.to_lowercase().chars().filter(|c| !c.is_whitespace()) {
        let mut found = false;
        while ti < t.len() {
            if t[ti] == qc {
                score += 10;
                if last == Some(ti.wrapping_sub(1)) {
                    score += 15;
                }
                if ti == 0 || matches!(t[ti - 1], '/' | '.' | '_' | '-' | ' ') {
                    score += 8;
                }
                last = Some(ti);
                ti += 1;
                found = true;
                break;
            }
            ti += 1;
        }
        if !found {
            return None;
        }
    }
    Some(score - t.len() as i64 / 4)
}

#[derive(Clone)]
struct DraggedTab {
    id: usize,
    title: String,
}

impl Render for DraggedTab {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        div()
            .px_3()
            .py_1()
            .rounded(theme.radius)
            .bg(theme.popover)
            .border_1()
            .border_color(theme.border)
            .text_sm()
            .child(self.title.clone())
    }
}

struct Command {
    label: &'static str,
    action: Box<dyn Action>,
}

fn commands() -> Vec<Command> {
    // The shortcut text is only a note here: the palette shows the current one from the keymap.
    let c = |label, _keys: &'static str, action: Box<dyn Action>| Command { label, action };
    vec![
        c("File: Open Folder…", "Ctrl+K Ctrl+O", Box::new(OpenFolder)),
        c("File: Open File…", "Ctrl+O", Box::new(OpenFile)),
        c("File: New File", "Ctrl+N", Box::new(NewFile)),
        c("File: Save", "Ctrl+S", Box::new(Save)),
        c("File: Save All", "Ctrl+Alt+S", Box::new(SaveAll)),
        c("File: Close Editor", "Ctrl+W", Box::new(CloseTab)),
        c("File: Close Folder", "", Box::new(CloseFolder)),
        c("Go to File…", "Ctrl+P", Box::new(QuickOpen)),
        c("View: Toggle Sidebar", "Ctrl+B", Box::new(ToggleSidebar)),
        c("View: Toggle Panel", "Ctrl+J", Box::new(TogglePanel)),
        c("View: Problems", "Ctrl+Shift+M", Box::new(ToggleProblems)),
        c("View: Toggle Terminal", "Ctrl+`", Box::new(ToggleTerminal)),
        c("Packages: Open Package Explorer", "", Box::new(OpenPackageExplorer)),
        c("View: Split Editor Right", "Ctrl+\\", Box::new(SplitEditorRight)),
        c("View: Move Editor into New Window", "", Box::new(MoveEditorToNewWindow)),
        c("View: Focus Left Split", "Ctrl+K Ctrl+Left", Box::new(FocusLeftGroup)),
        c("View: Focus Right Split", "Ctrl+K Ctrl+Right", Box::new(FocusRightGroup)),
        c("Terminal: Create New Terminal", "Ctrl+Shift+`", Box::new(NewTerminal)),
        c("Terminal: Kill the Active Terminal", "", Box::new(KillTerminal)),
        c("Terminal: Clear", "Ctrl+Shift+K", Box::new(TerminalClear)),
        c("Search: Find in Files", "Ctrl+Shift+F", Box::new(ShowSearch)),
        c("View: Source Control", "Ctrl+Shift+G", Box::new(ShowGit)),
        c("View: Packages (Wally)", "Ctrl+Shift+X", Box::new(ShowPackages)),
        c("Git: Clone…", "", Box::new(GitClone)),
        c("Git: Initialize Repository", "", Box::new(GitInit)),
        c("Git: Abort Merge", "", Box::new(GitMergeAbort)),
        c("Rojo: New Project", "", Box::new(RojoInit)),
        c("Go to Line…", "Ctrl+G", Box::new(GoToLine)),
        c("Go to Symbol in File…", "Ctrl+Shift+O", Box::new(GoToSymbol)),
        c("Find All References", "Shift+F12", Box::new(FindReferences)),
        c("Rename Symbol", "F2", Box::new(RenameSymbol)),
        c("Format Document", "Shift+Alt+F", Box::new(FormatDocument)),
        c("Pick Color", "Ctrl+Shift+C", Box::new(PickColor)),
        c("Toggle Line Comment", "Ctrl+/", Box::new(ToggleComment)),
        c("Move Line Up", "Alt+Up", Box::new(MoveLineUp)),
        c("Move Line Down", "Alt+Down", Box::new(MoveLineDown)),
        c("Copy Line Down", "Shift+Alt+Down", Box::new(CopyLineDown)),
        c("Add Selection to Next Find Match", "Ctrl+D", Box::new(SelectNextOccurrence)),
        c("Select All Occurrences", "Ctrl+Shift+L", Box::new(SelectAllOccurrences)),
        c("View: Toggle Word Wrap", "Alt+Z", Box::new(ToggleWordWrap)),
        c("View: Reopen Closed Editor", "Ctrl+Shift+T", Box::new(ReopenClosedEditor)),
        c("Help: Keyboard Shortcuts", "Ctrl+K Ctrl+S", Box::new(ShowShortcuts)),
        c("View: Explorer", "Ctrl+Shift+E", Box::new(ShowExplorer)),
        c("View: Rojo", "Ctrl+Shift+R", Box::new(ShowRojo)),
        c("View: Settings", "Ctrl+,", Box::new(ShowSettings)),
        c("View: Zoom In", "Ctrl+=", Box::new(ZoomIn)),
        c("View: Zoom Out", "Ctrl+-", Box::new(ZoomOut)),
        c("View: Reset Zoom", "Ctrl+0", Box::new(ZoomReset)),
        c("Markdown: Toggle Preview", "Ctrl+Shift+V", Box::new(ToggleMarkdownPreview)),
        c("Rojo: Start / Stop Serving", "F5", Box::new(RojoServe)),
        c("Rojo: Build Place File", "", Box::new(RojoBuild)),
        c("Rojo: Install Studio Plugin", "", Box::new(RojoPlugin)),
        c("Rojo: Sync Back Now (Studio → Files)", "", Box::new(RojoSyncBack)),
        c("Rojo: Generate sourcemap.json", "", Box::new(RojoSourcemap)),
        c("Wally: Install Packages", "", Box::new(WallyInstall)),
        c("pesde: Install Packages", "", Box::new(PesdeInstall)),
        c("Package: New Package…", "", Box::new(NewPackage)),
        c("Package: Publish…", "", Box::new(PublishPackage)),
        c("Luau: Restart Language Server", "", Box::new(RestartLsp)),
        c("Roblox: Update API Data", "", Box::new(UpdateRobloxApi)),
        c("Umbra: Check for Updates", "", Box::new(CheckForUpdates)),
        c("Explorer: Refresh", "", Box::new(RefreshExplorer)),
        c("Preferences: Color Theme…", "Ctrl+K Ctrl+T", Box::new(PickTheme)),
        c("Preferences: Next Theme", "", Box::new(NextTheme)),
        c("Preferences: Theme Editor", "", Box::new(OpenThemeEditor)),
        c("Quit", "Ctrl+Q", Box::new(Quit)),
    ]
}

// ---------------------------------------------------------------------------------------------
// Rojo

#[derive(Default)]
struct RojoPanel {
    tool: Option<tools::Tool>,
    wally: Option<tools::Tool>,
    pesde: Option<tools::Tool>,
    looked: bool,
    serve: Option<Arc<Mutex<std::process::Child>>>,
    port: Option<String>,
    busy: Option<String>,
    log: Vec<SharedString>,
    log_scroll: ScrollHandle,
}

enum AppEvent {
    RojoLine(String),
    RojoExit(Option<i32>),
    TaskDone { label: String, ok: bool, output: String },
    Tools { rojo: Option<tools::Tool>, wally: Option<tools::Tool>, pesde: Option<tools::Tool> },
    Fs(Vec<PathBuf>),
    GitStatus(Box<git::Status>),
    GitDone { label: String, ok: bool, output: String, reload: bool },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Panel {
    Explorer,
    Search,
    Git,
    Packages,
    Rojo,
    Settings,
}

// ---------------------------------------------------------------------------------------------
// Workspace

pub struct Workspace {
    settings: Settings,
    root: Option<PathBuf>,
    nodes: Vec<Node>,
    tree: Entity<TreeState>,
    expanded: HashSet<SharedString>,
    docs: Vec<Doc>,
    active: Option<usize>,
    next_doc_id: usize,
    next_untitled: usize,
    panel: Panel,
    palette: Option<Palette>,
    lsp: Option<Arc<LspClient>>,
    lsp_state: LspState,
    lsp_detail: String,
    lsp_log: Vec<String>,
    lsp_gen: usize,
    pending_diags: HashMap<String, Vec<lsp_types::Diagnostic>>,
    rojo: RojoPanel,
    events: smol::channel::Sender<AppEvent>,
    watcher: Option<notify::RecommendedWatcher>,
    fs_pending: HashSet<PathBuf>,
    fs_flush: Option<Task<()>>,
    focus: FocusHandle,
    closing: bool,
    search: search::SearchState,
    git: git::GitState,
    wally: wally::WallyState,
    explorer: package_explorer::ExplorerState,
    splash: Option<splash::Splash>,
    lint: linting::LintState,
    keys: keybindings::KeysState,
    /// The editor groups (side-by-side splits): the id of the tab each one shows.
    groups: Vec<Option<usize>>,
    active_group: usize,
    /// The window this workspace is in (tabs dragged out get windows of their own).
    main_window: AnyWindowHandle,
    /// The tab being dragged, to notice when it is dropped outside the window.
    tab_drag: Rc<std::cell::Cell<Option<usize>>>,
    bottom: Option<bottom::BottomTab>,
    /// The tab Ctrl+J opens.
    last_bottom: bottom::BottomTab,
    terminals: Vec<terminal_panel::TerminalTab>,
    active_terminal: usize,
    output_log: bottom::OutputLog,
    output_scroll: UniformListScrollHandle,
    output_seen: usize,
    /// luau-lsp diagnostics for every file it reported on.
    diags: BTreeMap<PathBuf, Vec<lsp_types::Diagnostic>>,
    references: Vec<editing::RefHit>,
    sig_help: Option<editing::SigHelp>,
    outline_open: bool,
    /// Recently closed files, for Reopen Closed Editor.
    closed: Vec<PathBuf>,
    /// The open Pick Color card.
    color_edit: Option<colors::ColorEdit>,
    theme_editor: Option<theme_editor::ThemeEditor>,
    pkg_page: Option<package_page::PkgPage>,
    mcp_server: Option<crate::mcp::Server>,
    mcp_cfg: crate::mcp::Config,
    mcp_token: Arc<Mutex<String>>,
    mcp_error: Option<String>,
    mcp_client: Option<String>,
    mcp_calls: usize,
    _mcp_loop: Option<Task<()>>,
    update: updates::UpdateStatus,
    _update_timer: Option<Task<()>>,
    syncback: rojo_extra::SyncbackState,
    /// Work that needs a window, queued by code that runs without one (done in render).
    pending_notice: Option<Notification>,
    pending_auto_sync: bool,
    pending_manual_sync: bool,
    /// typescript-language-server for roblox-ts projects.
    ts: Option<Arc<LspClient>>,
    ts_detail: String,
    ts_gen: usize,
    _subs: Vec<Subscription>,
    _tasks: Vec<Task<()>>,
}

impl Workspace {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let settings = Settings::load();
        let tree = cx.new(|cx| TreeState::new(cx));
        let (tx, rx) = smol::channel::unbounded::<AppEvent>();
        let mut subs = vec![cx.subscribe(&tree, |this: &mut Self, _, ev: &TreeEvent, _| match ev {
            TreeEvent::Expanded(id) => {
                this.expanded.insert(id.clone());
            }
            TreeEvent::Collapsed(id) => {
                this.expanded.remove(id);
            }
        })];
        subs.push(cx.on_app_quit(|this: &mut Self, _cx| {
            this.shutdown();
            async {}
        }));

        let events_task = cx.spawn_in(window, async move |this, cx| {
            while let Ok(ev) = rx.recv().await {
                if this.update_in(cx, |this, window, cx| this.on_event(ev, window, cx)).is_err() {
                    break;
                }
            }
        });

        let mut ws = Self {
            settings,
            root: None,
            nodes: Vec::new(),
            tree,
            expanded: HashSet::new(),
            docs: Vec::new(),
            active: None,
            next_doc_id: 1,
            next_untitled: 1,
            panel: Panel::Explorer,
            palette: None,
            lsp: None,
            lsp_state: LspState::Off,
            lsp_detail: "Open a folder to start luau-lsp.".into(),
            lsp_log: Vec::new(),
            lsp_gen: 0,
            pending_diags: HashMap::new(),
            rojo: RojoPanel::default(),
            events: tx,
            watcher: None,
            fs_pending: HashSet::new(),
            fs_flush: None,
            focus: cx.focus_handle(),
            closing: false,
            search: search::SearchState::new(window, cx),
            git: git::GitState::new(window, cx),
            wally: wally::WallyState::new(window, cx),
            explorer: package_explorer::ExplorerState::new(window, cx),
            splash: None,
            lint: Default::default(),
            keys: keybindings::KeysState::new(window, cx),
            groups: vec![None],
            active_group: 0,
            main_window: window.window_handle(),
            tab_drag: Rc::default(),
            bottom: None,
            last_bottom: bottom::BottomTab::Problems,
            terminals: Vec::new(),
            active_terminal: 0,
            output_log: bottom::OutputLog::Lsp,
            output_scroll: UniformListScrollHandle::new(),
            output_seen: 0,
            diags: BTreeMap::new(),
            references: Vec::new(),
            sig_help: None,
            outline_open: true,
            closed: Vec::new(),
            color_edit: None,
            theme_editor: None,
            pkg_page: None,
            mcp_server: None,
            mcp_cfg: crate::mcp::Config { enabled: false, port: crate::mcp::DEFAULT_PORT, token: String::new() },
            mcp_token: Arc::new(Mutex::new(String::new())),
            mcp_error: None,
            mcp_client: None,
            mcp_calls: 0,
            _mcp_loop: None,
            update: Default::default(),
            _update_timer: None,
            syncback: Default::default(),
            pending_notice: None,
            pending_auto_sync: false,
            pending_manual_sync: false,
            ts: None,
            ts_detail: String::new(),
            ts_gen: 0,
            _subs: subs,
            _tasks: vec![events_task],
        };
        let mut more = ws.search_subscriptions(window, cx);
        more.extend(ws.git_subscriptions(window, cx));
        more.extend(ws.wally_subscriptions(window, cx));
        ws._subs.extend(more);
        ws.apply_theme(cx);
        window.set_background_appearance(ws.backdrop());
        ws.start_mcp(window, cx);
        ws.schedule_update_checks(window, cx);

        // A folder or file given on the command line ("Open with Umbra" in Explorer).
        let arg = std::env::args().skip(1).find(|a| !a.starts_with("--")).map(PathBuf::from).filter(|p| p.exists());
        if let Some(p) = arg {
            let p =
                std::fs::canonicalize(&p).map(|c| PathBuf::from(c.to_string_lossy().trim_start_matches(r"\\?\").to_string())).unwrap_or(p);
            if p.is_dir() {
                ws.open_folder(p, window, cx);
            } else {
                if let Some(dir) = p.parent().filter(|_| ws.root.is_none() && ws.settings.last_folder.is_none()) {
                    ws.open_folder(dir.to_path_buf(), window, cx);
                }
                ws.open_path(p, true, window, cx);
            }
        } else if ws.settings.restore_session {
            if let Some(folder) = ws.settings.last_folder.clone().filter(|f| f.is_dir()) {
                ws.open_folder(folder, window, cx);
                let files = ws.settings.open_files.clone();
                let groups = ws.settings.open_file_groups.clone();
                let active = ws.settings.active_file.clone();
                for (i, f) in files.iter().enumerate() {
                    if !f.is_file() {
                        continue;
                    }
                    // Reopen each file in its split (at most 4).
                    let g = groups.get(i).copied().unwrap_or(0).min(3).min(ws.groups.len());
                    if g == ws.groups.len() {
                        ws.groups.push(None);
                    }
                    ws.active_group = g;
                    ws.open_path(f.clone(), false, window, cx);
                }
                ws.drop_empty_groups();
                ws.active_group = 0;
                if let Some(a) = active {
                    if let Some(ix) = ws.docs.iter().position(|d| d.path.as_ref() == Some(&a)) {
                        ws.activate(ix, false, window, cx);
                    }
                }
                ws.save_settings();
            }
        }
        ws.start_splash(cx);
        // StyLua ready before the first save.
        if ws.settings.stylua {
            ws.prefetch_stylua(cx);
        }
        // Umbra crashed last time: say so, and offer the report.
        if let Some((file, reason)) = crate::crash::take_unseen() {
            let reason: String =
                if reason.chars().count() > 120 { format!("{}…", reason.chars().take(119).collect::<String>()) } else { reason };
            // After the window is set up (notifications need it).
            window.defer(cx, move |window, cx| {
                window.push_notification(
                    Notification::warning(format!("Umbra closed unexpectedly last time: {reason}")).title("Umbra crashed").action(
                        move |_, _, _| {
                            let file = file.clone();
                            Button::new("crash-open")
                                .small()
                                .label("Open Crash Report")
                                .on_click(move |_, _, cx| cx.open_with_system(&file))
                        },
                    ),
                    cx,
                );
            });
        }
        let focus = ws.focus.clone();
        window.defer(cx, move |window, cx| focus.focus(window, cx));
        let weak = cx.entity().downgrade();
        window.on_window_should_close(cx, move |window, cx| {
            let Some(this) = weak.upgrade() else { return true };
            this.update(cx, |this, cx| this.request_close(false, window, cx))
        });
        ws
    }

    fn save_settings(&mut self) {
        self.settings.open_files = self.docs.iter().filter_map(|d| d.path.clone()).collect();
        self.settings.open_file_groups =
            self.docs.iter().filter(|d| d.path.is_some()).map(|d| if d.detached.is_some() { 0 } else { d.group }).collect();
        self.settings.active_file = self.active.and_then(|i| self.docs.get(i)).and_then(|d| d.path.clone());
        self.settings.save();
    }

    fn shutdown(&mut self) {
        self.save_settings();
        if let Some(l) = self.lsp.take() {
            l.shutdown();
        }
        if let Some(t) = self.ts.take() {
            t.shutdown();
        }
        self.stop_serve();
    }

    // ----- theme -------------------------------------------------------------------------

    pub fn apply_theme(&self, cx: &mut App) {
        let name = self.settings.theme.clone();
        let t = crate::themes::get(&name).unwrap_or_else(|| crate::themes::presets()[0].clone());
        crate::terminal::set_palette(&t);
        let mut v = crate::themes::to_gpui(&t);
        let glass = self.glass_active();
        if glass {
            let p = 1.0 - self.settings.glass_transparency.clamp(0.0, 95.0) as f64 / 100.0;
            let e = 1.0 - self.settings.glass_editor_transparency.clamp(0.0, 95.0) as f64 / 100.0;
            crate::themes::glassify(&mut v, p, e);
        }
        let config = serde_json::from_value::<gpui_kit::component::ThemeConfig>(v).ok().map(Rc::new);
        let appearance = self.backdrop();
        for w in cx.windows() {
            let _ = w.update(cx, |_, window, _| window.set_background_appearance(appearance));
        }
        let (ui, mono) = (self.settings.ui_font_size, self.settings.font_size);
        let family = self.settings.font_family.clone();
        Theme::update(cx, |theme| {
            if let Some(config) = &config {
                theme.apply_config(config);
            }
            theme.font_size = px(ui);
            theme.mono_font_size = px(mono);
            if !family.trim().is_empty() {
                theme.mono_font_family = family.into();
            }
        });
        cx.refresh_windows();
    }

    /// The window background for the glass look.
    fn backdrop(&self) -> WindowBackgroundAppearance {
        if !self.settings.glass {
            return WindowBackgroundAppearance::Opaque;
        }
        match self.settings.glass_backdrop.as_str() {
            "mica" => WindowBackgroundAppearance::MicaBackdrop,
            "transparent" => WindowBackgroundAppearance::Transparent,
            "acrylic" => WindowBackgroundAppearance::Blurred,
            // Gradient / image backdrops are drawn by Umbra over an opaque window.
            _ => WindowBackgroundAppearance::Opaque,
        }
    }

    fn theme_names(_cx: &App) -> Vec<SharedString> {
        // Umbra's own order, then custom themes.
        crate::themes::names().into_iter().map(SharedString::from).collect()
    }

    fn set_theme(&mut self, name: SharedString, cx: &mut Context<Self>) {
        self.settings.theme = name.to_string();
        self.settings.save();
        self.apply_theme(cx);
        cx.notify();
    }

    // ----- folders and the tree ------------------------------------------------------------

    fn open_folder(&mut self, folder: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        if self.root.as_ref() == Some(&folder) {
            return;
        }
        self.close_folder(window, cx);
        self.settings.remember_folder(&folder);
        self.settings.save();
        self.root = Some(folder.clone());
        window.set_window_title(&format!("{} — Umbra", folder.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()));
        self.refresh_tree(cx);
        self.watch(&folder);
        self.find_tools(cx);
        self.git_refresh(cx);
        self.watch_place(cx);
        self.wally_read_deps();
        if self.settings.luau_lsp {
            self.start_lsp(window, cx);
        } else {
            // Built-in IntelliSense: get the newest Roblox API if Roblox released one.
            self.update_roblox_api(false, window, cx);
        }
        self.start_ts(window, cx);
        cx.notify();
    }

    fn close_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.root.is_none() {
            return;
        }
        self.stop_lsp(cx);
        self.stop_ts();
        self.stop_serve();
        self.syncback = Default::default();
        self.watcher = None;
        self.root = None;
        self.nodes.clear();
        self.expanded.clear();
        self.rojo = RojoPanel::default();
        self.git.status = git::Status::default();
        self.git.checked = false;
        self.search.results.clear();
        self.wally.deps.clear();
        self.diags.clear();
        self.tree.update(cx, |t, cx| t.set_items(Vec::<TreeItem>::new(), cx));
        window.set_window_title("Umbra");
        cx.notify();
    }

    fn refresh_tree(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let task = cx.spawn(async move |this, cx| {
            let nodes = cx
                .background_spawn(async move {
                    let mut budget = 50_000;
                    scan(&root, 0, &mut budget)
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.nodes = nodes;
                let items = to_items(&this.nodes, &this.expanded);
                this.tree.update(cx, |t, cx| t.set_items(items, cx));
                cx.notify();
            });
        });
        self._tasks.push(task);
        self._tasks.retain(|_| true);
    }

    fn watch(&mut self, folder: &Path) {
        let tx = self.events.clone();
        let root = folder.to_path_buf();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if matches!(ev.kind, notify::EventKind::Access(_)) {
                    return;
                }
                let paths: Vec<PathBuf> = ev
                    .paths
                    .into_iter()
                    .filter(|p| {
                        let rel = p.strip_prefix(&root).unwrap_or(p);
                        !rel.components().any(|c| c.as_os_str() == ".git")
                    })
                    .collect();
                if !paths.is_empty() {
                    let _ = tx.try_send(AppEvent::Fs(paths));
                }
            }
        });
        if let Ok(mut w) = watcher {
            if w.watch(folder, notify::RecursiveMode::Recursive).is_ok() {
                self.watcher = Some(w);
            }
        }
    }

    /// Debounced reaction to changes on disk: refresh the tree, reload clean tabs, tell luau-lsp.
    fn on_fs(&mut self, paths: Vec<PathBuf>, window: &mut Window, cx: &mut Context<Self>) {
        self.fs_pending.extend(paths);
        if self.fs_flush.is_some() {
            return;
        }
        self.fs_flush = Some(cx.spawn_in(window, async move |this, cx| {
            smol::Timer::after(Duration::from_millis(300)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.fs_flush = None;
                let changed: Vec<PathBuf> = this.fs_pending.drain().collect();
                let structural = changed.iter().any(|p| !p.exists() || !this.docs.iter().any(|d| d.path.as_ref() == Some(p)));
                if structural {
                    this.refresh_tree(cx);
                }
                this.reload_changed(&changed, window, cx);
                this.git_refresh(cx);
                if changed.iter().any(|p| p.file_name().is_some_and(|n| n == "wally.toml" || n == "pesde.toml")) {
                    this.wally_read_deps();
                }
                if let Some(l) = this.lsp.clone() {
                    let code: Vec<PathBuf> = changed
                        .into_iter()
                        .filter(|p| {
                            let n = p.to_string_lossy().to_ascii_lowercase();
                            (n.ends_with(".luau") || n.ends_with(".lua") || n.ends_with(".project.json")) && !n.ends_with("sourcemap.json")
                        })
                        .collect();
                    if !code.is_empty() {
                        cx.background_spawn(async move { l.files_changed(&code) }).detach();
                    }
                }
            });
        }));
    }

    /// Two-way sync: tabs without unsaved edits follow the file on disk (Rojo syncback,
    /// git checkout, another editor); tabs with edits keep them and say so.
    fn reload_changed(&mut self, changed: &[PathBuf], window: &mut Window, cx: &mut Context<Self>) {
        let mut conflicts = Vec::new();
        for d in self.docs.iter_mut() {
            let Some(p) = &d.path else { continue };
            if !changed.contains(p) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(p) else { continue };
            let h = hash_text(&text);
            if h == d.saved_hash {
                continue;
            }
            if d.dirty {
                conflicts.push(d.title());
                continue;
            }
            d.saved_hash = h;
            d.dirty = false;
            d.editor.update(cx, |e, cx| {
                let pos = e.cursor_position();
                e.set_value(text, window, cx);
                e.set_cursor_position(pos, window, cx);
            });
        }
        for name in conflicts {
            window.push_notification(
                Notification::warning(format!("{name} changed on disk. Your unsaved edits are kept; save to overwrite it."))
                    .title("File changed"),
                cx,
            );
        }
        cx.notify();
    }

    // ----- documents ---------------------------------------------------------------------

    fn open_path(&mut self, path: PathBuf, focus: bool, window: &mut Window, cx: &mut Context<Self>) -> Option<usize> {
        if let Some(ix) = self.docs.iter().position(|d| d.path.as_ref() == Some(&path)) {
            self.activate(ix, focus, window, cx);
            return Some(ix);
        }
        let bytes = match std::fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                window.push_notification(Notification::error(format!("Couldn't open {}: {e}", path.display())), cx);
                return None;
            }
        };
        if bytes.len() > 20 * 1024 * 1024 || bytes.iter().take(8000).any(|b| *b == 0) {
            cx.open_with_system(&path);
            return None;
        }
        let text = String::from_utf8_lossy(&bytes).to_string();
        let ix = self.add_doc(Some(path), text, window, cx);
        self.activate(ix, focus, window, cx);
        Some(ix)
    }

    fn add_doc(&mut self, path: Option<PathBuf>, text: String, window: &mut Window, cx: &mut Context<Self>) -> usize {
        let lang = language_for(path.as_deref());
        let saved_hash = hash_text(&text);
        let editor = self.make_editor(lang, text, window, cx);
        let id = self.next_doc_id;
        self.next_doc_id += 1;
        let untitled = if path.is_none() {
            self.next_untitled += 1;
            self.next_untitled - 1
        } else {
            0
        };
        let subs = self.editor_subs(id, &editor, window, cx);
        self.docs.push(Doc {
            id,
            path,
            untitled,
            editor,
            lang,
            saved_hash,
            dirty: false,
            md: MdMode::Edit,
            errors: 0,
            warnings: 0,
            lsp_attached: false,
            snippets: None,
            page: None,
            page_title: String::new(),
            git_base: None,
            gutter: Default::default(),
            gutter_collection: None,
            _gutter_task: None,
            _subs: subs,
            _autosave: None,
            group: self.active_group,
            detached: None,
        });
        let ix = self.docs.len() - 1;
        if lang == "markdown" {
            self.docs[ix].md = match self.settings.markdown_open.as_str() {
                "preview" => MdMode::Preview,
                "split" => MdMode::Split,
                _ => MdMode::Edit,
            };
        }
        self.attach_builtin(ix, cx);
        if colors::supports(lang) {
            self.docs[ix].editor.update(cx, |e, _| e.lsp_mut().document_color_provider = Some(Rc::new(colors::Swatches)));
        }
        self.attach_lsp(ix, cx);
        self.load_git_base(id, cx);
        self.schedule_lint(ix, Duration::ZERO, cx);
        ix
    }

    fn make_editor(&self, lang: &'static str, text: String, window: &mut Window, cx: &mut Context<Self>) -> Entity<EditorState> {
        let s = &self.settings;
        cx.new(|cx| {
            EditorState::new(window, cx)
                .language(lang)
                .line_number(s.line_numbers)
                .indent_guides(s.indent_guides)
                .tab_size(TabSize { tab_size: s.tab_size, hard_tabs: false })
                .soft_wrap(s.word_wrap || lang == "markdown")
                .default_value(text)
        })
    }

    fn editor_subs(&self, id: usize, editor: &Entity<EditorState>, window: &mut Window, cx: &mut Context<Self>) -> Vec<Subscription> {
        vec![
            cx.subscribe_in(editor, window, move |this: &mut Self, _, ev: &InputEvent, window, cx| match ev {
                InputEvent::Change => this.on_doc_changed(id, window, cx),
                // Clicking into an editor in another split (or window) makes it the current tab.
                InputEvent::Focus => this.doc_focused(id, cx),
                _ => {}
            }),
            cx.observe(editor, |_, _, cx| cx.notify()),
        ]
    }

    /// Opens (or reuses) a tab showing a page.
    pub(crate) fn open_page(&mut self, title: String, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.docs.iter().position(|d| d.page.as_ref().is_some_and(|p| p.same(&page))) {
            self.docs[ix].page = Some(page);
            self.docs[ix].page_title = title;
            self.activate(ix, false, window, cx);
            return;
        }
        let editor = cx.new(|cx| EditorState::new(window, cx));
        let id = self.next_doc_id;
        self.next_doc_id += 1;
        self.docs.push(Doc {
            id,
            path: None,
            untitled: 0,
            editor,
            lang: "text",
            saved_hash: 0,
            dirty: false,
            md: MdMode::Edit,
            errors: 0,
            warnings: 0,
            lsp_attached: false,
            snippets: None,
            page: Some(page),
            page_title: title,
            git_base: None,
            gutter: Default::default(),
            gutter_collection: None,
            _gutter_task: None,
            _subs: Vec::new(),
            _autosave: None,
            group: self.active_group,
            detached: None,
        });
        let ix = self.docs.len() - 1;
        self.activate(ix, false, window, cx);
    }

    fn on_doc_changed(&mut self, id: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        if self.docs[ix].is_page() {
            return;
        }
        let text = self.docs[ix].editor.read(cx).value();
        let dirty = hash_text(&text) != self.docs[ix].saved_hash;
        // A snippet was just accepted: put the cursor where its `$0` was.
        if let Some(hits) = self.docs[ix].snippets.clone() {
            let list = hits.lock().unwrap().clone();
            if !list.is_empty() {
                let editor = self.docs[ix].editor.clone();
                let (rope, pos) = {
                    let e = editor.read(cx);
                    (e.text().clone(), e.cursor_position())
                };
                let cur = rope.position_to_offset(&pos);
                let target = list.iter().find_map(|(body, caret)| {
                    let start = cur.checked_sub(body.len())?;
                    (text.get(start..cur) == Some(body.as_str())).then_some(start + caret)
                });
                if let Some(t) = target {
                    hits.lock().unwrap().clear();
                    if t != cur {
                        let p = rope.offset_to_position(t);
                        editor.update(cx, |e, cx| e.set_cursor_position(p, window, cx));
                    }
                }
            }
        }
        let d = &mut self.docs[ix];
        d.dirty = dirty;
        if d.lsp_attached {
            if let (Some(l), Some(p)) = (self.lsp.clone(), d.path.clone()) {
                let uri = lsp::file_uri(&p);
                cx.background_spawn(async move { l.sync(&uri, &text) }).detach();
            }
        }
        if self.docs[ix].lsp_attached {
            self.update_signature_help(ix, window, cx);
        } else {
            self.builtin_diagnostics(ix, cx);
        }
        self.schedule_gutter(id, cx);
        self.schedule_lint(ix, Duration::from_millis(700), cx);
        let d = &mut self.docs[ix];
        if dirty && self.settings.auto_save && d.path.is_some() {
            d._autosave = Some(cx.spawn_in(window, async move |this, cx| {
                smol::Timer::after(Duration::from_millis(1000)).await;
                let _ = this.update_in(cx, |this, window, cx| {
                    if let Some(ix) = this.docs.iter().position(|d| d.id == id) {
                        if let Err(e) = this.write_doc(ix, cx) {
                            window.push_notification(Notification::error(e), cx);
                        }
                    }
                });
            }));
        }
        cx.notify();
    }

    fn activate(&mut self, ix: usize, focus: bool, window: &mut Window, cx: &mut Context<Self>) {
        if ix >= self.docs.len() {
            return;
        }
        self.active = Some(ix);
        let id = self.docs[ix].id;
        let detached = self.docs[ix].detached;
        if detached.is_none() {
            let g = self.docs[ix].group.min(self.groups.len() - 1);
            self.active_group = g;
            self.groups[g] = Some(id);
        }
        if let Some(p) = self.docs[ix].path.clone() {
            let id: SharedString = p.to_string_lossy().to_string().into();
            // Reveal the file in the Explorer.
            let mut changed = false;
            let mut cur = p.parent();
            while let Some(dir) = cur {
                if Some(dir) == self.root.as_deref() {
                    break;
                }
                changed |= self.expanded.insert(dir.to_string_lossy().to_string().into());
                cur = dir.parent();
            }
            if changed {
                let items = to_items(&self.nodes, &self.expanded);
                self.tree.update(cx, |t, cx| t.set_items(items, cx));
            }
            self.tree.update(cx, |t, cx| {
                if let Some(i) = t.index_of(&id) {
                    t.set_selected_index(Some(i), cx);
                    t.scroll_to_item(i, ScrollStrategy::Nearest);
                }
            });
        }
        if focus {
            let ed = self.docs[ix].editor.clone();
            match detached {
                // A tab in its own window: bring that window forward.
                Some(w) => cx.defer(move |cx| {
                    let _ = w.update(cx, |_, window, cx| {
                        window.activate_window();
                        ed.update(cx, |e, cx| e.focus(window, cx));
                    });
                }),
                None if window.window_handle() == self.main_window => ed.update(cx, |e, cx| e.focus(window, cx)),
                None => {
                    let main = self.main_window;
                    cx.defer(move |cx| {
                        let _ = main.update(cx, |_, window, cx| {
                            window.activate_window();
                            ed.update(cx, |e, cx| e.focus(window, cx));
                        });
                    });
                }
            }
        }
        self.save_settings();
        cx.notify();
    }

    fn write_doc(&mut self, ix: usize, cx: &mut Context<Self>) -> Result<(), String> {
        let Some(d) = self.docs.get_mut(ix) else { return Err("no such file".into()) };
        let Some(path) = d.path.clone() else { return Err("the file has no path yet".into()) };
        let text = d.editor.read(cx).value().to_string();
        std::fs::write(&path, &text).map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
        d.saved_hash = hash_text(&text);
        d.dirty = false;
        if let Some(l) = self.lsp.clone() {
            let uri = lsp::file_uri(&path);
            cx.background_spawn(async move { l.did_save(&uri) }).detach();
        }
        cx.notify();
        Ok(())
    }

    fn save(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.docs.get(ix).is_none_or(|d| d.is_page()) {
            return;
        }
        if self.docs.get(ix).is_some_and(|d| d.path.is_some()) {
            match self.stylua_format(ix, window, cx) {
                // StyLua is on for this file.
                Some(text) => {
                    if let Some(text) = text {
                        let ed = self.docs[ix].editor.clone();
                        Self::replace_all_text(&ed, text, window, cx);
                    }
                }
                None if self.settings.format_on_save => {
                    if let Some(text) = self.formatted(ix, cx) {
                        let ed = self.docs[ix].editor.clone();
                        Self::replace_all_text(&ed, text, window, cx);
                    }
                }
                None => {}
            }
            if let Err(e) = self.write_doc(ix, cx) {
                window.push_notification(Notification::error(e), cx);
            } else if self.docs[ix].path.as_deref() == Some(crate::keymap::file().as_path()) {
                // keybindings.json edited by hand: use it now.
                self.keys.overrides = crate::keymap::load();
                crate::keymap::apply(cx);
                window.push_notification(Notification::success("Keyboard shortcuts updated."), cx);
            }
            return;
        }
        // Untitled: ask where.
        let dir = self.root.clone().or_else(dirs::document_dir).unwrap_or_else(|| PathBuf::from("."));
        let rx = cx.prompt_for_new_path(&dir, Some("untitled.luau"));
        let id = self.docs[ix].id;
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(path))) = rx.await else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(ix) = this.docs.iter().position(|d| d.id == id) else { return };
                let lang = language_for(Some(&path));
                this.docs[ix].path = Some(path);
                this.docs[ix].lang = lang;
                this.docs[ix].editor.update(cx, |e, cx| e.set_highlighter(lang, cx));
                if this.write_doc(ix, cx).is_ok() {
                    this.refresh_tree(cx);
                    this.attach_lsp(ix, cx);
                    this.activate(ix, false, window, cx);
                }
            });
        })
        .detach();
    }

    fn close_doc(&mut self, ix: usize, force: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get(ix) else { return };
        if d.dirty && !force {
            let name = d.title();
            let this = cx.entity().downgrade();
            let id = d.id;
            window.open_alert_dialog(cx, move |dialog, _, _| {
                let this = this.clone();
                let this2 = this.clone();
                dialog
                    .title(format!("Save changes to {name}?"))
                    .description("Your changes will be lost if you don't save them.")
                    .confirm()
                    .ok_text("Save")
                    .cancel_text("Don't Save")
                    .on_ok(move |_, window, cx| {
                        let _ = this.update(cx, |this, cx| {
                            if let Some(ix) = this.docs.iter().position(|d| d.id == id) {
                                this.save(ix, window, cx);
                                if !this.docs[ix].dirty {
                                    this.close_doc(ix, true, window, cx);
                                }
                            }
                        });
                        true
                    })
                    .on_cancel(move |_, window, cx| {
                        let _ = this2.update(cx, |this, cx| {
                            if let Some(ix) = this.docs.iter().position(|d| d.id == id) {
                                this.close_doc(ix, true, window, cx);
                            }
                        });
                        true
                    })
            });
            return;
        }
        let d = self.docs.remove(ix);
        if let Some(p) = d.path.as_ref() {
            for l in [self.lsp.clone(), self.ts.clone()].into_iter().flatten() {
                l.close(&lsp::file_uri(p));
            }
            self.closed.retain(|c| c != p);
            self.closed.push(p.clone());
        }
        if self.sig_help.as_ref().is_some_and(|h| h.doc_id == d.id) {
            self.sig_help = None;
        }
        if let Some(w) = d.detached.filter(|w| *w != self.main_window) {
            cx.defer(move |cx| {
                let _ = w.update(cx, |_, window, _| window.remove_window());
            });
        } else {
            self.after_tab_left(d.id, d.group, ix);
        }
        self.active = self.groups[self.active_group].and_then(|id| self.docs.iter().position(|d| d.id == id));
        if let Some(a) = self.active {
            self.activate(a, true, window, cx);
        } else {
            self.focus.focus(window, cx);
        }
        self.save_settings();
        cx.notify();
    }

    fn move_tab(&mut self, from_id: usize, to_id: usize, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(from), Some(to)) = (self.docs.iter().position(|d| d.id == from_id), self.docs.iter().position(|d| d.id == to_id)) else {
            return;
        };
        if from == to {
            return;
        }
        let target_group = self.docs[to].group;
        let d = self.docs.remove(from);
        self.docs.insert(to, d);
        if self.docs[to].group != target_group {
            self.move_to_group(from_id, target_group, window, cx);
            return;
        }
        self.active = self.groups[self.active_group].and_then(|id| self.docs.iter().position(|d| d.id == id));
        self.save_settings();
        cx.notify();
    }

    fn on_reopen_closed(&mut self, _: &ReopenClosedEditor, window: &mut Window, cx: &mut Context<Self>) {
        while let Some(p) = self.closed.pop() {
            if p.is_file() {
                self.open_path(p, true, window, cx);
                return;
            }
        }
    }

    fn on_show_shortcuts(&mut self, _: &ShowShortcuts, window: &mut Window, cx: &mut Context<Self>) {
        self.keys_watch_filter(window, cx);
        self.open_page("Keyboard Shortcuts".into(), Page::Shortcuts, window, cx);
    }

    /// The TypeScript server, for .ts/.tsx/.js docs in a roblox-ts project.
    fn ts_client(&self, d: &Doc) -> Option<Arc<LspClient>> {
        matches!(d.lang, "typescript" | "tsx" | "javascript").then(|| self.ts.clone()).flatten().filter(|c| c.is_ready())
    }

    fn start_ts(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if !tools::is_roblox_ts(&root) || self.ts.is_some() {
            return;
        }
        self.ts_gen += 1;
        let generation = self.ts_gen;
        let (tx, rx) = smol::channel::unbounded::<LspEvent>();
        let settings = self.settings.clone();
        self._tasks.push(cx.spawn(async move |this, cx| {
            while let Ok(ev) = rx.recv().await {
                let ok = this.update(cx, |this, cx| {
                    if this.ts_gen != generation {
                        return;
                    }
                    match ev {
                        LspEvent::Status { detail, .. } => this.ts_detail = detail,
                        other => this.on_lsp_event(other, cx),
                    }
                    cx.notify();
                });
                if ok.is_err() {
                    break;
                }
            }
        }));
        self._tasks.push(cx.spawn_in(window, async move |this, cx| {
            let res = smol::unblock(move || LspClient::start_typescript(root, &settings, tx)).await;
            let _ = this.update_in(cx, |this, _, cx| {
                if this.ts_gen != generation {
                    return;
                }
                match res {
                    Ok(c) => {
                        this.ts = Some(c);
                        for ix in 0..this.docs.len() {
                            this.attach_lsp(ix, cx);
                        }
                    }
                    Err(e) => {
                        this.ts_detail = format!("TypeScript IntelliSense is off: {e}");
                        this.lsp_log.push(format!("[umbra] {e:#}"));
                    }
                }
                cx.notify();
            });
        }));
    }

    fn stop_ts(&mut self) {
        self.ts_gen += 1;
        if let Some(c) = self.ts.take() {
            std::thread::spawn(move || c.shutdown());
        }
    }

    // ----- luau-lsp ----------------------------------------------------------------------

    fn start_lsp(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.stop_lsp(cx);
        let Some(root) = self.root.clone() else { return };
        self.lsp_gen += 1;
        let generation = self.lsp_gen;
        self.lsp_state = LspState::Starting;
        self.lsp_detail = "Starting luau-lsp…".into();
        let (tx, rx) = smol::channel::unbounded::<LspEvent>();
        let settings = self.settings.clone();
        // Status, diagnostics and logs.
        let events = cx.spawn(async move |this, cx| {
            while let Ok(ev) = rx.recv().await {
                if this
                    .update(cx, |this, cx| {
                        if this.lsp_gen == generation {
                            this.on_lsp_event(ev, cx)
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        });
        self._tasks.push(events);
        let start = cx.spawn_in(window, async move |this, cx| {
            let res = smol::unblock(move || LspClient::start(root, &settings, tx)).await;
            let _ = this.update_in(cx, |this, _window, cx| {
                if this.lsp_gen != generation {
                    if let Ok(c) = &res {
                        c.shutdown();
                    }
                    return;
                }
                match res {
                    Ok(client) => {
                        this.lsp = Some(client);
                        for ix in 0..this.docs.len() {
                            this.attach_lsp(ix, cx);
                        }
                    }
                    Err(e) => {
                        this.lsp_state = LspState::Error;
                        this.lsp_detail = format!("luau-lsp couldn't start: {e}");
                        this.lsp_log.push(format!("[umbra] {e:#}"));
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(start);
        cx.notify();
    }

    /// Built-in Roblox API completions and hover, and Umbra's own syntax check, for a Luau doc
    /// that luau-lsp isn't serving (turned off, starting or failed).
    fn attach_builtin(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get_mut(ix) else { return };
        if !d.is_luau() || d.lsp_attached || d.is_page() {
            return;
        }
        let uri = d.path.as_ref().map(|p| lsp::file_uri(p)).unwrap_or_else(|| "untitled:Untitled.luau".into());
        let hits = Arc::new(Mutex::new(Vec::new()));
        d.snippets = Some(hits.clone());
        let provider = crate::roblox_api::provider(uri, " ".repeat(self.settings.tab_size), hits);
        d.editor.update(cx, |e, cx| {
            let lsp = e.lsp_mut();
            lsp.completion_provider = Some(provider.clone());
            lsp.hover_provider = Some(provider);
            lsp.definition_provider = None;
            cx.notify();
        });
        self.builtin_diagnostics(ix, cx);
    }

    fn builtin_diagnostics(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get(ix) else { return };
        if !d.is_luau() || d.lsp_attached {
            return;
        }
        let text = d.editor.read(cx).value().to_string();
        if text.len() > 400_000 {
            return;
        }
        let items: Vec<lsp_types::Diagnostic> = crate::luau_core::analyze(&text)
            .diagnostics
            .into_iter()
            .map(|g| lsp_types::Diagnostic {
                range: lsp_types::Range {
                    start: lsp_types::Position { line: g.range.line, character: g.range.col },
                    end: lsp_types::Position { line: g.range.eline, character: g.range.ecol.max(g.range.col + 1) },
                },
                severity: Some(lsp_types::DiagnosticSeverity::ERROR),
                source: Some("Umbra".into()),
                message: g.message,
                ..Default::default()
            })
            .collect();
        self.apply_diagnostics(ix, items, cx);
    }

    /// Downloads the latest Roblox API dump and docs (Roblox: Update API Data).
    pub(super) fn update_roblox_api(&mut self, announce: bool, window: &mut Window, cx: &mut Context<Self>) {
        if announce {
            window.push_notification("Downloading the latest Roblox API…", cx);
        }
        cx.spawn_in(window, async move |_, cx| {
            let res = smol::unblock(move || crate::roblox_api::update(announce)).await;
            let _ = cx.update(|window, cx| match res {
                Ok((v, counts)) if announce => window.push_notification(Notification::success(format!("Roblox API {v}: {counts}.")), cx),
                Err(e) if announce => window.push_notification(Notification::error(format!("Couldn't update the Roblox API: {e}")), cx),
                _ => {}
            });
        })
        .detach();
    }

    fn stop_lsp(&mut self, cx: &mut Context<Self>) {
        self.lsp_gen += 1;
        self.diags.clear();
        if let Some(l) = self.lsp.take() {
            cx.background_spawn(async move { l.shutdown() }).detach();
        }
        for d in &mut self.docs {
            if d.lsp_attached {
                d.lsp_attached = false;
                d.errors = 0;
                d.warnings = 0;
                d.editor.update(cx, |e, cx| {
                    let lsp = e.lsp_mut();
                    lsp.completion_provider = None;
                    lsp.hover_provider = None;
                    lsp.definition_provider = None;
                    lsp.show_document = None;
                    if let Some(set) = e.diagnostics_mut() {
                        set.clear();
                    }
                    cx.notify();
                });
            }
        }
        // Fall back to the built-in Roblox API.
        for ix in 0..self.docs.len() {
            self.attach_builtin(ix, cx);
        }
        self.lsp_state = LspState::Off;
        self.lsp_detail = if self.settings.luau_lsp {
            "luau-lsp is stopped. Umbra's built-in Roblox API IntelliSense is on.".into()
        } else {
            "luau-lsp is turned off in Settings. Umbra's built-in Roblox API IntelliSense is on.".into()
        };
        cx.notify();
    }

    fn attach_lsp(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.get(ix) else { return };
        let client = if d.is_luau() { self.lsp.clone() } else { self.ts_client(d) };
        let Some(client) = client else { return };
        let Some(d) = self.docs.get_mut(ix) else { return };
        let Some(path) = d.path.clone() else { return };
        if d.lsp_attached {
            return;
        }
        d.lsp_attached = true;
        let uri = lsp::file_uri(&path);
        let hits = Arc::new(Mutex::new(Vec::new()));
        d.snippets = Some(hits.clone());
        let provider = Rc::new(LuauProvider {
            client: client.clone(),
            uri: uri.clone(),
            indent_unit: " ".repeat(self.settings.tab_size),
            snippet_hits: hits,
        });
        let this = cx.entity().downgrade();
        let show: gpui_kit::component::input::ShowDocumentHandler = Rc::new(move |params, window, cx| {
            let Some(target) = lsp::uri_to_path(params.uri.as_str()) else { return false };
            let this = this.clone();
            let sel = params.selection.map(|r| r.start);
            let _ = this.update(cx, |this, cx| {
                if let Some(ix) = this.open_path(target, true, window, cx) {
                    if let Some(pos) = sel {
                        this.docs[ix].editor.update(cx, |e, cx| e.set_cursor_position(pos, window, cx));
                    }
                }
            });
            true
        });
        let text = d.editor.read(cx).value().to_string();
        d.editor.update(cx, |e, cx| {
            let lsp = e.lsp_mut();
            lsp.completion_provider = Some(provider.clone());
            lsp.hover_provider = Some(provider.clone());
            lsp.definition_provider = Some(provider);
            lsp.show_document = Some(show);
            cx.notify();
        });
        let c = client.clone();
        let u = uri.clone();
        cx.background_spawn(async move { c.sync(&u, &text) }).detach();
        if let Some(items) = self.pending_diags.remove(&norm_uri(&uri)) {
            self.apply_diagnostics(ix, items, cx);
        }
    }

    fn on_lsp_event(&mut self, ev: LspEvent, cx: &mut Context<Self>) {
        match ev {
            LspEvent::Status { state, detail } => {
                self.lsp_state = state;
                self.lsp_detail = detail;
            }
            LspEvent::Log(line) => {
                self.lsp_log.extend(line.lines().filter(|l| !l.trim().is_empty()).map(str::to_string));
                let n = self.lsp_log.len();
                if n > 500 {
                    self.lsp_log.drain(..n - 500);
                }
            }
            LspEvent::Diagnostics { uri, items } => {
                if let Some(path) = lsp::uri_to_path(&uri) {
                    if items.is_empty() {
                        self.diags.remove(&path);
                    } else {
                        self.diags.insert(path, items.clone());
                    }
                }
                let key = norm_uri(&uri);
                match self.docs.iter().position(|d| d.lsp_attached && d.path.as_ref().is_some_and(|p| norm_uri(&lsp::file_uri(p)) == key)) {
                    Some(ix) => self.apply_diagnostics(ix, items, cx),
                    None => {
                        self.pending_diags.insert(key, items);
                    }
                }
            }
        }
        cx.notify();
    }

    fn apply_diagnostics(&mut self, ix: usize, items: Vec<lsp_types::Diagnostic>, cx: &mut Context<Self>) {
        // Selene's warnings join them.
        let mut items = items;
        items.extend(self.lint_diags_for(self.docs[ix].path.as_ref()));
        let d = &mut self.docs[ix];
        d.errors = items.iter().filter(|i| i.severity == Some(lsp_types::DiagnosticSeverity::ERROR)).count();
        d.warnings = items.iter().filter(|i| i.severity == Some(lsp_types::DiagnosticSeverity::WARNING)).count();
        let diags: Vec<Diagnostic> = items
            .into_iter()
            .map(|i| {
                let sev = match i.severity {
                    Some(lsp_types::DiagnosticSeverity::ERROR) => DiagnosticSeverity::Error,
                    Some(lsp_types::DiagnosticSeverity::WARNING) => DiagnosticSeverity::Warning,
                    Some(lsp_types::DiagnosticSeverity::INFORMATION) => DiagnosticSeverity::Info,
                    _ => DiagnosticSeverity::Hint,
                };
                let mut diag = Diagnostic::new(i.range.start..i.range.end, i.message).with_severity(sev);
                if let Some(src) = i.source {
                    diag = diag.with_source(src);
                }
                if let Some(code) = i.code {
                    diag = diag.with_code(match code {
                        lsp_types::NumberOrString::Number(n) => n.to_string(),
                        lsp_types::NumberOrString::String(s) => s,
                    });
                }
                diag
            })
            .collect();
        d.editor.update(cx, |e, cx| {
            if let Some(set) = e.diagnostics_mut() {
                set.clear();
                set.extend(diags);
            }
            cx.notify();
        });
    }

    // ----- Rojo --------------------------------------------------------------------------

    fn find_tools(&mut self, _cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let tx = self.events.clone();
        std::thread::spawn(move || {
            let rojo = tools::find("rojo", Some(&root));
            let wally = if root.join("wally.toml").exists() { tools::find("wally", Some(&root)) } else { None };
            let pesde = tools::find("pesde", Some(&root));
            let _ = tx.try_send(AppEvent::Tools { rojo, wally, pesde });
        });
    }

    fn rojo_log(&mut self, line: impl Into<String>) {
        let line: String = line.into();
        for l in line.lines() {
            self.rojo.log.push(l.to_string().into());
        }
        let n = self.rojo.log.len();
        if n > 1000 {
            self.rojo.log.drain(..n - 1000);
        }
        // Follow new lines.
        self.rojo.log_scroll.scroll_to_bottom();
    }

    fn toggle_serve(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.rojo.serve.is_some() {
            self.stop_serve();
            self.rojo_log("[umbra] stopped serving");
            cx.notify();
            return;
        }
        let Some(root) = self.root.clone() else {
            window.push_notification("Open a Rojo project folder first.", cx);
            return;
        };
        let Some(tool) = self.rojo.tool.clone() else {
            self.install_tool("rojo", cx);
            return;
        };
        let Some(project) = lsp::project_file(&root) else {
            window.push_notification(Notification::warning("This folder has no default.project.json."), cx);
            return;
        };
        let child = tools::command(&tool.path)
            .args(["serve", project.as_str()])
            .current_dir(&root)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        match child {
            Ok(mut child) => {
                self.rojo_log(format!("> rojo serve {project}"));
                let tx = self.events.clone();
                if let Some(out) = child.stdout.take() {
                    let tx = tx.clone();
                    std::thread::spawn(move || {
                        use std::io::BufRead;
                        for l in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                            let _ = tx.try_send(AppEvent::RojoLine(l));
                        }
                    });
                }
                if let Some(err) = child.stderr.take() {
                    std::thread::spawn(move || {
                        use std::io::BufRead;
                        for l in std::io::BufReader::new(err).lines().map_while(Result::ok) {
                            let _ = tx.try_send(AppEvent::RojoLine(l));
                        }
                    });
                }
                let child = Arc::new(Mutex::new(child));
                self.rojo.serve = Some(child.clone());
                self.start_rbxtsc(cx);
                let tx = self.events.clone();
                std::thread::spawn(move || {
                    loop {
                        std::thread::sleep(Duration::from_millis(500));
                        let status = child.lock().unwrap().try_wait();
                        match status {
                            Ok(Some(s)) => {
                                let _ = tx.try_send(AppEvent::RojoExit(s.code()));
                                break;
                            }
                            Ok(None) => {}
                            Err(_) => break,
                        }
                    }
                });
            }
            Err(e) => window.push_notification(Notification::error(format!("Couldn't start Rojo: {e}")), cx),
        }
        cx.notify();
    }

    fn stop_serve(&mut self) {
        if let Some(c) = self.rojo.serve.take() {
            tools::kill_tree(&mut c.lock().unwrap());
        }
        self.stop_rbxtsc();
        self.rojo.port = None;
    }

    /// Runs a short rojo/wally command and reports its output in the Rojo panel.
    fn run_task(&mut self, label: &str, program: PathBuf, args: Vec<String>, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if self.rojo.busy.is_some() {
            return;
        }
        self.rojo.busy = Some(label.to_string());
        self.rojo_log(format!("> {} {}", program.file_stem().unwrap_or_default().to_string_lossy(), args.join(" ")));
        let tx = self.events.clone();
        let label = label.to_string();
        std::thread::spawn(move || {
            let out = tools::command(&program).args(&args).current_dir(&root).stdin(std::process::Stdio::null()).output();
            let (ok, output) = match out {
                Ok(o) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
                Err(e) => (false, e.to_string()),
            };
            let _ = tx.try_send(AppEvent::TaskDone { label, ok, output });
        });
        cx.notify();
    }

    fn install_tool(&mut self, tool: &'static str, cx: &mut Context<Self>) {
        if self.rojo.busy.is_some() {
            return;
        }
        self.rojo.busy = Some(format!("Installing {tool}…"));
        self.rojo_log(format!("[umbra] downloading the latest {tool} from GitHub…"));
        let tx = self.events.clone();
        let root = self.root.clone();
        std::thread::spawn(move || {
            let res = tools::install(tool);
            let (ok, output) = match &res {
                Ok(t) => (true, format!("[umbra] installed {tool} {}", t.version)),
                Err(e) => (false, format!("[umbra] couldn't install {tool}: {e}")),
            };
            let _ = tx.try_send(AppEvent::TaskDone { label: format!("install {tool}"), ok, output });
            if let Some(root) = root {
                let rojo = tools::find("rojo", Some(&root));
                let wally = if root.join("wally.toml").exists() { tools::find("wally", Some(&root)) } else { None };
                let pesde = tools::find("pesde", Some(&root));
                let _ = tx.try_send(AppEvent::Tools { rojo, wally, pesde });
            }
        });
        cx.notify();
    }

    fn on_event(&mut self, ev: AppEvent, window: &mut Window, cx: &mut Context<Self>) {
        match ev {
            AppEvent::RojoLine(l) => {
                // "Port:    34872" from Rojo's banner.
                if let Some(rest) = l.trim().strip_prefix("Port:") {
                    self.rojo.port = Some(rest.trim().to_string());
                }
                self.rojo_log(l);
            }
            AppEvent::RojoExit(code) => {
                if self.rojo.serve.take().is_some() {
                    self.rojo_log(format!("[umbra] rojo exited ({})", code.map(|c| c.to_string()).unwrap_or_else(|| "killed".into())));
                    if code != Some(0) {
                        window.push_notification(Notification::error("Rojo stopped. See the Rojo panel for details."), cx);
                    }
                }
                self.rojo.port = None;
            }
            AppEvent::TaskDone { label, ok, output } => {
                self.rojo.busy = None;
                self.rojo_log(output);
                if ok && label == "rojo init" {
                    // rojo init's layout → Umbra's (Shared + Client in ReplicatedStorage).
                    if let Some(root) = self.root.clone() {
                        if let Err(e) = project::umbra_layout_file(&root) {
                            self.rojo_log(format!("[umbra] couldn't apply Umbra's layout: {e}"));
                        }
                        if self.settings.luau_lsp {
                            self.start_lsp(window, cx);
                        }
                        self.git_refresh(cx);
                    }
                }
                if ok && (label == "wally install" || label == "pesde install") {
                    if let Some(root) = self.root.clone() {
                        match project::map_packages(&root) {
                            Ok(added) if !added.is_empty() => {
                                self.rojo_log(format!("[umbra] added {} to the Rojo project", added.join(", ")));
                                window.push_notification(
                                    format!("Added {} to your Rojo project so the packages sync.", added.join(", ")),
                                    cx,
                                );
                            }
                            Err(e) => self.rojo_log(format!("[umbra] couldn't add Packages to the project: {e}")),
                            _ => {}
                        }
                        if let Some(l) = self.lsp.clone() {
                            let p = if label == "pesde install" { root.join("roblox_packages") } else { root.join("Packages") };
                            cx.background_spawn(async move { l.files_changed(&[p]) }).detach();
                        }
                    }
                }
                let msg = if ok { format!("{label}: done") } else { format!("{label} failed. See the Rojo panel.") };
                window.push_notification(if ok { Notification::success(msg) } else { Notification::error(msg) }, cx);
                if label.starts_with("wally")
                    || label.starts_with("pesde")
                    || label.starts_with("rojo build")
                    || label.starts_with("rojo init")
                {
                    self.refresh_tree(cx);
                }
            }
            AppEvent::Tools { rojo, wally, pesde } => {
                let first = !self.rojo.looked;
                self.rojo.tool = rojo;
                self.rojo.wally = wally;
                self.rojo.pesde = pesde;
                self.rojo.looked = true;
                let has_project = self.root.as_ref().and_then(|r| lsp::project_file(r)).is_some();
                if first && self.settings.rojo_auto_start && has_project && self.rojo.tool.is_some() && self.rojo.serve.is_none() {
                    self.rojo_log("[umbra] starting Rojo (Start Rojo Automatically is on)");
                    self.toggle_serve(window, cx);
                }
            }
            AppEvent::Fs(paths) => self.on_fs(paths, window, cx),
            AppEvent::GitStatus(st) => self.on_git_status(*st, cx),
            AppEvent::GitDone { label, ok, output, reload } => {
                self.on_git_done(label, ok, output, window, cx);
                if reload {
                    let paths: Vec<PathBuf> = self.docs.iter().filter_map(|d| d.path.clone()).collect();
                    self.reload_changed(&paths, window, cx);
                    self.refresh_tree(cx);
                }
            }
        }
        cx.notify();
    }

    // ----- Markdown ------------------------------------------------------------------------

    fn toggle_task(editor: &Entity<EditorState>, ev: &TaskToggleEvent, window: &mut Window, cx: &mut App) {
        editor.update(cx, |e, cx| {
            let rope = e.text().clone();
            let r = ev.marker_range();
            let start = rope.offset_to_position(r.start);
            let end = rope.offset_to_position(r.end);
            let new_text = if ev.checked() { "[x]" } else { "[ ]" };
            e.apply_lsp_edits(&vec![lsp_types::TextEdit { range: lsp_types::Range { start, end }, new_text: new_text.into() }], window, cx);
            cx.emit(InputEvent::Change);
            cx.notify();
        });
    }

    // ----- palette -------------------------------------------------------------------------

    fn open_palette(&mut self, mode: PaletteMode, window: &mut Window, cx: &mut Context<Self>) {
        let placeholder = match mode {
            PaletteMode::Files => "Search files by name",
            PaletteMode::Commands => "Type a command",
            PaletteMode::Themes => "Select a color theme",
            PaletteMode::Symbols => "Go to a symbol in this file",
        };
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(placeholder));
        let subs = vec![cx.subscribe_in(&input, window, |this: &mut Self, _, ev: &InputEvent, window, cx| match ev {
            InputEvent::Change => {
                if let Some(p) = &mut this.palette {
                    p.selected = 0;
                }
                this.filter_palette(cx);
            }
            InputEvent::PressEnter { .. } => this.run_palette(window, cx),
            InputEvent::Blur => {}
            _ => {}
        })];
        input.update(cx, |i, cx| i.focus(window, cx));
        self.palette = Some(Palette { mode, input, selected: 0, results: Vec::new(), _subs: subs });
        self.filter_palette(cx);
        cx.notify();
    }

    fn filter_palette(&mut self, cx: &mut Context<Self>) {
        let Some(p) = &self.palette else { return };
        let q = p.input.read(cx).value().to_string();
        let mut scored: Vec<(i64, SharedString, SharedString, usize)> = Vec::new();
        match p.mode {
            PaletteMode::Files => {
                if let Some(root) = &self.root {
                    let mut files = Vec::new();
                    flatten_files(&self.nodes, root, &mut files);
                    for (i, (rel, _)) in files.iter().enumerate() {
                        let name = rel.rsplit('/').next().unwrap_or(rel);
                        if let Some(s) = fuzzy(&q, rel) {
                            let bonus = fuzzy(&q, name).map(|s| s + 50).unwrap_or(0);
                            scored.push((s.max(bonus), name.to_string().into(), rel.clone().into(), i));
                        }
                    }
                }
            }
            PaletteMode::Commands => {
                for (i, c) in commands().iter().enumerate() {
                    if let Some(s) = fuzzy(&q, c.label) {
                        // The shortcut it has now (it may have been changed).
                        let keys = Self::live_keys(&*c.action, cx);
                        scored.push((s, c.label.into(), if keys.is_empty() { SharedString::default() } else { keys.into() }, i));
                    }
                }
            }
            PaletteMode::Symbols => {
                for (i, s) in self.active_symbols(cx).iter().enumerate() {
                    if let Some(sc) = fuzzy(&q, &s.name) {
                        scored.push((sc, format!("{}{}", "  ".repeat(s.depth), s.name).into(), format!("line {}", s.line + 1).into(), i));
                    }
                }
            }
            PaletteMode::Themes => {
                for (i, name) in Self::theme_names(cx).into_iter().enumerate() {
                    if let Some(s) = fuzzy(&q, &name) {
                        let current = if name.as_ref() == self.settings.theme { "current" } else { "" };
                        scored.push((s, name, current.into(), i));
                    }
                }
            }
        }
        if !q.is_empty() {
            scored.sort_by(|a, b| b.0.cmp(&a.0));
        }
        // Every theme stays listed (there are more than 50); other lists show the best 50.
        if !matches!(self.palette.as_ref().map(|p| p.mode), Some(PaletteMode::Themes)) {
            scored.truncate(50);
        }
        if let Some(p) = &mut self.palette {
            p.results = scored.into_iter().map(|(_, a, b, i)| (a, b, i)).collect();
            p.selected = p.selected.min(p.results.len().saturating_sub(1));
        }
        cx.notify();
    }

    fn run_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(p) = self.palette.take() else { return };
        let Some((_, _, i)) = p.results.get(p.selected).cloned() else {
            cx.notify();
            return;
        };
        match p.mode {
            PaletteMode::Files => {
                if let Some(root) = self.root.clone() {
                    let mut files = Vec::new();
                    flatten_files(&self.nodes, &root, &mut files);
                    if let Some((_, path)) = files.get(i) {
                        self.open_path(path.clone(), true, window, cx);
                    }
                }
            }
            PaletteMode::Symbols => {
                if let Some(sym) = self.active_symbols(cx).into_iter().nth(i) {
                    self.reveal_symbol(&sym, window, cx);
                }
            }
            PaletteMode::Themes => {
                if let Some(name) = Self::theme_names(cx).into_iter().nth(i) {
                    self.set_theme(name, cx);
                }
                self.refocus(window, cx);
            }
            PaletteMode::Commands => {
                if let Some(c) = commands().into_iter().nth(i) {
                    self.refocus(window, cx);
                    window.dispatch_action(c.action, cx);
                }
            }
        }
        cx.notify();
    }

    fn refocus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.active.and_then(|i| self.docs.get(i)) {
            Some(d) => {
                let ed = d.editor.clone();
                ed.update(cx, |e, cx| e.focus(window, cx));
            }
            None => self.focus.focus(window, cx),
        }
    }

    // ----- explorer file operations ----------------------------------------------------------

    fn target_dir(&self, cx: &App) -> Option<PathBuf> {
        let root = self.root.clone()?;
        let sel = self.tree.read(cx).selected_entry().map(|e| (PathBuf::from(e.item().id.as_str()), e.is_folder()));
        Some(match sel {
            Some((p, true)) => p,
            Some((p, false)) => p.parent().map(Path::to_path_buf).unwrap_or(root),
            None => root,
        })
    }

    fn prompt_name(
        &mut self,
        title: &str,
        initial: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
        done: impl Fn(&mut Self, String, &mut Window, &mut Context<Self>) + 'static,
    ) {
        let input = cx.new(|cx| InputState::new(window, cx).default_value(initial.to_string()));
        input.update(cx, |i, cx| i.focus(window, cx));
        let this = cx.entity().downgrade();
        let title = title.to_string();
        let done = Rc::new(done);
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let input = input.clone();
            let this = this.clone();
            let done = done.clone();
            dialog.title(title.clone()).child(Input::new(&input)).confirm().on_ok(move |_, window, cx| {
                let name = input.read(cx).value().trim().to_string();
                if name.is_empty() {
                    return false;
                }
                let done = done.clone();
                let _ = this.update(cx, |this, cx| done(this, name, window, cx));
                true
            })
        });
    }

    fn new_entry(&mut self, folder: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(dir) = self.target_dir(cx) else {
            if !folder {
                self.new_untitled(window, cx);
            }
            return;
        };
        let title = if folder { "New folder name" } else { "New file name" };
        self.prompt_name(title, "", window, cx, move |this, name, window, cx| {
            let path = dir.join(&name);
            if path.exists() {
                window.push_notification(Notification::warning(format!("{name} already exists.")), cx);
                return;
            }
            let res = if folder {
                std::fs::create_dir_all(&path)
            } else {
                path.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::write(&path, ""))
            };
            match res {
                Ok(()) => {
                    this.expanded.insert(dir.to_string_lossy().to_string().into());
                    this.refresh_tree(cx);
                    if !folder {
                        this.open_path(path, true, window, cx);
                    }
                }
                Err(e) => window.push_notification(Notification::error(format!("Couldn't create {name}: {e}")), cx),
            }
        });
    }

    fn rename_entry(&mut self, path: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        let old = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        self.prompt_name("Rename", &old, window, cx, move |this, name, window, cx| {
            let Some(parent) = path.parent() else { return };
            let to = parent.join(&name);
            if to == path {
                return;
            }
            if to.exists() {
                window.push_notification(Notification::warning(format!("{name} already exists.")), cx);
                return;
            }
            match std::fs::rename(&path, &to) {
                Ok(()) => {
                    for d in &mut this.docs {
                        if let Some(p) = &d.path {
                            if let Ok(rest) = p.strip_prefix(&path) {
                                d.path = Some(if rest.as_os_str().is_empty() { to.clone() } else { to.join(rest) });
                            }
                        }
                    }
                    this.refresh_tree(cx);
                    this.save_settings();
                }
                Err(e) => window.push_notification(Notification::error(format!("Couldn't rename: {e}")), cx),
            }
        });
    }

    fn delete_entry(&mut self, path: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let this = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let this = this.clone();
            let path = path.clone();
            dialog
                .title(format!("Delete “{name}”?"))
                .description(if cfg!(windows) { "You can restore it from the Recycle Bin." } else { "You can restore it from the Trash." })
                .confirm()
                .ok_text("Delete")
                .ok_variant(gpui_kit::component::button::ButtonVariant::Danger)
                .on_ok(move |_, window, cx| {
                    let res = trash::delete(&path).map_err(|e| std::io::Error::other(e.to_string()));
                    let _ = this.update(cx, |this, cx| match res {
                        Ok(()) => {
                            while let Some(ix) = this.docs.iter().position(|d| d.path.as_ref().is_some_and(|p| p.starts_with(&path))) {
                                this.close_doc(ix, true, window, cx);
                            }
                            this.refresh_tree(cx);
                        }
                        Err(e) => window.push_notification(Notification::error(format!("Couldn't delete: {e}")), cx),
                    });
                    true
                })
        });
    }

    fn new_untitled(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let ix = self.add_doc(None, String::new(), window, cx);
        self.activate(ix, true, window, cx);
    }

    // ----- actions -------------------------------------------------------------------------

    fn on_open_folder(&mut self, _: &OpenFolder, window: &mut Window, cx: &mut Context<Self>) {
        let rx =
            cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some("Open Folder".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(p) = paths.into_iter().next() else { return };
            let _ = this.update_in(cx, |this, window, cx| this.open_folder(p, window, cx));
        })
        .detach();
    }

    fn on_open_file(&mut self, _: &OpenFile, window: &mut Window, cx: &mut Context<Self>) {
        let rx =
            cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some("Open File".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                for p in paths {
                    this.open_path(p, true, window, cx);
                }
            });
        })
        .detach();
    }

    fn on_new_file(&mut self, _: &NewFile, window: &mut Window, cx: &mut Context<Self>) {
        self.new_untitled(window, cx);
    }

    fn on_save(&mut self, _: &Save, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            self.save(ix, window, cx);
        }
    }

    fn on_save_all(&mut self, _: &SaveAll, window: &mut Window, cx: &mut Context<Self>) {
        for ix in 0..self.docs.len() {
            if self.docs[ix].dirty {
                self.save(ix, window, cx);
            }
        }
    }

    fn on_close_tab(&mut self, _: &CloseTab, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            self.close_doc(ix, false, window, cx);
        }
    }

    fn on_close_folder(&mut self, _: &CloseFolder, window: &mut Window, cx: &mut Context<Self>) {
        if self.docs.iter().any(|d| d.dirty) {
            window.push_notification(Notification::warning("Save or close the files with unsaved changes first."), cx);
            return;
        }
        self.docs.clear();
        self.active = None;
        self.close_folder(window, cx);
        self.settings.last_folder = None;
        self.save_settings();
    }

    fn on_next_tab(&mut self, _: &NextTab, window: &mut Window, cx: &mut Context<Self>) {
        self.cycle_tab(1, window, cx);
    }

    fn on_prev_tab(&mut self, _: &PrevTab, window: &mut Window, cx: &mut Context<Self>) {
        self.cycle_tab(-1, window, cx);
    }

    /// The next / previous tab in the current split.
    fn cycle_tab(&mut self, step: isize, window: &mut Window, cx: &mut Context<Self>) {
        let tabs = self.group_tabs(self.active_group);
        let Some(a) = self.active else { return };
        let Some(pos) = tabs.iter().position(|&i| i == a) else { return };
        let n = tabs.len() as isize;
        let next = tabs[((pos as isize + step).rem_euclid(n)) as usize];
        self.activate(next, true, window, cx);
    }

    fn on_quick_open(&mut self, _: &QuickOpen, window: &mut Window, cx: &mut Context<Self>) {
        if self.root.is_none() {
            window.push_notification("Open a folder to search its files.", cx);
            return;
        }
        self.open_palette(PaletteMode::Files, window, cx);
    }

    fn on_command_palette(&mut self, _: &CommandPalette, window: &mut Window, cx: &mut Context<Self>) {
        self.open_palette(PaletteMode::Commands, window, cx);
    }

    fn on_palette_up(&mut self, _: &PaletteUp, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(p) = &mut self.palette {
            p.selected = p.selected.saturating_sub(1);
            cx.notify();
        }
    }

    fn on_palette_down(&mut self, _: &PaletteDown, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(p) = &mut self.palette {
            p.selected = (p.selected + 1).min(p.results.len().saturating_sub(1));
            cx.notify();
        }
    }

    fn on_palette_close(&mut self, _: &PaletteClose, window: &mut Window, cx: &mut Context<Self>) {
        self.palette = None;
        self.refocus(window, cx);
        cx.notify();
    }

    fn on_toggle_sidebar(&mut self, _: &ToggleSidebar, _: &mut Window, cx: &mut Context<Self>) {
        self.settings.sidebar_visible = !self.settings.sidebar_visible;
        self.settings.save();
        cx.notify();
    }

    fn show_panel(&mut self, panel: Panel, cx: &mut Context<Self>) {
        if self.panel == panel && self.settings.sidebar_visible {
            self.settings.sidebar_visible = false;
        } else {
            self.panel = panel;
            self.settings.sidebar_visible = true;
            self.on_panel_shown(cx);
        }
        self.settings.save();
        cx.notify();
    }

    fn on_panel_shown(&mut self, cx: &mut Context<Self>) {
        match self.panel {
            Panel::Git => self.git_refresh(cx),
            Panel::Packages => {
                self.wally_read_deps();
                self.load_package_index(cx);
            }
            _ => {}
        }
    }

    fn focus_panel(&mut self, panel: Panel, window: &mut Window, cx: &mut Context<Self>) {
        self.panel = panel;
        self.settings.sidebar_visible = true;
        self.on_panel_shown(cx);
        match panel {
            Panel::Search => {
                let q = self.search.query.clone();
                // Search for the selected text, like VS Code.
                if let Some(d) = self.active.and_then(|i| self.docs.get(i)) {
                    let sel = d.editor.read(cx).selected_text().to_string();
                    if !sel.is_empty() && !sel.contains('\n') {
                        q.update(cx, |i, cx| i.set_value(sel, window, cx));
                    }
                }
                q.update(cx, |i, cx| i.focus(window, cx));
            }
            Panel::Packages => {
                let q = self.wally.query.clone();
                q.update(cx, |i, cx| i.focus(window, cx));
            }
            Panel::Git => {
                let m = self.git.message.clone();
                m.update(cx, |i, cx| i.focus(window, cx));
            }
            _ => {}
        }
        cx.notify();
    }

    fn on_show_search(&mut self, _: &ShowSearch, window: &mut Window, cx: &mut Context<Self>) {
        self.focus_panel(Panel::Search, window, cx);
    }
    fn on_show_git(&mut self, _: &ShowGit, window: &mut Window, cx: &mut Context<Self>) {
        self.focus_panel(Panel::Git, window, cx);
    }
    fn on_show_packages(&mut self, _: &ShowPackages, window: &mut Window, cx: &mut Context<Self>) {
        self.focus_panel(Panel::Packages, window, cx);
    }
    fn on_toggle_problems(&mut self, _: &ToggleProblems, _: &mut Window, cx: &mut Context<Self>) {
        self.toggle_bottom(bottom::BottomTab::Problems, cx);
    }
    fn on_toggle_panel(&mut self, _: &TogglePanel, window: &mut Window, cx: &mut Context<Self>) {
        if self.bottom.is_some() {
            self.bottom = None;
            window.focus(&self.focus, cx);
        } else if self.last_bottom == bottom::BottomTab::Terminal {
            self.show_terminal(window, cx);
            return;
        } else {
            self.bottom = Some(self.last_bottom);
        }
        cx.notify();
    }

    fn on_show_explorer(&mut self, _: &ShowExplorer, _: &mut Window, cx: &mut Context<Self>) {
        self.panel = Panel::Explorer;
        self.settings.sidebar_visible = true;
        cx.notify();
    }
    fn on_show_rojo(&mut self, _: &ShowRojo, _: &mut Window, cx: &mut Context<Self>) {
        self.panel = Panel::Rojo;
        self.settings.sidebar_visible = true;
        cx.notify();
    }
    fn on_show_settings(&mut self, _: &ShowSettings, _: &mut Window, cx: &mut Context<Self>) {
        self.panel = Panel::Settings;
        self.settings.sidebar_visible = true;
        cx.notify();
    }

    fn zoom(&mut self, delta: f32, cx: &mut Context<Self>) {
        self.settings.font_size = if delta == 0.0 { 14.0 } else { (self.settings.font_size + delta).clamp(8.0, 40.0) };
        self.settings.save();
        self.apply_theme(cx);
        cx.notify();
    }
    fn on_zoom_in(&mut self, _: &ZoomIn, _: &mut Window, cx: &mut Context<Self>) {
        self.zoom(1.0, cx)
    }
    fn on_zoom_out(&mut self, _: &ZoomOut, _: &mut Window, cx: &mut Context<Self>) {
        self.zoom(-1.0, cx)
    }
    fn on_zoom_reset(&mut self, _: &ZoomReset, _: &mut Window, cx: &mut Context<Self>) {
        self.zoom(0.0, cx)
    }

    fn on_md_preview(&mut self, _: &ToggleMarkdownPreview, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(d) = self.active.and_then(|i| self.docs.get_mut(i)) {
            if d.is_markdown() {
                d.md = match d.md {
                    MdMode::Edit => MdMode::Split,
                    MdMode::Split => MdMode::Preview,
                    MdMode::Preview => MdMode::Edit,
                };
                cx.notify();
            }
        }
    }

    fn on_rojo_serve(&mut self, _: &RojoServe, window: &mut Window, cx: &mut Context<Self>) {
        self.toggle_serve(window, cx);
    }

    fn on_rojo_build(&mut self, _: &RojoBuild, window: &mut Window, cx: &mut Context<Self>) {
        let ext = if self.settings.rojo_build_format == "rbxl" { "rbxl" } else { "rbxlx" };
        self.rojo_build(ext, window, cx);
    }

    fn on_rojo_init(&mut self, _: &RojoInit, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(_), Some(tool)) = (self.root.clone(), self.rojo.tool.clone()) else {
            window.push_notification("Rojo isn't available. Install it from the Rojo panel.", cx);
            return;
        };
        self.run_task("rojo init", tool.path, vec!["init".into()], cx);
    }

    fn on_rojo_plugin(&mut self, _: &RojoPlugin, window: &mut Window, cx: &mut Context<Self>) {
        let Some(tool) = self.rojo.tool.clone() else {
            window.push_notification("Install Rojo first (Rojo panel).", cx);
            return;
        };
        self.run_task("rojo plugin install", tool.path, vec!["plugin".into(), "install".into()], cx);
    }

    fn on_wally_install(&mut self, _: &WallyInstall, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if !root.join("wally.toml").exists() {
            window.push_notification("This folder has no wally.toml.", cx);
            return;
        }
        match self.rojo.wally.clone() {
            Some(w) => self.run_task("wally install", w.path, vec!["install".into()], cx),
            None => self.install_tool("wally", cx),
        }
    }

    fn on_pesde_install(&mut self, _: &PesdeInstall, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if !root.join("pesde.toml").exists() {
            window.push_notification("This folder has no pesde.toml. Add a package from the pesde registry to create one.", cx);
            return;
        }
        // pesde refuses to run with an invalid project name: offer to fix it.
        if let Some((cur, why, fix)) = crate::pesde::bad_project_name(&root) {
            let view = cx.entity().downgrade();
            window.open_alert_dialog(cx, move |dialog, _, _| {
                let (view, fix2, root) = (view.clone(), fix.clone(), root.clone());
                dialog
                    .title("Fix the name in pesde.toml?")
                    .description(format!("pesde can't use the project name \"{cur}\": {why}. Change it to \"{fix}\"?"))
                    .confirm()
                    .ok_text("Fix It")
                    .on_ok(move |_, window, cx| {
                        let (fix, root) = (fix2.clone(), root.clone());
                        let _ = view.update(cx, |this, cx| match crate::pesde::set_project_name(&root, &fix) {
                            Ok(()) => {
                                this.reload_changed(&[root.join("pesde.toml")], window, cx);
                                this.on_pesde_install(&PesdeInstall, window, cx);
                            }
                            Err(e) => window.push_notification(Notification::error(e.to_string()), cx),
                        });
                        true
                    })
            });
            return;
        }
        match self.rojo.pesde.clone() {
            Some(p) => self.run_task("pesde install", p.path, vec!["install".into()], cx),
            None => self.install_tool("pesde", cx),
        }
    }

    fn on_restart_lsp(&mut self, _: &RestartLsp, window: &mut Window, cx: &mut Context<Self>) {
        if !self.settings.luau_lsp {
            self.settings.luau_lsp = true;
            self.settings.save();
        }
        self.start_lsp(window, cx);
    }

    fn on_refresh(&mut self, _: &RefreshExplorer, _: &mut Window, cx: &mut Context<Self>) {
        self.refresh_tree(cx);
    }

    fn on_next_theme(&mut self, _: &NextTheme, _: &mut Window, cx: &mut Context<Self>) {
        let names = Self::theme_names(cx);
        if names.is_empty() {
            return;
        }
        let i = names.iter().position(|n| n.as_ref() == self.settings.theme).map(|i| (i + 1) % names.len()).unwrap_or(0);
        self.set_theme(names[i].clone(), cx);
    }

    fn on_pick_theme(&mut self, _: &PickTheme, window: &mut Window, cx: &mut Context<Self>) {
        self.open_palette(PaletteMode::Themes, window, cx);
    }

    fn on_quit(&mut self, _: &Quit, window: &mut Window, cx: &mut Context<Self>) {
        if self.request_close(true, window, cx) {
            cx.quit();
        }
    }

    /// Returns true when the window may close now; otherwise asks about unsaved files first.
    fn request_close(&mut self, quit: bool, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let dirty: Vec<String> = self.docs.iter().filter(|d| d.dirty).map(|d| d.title()).collect();
        if dirty.is_empty() || self.closing {
            self.shutdown();
            self.close_detached_windows(cx);
            return true;
        }
        let this = cx.entity().downgrade();
        let list = if dirty.len() == 1 { dirty[0].clone() } else { format!("{} files", dirty.len()) };
        window.open_dialog(cx, move |dialog, _, cx| {
            let muted = cx.theme().muted_foreground;
            let (a, b) = (this.clone(), this.clone());
            let finish = move |this: &mut Self, window: &mut Window, cx: &mut Context<Self>| {
                this.closing = true;
                this.shutdown();
                this.close_detached_windows(cx);
                if quit {
                    cx.quit();
                } else {
                    window.remove_window();
                }
            };
            dialog
                .w(px(440.))
                .title(format!("Save changes to {list} before closing?"))
                .child(div().text_sm().text_color(muted).child("Unsaved changes are lost if you don't save them."))
                .footer(
                    h_flex()
                        .w_full()
                        .justify_end()
                        .gap_2()
                        .child(Button::new("close-cancel").outline().label("Cancel").on_click(|_, window, cx| window.close_dialog(cx)))
                        .child(Button::new("close-discard").outline().label("Don't Save").on_click(move |_, window, cx| {
                            window.close_dialog(cx);
                            let _ = b.update(cx, |this, cx| finish(this, window, cx));
                        }))
                        .child(Button::new("close-save").primary().label("Save All").on_click(move |_, window, cx| {
                            window.close_dialog(cx);
                            let _ = a.update(cx, |this, cx| {
                                for ix in 0..this.docs.len() {
                                    if this.docs[ix].dirty && this.docs[ix].path.is_some() {
                                        if let Err(e) = this.write_doc(ix, cx) {
                                            window.push_notification(Notification::error(e), cx);
                                        }
                                    }
                                }
                                // Untitled files still need a name: keep the window open for them.
                                if this.docs.iter().any(|d| d.dirty) {
                                    window.push_notification(
                                        Notification::warning("Name and save the untitled files, then close again."),
                                        cx,
                                    );
                                } else {
                                    finish(this, window, cx);
                                }
                            });
                        })),
                )
        });
        false
    }

    // ----- rendering -----------------------------------------------------------------------

    fn render_title_bar(&self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let folder = self.root.as_ref().and_then(|r| r.file_name()).map(|n| n.to_string_lossy().to_string());
        let recent = self.settings.recent_folders.clone();
        let theme = cx.theme();
        let title_fg = umbra_color(&self.settings.theme, "title_bar.foreground").unwrap_or(theme.foreground);
        let weak = cx.entity().downgrade();
        TitleBar::new()
            .on_close_window(move |_, window, cx| {
                if let Some(this) = weak.upgrade() {
                    if this.update(cx, |this, cx| this.request_close(false, window, cx)) {
                        window.remove_window();
                    }
                }
            })
            .child(
                h_flex()
                    .w_full()
                    .gap_1()
                    .pr_2()
                    .text_color(title_fg)
                    .child(
                        h_flex()
                            .gap_1p5()
                            .pr_2()
                            .child(Icon::new(Lucide::Moon).small().text_color(title_fg))
                            .child(div().text_sm().font_weight(FontWeight::SEMIBOLD).child("Umbra")),
                    )
                    .child(Button::new("menu-file").ghost().xsmall().label("File").dropdown_menu(move |menu: PopupMenu, _, _| {
                        let mut m = menu
                            .menu("New File", Box::new(NewFile))
                            .menu("Open File…", Box::new(OpenFile))
                            .menu("Open Folder…", Box::new(OpenFolder))
                            .separator();
                        for f in recent.iter().take(6) {
                            let f = f.clone();
                            m = m.item(PopupMenuItem::new(f.display().to_string()).on_click(move |_, window, cx| {
                                window.dispatch_action(Box::new(OpenRecent { path: f.to_string_lossy().to_string() }), cx);
                            }));
                        }
                        m.separator()
                            .menu("Save", Box::new(Save))
                            .menu("Save All", Box::new(SaveAll))
                            .separator()
                            .menu("Close Editor", Box::new(CloseTab))
                            .menu("Close Folder", Box::new(CloseFolder))
                            .separator()
                            .menu("Quit", Box::new(Quit))
                    }))
                    .child(Button::new("menu-view").ghost().xsmall().label("View").dropdown_menu(|menu: PopupMenu, _, _| {
                        menu.menu("Command Palette…", Box::new(CommandPalette))
                            .menu("Go to File…", Box::new(QuickOpen))
                            .separator()
                            .menu("Explorer", Box::new(ShowExplorer))
                            .menu("Rojo", Box::new(ShowRojo))
                            .menu("Settings", Box::new(ShowSettings))
                            .menu("Toggle Sidebar", Box::new(ToggleSidebar))
                            .separator()
                            .menu("Terminal", Box::new(ToggleTerminal))
                            .menu("New Terminal", Box::new(NewTerminal))
                            .menu("Problems", Box::new(ToggleProblems))
                            .menu("Package Explorer", Box::new(OpenPackageExplorer))
                            .separator()
                            .menu("Markdown Preview", Box::new(ToggleMarkdownPreview))
                            .separator()
                            .menu("Zoom In", Box::new(ZoomIn))
                            .menu("Zoom Out", Box::new(ZoomOut))
                            .menu("Reset Zoom", Box::new(ZoomReset))
                    }))
                    .child(Button::new("menu-rojo").ghost().xsmall().label("Rojo").dropdown_menu(|menu: PopupMenu, _, _| {
                        menu.menu("Start / Stop Serving", Box::new(RojoServe))
                            .menu("Build Place File", Box::new(RojoBuild))
                            .menu("Install Studio Plugin", Box::new(RojoPlugin))
                            .separator()
                            .menu("Wally: Install Packages", Box::new(WallyInstall))
                            .separator()
                            .menu("Restart luau-lsp", Box::new(RestartLsp))
                    }))
                    .child(div().flex_1())
                    .child(
                        div()
                            .id("title-search")
                            .flex()
                            .items_center()
                            .gap_2()
                            .w(px(360.))
                            .h(px(24.))
                            .px_2()
                            .rounded(theme.radius)
                            .border_1()
                            .border_color(theme.border)
                            .bg(theme.secondary)
                            .text_xs()
                            .text_color(theme.muted_foreground)
                            .cursor_pointer()
                            .child(Icon::new(Lucide::Search).xsmall())
                            .child(folder.clone().map(|f| format!("Search {f}")).unwrap_or_else(|| "Umbra".into()))
                            .on_click(|_, window, cx| window.dispatch_action(Box::new(QuickOpen), cx)),
                    )
                    .child(div().flex_1()),
            )
    }

    fn activity_button(&self, id: &'static str, icon: Lucide, panel: Panel, tip: &'static str, cx: &mut Context<Self>) -> impl IntoElement {
        let active = self.panel == panel && self.settings.sidebar_visible;
        let theme = cx.theme();
        let on = umbra_color(&self.settings.theme, "activity_bar.foreground").unwrap_or(theme.foreground);
        let off = umbra_color(&self.settings.theme, "activity_bar.inactive_foreground").unwrap_or(theme.muted_foreground);
        div()
            .id(id)
            .w_full()
            .h(px(44.))
            .flex()
            .items_center()
            .justify_center()
            .border_l_2()
            .border_color(if active { on } else { theme.transparent })
            .text_color(if active { on } else { off })
            .hover(|s| s.text_color(on))
            .cursor_pointer()
            .child(Icon::new(icon).size(px(22.)))
            .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip).build(window, cx))
            .on_click(cx.listener(move |this, _, _, cx| this.show_panel(panel, cx)))
    }

    /// The Source Control button, with a badge counting changed files.
    fn git_activity_button(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let n = self.git.status.staged.len() + self.git.status.changes.len() + self.git.status.conflicts.len();
        let theme = cx.theme().clone();
        div().relative().child(self.activity_button("act-git", Lucide::GitBranch, Panel::Git, "Source Control (Ctrl+Shift+G)", cx)).when(
            n > 0,
            |el| {
                el.child(
                    div()
                        .absolute()
                        .top(px(24.))
                        .right(px(8.))
                        .min_w(px(16.))
                        .h(px(16.))
                        .px_1()
                        .rounded_full()
                        .bg(theme.primary)
                        .text_color(theme.primary_foreground)
                        .text_size(px(10.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(if n > 99 { "99+".to_string() } else { n.to_string() }),
                )
            },
        )
    }

    fn render_activity_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        // Same see-through amount as the title bar in the glass look.
        let bg = umbra_color(&self.settings.theme, "activity_bar.background")
            .map(|c| Hsla { a: theme.title_bar.a, ..c })
            .unwrap_or(theme.title_bar);
        v_flex()
            .w(px(48.))
            .h_full()
            .flex_none()
            .bg(bg)
            .border_r_1()
            .border_color(theme.border)
            .child(self.activity_button("act-explorer", Lucide::Files, Panel::Explorer, "Explorer (Ctrl+Shift+E)", cx))
            .child(self.activity_button("act-search", Lucide::Search, Panel::Search, "Search (Ctrl+Shift+F)", cx))
            .child(self.git_activity_button(cx))
            .child(self.activity_button("act-packages", Lucide::Package, Panel::Packages, "Packages (Ctrl+Shift+X)", cx))
            .child(self.activity_button("act-rojo", Lucide::Boxes, Panel::Rojo, "Rojo (Ctrl+Shift+R)", cx))
            .child(div().flex_1())
            .child(self.activity_button("act-settings", Lucide::Settings, Panel::Settings, "Settings (Ctrl+,)", cx))
    }

    fn panel_header(title: &str, cx: &App) -> Div {
        h_flex()
            .h(px(35.))
            .px_3()
            .flex_none()
            .justify_between()
            .text_xs()
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(cx.theme().muted_foreground)
            .child(title.to_uppercase())
    }

    fn render_explorer(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let Some(root) = &self.root else {
            return v_flex()
                .size_full()
                .child(Self::panel_header("Explorer", cx))
                .child(
                    v_flex().p_4().gap_3().text_sm().text_color(theme.muted_foreground).child("You have not opened a folder yet.").child(
                        Button::new("explorer-open")
                            .primary()
                            .small()
                            .label("Open Folder")
                            .on_click(|_, window, cx| window.dispatch_action(Box::new(OpenFolder), cx)),
                    ),
                )
                .into_any_element();
        };
        let name = root.file_name().map(|n| n.to_string_lossy().to_uppercase()).unwrap_or_default();
        let view = cx.entity();
        let active_path: Option<SharedString> =
            self.active.and_then(|i| self.docs.get(i)).and_then(|d| d.path.as_ref()).map(|p| p.to_string_lossy().to_string().into());
        let dirty: HashSet<SharedString> =
            self.docs.iter().filter(|d| d.dirty).filter_map(|d| d.path.as_ref().map(|p| p.to_string_lossy().to_string().into())).collect();
        let errors: HashMap<SharedString, (usize, usize)> = self
            .docs
            .iter()
            .filter(|d| d.errors + d.warnings > 0)
            .filter_map(|d| d.path.as_ref().map(|p| (p.to_string_lossy().to_string().into(), (d.errors, d.warnings))))
            .collect();
        let (git_marks, git_ignored) =
            if self.settings.git_decorations { (self.git.marks.clone(), self.git.ignored.clone()) } else { Default::default() };
        let view2 = view.clone();
        v_flex()
            .size_full()
            .child(
                Self::panel_header("Explorer", cx).child(
                    h_flex()
                        .gap_0p5()
                        .child(
                            Button::new("ex-new-file")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::FilePlus)
                                .tooltip("New File")
                                .on_click(cx.listener(|this, _, window, cx| this.new_entry(false, window, cx))),
                        )
                        .child(
                            Button::new("ex-new-folder")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::FolderPlus)
                                .tooltip("New Folder")
                                .on_click(cx.listener(|this, _, window, cx| this.new_entry(true, window, cx))),
                        )
                        .child(
                            Button::new("ex-refresh")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::RefreshCw)
                                .tooltip("Refresh")
                                .on_click(cx.listener(|this, _, _, cx| this.refresh_tree(cx))),
                        )
                        .child(
                            Button::new("ex-collapse").ghost().xsmall().icon(Lucide::ListCollapse).tooltip("Collapse Folders").on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.expanded.clear();
                                    let items = to_items(&this.nodes, &this.expanded);
                                    this.tree.update(cx, |t, cx| t.set_items(items, cx));
                                }),
                            ),
                        ),
                ),
            )
            .child(div().px_3().pb_1().text_xs().font_weight(FontWeight::BOLD).text_color(theme.sidebar_foreground).child(name))
            .child(
                tree(&self.tree, move |ix, entry, selected, _window, cx| {
                    let item = entry.item();
                    let theme = cx.theme();
                    let is_active = active_path.as_ref() == Some(&item.id);
                    let icon = if entry.is_folder() {
                        Icon::new(if entry.is_expanded() { Lucide::FolderOpen } else { Lucide::Folder }).text_color(theme.muted_foreground)
                    } else {
                        Icon::new(file_icon(&item.label)).text_color(theme.muted_foreground)
                    };
                    let (e, w) = errors.get(&item.id).copied().unwrap_or((0, 0));
                    let mark = git_marks.get(&item.id).copied();
                    let ignored = mark.is_none() && git::is_ignored(&git_ignored, &item.id);
                    let label_color = if e > 0 {
                        theme.red
                    } else if w > 0 {
                        theme.yellow
                    } else if let Some(m) = mark {
                        git::mark_color(m, theme)
                    } else if ignored {
                        theme.muted_foreground.opacity(0.6)
                    } else {
                        theme.sidebar_foreground
                    };
                    let letter = mark.filter(|_| !entry.is_folder()).map(|m| if m == '!' { 'C' } else { m });
                    let is_dirty = dirty.contains(&item.id);
                    let path = PathBuf::from(item.id.as_str());
                    let folder = entry.is_folder();
                    let view = view.clone();
                    ListItem::new(ix)
                        .w_full()
                        .rounded(px(0.))
                        .py_0()
                        .h(px(22.))
                        .px_2()
                        .pl(px(12.) * entry.depth() + px(8.))
                        .selected(selected || is_active)
                        .child(
                            h_flex()
                                .gap_1p5()
                                .w_full()
                                .text_color(label_color)
                                .child(icon.small())
                                .child(div().flex_1().overflow_hidden().text_ellipsis().whitespace_nowrap().child(item.label.clone()))
                                .when(e + w > 0, |el| el.child(div().text_xs().child(format!("{}", e + w))))
                                .when_some(letter, |el, l| el.child(div().w(px(10.)).text_xs().child(l.to_string())))
                                .when(mark.is_some() && entry.is_folder(), |el| el.child(div().size(px(5.)).rounded_full().bg(label_color)))
                                .when(is_dirty, |el| el.child(div().size(px(7.)).rounded_full().bg(theme.foreground))),
                        )
                        .on_click(move |ev, window, cx| {
                            if folder {
                                return;
                            }
                            let path = path.clone();
                            let double = ev.click_count() > 1;
                            view.update(cx, |this, cx| {
                                this.open_path(path, double, window, cx);
                            });
                        })
                })
                .context_menu(move |_ix, entry, menu, _window, _cx| {
                    let path = PathBuf::from(entry.item().id.as_str());
                    let folder = entry.is_folder();
                    let v1 = view2.clone();
                    let v2 = view2.clone();
                    let v3 = view2.clone();
                    let v4 = view2.clone();
                    let (p1, p2, p3, p4) = (path.clone(), path.clone(), path.clone(), path.clone());
                    let menu = if folder {
                        menu.item(PopupMenuItem::new("New File…").on_click(move |_, window, cx| {
                            let p = p1.clone();
                            v1.update(cx, |this, cx| {
                                this.tree.update(cx, |t, cx| {
                                    if let Some(i) = t.index_of(&p.to_string_lossy().to_string().into()) {
                                        t.set_selected_index(Some(i), cx)
                                    }
                                });
                                this.new_entry(false, window, cx)
                            });
                        }))
                        .separator()
                    } else {
                        menu.item(PopupMenuItem::new("Open").on_click(move |_, window, cx| {
                            let p = p1.clone();
                            v1.update(cx, |this, cx| {
                                this.open_path(p, true, window, cx);
                            });
                        }))
                        .separator()
                    };
                    menu.item(PopupMenuItem::new("Rename…").on_click(move |_, window, cx| {
                        let p = p2.clone();
                        v2.update(cx, |this, cx| this.rename_entry(p, window, cx));
                    }))
                    .item(PopupMenuItem::new("Delete").danger().on_click(move |_, window, cx| {
                        let p = p3.clone();
                        v3.update(cx, |this, cx| this.delete_entry(p, window, cx));
                    }))
                    .separator()
                    .item(PopupMenuItem::new("Reveal in File Explorer").on_click(move |_, _, cx| {
                        cx.reveal_path(&p4);
                    }))
                    .item(PopupMenuItem::new("Copy Path").on_click(move |_, _, cx| {
                        let _ = &v4;
                        cx.write_to_clipboard(ClipboardItem::new_string(path.display().to_string()));
                    }))
                })
                .flex_1()
                .text_sm(),
            )
            .when(self.active_editor().is_some(), |el| el.child(self.render_outline(cx)))
            .into_any_element()
    }

    fn render_rojo(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let root = self.root.clone();
        let project = root.as_ref().and_then(|r| lsp::project_file(r));
        let serving = self.rojo.serve.is_some();
        let busy = self.rojo.busy.clone();
        let row = |label: &str, value: String| {
            h_flex()
                .justify_between()
                .gap_2()
                .text_xs()
                .child(div().text_color(theme.muted_foreground).child(label.to_string()))
                .child(div().overflow_hidden().text_ellipsis().child(value))
        };
        let mut body = v_flex().px_3().gap_2().text_sm();
        if root.is_none() {
            body = body.child(div().text_color(theme.muted_foreground).child("Open a Rojo project folder to sync it with Roblox Studio."));
        } else {
            let tool_text = match (&self.rojo.tool, self.rojo.looked) {
                (Some(t), _) => format!("{} ({})", t.version, t.source),
                (None, true) => "not found".into(),
                (None, false) => "looking…".into(),
            };
            body = body.child(row("Rojo", tool_text)).child(row("Project", project.clone().unwrap_or_else(|| "none".into()))).child(row(
                "Status",
                if serving {
                    match &self.rojo.port {
                        Some(p) => format!("serving on localhost:{p}"),
                        None => "starting…".into(),
                    }
                } else {
                    "stopped".into()
                },
            ));
            if self.rojo.tool.is_none() && self.rojo.looked {
                body = body.child(
                    Button::new("rojo-install")
                        .primary()
                        .small()
                        .w_full()
                        .label("Install Rojo")
                        .loading(busy.is_some())
                        .on_click(cx.listener(|this, _, _, cx| this.install_tool("rojo", cx))),
                );
            } else if project.is_none() && self.rojo.tool.is_some() {
                body = body.child(div().text_xs().text_color(theme.muted_foreground).child(
                    "This folder has no Rojo project. Create one with Shared and Client in ReplicatedStorage and Server in ServerScriptService.",
                ))
                .child(
                    Button::new("rojo-init")
                        .primary()
                        .small()
                        .w_full()
                        .icon(Lucide::FolderPlus)
                        .label("New Rojo Project")
                        .loading(busy.as_deref() == Some("rojo init"))
                        .disabled(busy.is_some())
                        .on_click(|_, window, cx| window.dispatch_action(Box::new(RojoInit), cx)),
                );
            } else {
                body = body
                    .child(
                        Button::new("rojo-serve")
                            .when(serving, |b| b.danger())
                            .when(!serving, |b| b.primary())
                            .small()
                            .w_full()
                            .icon(if serving { Lucide::CircleStop } else { Lucide::Play })
                            .label(if serving { "Stop Serving" } else { "Start Serving" })
                            .disabled(project.is_none() || self.rojo.tool.is_none())
                            .on_click(cx.listener(|this, _, window, cx| this.toggle_serve(window, cx))),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .child({
                                let view = cx.entity().downgrade();
                                Button::new("rojo-build").outline().small().flex_1().label("Build…").disabled(busy.is_some()).dropdown_menu(
                                    move |menu: PopupMenu, _, _| {
                                        let (v1, v2, v3) = (view.clone(), view.clone(), view.clone());
                                        menu.item(PopupMenuItem::new("Build Place (.rbxlx, XML)").on_click(move |_, window, cx| {
                                            let _ = v1.update(cx, |this, cx| this.rojo_build("rbxlx", window, cx));
                                        }))
                                        .item(PopupMenuItem::new("Build Place (.rbxl, binary)").on_click(move |_, window, cx| {
                                            let _ = v2.update(cx, |this, cx| this.rojo_build("rbxl", window, cx));
                                        }))
                                        .separator()
                                        .item(
                                            PopupMenuItem::new("Generate sourcemap.json").on_click(move |_, window, cx| {
                                                let _ = v3.update(cx, |this, cx| this.rojo_sourcemap(window, cx));
                                            }),
                                        )
                                    },
                                )
                            })
                            .child(
                                Button::new("rojo-plugin")
                                    .outline()
                                    .small()
                                    .flex_1()
                                    .label("Studio Plugin")
                                    .disabled(busy.is_some())
                                    .on_click(|_, window, cx| window.dispatch_action(Box::new(RojoPlugin), cx)),
                            ),
                    );
            }
            if root.as_ref().is_some_and(|r| r.join("pesde.toml").exists()) {
                body = body.child(
                    Button::new("pesde-install")
                        .outline()
                        .small()
                        .w_full()
                        .icon(Lucide::Package)
                        .label(if self.rojo.pesde.is_some() { "pesde Install" } else { "Install pesde" })
                        .loading(busy.as_deref().is_some_and(|b| b.contains("pesde")))
                        .on_click(|_, window, cx| window.dispatch_action(Box::new(PesdeInstall), cx)),
                );
            }
            if root.as_ref().is_some_and(|r| r.join("wally.toml").exists()) {
                body = body.child(
                    Button::new("wally-install")
                        .outline()
                        .small()
                        .w_full()
                        .icon(Lucide::Package)
                        .label(if self.rojo.wally.is_some() { "Wally Install" } else { "Install Wally" })
                        .loading(busy.as_deref().is_some_and(|b| b.contains("wally")))
                        .on_click(|_, window, cx| window.dispatch_action(Box::new(WallyInstall), cx)),
                );
            }
            if let Some(b) = &busy {
                body = body.child(div().text_xs().text_color(theme.muted_foreground).child(format!("Running: {b}")));
            }
            if project.is_some() && self.rojo.tool.is_some() {
                body = body.child(self.render_sync_card(cx));
            }
            body = body
                .child(self.setting_switch("rojo-auto", "Start Rojo automatically", self.settings.rojo_auto_start, cx, |this, v, _, _| {
                    this.settings.rojo_auto_start = v
                }))
                .when(root.as_ref().is_some_and(|r| tools::is_roblox_ts(r)), |el| {
                    el.child(self.setting_switch(
                        "rojo-rbxtsc",
                        "Run rbxtsc -w with Rojo",
                        self.settings.rojo_with_rbxtsc,
                        cx,
                        |this, v, _, cx| {
                            this.settings.rojo_with_rbxtsc = v;
                            if !v {
                                this.stop_rbxtsc();
                            } else if this.rojo.serve.is_some() {
                                this.start_rbxtsc(cx);
                            }
                        },
                    ))
                    .child(div().text_xs().text_color(theme.muted_foreground).child(
                        if self.syncback.rbxtsc.is_some() {
                            "roblox-ts compiler: watching"
                        } else if self.settings.rojo_with_rbxtsc {
                            "roblox-ts compiler: starts with Rojo"
                        } else {
                            "roblox-ts compiler: off"
                        },
                    ))
                });
        }
        let log = self.rojo.log.clone();
        v_flex()
            .size_full()
            .child(Self::panel_header("Rojo", cx))
            .child(div().id("rojo-body").flex_shrink(1.).min_h(px(120.)).overflow_y_scroll().pb_2().child(body))
            .child(Self::panel_header("Output", cx).mt_2())
            .child(
                div()
                    .id("rojo-log")
                    .track_scroll(&self.rojo.log_scroll)
                    .flex_1()
                    .min_h(px(120.))
                    .mx_2()
                    .mb_2()
                    .p_2()
                    .rounded(theme.radius)
                    .bg(theme.background)
                    .border_1()
                    .border_color(theme.border)
                    .overflow_y_scroll()
                    .font_family(theme.mono_font_family.clone())
                    .text_xs()
                    .children(log.into_iter().map(|l| div().child(l))),
            )
            .into_any_element()
    }

    fn setting_switch(
        &self,
        id: &'static str,
        label: &'static str,
        on: bool,
        cx: &mut Context<Self>,
        f: fn(&mut Self, bool, &mut Window, &mut Context<Self>),
    ) -> impl IntoElement {
        h_flex().gap_2().justify_between().text_sm().child(div().flex_1().min_w_0().child(label)).child(
            Switch::new(id).small().checked(on).on_click(cx.listener(move |this, checked: &bool, window, cx| {
                f(this, *checked, window, cx);
                this.settings.save();
                cx.notify();
            })),
        )
    }

    fn setting_stepper(
        &self,
        id: &'static str,
        label: &str,
        value: String,
        cx: &mut Context<Self>,
        f: fn(&mut Self, f32, &mut Context<Self>),
    ) -> impl IntoElement {
        h_flex().justify_between().text_sm().child(label.to_string()).child(
            h_flex()
                .gap_1()
                .child(
                    Button::new((id, 0usize))
                        .outline()
                        .xsmall()
                        .icon(Lucide::Minus)
                        .on_click(cx.listener(move |this, _, _, cx| f(this, -1.0, cx))),
                )
                .child(div().w(px(36.)).text_center().child(value))
                .child(
                    Button::new((id, 1usize))
                        .outline()
                        .xsmall()
                        .icon(Lucide::Plus)
                        .on_click(cx.listener(move |this, _, _, cx| f(this, 1.0, cx))),
                ),
        )
    }

    fn setting_choice(
        &self,
        id: &'static str,
        label: &str,
        options: &'static [(&'static str, &'static str)],
        value: &str,
        cx: &mut Context<Self>,
        f: fn(&mut Self, &str, &mut Window, &mut Context<Self>),
    ) -> impl IntoElement {
        let v = cx.entity().downgrade();
        let shown = options.iter().find(|(k, _)| *k == value).map(|(_, l)| *l).unwrap_or(options[0].1);
        let value = value.to_string();
        h_flex().justify_between().text_sm().child(label.to_string()).child(Button::new(id).outline().xsmall().label(shown).dropdown_menu(
            move |menu: PopupMenu, _, _| {
                let mut m = menu;
                for (k, l) in options {
                    let v = v.clone();
                    m = m.item(PopupMenuItem::new(*l).checked(*k == value).on_click(move |_, window, cx| {
                        let _ = v.update(cx, |this, cx| {
                            f(this, k, window, cx);
                            this.settings.save();
                            cx.notify();
                        });
                    }));
                }
                m
            },
        ))
    }

    fn terminal_shell_setting(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let v = cx.entity().downgrade();
        let current = self.settings.terminal_shell.clone();
        let shells = crate::terminal::shells();
        let shown = if current.trim().is_empty() {
            format!("Default ({})", shells.first().map(|s| s.label.as_str()).unwrap_or("sh"))
        } else {
            current.clone()
        };
        h_flex().justify_between().text_sm().child("Shell").child(Button::new("s-shell").outline().xsmall().label(shown).dropdown_menu(
            move |menu: PopupMenu, _, _| {
                let mut m = menu;
                let mut choices = vec![String::new()];
                choices.extend(shells.iter().map(|s| s.label.clone()));
                for choice in choices {
                    let label = if choice.is_empty() { "Default".to_string() } else { choice.clone() };
                    let v = v.clone();
                    m = m.item(PopupMenuItem::new(label).checked(choice == current).on_click(move |_, _, cx| {
                        let choice = choice.clone();
                        let _ = v.update(cx, |this, cx| {
                            this.settings.terminal_shell = choice;
                            this.settings.save();
                            cx.notify();
                        });
                    }));
                }
                m
            },
        ))
    }

    fn render_settings(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let themes = Self::theme_names(cx);
        let current = self.settings.theme.clone();
        let view = cx.entity().downgrade();
        let sm = self.lsp.as_ref().map(|l| l.sourcemap.lock().unwrap().clone());
        let lsp_color = match self.lsp_state {
            LspState::Ready => theme.green,
            LspState::Error => theme.red,
            LspState::Starting => theme.yellow,
            LspState::Off => theme.muted_foreground,
        };
        let section = |t: &str| {
            div().pt_4().pb_1().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(theme.muted_foreground).child(t.to_uppercase())
        };
        let hint = |t: &str| div().text_xs().text_color(theme.muted_foreground).child(t.to_string());
        let api = crate::roblox_api::api();
        let font = if self.settings.font_family.trim().is_empty() { "Default".to_string() } else { self.settings.font_family.clone() };
        v_flex()
            .size_full()
            .child(Self::panel_header("Settings", cx))
            .child(
                v_flex()
                    .id("settings-scroll")
                    .flex_1()
                    .overflow_y_scroll()
                    .px_3()
                    .pb_6()
                    .gap_2()
                    // ----- Appearance
                    .child(section("Appearance"))
                    .child(h_flex().justify_between().text_sm().child("Color theme").child(
                        Button::new("theme-pick").outline().xsmall().label(current.clone()).dropdown_menu(move |menu: PopupMenu, _, _| {
                            let mut m = menu.scrollable(true).max_h(px(420.));
                            let mut last = None;
                            for name in &themes {
                                let g = crate::themes::group(name);
                                if last != Some(g) {
                                    if last.is_some() {
                                        m = m.separator();
                                    }
                                    m = m.label(g.label());
                                    last = Some(g);
                                }
                                let view = view.clone();
                                let n = name.clone();
                                m = m.item(PopupMenuItem::new(name.clone()).checked(name.as_ref() == current).on_click(move |_, _, cx| {
                                    let n = n.clone();
                                    let _ = view.update(cx, |this, cx| this.set_theme(n, cx));
                                }));
                            }
                            m
                        }),
                    ))
                    .child(
                        h_flex()
                            .gap_2()
                            .child(
                                Button::new("open-theme-editor")
                                    .outline()
                                    .xsmall()
                                    .icon(Lucide::Paintbrush)
                                    .label("Theme Editor…")
                                    .on_click(cx.listener(|this, _, window, cx| this.open_theme_editor(window, cx))),
                            )
                            .child(div().flex_1().min_w_0().child(hint(if self.settings.glass { "Glass look is on." } else { "Colors, VS Code themes, glass look." }))),
                    )
                    .child(self.setting_stepper("fs", "Editor font size", format!("{}", self.settings.font_size as i32), cx, |this, d, cx| this.zoom(d, cx)))
                    .child(self.setting_stepper("ufs", "Interface font size", format!("{}", self.settings.ui_font_size as i32), cx, |this, d, cx| {
                        this.settings.ui_font_size = (this.settings.ui_font_size + d).clamp(11.0, 22.0);
                        this.settings.save();
                        this.apply_theme(cx);
                        cx.notify();
                    }))
                    .child(h_flex().justify_between().text_sm().child("Editor font").child(Button::new("font-fam").outline().xsmall().label(font).on_click(
                        cx.listener(|this, _, window, cx| {
                            let cur = this.settings.font_family.clone();
                            this.prompt_name("Editor font (an installed font, e.g. Cascadia Code, JetBrains Mono; empty for the default)", &cur, window, cx, |this, name, _, cx| {
                                this.settings.font_family = name.trim().to_string();
                                this.settings.save();
                                this.apply_theme(cx);
                                cx.notify();
                            });
                        }),
                    )))
                    .child(self.setting_switch("s-lig", "Font ligatures", self.settings.font_ligatures, cx, |this, v, _, _| this.settings.font_ligatures = v))
                    .child(self.setting_switch("s-crumbs", "Breadcrumbs", self.settings.breadcrumbs, cx, |this, v, _, _| this.settings.breadcrumbs = v))
                    .child(self.setting_switch("s-splash", "Loading screen when Umbra starts", self.settings.splash, cx, |this, v, _, _| this.settings.splash = v))
                    // ----- Editor
                    .child(section("Editor"))
                    .child(self.setting_stepper("tab", "Tab size", format!("{}", self.settings.tab_size), cx, |this, d, cx| {
                        this.settings.tab_size = (this.settings.tab_size as f32 + d).clamp(1.0, 8.0) as usize;
                        this.settings.save();
                        let ts = this.settings.tab_size;
                        for doc in &this.docs {
                            doc.editor.update(cx, |e, cx| {
                                e.set_tab_size(TabSize { tab_size: ts, hard_tabs: false }, cx);
                            });
                        }
                        cx.notify();
                    }))
                    .child(self.setting_switch("s-wrap", "Word wrap", self.settings.word_wrap, cx, |this, v, window, cx| {
                        this.settings.word_wrap = v;
                        for d in &this.docs {
                            let md = d.is_markdown();
                            d.editor.update(cx, |e, cx| e.set_soft_wrap(v || md, window, cx));
                        }
                    }))
                    .child(self.setting_switch("s-lines", "Line numbers", self.settings.line_numbers, cx, |this, v, window, cx| {
                        this.settings.line_numbers = v;
                        for d in &this.docs {
                            d.editor.update(cx, |e, cx| e.set_line_number(v, window, cx));
                        }
                    }))
                    .child(self.setting_switch("s-guides", "Indent guides", self.settings.indent_guides, cx, |this, v, _window, _cx| {
                        this.settings.indent_guides = v;
                    }))
                    .child(self.setting_switch("s-fmt", "Format on save", self.settings.format_on_save, cx, |this, v, _, _| this.settings.format_on_save = v))
                    .child(self.setting_switch("s-autosave", "Auto save", self.settings.auto_save, cx, |this, v, _, _| this.settings.auto_save = v))
                    .child(self.setting_choice(
                        "md-open",
                        "Markdown files open as",
                        &[("edit", "Text"), ("preview", "Preview"), ("split", "Text + Preview")],
                        &self.settings.markdown_open,
                        cx,
                        |this, v, _, _| this.settings.markdown_open = v.to_string(),
                    ))
                    .child(self.setting_switch(
                        "s-restore",
                        "Reopen last folder and tabs",
                        self.settings.restore_session,
                        cx,
                        |this, v, _, _| this.settings.restore_session = v,
                    ))
                    // ----- Linting & formatting
                    .child(section("Linting & Formatting"))
                    .child(self.setting_switch("s-selene", "Lint with Selene", self.settings.selene, cx, |this, v, _, cx| {
                        this.settings.selene = v;
                        if v {
                            this.lint_all_open(cx);
                        } else {
                            this.clear_lints(cx);
                        }
                    }))
                    .child(hint("Selene's warnings (unused variables, shadowing, deprecated APIs…) in the editor and Problems as you type. Uses the project's selene.toml, or Roblox's standard library."))
                    .child(self.setting_switch("s-stylua", "Format with StyLua", self.settings.stylua, cx, |this, v, _, cx| {
                        this.settings.stylua = v;
                        if v {
                            this.prefetch_stylua(cx);
                        }
                    }))
                    .child(hint("Formats Luau with StyLua when you save and with Format Document, using the project's stylua.toml."))
                    .when(!self.lint.installing.is_empty(), |el| {
                        el.child(hint(&format!("Getting {}…", self.lint.installing.join(" and "))))
                    })
                    .when_some(self.lint.error.clone(), |el, e| el.child(div().text_xs().text_color(cx.theme().red).child(e)))
                    // ----- Terminal
                    .child(section("Terminal"))
                    .child(self.terminal_shell_setting(cx))
                    .child(self.setting_stepper(
                        "tfs",
                        "Terminal font size",
                        format!("{}", self.settings.terminal_font_size as i32),
                        cx,
                        |this, d, cx| this.set_terminal_font_size(this.settings.terminal_font_size + d, cx),
                    ))
                    // ----- Git
                    .child(section("Git"))
                    .child(self.setting_switch("s-gutter", "Change markers next to line numbers", self.settings.git_gutter, cx, |this, v, _, cx| {
                        this.settings.git_gutter = v;
                        let ids: Vec<usize> = this.docs.iter().map(|d| d.id).collect();
                        for id in ids {
                            if v { this.load_git_base(id, cx) } else { this.update_gutter(id, cx) }
                        }
                    }))
                    .child(self.setting_switch("s-gitdeco", "Color files in the Explorer by status", self.settings.git_decorations, cx, |this, v, _, _| {
                        this.settings.git_decorations = v
                    }))
                    .child(self.setting_switch("s-sbs", "Side-by-side diffs", self.settings.diff_side_by_side, cx, |this, v, _, _| this.settings.diff_side_by_side = v))
                    // ----- Luau
                    .child(section("Luau IntelliSense"))
                    .child(self.setting_switch("s-lsp", "Use luau-lsp", self.settings.luau_lsp, cx, |this, v, window, cx| {
                        this.settings.luau_lsp = v;
                        if v { this.start_lsp(window, cx) } else { this.stop_lsp(cx) }
                    }))
                    .child(self.setting_switch("s-solver", "New type solver", self.settings.new_solver, cx, |this, v, window, cx| {
                        this.settings.new_solver = v;
                        if this.settings.luau_lsp && this.root.is_some() {
                            this.start_lsp(window, cx)
                        }
                    }))
                    .child(hint("The new solver keeps luau-lsp at about 60 MB; the old one needs about 110 MB."))
                    .child(self.setting_switch(
                        "s-imports",
                        "Auto import services and modules",
                        self.settings.auto_import,
                        cx,
                        |this, v, window, cx| {
                            this.settings.auto_import = v;
                            if this.settings.luau_lsp && this.root.is_some() {
                                this.start_lsp(window, cx)
                            }
                        },
                    ))
                    .child(
                        v_flex()
                            .gap_1()
                            .p_2()
                            .rounded(theme.radius)
                            .bg(theme.secondary)
                            .text_xs()
                            .child(
                                h_flex()
                                    .gap_1p5()
                                    .items_start()
                                    .child(div().mt(px(4.)).flex_none().size(px(8.)).rounded_full().bg(lsp_color))
                                    .child(div().flex_1().min_w_0().child(self.lsp_detail.clone())),
                            )
                            .when_some(sm, |el, sm| {
                                el.child(div().text_color(theme.muted_foreground).child(match sm.source {
                                    Some(src) => format!("Sourcemap from {src} · {} instances", sm.instances),
                                    None => format!("No sourcemap: {}", sm.reason.unwrap_or_default()),
                                }))
                            })
                            .child(
                                h_flex()
                                    .gap_2()
                                    .pt_1()
                                    .child(
                                        Button::new("lsp-restart")
                                            .outline()
                                            .xsmall()
                                            .label("Restart")
                                            .on_click(|_, window, cx| window.dispatch_action(Box::new(RestartLsp), cx)),
                                    )
                                    .child(Button::new("lsp-log").ghost().xsmall().label("Show log").on_click(cx.listener(
                                        |this, _, window, cx| {
                                            let text = this.lsp_log.join("\n");
                                            let log = cx.new(|cx| {
                                                EditorState::new(window, cx).language("text").soft_wrap(true).default_value(text)
                                            });
                                            window.open_dialog(cx, move |d, _, _| {
                                                d.title("luau-lsp log")
                                                    .w(px(760.))
                                                    .child(div().h(px(420.)).child(Editor::new(&log).readonly(true).h_full()))
                                            });
                                        },
                                    ))),
                            ),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .child(div().flex_1().min_w_0().child(hint(&match &api.version {
                                Some(v) => format!("Built-in Roblox API (used when luau-lsp is off): {v}, {} classes, {} enums.", api.classes.len(), api.enums.len()),
                                None => "Built-in Roblox API (used when luau-lsp is off): the compact list. Update to get every class and member.".to_string(),
                            })))
                            .child(
                                Button::new("api-update")
                                    .outline()
                                    .xsmall()
                                    .label("Update")
                                    .on_click(cx.listener(|this, _, window, cx| this.update_roblox_api(true, window, cx))),
                            ),
                    )
                    // ----- Rojo & packages
                    .child(section("Rojo"))
                    .child(self.setting_switch("s-rojo-auto", "Start Rojo automatically", self.settings.rojo_auto_start, cx, |this, v, _, _| {
                        this.settings.rojo_auto_start = v
                    }))
                    .child(self.setting_switch("s-rojo-ts", "Run rbxtsc -w with Rojo (roblox-ts)", self.settings.rojo_with_rbxtsc, cx, |this, v, _, _| {
                        this.settings.rojo_with_rbxtsc = v
                    }))
                    .child(self.setting_choice(
                        "build-fmt",
                        "Build places as",
                        &[("rbxlx", ".rbxlx (XML)"), ("rbxl", ".rbxl (binary)")],
                        &self.settings.rojo_build_format,
                        cx,
                        |this, v, _, _| this.settings.rojo_build_format = v.to_string(),
                    ))
                    .child(self.setting_choice(
                        "pkg-src",
                        "Package registry",
                        &[("wally", "Wally"), ("pesde", "pesde")],
                        &self.settings.pkg_source,
                        cx,
                        |this, v, _, _| this.settings.pkg_source = v.to_string(),
                    ))
                    // ----- MCP
                    .child(section("AI (MCP)"))
                    .child(self.render_mcp_settings(cx))
                    // ----- Updates
                    .child(section("Updates"))
                    .child(self.render_update_settings(cx))
                    // ----- About
                    .child(section("About"))
                    .child(hint(&format!("Umbra {} · GPUI", env!("CARGO_PKG_VERSION"))))
                    .child(
                        h_flex()
                            .gap_2()
                            .child(Button::new("open-data").ghost().xsmall().label("Open settings folder").on_click(|_, _, cx| {
                                let d = data_dir();
                                let _ = std::fs::create_dir_all(&d);
                                cx.open_with_system(&d);
                            }))
                            .child(Button::new("open-shortcuts").ghost().xsmall().label("Keyboard shortcuts").on_click(|_, window, cx| {
                                window.dispatch_action(Box::new(ShowShortcuts), cx)
                            })),
                    ),
            )
            .into_any_element()
    }

    fn render_tabs(&self, g: usize, cx: &mut Context<Self>) -> impl IntoElement {
        let view = cx.entity().downgrade();
        let in_group = self.group_tabs(g);
        let selected = self.groups[g].and_then(|id| in_group.iter().position(|&i| self.docs[i].id == id)).unwrap_or(0);
        let tab_drag = self.tab_drag.clone();
        let tabs: Vec<Tab> = in_group
            .iter()
            .map(|&ix| (ix, &self.docs[ix]))
            .map(|(ix, d)| {
                let id = d.id;
                let dirty = d.dirty;
                let icon = match &d.page {
                    Some(Page::Package(_)) => Lucide::Package,
                    Some(Page::PackageExplorer) => Lucide::PackageSearch,
                    Some(Page::Diff(_)) => Lucide::FileDiff,
                    Some(Page::Shortcuts) => Lucide::Keyboard,
                    Some(Page::ThemeEditor) => Lucide::Paintbrush,
                    Some(Page::PackageAuthor) => Lucide::PackagePlus,
                    None => file_icon(&d.title()),
                };
                let errs = d.errors;
                let v = view.clone();
                let (vm, vd) = (view.clone(), view.clone());
                let title = d.title();
                Tab::new()
                    .label(d.title())
                    .on_mouse_down(MouseButton::Middle, move |_, window, cx| {
                        let _ = vm.update(cx, |this, cx| {
                            if let Some(i) = this.docs.iter().position(|d| d.id == id) {
                                this.close_doc(i, false, window, cx);
                            }
                        });
                    })
                    .on_drag(DraggedTab { id, title }, {
                        let tab_drag = tab_drag.clone();
                        move |d, _, _, cx| {
                            tab_drag.set(Some(d.id));
                            cx.new(|_| d.clone())
                        }
                    })
                    .drag_over::<DraggedTab>(|s, _, _, cx| s.bg(cx.theme().list_active))
                    .on_drop(move |d: &DraggedTab, window, cx| {
                        let from_id = d.id;
                        let _ = vd.update(cx, |this, cx| this.move_tab(from_id, id, window, cx));
                    })
                    .prefix(div().pl_2().child(Icon::new(icon).xsmall()))
                    .suffix(
                        div().pr_1().child(
                            Button::new(("close-tab", id))
                                .ghost()
                                .xsmall()
                                .when(errs > 0, |b| b.text_color(cx.theme().red))
                                .icon(if dirty { Lucide::Dot } else { Lucide::X })
                                .on_click(move |_, window, cx| {
                                    cx.stop_propagation();
                                    let _ = v.update(cx, |this, cx| {
                                        if let Some(i) = this.docs.iter().position(|d| d.id == id) {
                                            this.close_doc(i, false, window, cx);
                                        }
                                    });
                                }),
                        ),
                    )
                    .when(ix == usize::MAX, |t| t)
            })
            .collect();
        let v = view.clone();
        let v2 = view.clone();
        let ids: Vec<usize> = in_group.iter().map(|&i| self.docs[i].id).collect();
        let ids2 = ids.clone();
        let groups = self.groups.len();
        TabBar::new(("doc-tabs", g))
            .children(tabs)
            .selected_index(selected)
            .on_click(move |ix, window, cx| {
                let Some(&id) = ids.get(*ix) else { return };
                let _ = v.update(cx, |this, cx| {
                    if let Some(i) = this.docs.iter().position(|d| d.id == id) {
                        this.activate(i, true, window, cx);
                    }
                });
            })
            .context_menu(move |pos, menu, _, _| {
                let Some(&doc_id) = ids2.get(pos) else { return menu };
                let (a, b, c) = (v2.clone(), v2.clone(), v2.clone());
                let (sv, wv) = (v2.clone(), v2.clone());
                let ix_of = move |this: &Workspace| this.docs.iter().position(|d| d.id == doc_id);
                menu.item(PopupMenuItem::new("Close").on_click(move |_, window, cx| {
                    let _ = a.update(cx, |this, cx| {
                        if let Some(ix) = ix_of(this) {
                            this.close_doc(ix, false, window, cx)
                        }
                    });
                }))
                .item(PopupMenuItem::new("Close Others").on_click(move |_, window, cx| {
                    let _ = b.update(cx, |this, cx| {
                        let keep = Some(doc_id);
                        let ids: Vec<usize> = this
                            .docs
                            .iter()
                            .filter(|d| Some(d.id) != keep && !d.dirty && d.group == g && d.detached.is_none())
                            .map(|d| d.id)
                            .collect();
                        for id in ids {
                            if let Some(i) = this.docs.iter().position(|d| d.id == id) {
                                this.close_doc(i, true, window, cx);
                            }
                        }
                    });
                }))
                .separator()
                .item(PopupMenuItem::new("Split Right").disabled(groups >= groups::MAX_GROUPS).on_click(move |_, window, cx| {
                    let _ = sv.update(cx, |this, cx| this.split_right(doc_id, g, window, cx));
                }))
                .item(PopupMenuItem::new("Move to New Window").on_click(move |_, window, cx| {
                    let _ = wv.update(cx, |this, cx| this.detach_tab(doc_id, None, window, cx));
                }))
                .separator()
                .item(PopupMenuItem::new("Reveal in Explorer").on_click(move |_, _, cx| {
                    let _ = c.update(cx, |this, cx| {
                        if let Some(p) = ix_of(this).and_then(|ix| this.docs[ix].path.clone()) {
                            cx.reveal_path(&p);
                        }
                    });
                }))
            })
    }

    fn render_editor_area(&self, g: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(ix) = self.groups.get(g).copied().flatten().and_then(|id| self.docs.iter().position(|d| d.id == id)) else {
            return self.render_welcome(cx);
        };
        self.render_doc(ix, window, cx)
    }

    /// One tab's content: the editor (with breadcrumbs, Markdown preview) or its page.
    fn render_doc(&self, ix: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let d = &self.docs[ix];
        let is_active = self.active == Some(ix);
        match &d.page {
            Some(Page::Package(id)) => return self.render_package_page(id, cx),
            Some(Page::PackageExplorer) => return self.render_package_explorer(cx),
            Some(Page::Diff(p)) => return self.render_diff_page(p, cx),
            Some(Page::Shortcuts) => return self.render_shortcuts_page(cx),
            Some(Page::ThemeEditor) => return self.render_theme_editor(cx),
            Some(Page::PackageAuthor) => return self.render_package_author(cx),
            None => {}
        }
        let editor = Editor::new(&d.editor)
            .bordered(false)
            .p_0()
            .h_full()
            .font_features(if self.settings.font_ligatures { FontFeatures::default() } else { FontFeatures::disable_ligatures() })
            .font_family(theme.mono_font_family.clone())
            .text_size(theme.mono_font_size)
            .into_any_element();
        if !d.is_markdown() || d.md == MdMode::Edit {
            return v_flex()
                .size_full()
                .children(if self.settings.breadcrumbs { self.render_breadcrumbs(ix, cx) } else { None })
                .child(
                    div()
                        .relative()
                        .flex_1()
                        .min_h_0()
                        .child(editor)
                        .children(if is_active { self.render_signature_help(cx) } else { None })
                        .children(self.render_color_edit(d.id, cx)),
                )
                .into_any_element();
        }
        let text = d.editor.read(cx).value();
        let ed = d.editor.downgrade();
        let base = d.path.as_ref().and_then(|p| p.parent()).map(Path::to_path_buf);
        let _ = window;
        let preview = div()
            .id(("md-scroll", d.id))
            .size_full()
            .overflow_y_scroll()
            .bg(theme.background)
            .child(
                div().max_w(px(860.)).mx_auto().px_8().py_6().child(
                    TextView::markdown(("md", d.id), text)
                        .selectable(true)
                        .on_task_toggle(move |ev, window, cx| {
                            if let Some(ed) = ed.upgrade() {
                                Self::toggle_task(&ed, ev, window, cx);
                            }
                        })
                        .on_link_click(move |href, _, _, cx| {
                            let h = href.to_string();
                            if h.starts_with("http://") || h.starts_with("https://") || h.starts_with("mailto:") {
                                cx.open_url(&h);
                            } else if let Some(b) = &base {
                                let target = b.join(h.split('#').next().unwrap_or(""));
                                if target.exists() {
                                    cx.open_with_system(&target);
                                }
                            }
                        }),
                ),
            )
            .into_any_element();
        if d.md == MdMode::Preview {
            return preview;
        }
        h_resizable(("md-split", d.id))
            .child(resizable_panel().child(editor))
            .child(resizable_panel().child(div().size_full().border_l_1().border_color(theme.border).child(preview)))
            .into_any_element()
    }

    fn render_welcome(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let recent = self.settings.recent_folders.clone();
        let key = |k: &str, label: &str| {
            h_flex()
                .gap_4()
                .justify_between()
                .w(px(300.))
                .text_sm()
                .child(div().text_color(theme.muted_foreground).child(label.to_string()))
                .child(div().font_family(theme.mono_font_family.clone()).text_xs().child(k.to_string()))
        };
        v_flex()
            .size_full()
            .items_center()
            .justify_center()
            .gap_6()
            .bg(theme.background)
            .child(
                v_flex()
                    .items_center()
                    .gap_2()
                    .child(Icon::new(Lucide::Moon).size(px(56.)).text_color(theme.muted_foreground))
                    .child(div().text_2xl().font_weight(FontWeight::SEMIBOLD).child("Umbra"))
                    .child(div().text_sm().text_color(theme.muted_foreground).child("A code editor for Roblox")),
            )
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("w-open")
                            .primary()
                            .label("Open Folder")
                            .icon(Lucide::FolderOpen)
                            .on_click(|_, w, cx| w.dispatch_action(Box::new(OpenFolder), cx)),
                    )
                    .child(
                        Button::new("w-new")
                            .outline()
                            .label("New File")
                            .icon(Lucide::FilePlus)
                            .on_click(|_, w, cx| w.dispatch_action(Box::new(NewFile), cx)),
                    ),
            )
            .when(!recent.is_empty() && self.root.is_none(), |el| {
                el.child(
                    v_flex()
                        .gap_1()
                        .w(px(300.))
                        .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(theme.muted_foreground).child("RECENT"))
                        .children(recent.into_iter().take(5).enumerate().map(|(i, f)| {
                            let name = f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                            let p = f.to_string_lossy().to_string();
                            div()
                                .id(("recent", i))
                                .flex()
                                .gap_2()
                                .text_sm()
                                .cursor_pointer()
                                .child(div().text_color(theme.link).child(name))
                                .child(
                                    div()
                                        .overflow_hidden()
                                        .text_ellipsis()
                                        .whitespace_nowrap()
                                        .text_xs()
                                        .text_color(theme.muted_foreground)
                                        .child(p.clone()),
                                )
                                .on_click(move |_, w, cx| w.dispatch_action(Box::new(OpenRecent { path: p.clone() }), cx))
                        })),
                )
            })
            .child(
                v_flex()
                    .gap_1()
                    .child(key("Ctrl+P", "Go to file"))
                    .child(key("Ctrl+Shift+P", "Command palette"))
                    .child(key("Ctrl+B", "Toggle sidebar"))
                    .child(key("F5", "Start / stop Rojo"))
                    .child(key("Ctrl+Shift+V", "Markdown preview")),
            )
            .into_any_element()
    }

    fn render_status_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let doc = self.active.and_then(|i| self.docs.get(i));
        let (errs, warns) = self.problem_counts();
        let item = |id: &'static str| {
            div().id(id).flex().items_center().gap_1().px_2().h_full().text_xs().hover(|s| s.bg(theme.secondary_hover)).cursor_pointer()
        };
        let mut left = h_flex().h_full();
        if let Some(root) = &self.root {
            left = left.child(
                item("sb-folder")
                    .child(Icon::new(Lucide::Folder).xsmall())
                    .child(root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()),
            );
        }
        if let (Some(branch), true) = (self.git.status.branch.clone(), self.git.status.repo_root.is_some()) {
            let st = &self.git.status;
            let sync = match (st.behind, st.ahead) {
                (0, 0) => String::new(),
                (b, a) => format!(
                    " {}{}",
                    if b > 0 { format!("{b}↓ ") } else { String::new() },
                    if a > 0 { format!("{a}↑") } else { String::new() }
                ),
            };
            let dirty = if st.staged.is_empty() && st.changes.is_empty() { "" } else { "*" };
            left = left.child(
                item("sb-git")
                    .child(Icon::new(Lucide::GitBranch).xsmall())
                    .child(format!("{branch}{dirty}{sync}"))
                    .on_click(cx.listener(|this, _, window, cx| this.focus_panel(Panel::Git, window, cx))),
            );
        }
        left = left.child(
            item("sb-problems")
                .child(Icon::new(Lucide::CircleX).xsmall())
                .child(format!("{errs}"))
                .child(Icon::new(Lucide::TriangleAlert).xsmall())
                .child(format!("{warns}"))
                .on_click(cx.listener(|this, _, _, cx| this.toggle_bottom(bottom::BottomTab::Problems, cx))),
        );
        if self.root.is_some() {
            let serving = self.rojo.serve.is_some();
            left = left.child(
                item("sb-rojo")
                    .child(Icon::new(if serving { Lucide::Radio } else { Lucide::Boxes }).xsmall())
                    .child(match (&self.rojo.port, serving) {
                        (Some(p), true) => format!("Rojo :{p}"),
                        (None, true) => "Rojo starting…".into(),
                        _ => "Rojo".into(),
                    })
                    .on_click(cx.listener(|this, _, window, cx| this.toggle_serve(window, cx))),
            );
        }
        let mut right = h_flex().h_full();
        if let Some(d) = doc.filter(|d| !d.is_page()) {
            let pos: Position = d.editor.read(cx).cursor_position();
            right = right
                .child(item("sb-pos").child(format!("Ln {}, Col {}", pos.line + 1, pos.character + 1)))
                .child(item("sb-indent").child(format!("Spaces: {}", self.settings.tab_size)))
                .child(item("sb-enc").child("UTF-8"))
                .child(item("sb-lang").child(language_label(d.lang)));
            if d.is_markdown() {
                right = right.child(
                    item("sb-md")
                        .child(Icon::new(Lucide::BookOpenText).xsmall())
                        .child(match d.md {
                            MdMode::Edit => "Preview",
                            MdMode::Split => "Split",
                            MdMode::Preview => "Preview only",
                        })
                        .on_click(|_, w, cx| w.dispatch_action(Box::new(ToggleMarkdownPreview), cx)),
                );
            }
        }
        let ts_doc = self.active.and_then(|i| self.docs.get(i)).is_some_and(|d| matches!(d.lang, "typescript" | "tsx" | "javascript"));
        if ts_doc && self.root.as_ref().is_some_and(|r| tools::is_roblox_ts(r)) {
            // roblox-ts file: show the TypeScript server instead of luau-lsp.
            let ready = self.ts.as_ref().is_some_and(|c| c.is_ready());
            let failed = self.ts.is_none() && self.ts_detail.contains("off");
            let (dot, label) = if ready {
                (theme.green, "TypeScript")
            } else if failed {
                (theme.red, "TypeScript off")
            } else {
                (theme.yellow, "TypeScript…")
            };
            let detail = if self.ts_detail.is_empty() {
                if ready {
                    "roblox-ts IntelliSense (typescript-language-server)".to_string()
                } else {
                    "Starting the TypeScript server…".to_string()
                }
            } else {
                self.ts_detail.clone()
            };
            right = right.child(
                item("sb-ts")
                    .child(div().size(px(7.)).rounded_full().bg(dot))
                    .child(label)
                    .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(detail.clone()).build(window, cx)),
            );
        } else if self.root.is_some() {
            let (dot, label) = match self.lsp_state {
                LspState::Ready => (theme.green, if self.settings.new_solver { "luau-lsp · new solver" } else { "luau-lsp" }),
                LspState::Starting => (theme.yellow, "luau-lsp…"),
                LspState::Error => (theme.red, "luau-lsp"),
                LspState::Off => (theme.muted_foreground, "luau-lsp off"),
            };
            let detail = self.lsp_detail.clone();
            right = right.child(
                item("sb-lsp")
                    .child(div().size(px(7.)).rounded_full().bg(dot))
                    .child(label)
                    .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(detail.clone()).build(window, cx))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.panel = Panel::Settings;
                        this.settings.sidebar_visible = true;
                        cx.notify();
                    })),
            );
        }
        // AI apps connected over MCP.
        if self.mcp_server.is_some() || (self.mcp_cfg.enabled && self.mcp_error.is_some()) {
            let ok = self.mcp_server.is_some();
            let dot = if !ok {
                theme.red
            } else if self.mcp_client.is_some() {
                theme.green
            } else {
                theme.muted_foreground
            };
            let tip = if !ok {
                format!("MCP server not running: {}", self.mcp_error.clone().unwrap_or_default())
            } else if let Some(c) = &self.mcp_client {
                format!("{c} is connected ({} tool calls this session)", self.mcp_calls)
            } else {
                format!("MCP server running on http://127.0.0.1:{}/mcp: waiting for an AI app to connect", self.mcp_cfg.port)
            };
            right = right.child(
                item("sb-mcp")
                    .child(div().size(px(7.)).rounded_full().bg(dot))
                    .child(match &self.mcp_client {
                        Some(c) if ok => format!("MCP · {c}"),
                        _ => "MCP".to_string(),
                    })
                    .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.panel = Panel::Settings;
                        this.settings.sidebar_visible = true;
                        cx.notify();
                    })),
            );
        }
        // A newer Umbra.
        if matches!(self.update, updates::UpdateStatus::Available(_) | updates::UpdateStatus::Ready(..)) {
            right = right.child(
                item("sb-update")
                    .text_color(theme.primary)
                    .child(Icon::new(Lucide::CloudDownload).xsmall())
                    .child("Update")
                    .on_click(cx.listener(|this, _, window, cx| this.show_update_window(window, cx))),
            );
        }
        h_flex()
            .h(px(24.))
            .flex_none()
            .justify_between()
            .bg(theme.status_bar)
            .border_t_1()
            .border_color(theme.status_bar_border)
            .text_color(umbra_color(&self.settings.theme, "status_bar.foreground").unwrap_or(theme.muted_foreground))
            .child(left)
            .child(right)
    }

    fn render_palette(&self, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let p = self.palette.as_ref()?;
        let theme = cx.theme().clone();
        let selected = p.selected;
        let mode = p.mode;
        Some(
            div()
                .absolute()
                .inset_0()
                .flex()
                .justify_center()
                .items_start()
                .pt(px(48.))
                .key_context("Palette")
                .on_action(cx.listener(Self::on_palette_up))
                .on_action(cx.listener(Self::on_palette_down))
                .on_action(cx.listener(Self::on_palette_close))
                .child(div().id("palette-backdrop").absolute().inset_0().on_click(cx.listener(|this, _, window, cx| {
                    this.palette = None;
                    this.refocus(window, cx);
                    cx.notify();
                })))
                .child(
                    v_flex()
                        .id("palette")
                        .occlude()
                        .w(px(620.))
                        .max_h(px(440.))
                        .p_1()
                        .gap_1()
                        .rounded(theme.radius_lg)
                        .border_1()
                        .border_color(theme.border)
                        .bg(theme.popover)
                        .shadow_lg()
                        .child(
                            Input::new(&p.input).small().prefix(
                                Icon::new(match mode {
                                    PaletteMode::Files => Lucide::Search,
                                    PaletteMode::Themes => Lucide::Palette,
                                    PaletteMode::Symbols => Lucide::AtSign,
                                    PaletteMode::Commands => Lucide::ChevronRight,
                                })
                                .xsmall(),
                            ),
                        )
                        .child(
                            v_flex()
                                .id("palette-results")
                                .overflow_y_scroll()
                                .max_h(px(380.))
                                .when(p.results.is_empty(), |el| {
                                    el.child(div().p_2().text_sm().text_color(theme.muted_foreground).child("No matches"))
                                })
                                .children(p.results.iter().enumerate().map(|(i, (title, detail, _))| {
                                    let sel = i == selected;
                                    h_flex()
                                        .id(("palette-item", i))
                                        .px_2()
                                        .py_1()
                                        .gap_2()
                                        .rounded(theme.radius)
                                        .when(sel, |el| el.bg(theme.list_active))
                                        .hover(|s| s.bg(theme.list_hover))
                                        .cursor_pointer()
                                        .text_sm()
                                        .when(mode == PaletteMode::Files, |el| {
                                            el.child(Icon::new(file_icon(title)).xsmall().text_color(theme.muted_foreground))
                                        })
                                        .child(div().child(title.clone()))
                                        .child(
                                            div()
                                                .flex_1()
                                                .overflow_hidden()
                                                .text_ellipsis()
                                                .whitespace_nowrap()
                                                .text_xs()
                                                .text_color(theme.muted_foreground)
                                                .when(mode != PaletteMode::Files, |d| d.text_right())
                                                .child(detail.clone()),
                                        )
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            if let Some(p) = &mut this.palette {
                                                p.selected = i;
                                            }
                                            this.run_palette(window, cx);
                                        }))
                                })),
                        ),
                ),
        )
    }
}

/// Umbra's extra per-theme colors (status/title bar text), keyed by theme name.
fn umbra_color(theme: &str, key: &str) -> Option<Hsla> {
    let t = crate::themes::get(theme)?;
    let hex = match key {
        "status_bar.foreground" => t.ui("statusBarFg").to_string(),
        "title_bar.foreground" => t.ui("titleBarFg").to_string(),
        "activity_bar.background" => t.ui("activityBar").to_string(),
        "activity_bar.foreground" => t.ui("activityBarFg").to_string(),
        "activity_bar.inactive_foreground" => t.ui("activityBarInactiveFg").to_string(),
        _ => return None,
    };
    let v = u32::from_str_radix(&hex.trim_start_matches('#')[..6.min(hex.len().saturating_sub(1))], 16).ok()?;
    Some(rgb(v).into())
}

fn norm_uri(uri: &str) -> String {
    let p = lsp::uri_to_path(uri).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| uri.to_string());
    if cfg!(windows) { p.to_lowercase().replace('/', "\\") } else { p }
}

impl Focusable for Workspace {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Workspace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.active.and_then(|i| self.docs.get(i)).is_some_and(|d| matches!(d.page, Some(Page::ThemeEditor))) {
            self.ensure_theme_editor(window, cx);
        }
        if let Some(n) = self.pending_notice.take() {
            window.push_notification(n, cx);
        }
        if std::mem::take(&mut self.pending_manual_sync) {
            self.pending_auto_sync = false;
            self.sync_back(false, window, cx);
        } else if std::mem::take(&mut self.pending_auto_sync) {
            self.sync_back(true, window, cx);
        }
        let theme = cx.theme().clone();
        let glass = self.glass_active();
        let base_bg = if glass { gpui_kit::transparent_black() } else { theme.background };
        let sidebar = if self.settings.sidebar_visible {
            Some(match self.panel {
                Panel::Explorer => self.render_explorer(cx),
                Panel::Search => self.render_search(cx),
                Panel::Git => self.render_git(cx),
                Panel::Packages => self.render_packages(cx),
                Panel::Rojo => self.render_rojo(cx),
                Panel::Settings => self.render_settings(cx),
            })
        } else {
            None
        };
        let editors = self.render_groups(base_bg, window, cx);
        let main = match self.bottom {
            Some(tab) => {
                // Follow new output lines.
                let n = match self.output_log {
                    bottom::OutputLog::Lsp => self.lsp_log.len(),
                    bottom::OutputLog::Rojo => self.rojo.log.len(),
                    bottom::OutputLog::Git => self.git.log.len(),
                };
                if n != self.output_seen {
                    self.output_seen = n;
                    self.output_scroll.scroll_to_item(n.saturating_sub(1), ScrollStrategy::Top);
                }
                v_resizable("umbra-bottom")
                    .child(resizable_panel().child(editors))
                    .child(
                        resizable_panel()
                            .size(px(self.settings.bottom_height))
                            .size_range(px(90.)..px(900.))
                            .child(div().size_full().border_t_1().border_color(theme.border).child(self.render_bottom(tab, cx))),
                    )
                    .into_any_element()
            }
            None => editors.into_any_element(),
        };

        let body = match sidebar {
            Some(side) => h_resizable("umbra-main")
                .child(
                    resizable_panel()
                        .size(px(self.settings.sidebar_width))
                        .size_range(px(170.)..px(600.))
                        .child(div().size_full().bg(theme.sidebar).border_r_1().border_color(theme.sidebar_border).child(side)),
                )
                .child(resizable_panel().child(main))
                .into_any_element(),
            None => main.into_any_element(),
        };

        v_flex()
            .id("umbra")
            .key_context("Workspace")
            .track_focus(&self.focus)
            .size_full()
            .relative()
            .child(self.drag_out_watcher(cx))
            .bg(base_bg)
            .children(self.render_wallpaper(cx))
            .text_color(theme.foreground)
            .font_family(theme.font_family.clone())
            .on_action(cx.listener(Self::on_open_folder))
            .on_action(cx.listener(Self::on_show_search))
            .on_action(cx.listener(Self::on_show_git))
            .on_action(cx.listener(Self::on_show_packages))
            .on_action(cx.listener(Self::on_toggle_problems))
            .on_action(cx.listener(Self::on_toggle_panel))
            .on_action(cx.listener(Self::on_toggle_terminal))
            .on_action(cx.listener(Self::on_split_right))
            .on_action(cx.listener(Self::on_open_package_explorer))
            .on_action(cx.listener(Self::on_move_to_new_window))
            .on_action(cx.listener(|this, _: &FocusLeftGroup, window, cx| this.on_focus_group(-1, window, cx)))
            .on_action(cx.listener(|this, _: &FocusRightGroup, window, cx| this.on_focus_group(1, window, cx)))
            .on_action(cx.listener(Self::on_new_terminal))
            .on_action(cx.listener(Self::on_kill_terminal))
            .on_action(cx.listener(Self::on_terminal_clear))
            .on_action(cx.listener(Self::on_rojo_init))
            .on_action(cx.listener(Self::on_toggle_comment))
            .on_action(cx.listener(Self::on_move_line_up))
            .on_action(cx.listener(Self::on_move_line_down))
            .on_action(cx.listener(Self::on_copy_line_down))
            .on_action(cx.listener(Self::on_select_next))
            .on_action(cx.listener(Self::on_select_all_occurrences))
            .on_action(cx.listener(Self::on_toggle_word_wrap))
            .on_action(cx.listener(Self::on_format_document))
            .on_action(cx.listener(Self::on_go_to_line))
            .on_action(cx.listener(Self::on_go_to_symbol))
            .on_action(cx.listener(Self::on_find_references))
            .on_action(cx.listener(Self::on_rename_symbol))
            .on_action(cx.listener(Self::on_reopen_closed))
            .on_action(cx.listener(Self::on_show_shortcuts))
            .on_action(cx.listener(|this, _: &GitClone, window, cx| this.git_clone(window, cx)))
            .on_action(cx.listener(Self::on_pick_color))
            .on_action(cx.listener(Self::on_pesde_install))
            .on_action(cx.listener(|this, _: &CheckForUpdates, window, cx| this.check_updates(true, window, cx)))
            .on_action(cx.listener(|this, _: &UpdateRobloxApi, window, cx| this.update_roblox_api(true, window, cx)))
            .on_action(cx.listener(|this, _: &NewPackage, window, cx| this.open_package_page(false, window, cx)))
            .on_action(cx.listener(|this, _: &PublishPackage, window, cx| this.open_package_page(true, window, cx)))
            .on_action(cx.listener(|this, _: &RojoSyncBack, window, cx| this.sync_back(false, window, cx)))
            .on_action(cx.listener(|this, _: &RojoSourcemap, window, cx| this.rojo_sourcemap(window, cx)))
            .on_action(cx.listener(|this, _: &OpenThemeEditor, window, cx| this.open_theme_editor(window, cx)))
            .on_action(cx.listener(|this, _: &GitInit, _, cx| this.git_init(cx)))
            .on_action(cx.listener(|this, _: &GitMergeAbort, window, cx| this.git_merge_abort(window, cx)))
            .on_action(cx.listener(|this, _: &HideHints, _, cx| {
                if this.sig_help.take().is_some() {
                    cx.notify();
                } else {
                    cx.propagate();
                }
            }))
            .on_action(cx.listener(Self::on_open_file))
            .on_action(cx.listener(Self::on_new_file))
            .on_action(cx.listener(Self::on_save))
            .on_action(cx.listener(Self::on_save_all))
            .on_action(cx.listener(Self::on_close_tab))
            .on_action(cx.listener(Self::on_close_folder))
            .on_action(cx.listener(Self::on_next_tab))
            .on_action(cx.listener(Self::on_prev_tab))
            .on_action(cx.listener(Self::on_quick_open))
            .on_action(cx.listener(Self::on_command_palette))
            .on_action(cx.listener(Self::on_toggle_sidebar))
            .on_action(cx.listener(Self::on_show_explorer))
            .on_action(cx.listener(Self::on_show_rojo))
            .on_action(cx.listener(Self::on_show_settings))
            .on_action(cx.listener(Self::on_zoom_in))
            .on_action(cx.listener(Self::on_zoom_out))
            .on_action(cx.listener(Self::on_zoom_reset))
            .on_action(cx.listener(Self::on_md_preview))
            .on_action(cx.listener(Self::on_rojo_serve))
            .on_action(cx.listener(Self::on_rojo_build))
            .on_action(cx.listener(Self::on_rojo_plugin))
            .on_action(cx.listener(Self::on_wally_install))
            .on_action(cx.listener(Self::on_restart_lsp))
            .on_action(cx.listener(Self::on_refresh))
            .on_action(cx.listener(Self::on_next_theme))
            .on_action(cx.listener(Self::on_pick_theme))
            .on_action(cx.listener(Self::on_quit))
            .on_action(cx.listener(|this, a: &OpenRecent, window, cx| {
                let p = PathBuf::from(&a.path);
                if p.is_dir() {
                    this.open_folder(p, window, cx);
                } else {
                    window.push_notification(Notification::warning("That folder no longer exists."), cx);
                    this.settings.recent_folders.retain(|f| f != &p);
                    this.settings.save();
                }
            }))
            .child(self.render_title_bar(window, cx))
            .child(h_flex().flex_1().min_h_0().child(self.render_activity_bar(cx)).child(div().flex_1().min_w_0().h_full().child(body)))
            .child(self.render_status_bar(cx))
            .children(self.render_palette(cx))
            .children(self.render_splash(cx))
    }
}
