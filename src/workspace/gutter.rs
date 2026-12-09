//! Git change markers in the editor gutter (added / modified / deleted lines compared with
//! HEAD), like the Electron app's Monaco decorations.

use std::{cell::RefCell, ops::Range, path::Path, rc::Rc, sync::Arc, time::Duration};

use gpui_kit::component::{
    ActiveTheme,
    input::{LineDecoration, LineDecorationProvider},
};
use gpui_kit::*;

use super::{Workspace, git};
use crate::assets::{GUTTER_BAR, GUTTER_DELETED};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Added,
    Modified,
    /// Lines were removed just below this row.
    Deleted,
}

/// Rows with a mark, sorted by row. Shared between the doc and the editor's provider.
pub type Marks = Rc<RefCell<Vec<(usize, Mark)>>>;

pub struct GitGutter(pub Marks);

impl LineDecorationProvider for GitGutter {
    fn line_decorations(&self, rows: Range<usize>, cx: &App) -> Vec<LineDecoration> {
        let marks = self.0.borrow();
        let start = marks.partition_point(|(r, _)| *r < rows.start);
        let theme = cx.theme();
        marks[start..]
            .iter()
            .take_while(|(r, _)| *r < rows.end)
            .map(|(row, m)| match m {
                Mark::Added => LineDecoration::new(*row).with_gutter_icon(GUTTER_BAR, theme.green),
                Mark::Modified => LineDecoration::new(*row).with_gutter_icon(GUTTER_BAR, theme.blue),
                Mark::Deleted => LineDecoration::new(*row).with_gutter_icon(GUTTER_DELETED, theme.red),
            })
            .collect()
    }

    fn has_gutter_icons(&self) -> bool {
        true
    }
}

/// Compares `text` with `base` line by line.
pub fn compute(base: &str, text: &str) -> Vec<(usize, Mark)> {
    use similar::{DiffOp, TextDiff};
    let diff = TextDiff::configure().timeout(Duration::from_millis(200)).diff_lines(base, text);
    let new_lines = text.split('\n').count();
    let mut out: Vec<(usize, Mark)> = Vec::new();
    let ops = diff.ops();
    let mut i = 0;
    while i < ops.len() {
        match ops[i] {
            DiffOp::Equal { .. } => {}
            DiffOp::Insert { new_index, new_len, .. } => {
                // A delete right before an insert is a modification (of as many lines as were
                // deleted; the rest are added).
                let deleted = match (i > 0).then(|| ops[i - 1]) {
                    Some(DiffOp::Delete { old_len, .. }) => old_len,
                    _ => 0,
                };
                if deleted > 0 {
                    out.retain(|(r, m)| !(*m == Mark::Deleted && *r + 1 >= new_index && *r <= new_index));
                }
                out.extend(
                    (new_index..new_index + new_len).map(|r| (r, if r - new_index < deleted { Mark::Modified } else { Mark::Added })),
                );
            }
            DiffOp::Replace { old_len, new_index, new_len, .. } => out
                .extend((new_index..new_index + new_len).map(|r| (r, if r - new_index < old_len { Mark::Modified } else { Mark::Added }))),
            DiffOp::Delete { new_index, .. } => {
                if !matches!(ops.get(i + 1), Some(DiffOp::Insert { .. })) {
                    let row = new_index.saturating_sub(1).min(new_lines.saturating_sub(1));
                    out.push((row, Mark::Deleted));
                }
            }
        }
        i += 1;
    }
    // The text's trailing newline makes an empty last "line"; marks past the end are dropped.
    out.retain(|(r, _)| *r < new_lines);
    out.sort_by_key(|(r, _)| *r);
    out.dedup_by_key(|(r, _)| *r);
    out
}

/// The file's content at HEAD, or None (not in a repository, untracked, or new).
pub fn head_text(path: &Path) -> Option<String> {
    let dir = path.parent()?;
    let name = path.file_name()?.to_string_lossy();
    git::git(dir, &["show", &format!("HEAD:./{name}")]).ok().map(|s| s.replace("\r\n", "\n"))
}

impl Workspace {
    /// Loads the HEAD version of every open file (after opening, a commit, a checkout…).
    pub(super) fn reload_git_bases(&mut self, cx: &mut Context<Self>) {
        let ids: Vec<usize> = self.docs.iter().filter(|d| d.path.is_some() && !d.is_page()).map(|d| d.id).collect();
        for id in ids {
            self.load_git_base(id, cx);
        }
    }

    pub(super) fn load_git_base(&mut self, id: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.iter().find(|d| d.id == id) else { return };
        let Some(path) = d.path.clone() else { return };
        if !self.settings.git_gutter || !self.git.status.has_git && self.git.checked {
            return;
        }
        cx.spawn(async move |this, cx| {
            let base = cx.background_spawn(async move { head_text(&path) }).await;
            let _ = this.update(cx, |this, cx| {
                if let Some(d) = this.docs.iter_mut().find(|d| d.id == id) {
                    d.git_base = base.map(Arc::new);
                }
                this.update_gutter(id, cx);
            });
        })
        .detach();
    }

    /// Recomputes the markers of one doc (debounced while typing).
    pub(super) fn schedule_gutter(&mut self, id: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.iter_mut().find(|d| d.id == id) else { return };
        if d.git_base.is_none() {
            return;
        }
        d._gutter_task = Some(cx.spawn(async move |this, cx| {
            smol::Timer::after(Duration::from_millis(250)).await;
            let _ = this.update(cx, |this, cx| this.update_gutter(id, cx));
        }));
    }

    pub(super) fn update_gutter(&mut self, id: usize, cx: &mut Context<Self>) {
        let Some(d) = self.docs.iter_mut().find(|d| d.id == id) else { return };
        let marks = match (&d.git_base, self.settings.git_gutter) {
            (Some(base), true) => {
                let text = d.editor.read(cx).value();
                compute(base, &text)
            }
            _ => Vec::new(),
        };
        if *d.gutter.borrow() == marks {
            return;
        }
        let empty = marks.is_empty();
        *d.gutter.borrow_mut() = marks;
        if !empty && d.gutter_collection.is_none() {
            let provider = Rc::new(GitGutter(d.gutter.clone()));
            d.gutter_collection = Some(d.editor.update(cx, |e, cx| e.create_line_decorations_collection(provider, cx)));
        } else if empty {
            if let Some(c) = d.gutter_collection.take() {
                c.dispose(cx);
            }
        }
        d.editor.update(cx, |_, cx| cx.notify());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn marks() {
        let base = "a\nb\nc\nd\n";
        assert_eq!(compute(base, base), vec![]);
        assert_eq!(compute(base, "a\nb\nx\nc\nd\n"), vec![(2, Mark::Added)]);
        assert_eq!(compute(base, "a\nB\nc\nd\n"), vec![(1, Mark::Modified)]);
        assert_eq!(compute(base, "a\nc\nd\n"), vec![(0, Mark::Deleted)]);
        assert_eq!(compute(base, "b\nc\nd\n"), vec![(0, Mark::Deleted)]);
        assert_eq!(compute(base, "a\nb\nc\n"), vec![(2, Mark::Deleted)]);
        assert_eq!(compute(base, "a\nB\nB2\nc\nd\n"), vec![(1, Mark::Modified), (2, Mark::Added)]);
    }
}
