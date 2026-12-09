//! Search and replace across files (Ctrl+Shift+F): match case, whole word, regex,
//! files to include / exclude, results grouped by file, replace all.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::Duration,
};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Sizable, WindowExt,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::{Input, InputEvent, InputState, Position, RopeExt},
    notification::Notification,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::Workspace;

pub struct Hit {
    pub line: u32,
    /// Character column of the match start.
    pub col: u32,
    /// Character length of the match.
    pub len: u32,
    /// Trimmed line text and the match's byte range in it.
    pub preview: SharedString,
    pub range: std::ops::Range<usize>,
}

pub struct FileHits {
    pub path: PathBuf,
    pub rel: String,
    pub hits: Vec<Hit>,
}

pub struct SearchState {
    pub query: Entity<InputState>,
    pub replace: Entity<InputState>,
    pub include: Entity<InputState>,
    pub exclude: Entity<InputState>,
    pub case: bool,
    pub word: bool,
    pub regex: bool,
    pub show_replace: bool,
    pub show_filters: bool,
    pub results: Vec<FileHits>,
    pub total: usize,
    pub truncated: bool,
    pub running: bool,
    pub error: Option<String>,
    pub collapsed: HashSet<PathBuf>,
    pub searched: Option<String>,
    generation: usize,
    task: Option<Task<()>>,
}

const MAX_HITS: usize = 5000;
const MAX_PER_FILE: usize = 500;

#[derive(Clone)]
pub struct Query {
    pub text: String,
    pub case: bool,
    pub word: bool,
    pub regex: bool,
}

impl Query {
    pub fn build(&self) -> Result<regex::Regex, String> {
        let core = if self.regex { self.text.clone() } else { regex::escape(&self.text) };
        let pat = if self.word { format!(r"\b(?:{core})\b") } else { core };
        regex::RegexBuilder::new(&pat).case_insensitive(!self.case).multi_line(true).build().map_err(|e| {
            let s = e.to_string();
            s.lines().last().unwrap_or(&s).trim().to_string()
        })
    }
}

fn globs(text: &str) -> Vec<String> {
    text.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()).map(str::to_string).collect()
}

/// Walks the folder (honouring .gitignore) and collects matches. Runs on a background thread.
pub fn search_files(root: &Path, query: &Query, include: &[String], exclude: &[String]) -> Result<(Vec<FileHits>, usize, bool), String> {
    let re = query.build()?;
    let mut ob = ignore::overrides::OverrideBuilder::new(root);
    let pat = |g: &str| if g.contains('/') || g.starts_with("**") { g.to_string() } else { format!("**/{g}") };
    for g in include {
        ob.add(&pat(g)).map_err(|e| e.to_string())?;
        // "src" should also match everything under src/.
        if !g.contains('*') && !g.contains('.') {
            ob.add(&format!("{}/**", pat(g))).map_err(|e| e.to_string())?;
        }
    }
    for g in exclude {
        ob.add(&format!("!{}", pat(g))).map_err(|e| e.to_string())?;
        if !g.contains('*') && !g.contains('.') {
            ob.add(&format!("!{}/**", pat(g))).map_err(|e| e.to_string())?;
        }
    }
    let overrides = ob.build().map_err(|e| e.to_string())?;
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .overrides(overrides)
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            n != ".git" && n != "node_modules" && n != "target"
        })
        .build();
    let mut files: Vec<PathBuf> = walker
        .flatten()
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .map(|e| e.into_path())
        .filter(|p| p.file_name().is_none_or(|n| n != "sourcemap.json"))
        .collect();
    files.sort();
    let mut out = Vec::new();
    let mut total = 0;
    let mut truncated = false;
    for path in files {
        if total >= MAX_HITS {
            truncated = true;
            break;
        }
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if meta.len() > 2 * 1024 * 1024 {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else { continue };
        if bytes.iter().take(8000).any(|b| *b == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut hits = Vec::new();
        for (ln, line) in text.lines().enumerate() {
            for m in re.find_iter(line) {
                if m.start() == m.end() {
                    continue;
                }
                let trimmed = line.trim_start();
                let cut = line.len() - trimmed.len();
                let (mut s, mut e) = (m.start().saturating_sub(cut), m.end().saturating_sub(cut));
                let mut preview = trimmed.trim_end().to_string();
                // Keep long lines readable around the match.
                if s > 60 {
                    let mut from = s - 40;
                    while !preview.is_char_boundary(from) {
                        from -= 1;
                    }
                    preview = format!("…{}", &preview[from..]);
                    s = s - from + '…'.len_utf8();
                    e = e - from + '…'.len_utf8();
                }
                if preview.len() > 220 {
                    let mut to = 220.max(e);
                    while to < preview.len() && !preview.is_char_boundary(to) {
                        to += 1;
                    }
                    preview.truncate(to.min(preview.len()));
                }
                let e = e.min(preview.len());
                hits.push(Hit {
                    line: ln as u32,
                    col: line[..m.start()].chars().count() as u32,
                    len: m.as_str().chars().count() as u32,
                    preview: preview.into(),
                    range: s.min(e)..e,
                });
                if hits.len() >= MAX_PER_FILE {
                    break;
                }
            }
            if hits.len() >= MAX_PER_FILE {
                break;
            }
        }
        if !hits.is_empty() {
            total += hits.len();
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            out.push(FileHits { path, rel, hits });
        }
    }
    Ok((out, total, truncated))
}

impl SearchState {
    pub fn new(window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        let replace = cx.new(|cx| InputState::new(window, cx).placeholder("Replace"));
        let include = cx.new(|cx| InputState::new(window, cx).placeholder("e.g. *.luau, src/shared"));
        let exclude = cx.new(|cx| InputState::new(window, cx).placeholder("e.g. Packages, *.md"));
        Self {
            query,
            replace,
            include,
            exclude,
            case: false,
            word: false,
            regex: false,
            show_replace: false,
            show_filters: false,
            results: Vec::new(),
            total: 0,
            truncated: false,
            running: false,
            error: None,
            collapsed: HashSet::new(),
            searched: None,
            generation: 0,
            task: None,
        }
    }

    pub fn query(&self, cx: &App) -> Query {
        Query { text: self.query.read(cx).value().to_string(), case: self.case, word: self.word, regex: self.regex }
    }
}

impl Workspace {
    pub(super) fn search_subscriptions(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<Subscription> {
        let mut subs = Vec::new();
        for input in [self.search.query.clone(), self.search.include.clone(), self.search.exclude.clone()] {
            subs.push(cx.subscribe_in(&input, window, |this: &mut Self, _, ev: &InputEvent, _window, cx| match ev {
                InputEvent::Change => this.schedule_search(Duration::from_millis(350), cx),
                InputEvent::PressEnter { .. } => this.schedule_search(Duration::ZERO, cx),
                _ => {}
            }));
        }
        subs
    }

    pub(super) fn schedule_search(&mut self, delay: Duration, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let q = self.search.query(cx);
        self.search.generation += 1;
        let generation = self.search.generation;
        if q.text.is_empty() {
            self.search.results.clear();
            self.search.total = 0;
            self.search.error = None;
            self.search.running = false;
            self.search.searched = None;
            self.search.task = None;
            cx.notify();
            return;
        }
        let include = globs(&self.search.include.read(cx).value());
        let exclude = globs(&self.search.exclude.read(cx).value());
        self.search.task = Some(cx.spawn(async move |this, cx| {
            if !delay.is_zero() {
                smol::Timer::after(delay).await;
            }
            let _ = this.update(cx, |this, cx| {
                this.search.running = true;
                cx.notify();
            });
            let text = q.text.clone();
            let res = smol::unblock(move || search_files(&root, &q, &include, &exclude)).await;
            let _ = this.update(cx, |this, cx| {
                if this.search.generation != generation {
                    return;
                }
                this.search.running = false;
                match res {
                    Ok((results, total, truncated)) => {
                        this.search.results = results;
                        this.search.total = total;
                        this.search.truncated = truncated;
                        this.search.error = None;
                    }
                    Err(e) => {
                        this.search.results.clear();
                        this.search.total = 0;
                        this.search.error = Some(e);
                    }
                }
                this.search.searched = Some(text);
                cx.notify();
            });
        }));
    }

    /// Opens a search hit with the match selected.
    pub(super) fn open_hit(&mut self, path: PathBuf, line: u32, col: u32, len: u32, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.open_path(path, true, window, cx) else { return };
        self.reveal_range(ix, Position { line, character: col }, len, window, cx);
    }

    pub(super) fn reveal_range(&mut self, ix: usize, start: Position, len: u32, window: &mut Window, cx: &mut Context<Self>) {
        let editor = self.docs[ix].editor.clone();
        // After the click that asked for it has finished, or the click takes focus back.
        window.defer(cx, move |window, cx| {
            editor.update(cx, |e, cx| {
                e.set_cursor_position(start, window, cx);
                if len > 0 {
                    let rope = e.text().clone();
                    let a = rope.position_to_offset(&start);
                    let b = rope.position_to_offset(&Position { line: start.line, character: start.character + len });
                    e.set_selected_range(a..b, cx);
                }
                e.focus(window, cx);
            });
        });
    }

    fn replace_all(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let q = self.search.query(cx);
        let re = match q.build() {
            Ok(re) => re,
            Err(e) => {
                window.push_notification(Notification::error(e), cx);
                return;
            }
        };
        let with = self.search.replace.read(cx).value().to_string();
        let files: Vec<PathBuf> = self.search.results.iter().map(|f| f.path.clone()).collect();
        let total = self.search.total;
        if files.is_empty() {
            return;
        }
        let this = cx.entity().downgrade();
        let label = format!(
            "Replace {total} match{} in {} file{} with “{with}”?",
            if total == 1 { "" } else { "es" },
            files.len(),
            if files.len() == 1 { "" } else { "s" }
        );
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let (this, files, re, with, regex) = (this.clone(), files.clone(), re.clone(), with.clone(), q.regex);
            dialog
                .title(label.clone())
                .description("Open files get the change as unsaved edits; other files are written now.")
                .confirm()
                .ok_text("Replace")
                .on_ok(move |_, window, cx| {
                    let _ = this.update(cx, |this, cx| {
                        let mut changed = 0;
                        let mut failed = Vec::new();
                        for path in &files {
                            let apply = |text: &str| -> String {
                                if regex {
                                    re.replace_all(text, with.as_str()).into_owned()
                                } else {
                                    re.replace_all(text, regex::NoExpand(&with)).into_owned()
                                }
                            };
                            if let Some(d) = this.docs.iter().find(|d| d.path.as_ref() == Some(path)) {
                                let ed = d.editor.clone();
                                let old = ed.read(cx).value().to_string();
                                let new = apply(&old);
                                if new != old {
                                    ed.update(cx, |e, cx| e.set_value(new, window, cx));
                                    changed += 1;
                                }
                            } else if let Ok(old) = std::fs::read_to_string(path) {
                                let new = apply(&old);
                                if new != old {
                                    match std::fs::write(path, new) {
                                        Ok(()) => changed += 1,
                                        Err(e) => failed.push(format!("{}: {e}", path.display())),
                                    }
                                }
                            }
                        }
                        let ids: Vec<usize> = this.docs.iter().map(|d| d.id).collect();
                        for id in ids {
                            this.on_doc_changed(id, window, cx);
                        }
                        if failed.is_empty() {
                            window.push_notification(
                                Notification::success(format!("Replaced in {changed} file{}.", if changed == 1 { "" } else { "s" })),
                                cx,
                            );
                        } else {
                            window.push_notification(Notification::error(format!("Couldn't write: {}", failed.join(", "))), cx);
                        }
                        this.schedule_search(Duration::from_millis(200), cx);
                    });
                    true
                })
        });
    }

    fn toggle_button(
        id: &'static str,
        icon: Lucide,
        on: bool,
        tip: &'static str,
        cx: &mut Context<Self>,
        f: fn(&mut Self),
    ) -> impl IntoElement {
        Button::new(id).xsmall().icon(icon).tooltip(tip).when(on, |b| b.primary()).when(!on, |b| b.ghost()).on_click(cx.listener(
            move |this, _, _, cx| {
                f(this);
                this.schedule_search(Duration::ZERO, cx);
            },
        ))
    }

    pub(super) fn render_search(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let s = &self.search;
        if self.root.is_none() {
            return v_flex()
                .size_full()
                .child(Self::panel_header("Search", cx))
                .child(div().px_3().text_sm().text_color(theme.muted_foreground).child("Open a folder to search its files."))
                .into_any_element();
        }
        // Flatten into rows for the virtual list.
        #[derive(Clone, Copy)]
        enum Row {
            File(usize),
            Hit(usize, usize),
        }
        let mut rows = Vec::new();
        for (fi, f) in s.results.iter().enumerate() {
            rows.push(Row::File(fi));
            if !s.collapsed.contains(&f.path) {
                rows.extend((0..f.hits.len()).map(|hi| Row::Hit(fi, hi)));
            }
        }
        let summary = if s.running {
            "Searching…".to_string()
        } else if let Some(e) = &s.error {
            e.clone()
        } else if s.searched.is_some() {
            if s.total == 0 {
                "No results.".into()
            } else {
                format!(
                    "{}{} result{} in {} file{}",
                    s.total,
                    if s.truncated { "+" } else { "" },
                    if s.total == 1 { "" } else { "s" },
                    s.results.len(),
                    if s.results.len() == 1 { "" } else { "s" }
                )
            }
        } else {
            String::new()
        };
        let view = cx.entity().downgrade();
        // The list reads the results through the view when it paints.
        let list = uniform_list("search-results", rows.len(), move |range, _window, cx| {
            let Some(view) = view.upgrade() else { return Vec::new() };
            let ws = view.read(cx);
            let theme = cx.theme().clone();
            range
                .map(|i| match rows[i] {
                    Row::File(fi) => {
                        let f = &ws.search.results[fi];
                        let path = f.path.clone();
                        let (name, dir) = match f.rel.rsplit_once('/') {
                            Some((d, n)) => (n.to_string(), d.to_string()),
                            None => (f.rel.clone(), String::new()),
                        };
                        let collapsed = ws.search.collapsed.contains(&path);
                        let v = view.clone();
                        h_flex()
                            .id(("sr-file", i))
                            .h(px(22.))
                            .px_2()
                            .gap_1()
                            .text_sm()
                            .cursor_pointer()
                            .hover(|s| s.bg(theme.list_hover))
                            .child(
                                Icon::new(if collapsed { Lucide::ChevronRight } else { Lucide::ChevronDown })
                                    .xsmall()
                                    .text_color(theme.muted_foreground),
                            )
                            .child(Icon::new(super::file_icon(&name)).xsmall().text_color(theme.muted_foreground))
                            .child(div().child(name))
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
                            .child(div().px_1p5().rounded_full().bg(theme.secondary).text_xs().child(format!("{}", f.hits.len())))
                            .on_click(move |_, _, cx| {
                                let p = path.clone();
                                v.update(cx, |this, cx| {
                                    if !this.search.collapsed.remove(&p) {
                                        this.search.collapsed.insert(p);
                                    }
                                    cx.notify();
                                });
                            })
                            .into_any_element()
                    }
                    Row::Hit(fi, hi) => {
                        let f = &ws.search.results[fi];
                        let h = &f.hits[hi];
                        let (path, line, col, len) = (f.path.clone(), h.line, h.col, h.len);
                        let text = StyledText::new(h.preview.clone()).with_highlights(vec![(
                            h.range.clone(),
                            HighlightStyle { background_color: Some(theme.yellow.opacity(0.35)), ..Default::default() },
                        )]);
                        let v = view.clone();
                        h_flex()
                            .id(("sr-hit", i))
                            .h(px(22.))
                            .pl(px(34.))
                            .pr_2()
                            .text_sm()
                            .cursor_pointer()
                            .hover(|s| s.bg(theme.list_hover))
                            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(text))
                            .on_click(move |_, window, cx| {
                                let p = path.clone();
                                v.update(cx, |this, cx| this.open_hit(p, line, col, len, window, cx));
                            })
                            .into_any_element()
                    }
                })
                .collect()
        })
        .flex_1()
        .min_h_0();

        let filters = s.show_filters;
        v_flex()
            .size_full()
            .child(
                Self::panel_header("Search", cx).child(
                    h_flex()
                        .gap_0p5()
                        .child(
                            Button::new("sr-refresh")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::RefreshCw)
                                .tooltip("Search again")
                                .on_click(cx.listener(|this, _, _, cx| this.schedule_search(Duration::ZERO, cx))),
                        )
                        .child(Button::new("sr-collapse").ghost().xsmall().icon(Lucide::ChevronsDownUp).tooltip("Collapse All").on_click(
                            cx.listener(|this, _, _, cx| {
                                if this.search.collapsed.is_empty() {
                                    this.search.collapsed = this.search.results.iter().map(|f| f.path.clone()).collect();
                                } else {
                                    this.search.collapsed.clear();
                                }
                                cx.notify();
                            }),
                        )),
                ),
            )
            .child(
                h_flex()
                    .px_2()
                    .gap_1()
                    .items_start()
                    .child(
                        Button::new("sr-toggle-replace")
                            .ghost()
                            .xsmall()
                            .mt(px(3.))
                            .icon(if s.show_replace { Lucide::ChevronDown } else { Lucide::ChevronRight })
                            .tooltip("Toggle Replace")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.search.show_replace = !this.search.show_replace;
                                cx.notify();
                            })),
                    )
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(
                                Input::new(&s.query).small().suffix(
                                    h_flex()
                                        .gap_0p5()
                                        .child(Self::toggle_button("sr-case", Lucide::CaseSensitive, s.case, "Match Case", cx, |t| {
                                            t.search.case = !t.search.case
                                        }))
                                        .child(Self::toggle_button("sr-word", Lucide::WholeWord, s.word, "Match Whole Word", cx, |t| {
                                            t.search.word = !t.search.word
                                        }))
                                        .child(Self::toggle_button(
                                            "sr-regex",
                                            Lucide::Regex,
                                            s.regex,
                                            "Use Regular Expression",
                                            cx,
                                            |t| t.search.regex = !t.search.regex,
                                        )),
                                ),
                            )
                            .when(s.show_replace, |el| {
                                el.child(
                                    h_flex().gap_1().child(Input::new(&s.replace).small().flex_1()).child(
                                        Button::new("sr-replace-all")
                                            .ghost()
                                            .xsmall()
                                            .icon(Lucide::ReplaceAll)
                                            .tooltip("Replace All")
                                            .disabled(s.results.is_empty())
                                            .on_click(cx.listener(|this, _, window, cx| this.replace_all(window, cx))),
                                    ),
                                )
                            }),
                    ),
            )
            .child(
                h_flex().px_3().pt_1().justify_end().child(
                    Button::new("sr-filters")
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Ellipsis)
                        .tooltip("Toggle Search Details")
                        .when(filters, |b| b.primary())
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.search.show_filters = !this.search.show_filters;
                            cx.notify();
                        })),
                ),
            )
            .when(filters, |el| {
                el.child(
                    v_flex()
                        .px_3()
                        .gap_1()
                        .text_xs()
                        .text_color(theme.muted_foreground)
                        .child("files to include")
                        .child(Input::new(&s.include).small())
                        .child("files to exclude")
                        .child(Input::new(&s.exclude).small()),
                )
            })
            .child(
                div().px_3().py_1().text_xs().text_color(if s.error.is_some() { theme.red } else { theme.muted_foreground }).child(summary),
            )
            .child(list)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn finds_and_filters() {
        let d = std::env::temp_dir().join(format!("umbra-search-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::create_dir_all(d.join("Packages")).unwrap();
        std::fs::write(d.join("src/a.luau"), "local Players = game:GetService(\"Players\")\nprint(players)\n").unwrap();
        std::fs::write(d.join("Packages/b.luau"), "Players\n").unwrap();
        std::fs::write(d.join("notes.md"), "Players are fun\n").unwrap();
        let q = |text: &str, case, word| Query { text: text.into(), case, word, regex: false };
        let (r, total, _) = search_files(&d, &q("players", false, false), &[], &[]).unwrap();
        assert_eq!(total, 5);
        assert_eq!(r.len(), 3);
        let (_, total, _) = search_files(&d, &q("players", true, false), &[], &[]).unwrap();
        assert_eq!(total, 1);
        let (r, _, _) = search_files(&d, &q("Players", true, false), &["*.luau".into()], &["Packages".into()]).unwrap();
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].rel, "src/a.luau");
        assert_eq!(r[0].hits[0].col, 6);
        assert_eq!(&r[0].hits[0].preview[r[0].hits[0].range.clone()], "Players");
        assert!(search_files(&d, &Query { text: "(".into(), case: false, word: false, regex: true }, &[], &[]).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
