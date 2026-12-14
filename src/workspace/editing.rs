//! Editor commands from the Electron app: toggle comment, move/copy lines, select next/all
//! occurrences, word wrap, Format Document (Umbra's re-indenter), Go to Line, Go to Symbol,
//! the outline and breadcrumbs, Find References, Rename Symbol and parameter hints.

use std::{path::PathBuf, time::Duration};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable, WindowExt, h_flex,
    input::{EditorState, InputEvent, Position, RopeExt},
    notification::Notification,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};
use serde_json::{Value, json};

use super::Workspace;
use crate::{
    actions::*,
    lsp,
    luau_core::{self, SymKind, Symbol},
};

/// A symbol of the active document, flattened for lists.
#[derive(Clone)]
pub struct FlatSymbol {
    pub name: String,
    pub kind: SymKind,
    pub depth: usize,
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub len: u32,
}

fn flatten(list: &[Symbol], depth: usize, out: &mut Vec<FlatSymbol>) {
    for s in list {
        // `sel` is the name's last part (`go` in `M.go`).
        out.push(FlatSymbol {
            name: s.name.clone(),
            kind: s.kind,
            depth,
            line: s.sel.line,
            col: s.sel.col,
            end_line: s.range.eline,
            len: s.sel.ecol.saturating_sub(s.sel.col).max(1),
        });
        flatten(&s.children, depth + 1, out);
    }
}

/// Top-level declarations of a TypeScript file (and the methods of its classes), found by
/// line patterns: enough for the outline, breadcrumbs and Go to Symbol.
fn ts_symbols(text: &str, out: &mut Vec<FlatSymbol>) {
    use std::sync::LazyLock;
    static TOP: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:(?:async\s+)?function\*?\s+(?P<f>[A-Za-z_$][\w$]*)|(?:abstract\s+)?class\s+(?P<c>[A-Za-z_$][\w$]*)|(?:interface|type|enum|namespace)\s+(?P<t>[A-Za-z_$][\w$]*)|(?:const|let|var)\s+(?P<v>[A-Za-z_$][\w$]*))",
        )
        .unwrap()
    });
    static METHOD: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^\s+(?:(?:public|private|protected|static|readonly|async|override|abstract|get|set)\s+)*(?P<m>[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(").unwrap()
    });
    let lines: Vec<&str> = text.lines().collect();
    // The line where the braces opened on `start` close again.
    let end_of = |start: usize| -> usize {
        let mut depth = 0i32;
        let mut opened = false;
        for (i, l) in lines.iter().enumerate().skip(start) {
            for ch in l.chars() {
                match ch {
                    '{' => {
                        depth += 1;
                        opened = true;
                    }
                    '}' => depth -= 1,
                    _ => {}
                }
            }
            if (opened && depth <= 0) || (!opened && (l.trim_end().ends_with(';') || i > start + 40)) {
                return i;
            }
        }
        lines.len().saturating_sub(1)
    };
    let mut class_until: Option<usize> = None;
    for (i, l) in lines.iter().enumerate() {
        if class_until.is_some_and(|e| i <= e) {
            if let Some(c) = METHOD.captures(l) {
                let m = c.name("m").unwrap();
                if !matches!(m.as_str(), "if" | "for" | "while" | "switch" | "return" | "constructor" | "super")
                    || m.as_str() == "constructor"
                {
                    out.push(FlatSymbol {
                        name: m.as_str().to_string(),
                        kind: SymKind::Method,
                        depth: 1,
                        line: i as u32,
                        col: m.start() as u32,
                        end_line: end_of(i) as u32,
                        len: m.len() as u32,
                    });
                }
            }
            continue;
        }
        class_until = None;
        let Some(c) = TOP.captures(l) else { continue };
        let (m, kind) = if let Some(m) = c.name("f") {
            (m, SymKind::Function)
        } else if let Some(m) = c.name("c") {
            class_until = Some(end_of(i));
            (m, SymKind::Type)
        } else if let Some(m) = c.name("t") {
            (m, SymKind::Type)
        } else {
            (c.name("v").unwrap(), SymKind::Variable)
        };
        out.push(FlatSymbol {
            name: m.as_str().to_string(),
            kind,
            depth: 0,
            line: i as u32,
            col: m.start() as u32,
            end_line: end_of(i) as u32,
            len: m.len() as u32,
        });
    }
}

/// Symbols for a document: Luau functions/types/top-level locals, or Markdown headings.
pub fn symbols_for(lang: &str, text: &str) -> Vec<FlatSymbol> {
    let mut out = Vec::new();
    match lang {
        "luau" => flatten(&luau_core::analyze(text).symbols, 0, &mut out),
        "typescript" | "tsx" | "javascript" => ts_symbols(text, &mut out),
        "markdown" => {
            let mut fence = false;
            for (i, l) in text.lines().enumerate() {
                if l.trim_start().starts_with("```") {
                    fence = !fence;
                }
                if fence {
                    continue;
                }
                let hashes = l.chars().take_while(|c| *c == '#').count();
                if (1..=6).contains(&hashes) && l[hashes..].starts_with(' ') {
                    let name = l[hashes..].trim().to_string();
                    let len = name.chars().count() as u32;
                    out.push(FlatSymbol {
                        name,
                        kind: SymKind::Type,
                        depth: hashes - 1,
                        line: i as u32,
                        col: hashes as u32 + 1,
                        end_line: i as u32,
                        len,
                    });
                }
            }
        }
        _ => {}
    }
    out
}

/// Line comment prefix for a language.
fn comment_prefix(lang: &str) -> Option<&'static str> {
    match lang {
        "luau" => Some("--"),
        "typescript" | "tsx" | "javascript" | "json" => Some("//"),
        "toml" | "yaml" | "bash" => Some("#"),
        _ => None,
    }
}

/// Toggles `prefix` comments on `lines`: removes them if every non-blank line has one.
pub fn toggle_comment_lines(lines: &[&str], prefix: &str) -> Vec<String> {
    let all = lines.iter().filter(|l| !l.trim().is_empty()).all(|l| l.trim_start().starts_with(prefix));
    let indent = lines.iter().filter(|l| !l.trim().is_empty()).map(|l| l.len() - l.trim_start().len()).min().unwrap_or(0);
    lines
        .iter()
        .map(|l| {
            if l.trim().is_empty() {
                return l.to_string();
            }
            if all {
                let cut = l.len() - l.trim_start().len();
                let rest = &l[cut + prefix.len()..];
                format!("{}{}", &l[..cut], rest.strip_prefix(' ').unwrap_or(rest))
            } else {
                format!("{}{prefix} {}", &l[..indent], &l[indent..])
            }
        })
        .collect()
}

pub struct SigHelp {
    pub doc_id: usize,
    pub label: String,
    pub active: Option<std::ops::Range<usize>>,
    pub doc: Option<String>,
}

pub struct RefHit {
    pub path: PathBuf,
    pub rel: String,
    pub line: u32,
    pub col: u32,
    pub len: u32,
    pub preview: SharedString,
}

impl Workspace {
    /// The active text document's index and editor.
    pub(super) fn active_editor(&self) -> Option<(usize, Entity<EditorState>)> {
        let ix = self.active?;
        let d = self.docs.get(ix)?;
        (!d.is_page()).then(|| (ix, d.editor.clone()))
    }

    /// Replaces whole lines `first..=last` with `new_lines`, then selects `select` (byte offsets
    /// relative to the start of the replaced block).
    fn replace_lines(
        editor: &Entity<EditorState>,
        first: u32,
        last: u32,
        new_lines: &[String],
        select: Option<std::ops::Range<usize>>,
        window: &mut Window,
        cx: &mut App,
    ) {
        editor.update(cx, |e, cx| {
            let rope = e.text().clone();
            let start = rope.line_start_offset(first as usize);
            let end = rope.line_end_offset(last as usize);
            let range = lsp_types::Range { start: rope.offset_to_position(start), end: rope.offset_to_position(end) };
            e.apply_lsp_edits(&vec![lsp_types::TextEdit { range, new_text: new_lines.join("\n") }], window, cx);
            if let Some(sel) = select {
                e.set_selected_range(start + sel.start..start + sel.end, cx);
            }
            cx.emit(InputEvent::Change);
            cx.notify();
        });
    }

    /// (first line, last line, lines) covered by the selection.
    fn selected_lines(editor: &Entity<EditorState>, cx: &App) -> (u32, u32, Vec<String>, std::ops::Range<usize>) {
        let e = editor.read(cx);
        let rope = e.text().clone();
        let sel = e.selected_range();
        let a = rope.offset_to_position(sel.start).line;
        let mut b = rope.offset_to_position(sel.end).line;
        if sel.end > sel.start && rope.offset_to_position(sel.end).character == 0 && b > a {
            b -= 1;
        }
        let lines = (a..=b)
            .map(|l| {
                let s = rope.line_start_offset(l as usize);
                let e = rope.line_end_offset(l as usize);
                rope.slice(s..e).to_string()
            })
            .collect();
        (a, b, lines, sel)
    }

    pub(super) fn on_toggle_comment(&mut self, _: &ToggleComment, window: &mut Window, cx: &mut Context<Self>) {
        let Some((ix, ed)) = self.active_editor() else { return };
        let Some(prefix) = comment_prefix(self.docs[ix].lang) else { return };
        let (a, b, lines, _) = Self::selected_lines(&ed, cx);
        let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
        let out = toggle_comment_lines(&refs, prefix);
        let len = out.join("\n").len();
        Self::replace_lines(&ed, a, b, &out, Some(if a == b { len..len } else { 0..len }), window, cx);
    }

    fn move_lines(&mut self, down: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, ed)) = self.active_editor() else { return };
        let (a, b, lines, _) = Self::selected_lines(&ed, cx);
        let total = ed.read(cx).text().lines_len() as u32;
        if (!down && a == 0) || (down && b + 1 >= total) {
            return;
        }
        let other_line = if down { b + 1 } else { a - 1 };
        let other = {
            let rope = ed.read(cx).text().clone();
            rope.slice(rope.line_start_offset(other_line as usize)..rope.line_end_offset(other_line as usize)).to_string()
        };
        let block = lines.join("\n");
        let (new, sel) = if down {
            let off = other.len() + 1;
            (vec![other, block.clone()], off..off + block.len())
        } else {
            (vec![block.clone(), other], 0..block.len())
        };
        let (first, last) = if down { (a, b + 1) } else { (a - 1, b) };
        Self::replace_lines(&ed, first, last, &new, Some(sel), window, cx);
    }

    pub(super) fn on_move_line_up(&mut self, _: &MoveLineUp, window: &mut Window, cx: &mut Context<Self>) {
        self.move_lines(false, window, cx);
    }
    pub(super) fn on_move_line_down(&mut self, _: &MoveLineDown, window: &mut Window, cx: &mut Context<Self>) {
        self.move_lines(true, window, cx);
    }

    pub(super) fn on_copy_line_down(&mut self, _: &CopyLineDown, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, ed)) = self.active_editor() else { return };
        let (a, b, lines, _) = Self::selected_lines(&ed, cx);
        let block = lines.join("\n");
        let off = block.len() + 1;
        let mut new = lines.clone();
        new.extend(lines);
        Self::replace_lines(&ed, a, b, &new, Some(off..off + block.len()), window, cx);
    }

    /// Ctrl+D: select the word, then add the next occurrence of the selection.
    pub(super) fn on_select_next(&mut self, _: &SelectNextOccurrence, _: &mut Window, cx: &mut Context<Self>) {
        let Some((_, ed)) = self.active_editor() else { return };
        ed.update(cx, |e, cx| {
            let text = e.value().to_string();
            let sels = e.selections();
            let Some((last, _)) = sels.last().cloned() else { return };
            if last.is_empty() {
                let (s, t) = word_at(&text, last.start);
                if s < t {
                    e.set_selected_range(s..t, cx);
                }
                return;
            }
            let needle = &text[last.clone()];
            let from = sels.iter().map(|(r, _)| r.end).max().unwrap_or(0);
            let hit = text[from..].find(needle).map(|i| from + i).or_else(|| text.find(needle));
            if let Some(i) = hit {
                let r = i..i + needle.len();
                if !sels.iter().any(|(s, _)| *s == r) {
                    e.add_selection(r, cx);
                }
            }
        });
    }

    pub(super) fn on_select_all_occurrences(&mut self, _: &SelectAllOccurrences, _: &mut Window, cx: &mut Context<Self>) {
        let Some((_, ed)) = self.active_editor() else { return };
        ed.update(cx, |e, cx| {
            let text = e.value().to_string();
            let mut r = e.selected_range();
            if r.is_empty() {
                let (s, t) = word_at(&text, r.start);
                r = s..t;
            }
            if r.is_empty() {
                return;
            }
            let needle = text[r].to_string();
            let all: Vec<(std::ops::Range<usize>, bool)> = text.match_indices(&needle).map(|(i, _)| (i..i + needle.len(), false)).collect();
            if !all.is_empty() {
                e.set_selections(all, cx);
            }
        });
    }

    pub(super) fn on_toggle_word_wrap(&mut self, _: &ToggleWordWrap, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.word_wrap = !self.settings.word_wrap;
        self.settings.save();
        let v = self.settings.word_wrap;
        for d in &self.docs {
            let md = d.is_markdown();
            d.editor.update(cx, |e, cx| e.set_soft_wrap(v || md, window, cx));
        }
        cx.notify();
    }

    /// Formatted text for a document, or None if Umbra has no formatter for it.
    pub(super) fn formatted(&self, ix: usize, cx: &App) -> Option<String> {
        let d = self.docs.get(ix)?;
        let text = d.editor.read(cx).value().to_string();
        let unit = " ".repeat(self.settings.tab_size);
        let name = d.path.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        let out = match d.lang {
            "luau" => luau_core::format(&text, &unit),
            "json" if name.ends_with(".project.json") => {
                let v = crate::sourcemap::parse_jsonc(&text).ok()?;
                let (ind, eol) = crate::project::style_of(&text);
                crate::project::format_project(&v, &ind, eol)
            }
            "json" => {
                let v: Value = serde_json::from_str(&text).ok()?;
                let mut buf = Vec::new();
                let fmt = serde_json::ser::PrettyFormatter::with_indent(unit.as_bytes());
                let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
                serde::Serialize::serialize(&v, &mut ser).ok()?;
                String::from_utf8(buf).ok()? + "\n"
            }
            _ => return None,
        };
        (out != text).then_some(out)
    }

    /// Replaces the whole document with `text` as one undoable edit, keeping the cursor line.
    pub(super) fn replace_all_text(editor: &Entity<EditorState>, text: String, window: &mut Window, cx: &mut App) {
        editor.update(cx, |e, cx| {
            let rope = e.text().clone();
            let pos = e.cursor_position();
            let end = rope.offset_to_position(rope.len());
            e.apply_lsp_edits(
                &vec![lsp_types::TextEdit { range: lsp_types::Range { start: Position::default(), end }, new_text: text }],
                window,
                cx,
            );
            let rope = e.text().clone();
            let line = pos.line.min(rope.lines_len().saturating_sub(1) as u32);
            let len = rope.line_end_offset(line as usize) - rope.line_start_offset(line as usize);
            e.set_cursor_position(Position { line, character: pos.character.min(len as u32) }, window, cx);
            cx.emit(InputEvent::Change);
        });
    }

    pub(super) fn on_format_document(&mut self, _: &FormatDocument, window: &mut Window, cx: &mut Context<Self>) {
        let Some((ix, ed)) = self.active_editor() else { return };
        // StyLua, when it's on.
        if let Some(text) = self.stylua_format(ix, window, cx) {
            if let Some(text) = text {
                Self::replace_all_text(&ed, text, window, cx);
            }
            return;
        }
        match self.formatted(ix, cx) {
            Some(text) => Self::replace_all_text(&ed, text, window, cx),
            None if !matches!(self.docs[ix].lang, "luau" | "json") => window.push_notification("Umbra can format Luau and JSON files.", cx),
            None => {}
        }
    }

    pub(super) fn on_go_to_line(&mut self, _: &GoToLine, window: &mut Window, cx: &mut Context<Self>) {
        let Some((ix, _)) = self.active_editor() else { return };
        let total = self.docs[ix].editor.read(cx).text().lines_len();
        let cur = self.docs[ix].editor.read(cx).cursor_position();
        let title = format!("Go to line (1–{total}), optionally :column");
        self.prompt_name(&title, &format!("{}", cur.line + 1), window, cx, move |this, v, window, cx| {
            let mut parts = v.split([':', ',']);
            let line = parts.next().and_then(|l| l.trim().parse::<u32>().ok()).unwrap_or(1).max(1) - 1;
            let col = parts.next().and_then(|c| c.trim().parse::<u32>().ok()).unwrap_or(1).max(1) - 1;
            this.reveal_range(ix, Position { line, character: col }, 0, window, cx);
        });
    }

    pub(super) fn on_go_to_symbol(&mut self, _: &GoToSymbol, window: &mut Window, cx: &mut Context<Self>) {
        if self.active_editor().is_none() {
            return;
        }
        self.open_palette(super::PaletteMode::Symbols, window, cx);
    }

    pub(super) fn active_symbols(&self, cx: &App) -> Vec<FlatSymbol> {
        match self.active_editor() {
            Some((ix, ed)) => symbols_for(self.docs[ix].lang, &ed.read(cx).value()),
            None => Vec::new(),
        }
    }

    pub(super) fn reveal_symbol(&mut self, s: &FlatSymbol, window: &mut Window, cx: &mut Context<Self>) {
        if let Some((ix, _)) = self.active_editor() {
            self.reveal_range(ix, Position { line: s.line, character: s.col }, s.len, window, cx);
        }
    }

    // ----- LSP navigation ------------------------------------------------------------------

    fn lsp_target(&self, cx: &App) -> Option<(std::sync::Arc<lsp::LspClient>, String, Position, String)> {
        let (ix, ed) = self.active_editor()?;
        let d = &self.docs[ix];
        let client = if d.is_luau() { self.lsp.clone()? } else { self.ts_client(d)? };
        let uri = lsp::file_uri(d.path.as_ref()?);
        let e = ed.read(cx);
        let text = e.value().to_string();
        client.sync(&uri, &text);
        Some((client, uri, e.cursor_position(), text))
    }

    pub(super) fn on_find_references(&mut self, _: &FindReferences, window: &mut Window, cx: &mut Context<Self>) {
        let Some((client, uri, pos, _)) = self.lsp_target(cx) else {
            window.push_notification("Find References needs luau-lsp (Settings → Luau IntelliSense).", cx);
            return;
        };
        let fut = client.request(
            "textDocument/references",
            json!({ "textDocument": { "uri": uri }, "position": { "line": pos.line, "character": pos.character }, "context": { "includeDeclaration": true } }),
            Duration::from_secs(15),
        );
        let root = self.root.clone();
        cx.spawn_in(window, async move |this, cx| {
            let res = fut.await;
            let hits = smol::unblock(move || -> Result<Vec<RefHit>, String> {
                let v = res.map_err(|e| e.to_string())?;
                let locs: Vec<lsp_types::Location> = serde_json::from_value(v).unwrap_or_default();
                let mut cache: std::collections::HashMap<PathBuf, Vec<String>> = Default::default();
                Ok(locs
                    .into_iter()
                    .filter_map(|l| {
                        let path = lsp::uri_to_path(l.uri.as_str())?;
                        let lines = cache
                            .entry(path.clone())
                            .or_insert_with(|| std::fs::read_to_string(&path).unwrap_or_default().lines().map(str::to_string).collect());
                        let text = lines.get(l.range.start.line as usize).cloned().unwrap_or_default();
                        let rel =
                            root.as_ref().and_then(|r| path.strip_prefix(r).ok()).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                        let len = if l.range.end.line == l.range.start.line {
                            l.range.end.character.saturating_sub(l.range.start.character)
                        } else {
                            0
                        };
                        Some(RefHit {
                            path,
                            rel,
                            line: l.range.start.line,
                            col: l.range.start.character,
                            len,
                            preview: text.trim().to_string().into(),
                        })
                    })
                    .collect())
            })
            .await;
            let _ = this.update_in(cx, |this, window, cx| match hits {
                Ok(h) if h.is_empty() => window.push_notification("No references found.", cx),
                Ok(h) => {
                    this.references = h;
                    this.bottom = Some(super::bottom::BottomTab::References);
                    cx.notify();
                }
                Err(e) => window.push_notification(Notification::error(format!("Find References failed: {e}")), cx),
            });
        })
        .detach();
    }

    pub(super) fn on_rename_symbol(&mut self, _: &RenameSymbol, window: &mut Window, cx: &mut Context<Self>) {
        let Some((client, uri, pos, text)) = self.lsp_target(cx) else {
            window.push_notification("Rename Symbol needs luau-lsp (Settings → Luau IntelliSense).", cx);
            return;
        };
        let offset = lsp_offset_chars(&text, pos);
        let (s, e) = word_at(&text, offset);
        if s == e {
            return;
        }
        let old = text[s..e].to_string();
        let initial = old.clone();
        self.prompt_name(&format!("Rename “{old}” to"), &initial, window, cx, move |_this, new, window, cx| {
            if new == old {
                return;
            }
            let fut = client.request(
                "textDocument/rename",
                json!({ "textDocument": { "uri": uri }, "position": { "line": pos.line, "character": pos.character }, "newName": new }),
                Duration::from_secs(15),
            );
            cx.spawn_in(window, async move |this, cx| {
                let res = fut.await;
                let _ = this.update_in(cx, |this, window, cx| match res {
                    Ok(v) if !v.is_null() => match serde_json::from_value::<lsp_types::WorkspaceEdit>(v) {
                        Ok(edit) => {
                            let n = this.apply_workspace_edit(edit, window, cx);
                            window.push_notification(format!("Renamed in {n} file{}.", if n == 1 { "" } else { "s" }), cx);
                        }
                        Err(e) => window.push_notification(Notification::error(e.to_string()), cx),
                    },
                    Ok(_) => window.push_notification("This symbol can't be renamed.", cx),
                    Err(e) => window.push_notification(Notification::error(format!("Rename failed: {e}")), cx),
                });
            })
            .detach();
        });
    }

    /// Applies an LSP WorkspaceEdit: open files get unsaved edits, others are written to disk.
    pub(super) fn apply_workspace_edit(&mut self, edit: lsp_types::WorkspaceEdit, window: &mut Window, cx: &mut Context<Self>) -> usize {
        let mut per_file: Vec<(String, Vec<lsp_types::TextEdit>)> = Vec::new();
        if let Some(changes) = edit.changes {
            for (u, e) in changes {
                per_file.push((u.as_str().to_string(), e));
            }
        }
        if let Some(lsp_types::DocumentChanges::Edits(list)) = edit.document_changes {
            for d in list {
                let edits = d.edits.into_iter().map(|e| match e {
                    lsp_types::OneOf::Left(t) => t,
                    lsp_types::OneOf::Right(a) => a.text_edit,
                });
                per_file.push((d.text_document.uri.as_str().to_string(), edits.collect()));
            }
        }
        let mut n = 0;
        for (uri, mut edits) in per_file {
            let Some(path) = lsp::uri_to_path(&uri) else { continue };
            n += 1;
            if let Some(d) = self.docs.iter().find(|d| d.path.as_ref() == Some(&path)) {
                let ed = d.editor.clone();
                ed.update(cx, |e, cx| {
                    e.apply_lsp_edits(&edits, window, cx);
                    cx.emit(InputEvent::Change);
                });
            } else if let Ok(mut text) = std::fs::read_to_string(&path) {
                edits.sort_by_key(|e| std::cmp::Reverse((e.range.start.line, e.range.start.character)));
                for e in edits {
                    let a = lsp_offset_chars(&text, e.range.start);
                    let b = lsp_offset_chars(&text, e.range.end);
                    text.replace_range(a..b, &e.new_text);
                }
                let _ = std::fs::write(&path, text);
            }
        }
        n
    }

    /// Parameter hints: asked for after `(` or `,`, cleared after `)`.
    pub(super) fn update_signature_help(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let d = &self.docs[ix];
        if !d.lsp_attached {
            return;
        }
        let e = d.editor.read(cx);
        let rope = e.text().clone();
        let pos = e.cursor_position();
        let off = rope.position_to_offset(&pos);
        let prev = rope.chars_at(off).reversed().next();
        match prev {
            Some('(' | ',') => {}
            Some(')' | '\n') | None => {
                self.sig_help = None;
                return;
            }
            _ => return,
        }
        let Some((client, uri, pos, _)) = self.lsp_target(cx) else { return };
        let doc_id = d.id;
        let fut = client.request(
            "textDocument/signatureHelp",
            json!({ "textDocument": { "uri": uri }, "position": { "line": pos.line, "character": pos.character } }),
            Duration::from_secs(5),
        );
        cx.spawn_in(window, async move |this, cx| {
            let res = fut.await;
            let _ = this.update(cx, |this, cx| {
                this.sig_help = res.ok().and_then(|v| serde_json::from_value::<lsp_types::SignatureHelp>(v).ok()).and_then(|h| {
                    let sig = h.signatures.get(h.active_signature.unwrap_or(0) as usize)?.clone();
                    let ap = sig.active_parameter.or(h.active_parameter).unwrap_or(0) as usize;
                    let active = sig.parameters.as_ref().and_then(|p| p.get(ap)).and_then(|p| match &p.label {
                        lsp_types::ParameterLabel::Simple(s) => sig.label.find(s.as_str()).map(|i| i..i + s.len()),
                        lsp_types::ParameterLabel::LabelOffsets([a, b]) => {
                            let a = sig.label.char_indices().nth(*a as usize).map(|(i, _)| i)?;
                            let b = sig.label.char_indices().nth(*b as usize).map(|(i, _)| i).unwrap_or(sig.label.len());
                            Some(a..b)
                        }
                    });
                    let doc = sig.documentation.map(|d| match d {
                        lsp_types::Documentation::String(s) => s,
                        lsp_types::Documentation::MarkupContent(m) => m.value,
                    });
                    Some(SigHelp { doc_id, label: sig.label, active, doc })
                });
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn render_signature_help(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let h = self.sig_help.as_ref()?;
        let d = self.active.and_then(|i| self.docs.get(i))?;
        if d.id != h.doc_id {
            return None;
        }
        let theme = cx.theme().clone();
        let mut text = StyledText::new(h.label.clone());
        if let Some(r) = h.active.clone() {
            text = text.with_highlights(vec![(
                r,
                HighlightStyle {
                    font_weight: Some(FontWeight::BOLD),
                    color: Some(theme.foreground),
                    underline: Some(UnderlineStyle { thickness: px(1.), ..Default::default() }),
                    ..Default::default()
                },
            )]);
        }
        Some(
            v_flex()
                .absolute()
                .bottom(px(10.))
                .right(px(18.))
                .max_w(px(640.))
                .p_2()
                .gap_1()
                .rounded(theme.radius)
                .border_1()
                .border_color(theme.border)
                .bg(theme.popover)
                .shadow_md()
                .text_color(theme.muted_foreground)
                .font_family(theme.mono_font_family.clone())
                .text_sm()
                .child(text)
                .when_some(h.doc.clone().filter(|d| !d.trim().is_empty()), |el, doc| {
                    el.child(div().font_family(theme.font_family.clone()).text_xs().child(doc.lines().next().unwrap_or("").to_string()))
                })
                .into_any_element(),
        )
    }

    // ----- outline & breadcrumbs -------------------------------------------------------------

    pub(super) fn render_outline(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let syms = self.active_symbols(cx);
        let cur_line = self.active_editor().map(|(_, e)| e.read(cx).cursor_position().line);
        let current = cur_line.and_then(|l| syms.iter().rposition(|s| s.line <= l && l <= s.end_line.max(s.line)));
        let open = self.outline_open;
        let mut list = v_flex();
        if syms.is_empty() {
            list = list.child(div().px_3().pb_2().text_xs().text_color(theme.muted_foreground).child("No symbols in this file."));
        }
        for (i, s) in syms.iter().enumerate() {
            let icon = match s.kind {
                SymKind::Function | SymKind::Method => Lucide::SquareFunction,
                SymKind::Type => Lucide::Shapes,
                SymKind::Variable => Lucide::Variable,
            };
            let sym = s.clone();
            list = list.child(
                h_flex()
                    .id(("outline", i))
                    .h(px(22.))
                    .pl(px(12. + 14. * s.depth as f32))
                    .pr_2()
                    .gap_1p5()
                    .text_sm()
                    .cursor_pointer()
                    .when(current == Some(i), |el| el.bg(theme.list_active))
                    .hover(|st| st.bg(theme.list_hover))
                    .child(Icon::new(icon).xsmall().text_color(theme.muted_foreground))
                    .child(div().overflow_hidden().text_ellipsis().whitespace_nowrap().child(s.name.clone()))
                    .child(div().text_xs().text_color(theme.muted_foreground).child(format!("{}", s.line + 1)))
                    .on_click(cx.listener(move |this, _, window, cx| this.reveal_symbol(&sym, window, cx))),
            );
        }
        v_flex()
            .flex_none()
            .max_h(relative(0.45))
            .border_t_1()
            .border_color(theme.border)
            .child(
                h_flex()
                    .id("outline-header")
                    .h(px(26.))
                    .px_2()
                    .gap_1()
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(theme.muted_foreground)
                    .cursor_pointer()
                    .child(Icon::new(if open { Lucide::ChevronDown } else { Lucide::ChevronRight }).xsmall())
                    .child("OUTLINE")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.outline_open = !this.outline_open;
                        cx.notify();
                    })),
            )
            .when(open, |el| el.child(div().id("outline-scroll").overflow_y_scroll().child(list)))
            .into_any_element()
    }

    pub(super) fn render_breadcrumbs(&self, ix: usize, cx: &mut Context<Self>) -> Option<AnyElement> {
        let d = self.docs.get(ix)?;
        let path = d.path.as_ref()?;
        let theme = cx.theme().clone();
        let rel = self.root.as_ref().and_then(|r| path.strip_prefix(r).ok()).unwrap_or(path).to_string_lossy().replace('\\', "/");
        let mut parts: Vec<String> = rel.split('/').map(str::to_string).collect();
        let line = d.editor.read(cx).cursor_position().line;
        let syms = symbols_for(d.lang, &d.editor.read(cx).value());
        // The chain of symbols around the cursor, outermost first.
        let mut chain: Vec<&FlatSymbol> = Vec::new();
        for s in &syms {
            if s.line <= line && line <= s.end_line && s.kind != SymKind::Variable {
                chain.truncate(s.depth);
                chain.push(s);
            }
        }
        parts.extend(chain.iter().map(|s| s.name.clone()));
        let n = parts.len();
        Some(
            h_flex()
                .h(px(22.))
                .flex_none()
                .px_3()
                .gap_1()
                .text_xs()
                .text_color(theme.muted_foreground)
                .bg(theme.background)
                .children(parts.into_iter().enumerate().flat_map(|(i, p)| {
                    let last = i + 1 == n;
                    let mut v = vec![div().when(last, |d| d.text_color(theme.foreground)).child(p).into_any_element()];
                    if !last {
                        v.push(Icon::new(Lucide::ChevronRight).size(px(10.)).into_any_element());
                    }
                    v
                }))
                .into_any_element(),
        )
    }
}

/// Byte offset of an LSP-style (line, char) position in text (characters, not UTF-16).
pub fn lsp_offset_chars(text: &str, pos: Position) -> usize {
    let mut off = 0;
    for (i, line) in text.split_inclusive('\n').enumerate() {
        if i as u32 == pos.line {
            return off + line.char_indices().nth(pos.character as usize).map(|(b, _)| b).unwrap_or(line.trim_end_matches('\n').len());
        }
        off += line.len();
    }
    text.len()
}

/// The identifier around byte offset `at`.
pub fn word_at(text: &str, at: usize) -> (usize, usize) {
    let is_w = |c: char| c.is_alphanumeric() || c == '_';
    let at = at.min(text.len());
    let s = text[..at].char_indices().rev().take_while(|(_, c)| is_w(*c)).last().map(|(i, _)| i).unwrap_or(at);
    let e = text[at..].char_indices().find(|(_, c)| !is_w(*c)).map(|(i, _)| at + i).unwrap_or(text.len());
    (s, e)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn comments() {
        assert_eq!(toggle_comment_lines(&["  a()", "", "    b()"], "--"), ["  -- a()", "", "  --   b()"]);
        assert_eq!(toggle_comment_lines(&["  -- a()", "  --b()"], "--"), ["  a()", "  b()"]);
    }

    #[::core::prelude::v1::test]
    fn words_and_offsets() {
        let t = "local abc = x\nprint(abc)";
        assert_eq!(word_at(t, 8), (6, 9));
        assert_eq!(lsp_offset_chars(t, Position { line: 1, character: 6 }), 20);
        let md = symbols_for("markdown", "# A\ntext\n## B\n```\n# not\n```");
        assert_eq!(md.iter().map(|s| (s.name.as_str(), s.depth)).collect::<Vec<_>>(), [("A", 0), ("B", 1)]);
        let ts = symbols_for(
            "typescript",
            "import x from \"y\";\nexport class Shop {\n\tprivate coins = 0;\n\tpublic buy(price: number): boolean {\n\t\tif (x) {\n\t\t}\n\t\treturn true;\n\t}\n}\nexport function main() {\n}\nconst Players = game.GetService(\"Players\");\ninterface Stats {\n}",
        );
        assert_eq!(
            ts.iter().map(|s| (s.name.as_str(), s.depth, s.line, s.end_line)).collect::<Vec<_>>(),
            [("Shop", 0, 1, 8), ("buy", 1, 3, 7), ("main", 0, 9, 10), ("Players", 0, 11, 11), ("Stats", 0, 12, 13)]
        );
        let lu = symbols_for("luau", "local M = {}\nfunction M.go()\nend");
        assert_eq!(lu[1].name, "M.go");
        assert_eq!((lu[1].line, lu[1].col, lu[1].len), (1, 11, 2));
    }
}
