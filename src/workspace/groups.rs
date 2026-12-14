//! Editor groups (side-by-side splits) and tabs dragged out into windows of their own.
//!
//! Every tab belongs to one group (`Doc::group`) or to its own window (`Doc::detached`). The
//! workspace still owns every tab, so luau-lsp, diagnostics, Git markers and saving work the same
//! wherever the tab is shown. A detached tab's window draws it with the workspace's own code.

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable, TitleBar, WindowExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    notification::Notification,
    resizable::{h_resizable, resizable_panel},
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{DraggedTab, Workspace};
use crate::actions::*;

/// At most this many splits side by side.
pub const MAX_GROUPS: usize = 4;

impl Workspace {
    /// The tabs (indexes into `docs`) of a group, in order.
    pub(super) fn group_tabs(&self, g: usize) -> Vec<usize> {
        self.docs.iter().enumerate().filter(|(_, d)| d.group == g && d.detached.is_none()).map(|(i, _)| i).collect()
    }

    /// An editor got focus: its tab becomes the current one (without moving focus again).
    pub(super) fn doc_focused(&mut self, id: usize, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        if self.active == Some(ix) {
            return;
        }
        self.active = Some(ix);
        if self.docs[ix].detached.is_none() {
            let g = self.docs[ix].group.min(self.groups.len() - 1);
            self.active_group = g;
            self.groups[g] = Some(id);
        }
        cx.notify();
    }

    /// After tab `id` left group `g` (closed, moved or dragged out; `ix` was its index): shows
    /// another tab there, and removes the group if it's empty and not the only one.
    pub(super) fn after_tab_left(&mut self, id: usize, g: usize, ix: usize) {
        if g >= self.groups.len() {
            return;
        }
        if self.groups[g] == Some(id) {
            let tabs = self.group_tabs(g);
            // The tab that took its place, else the one before it.
            let next = tabs.iter().find(|&&i| i >= ix).or(tabs.last()).map(|&i| self.docs[i].id);
            self.groups[g] = next;
        }
        if self.group_tabs(g).is_empty() && self.groups.len() > 1 {
            self.remove_group(g);
        }
    }

    fn remove_group(&mut self, g: usize) {
        self.groups.remove(g);
        for d in &mut self.docs {
            if d.detached.is_none() && d.group > g {
                d.group -= 1;
            }
        }
        if self.active_group > g || self.active_group >= self.groups.len() {
            self.active_group = self.active_group.saturating_sub(1);
        }
    }

    pub(super) fn drop_empty_groups(&mut self) {
        let mut g = self.groups.len();
        while g > 0 {
            g -= 1;
            if self.groups.len() > 1 && self.group_tabs(g).is_empty() {
                self.remove_group(g);
            }
        }
        if self.groups.is_empty() {
            self.groups.push(None);
        }
    }

    /// Moves a tab into group `g` and shows it there.
    pub(super) fn move_to_group(&mut self, id: usize, g: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        let old = self.docs[ix].group;
        if self.docs[ix].detached.is_some() {
            return;
        }
        // Set first: if the old group empties and is removed, the groups after it (this one too)
        // shift left with it.
        self.docs[ix].group = g;
        if old != g {
            self.after_tab_left(id, old, ix);
        }
        self.activate(ix, true, window, cx);
        self.save_settings();
        cx.notify();
    }

    /// Opens a new split to the right of group `g` with tab `id` in it.
    pub(super) fn split_right(&mut self, id: usize, g: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.groups.len() >= MAX_GROUPS {
            window.push_notification(Notification::info(format!("Umbra shows up to {MAX_GROUPS} splits side by side.")), cx);
            return;
        }
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        let old = self.docs[ix].group;
        if self.docs[ix].detached.is_none() && self.group_tabs(old).len() < 2 {
            window.push_notification(
                Notification::info("Open another script first: each side of a split shows a different tab. You can also drag a tab to the side of the editor."),
                cx,
            );
            return;
        }
        let new = g + 1;
        self.groups.insert(new, None);
        for d in &mut self.docs {
            if d.detached.is_none() && d.group >= new {
                d.group += 1;
            }
        }
        if self.active_group >= new {
            self.active_group += 1;
        }
        self.move_to_group(id, new, window, cx);
    }

    pub(super) fn on_split_right(&mut self, _: &SplitEditorRight, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.active else { return };
        let (id, g) = (self.docs[ix].id, self.docs[ix].group);
        if self.docs[ix].detached.is_some() {
            return;
        }
        self.split_right(id, g, window, cx);
    }

    pub(super) fn on_move_to_new_window(&mut self, _: &MoveEditorToNewWindow, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            let id = self.docs[ix].id;
            self.detach_tab(id, None, window, cx);
        }
    }

    /// Focus the split to the left / right (Ctrl+K Ctrl+Left / Right).
    pub(super) fn on_focus_group(&mut self, step: isize, window: &mut Window, cx: &mut Context<Self>) {
        let n = self.groups.len() as isize;
        if n < 2 {
            return;
        }
        let g = (self.active_group as isize + step).clamp(0, n - 1) as usize;
        if let Some(ix) = self.groups[g].and_then(|id| self.docs.iter().position(|d| d.id == id)) {
            self.activate(ix, true, window, cx);
        }
    }

    // -----------------------------------------------------------------------------------------
    // Drawing the splits

    pub(super) fn render_groups(&self, base_bg: Hsla, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let n = self.groups.len();
        let dragging = cx.has_active_drag();
        let view = cx.entity().downgrade();
        let group = |g: usize, window: &mut Window, cx: &mut Context<Self>| {
            let has_tabs = !self.group_tabs(g).is_empty();
            let shown = self.groups[g];
            let view = view.clone();
            v_flex()
                .id(("editor-group", g))
                .size_full()
                // A click anywhere in a split makes its tab the current one.
                .capture_any_mouse_down(move |_, _, cx| {
                    if let Some(id) = shown {
                        let _ = view.update(cx, |this, cx| this.doc_focused(id, cx));
                    }
                })
                .bg(base_bg)
                .when(g > 0, |el| el.border_l_1().border_color(theme.border))
                .when(has_tabs, |el| el.child(self.render_tabs(g, cx)))
                .child(
                    div()
                        .relative()
                        .flex_1()
                        .min_h_0()
                        .child(self.render_editor_area(g, window, cx))
                        .when(dragging && (has_tabs || n > 1 || !self.docs.is_empty()), |el| el.child(self.drop_zones(g, cx))),
                )
        };
        if n == 1 {
            return group(0, window, cx).into_any_element();
        }
        let mut row = h_resizable("editor-groups");
        for g in 0..n {
            row = row.child(resizable_panel().child(group(g, window, cx)));
        }
        row.into_any_element()
    }

    /// While a tab is dragged over an editor: drop in the middle to move it to this split, on
    /// the right side to open a new split there.
    fn drop_zones(&self, g: usize, cx: &mut Context<Self>) -> impl IntoElement {
        let view = cx.entity().downgrade();
        let v2 = view.clone();
        let can_split = self.groups.len() < MAX_GROUPS;
        let theme = cx.theme();
        let highlight = theme.primary.opacity(0.22);
        let edge = theme.primary.opacity(0.7);
        div()
            .absolute()
            .inset_0()
            .flex()
            .child(
                div()
                    .id(("drop-in", g))
                    .flex_1()
                    .h_full()
                    .drag_over::<DraggedTab>(move |s, _, _, _| s.bg(highlight).border_2().border_color(edge))
                    .on_drop(move |d: &DraggedTab, window, cx| {
                        let id = d.id;
                        let _ = view.update(cx, |this, cx| this.move_to_group(id, g, window, cx));
                    }),
            )
            .when(can_split, |el| {
                el.child(
                    div()
                        .id(("drop-split", g))
                        .w(relative(0.3))
                        .h_full()
                        .drag_over::<DraggedTab>(move |s, _, _, _| s.bg(highlight).border_l_2().border_color(edge))
                        .on_drop(move |d: &DraggedTab, window, cx| {
                            let id = d.id;
                            let _ = v2.update(cx, |this, cx| this.split_from_drop(id, g, window, cx));
                        }),
                )
            })
    }

    fn split_from_drop(&mut self, id: usize, g: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        // Dragging a split's only tab to its own right side changes nothing.
        if self.docs[ix].group == g && self.group_tabs(g).len() < 2 {
            return;
        }
        if self.groups.len() >= MAX_GROUPS {
            self.move_to_group(id, g, window, cx);
            return;
        }
        let new = g + 1;
        self.groups.insert(new, None);
        for d in &mut self.docs {
            if d.detached.is_none() && d.group >= new {
                d.group += 1;
            }
        }
        if self.active_group >= new {
            self.active_group += 1;
        }
        self.move_to_group(id, new, window, cx);
    }

    /// Notices a dragged tab released outside the window, and moves it to a window there.
    pub(super) fn drag_out_watcher(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let tab_drag = self.tab_drag.clone();
        let view = cx.entity().downgrade();
        canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                let tab_drag = tab_drag.clone();
                let view = view.clone();
                window.on_mouse_event(move |e: &MouseUpEvent, phase, window, cx| {
                    if phase != DispatchPhase::Bubble {
                        return;
                    }
                    let Some(id) = tab_drag.take() else { return };
                    let size = window.viewport_size();
                    let p = e.position;
                    let outside = p.x < px(0.) || p.y < px(0.) || p.x > size.width || p.y > size.height;
                    if outside {
                        let screen = window.bounds().origin + p;
                        let _ = view.update(cx, |this, cx| this.detach_tab(id, Some(screen), window, cx));
                    }
                });
            },
        )
        .absolute()
        .size_0()
    }

    // -----------------------------------------------------------------------------------------
    // Tabs in their own windows

    /// Moves a tab into a new window (at `at`, a point on the screen, if given).
    pub(super) fn detach_tab(&mut self, id: usize, at: Option<Point<Pixels>>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        if self.docs[ix].page.is_some() {
            window.push_notification(Notification::info("Only files can open in a window of their own."), cx);
            return;
        }
        if let Some(w) = self.docs[ix].detached {
            let _ = w.update(cx, |_, window, _| window.activate_window());
            return;
        }
        let main = window.bounds();
        let size = size(px(860.), px(640.));
        let origin = match at {
            // The window's title bar lands under the pointer.
            Some(p) => point(p.x - px(140.), p.y - px(14.)),
            None => main.origin + point(px(48.), px(48.)),
        };
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::new(origin, size))),
            window_min_size: Some(gpui_kit::size(px(360.), px(240.))),
            app_id: Some("umbra".into()),
            window_background: self.backdrop(),
            ..TitleBar::window_options()
        };
        // Out of the split first, so the main window stops showing it.
        let g = self.docs[ix].group;
        self.docs[ix].detached = Some(self.main_window);
        self.after_tab_left(id, g, ix);
        self.active = self.groups[self.active_group].and_then(|id| self.docs.iter().position(|d| d.id == id));
        cx.notify();
        let ws = cx.entity();
        // The window is opened outside this update: building it updates the workspace.
        cx.defer(move |cx| {
            let ws2 = ws.clone();
            let opened = cx.open_window(options, move |window, cx| {
                let ws = ws2;
                let view = cx.new(|cx| DetachedTab::new(ws.downgrade(), id, window, cx));
                ws.update(cx, |ws, cx| {
                    if let Some(ix) = ws.docs.iter().position(|d| d.id == id) {
                        ws.docs[ix].detached = Some(window.window_handle());
                        ws.rebuild_editor(ix, window, cx);
                        ws.activate(ix, true, window, cx);
                    }
                });
                cx.new(|cx| gpui_kit::base::Root::new(view, window, cx))
            });
            cx.spawn(async move |cx| {
                if opened.await.is_err() {
                    // Back to the main window.
                    let _ = ws.update(cx, |ws, cx| ws.reattach_later(id, cx));
                }
            })
            .detach();
        });
    }

    /// Recreates a tab's editor in `window` (an editor belongs to the window it was made in),
    /// keeping its text, cursor, unsaved state, luau-lsp, diagnostics and Git markers. Undo
    /// history starts over.
    pub(super) fn rebuild_editor(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let (id, lang, old) = (self.docs[ix].id, self.docs[ix].lang, self.docs[ix].editor.clone());
        let (text, cursor) = {
            let e = old.read(cx);
            (e.value().to_string(), e.cursor_position())
        };
        let editor = self.make_editor(lang, text, window, cx);
        editor.update(cx, |e, cx| e.set_cursor_position(cursor, window, cx));
        let subs = self.editor_subs(id, &editor, window, cx);
        let d = &mut self.docs[ix];
        d.editor = editor;
        d._subs = subs;
        d.lsp_attached = false;
        d.snippets = None;
        d.gutter_collection = None;
        self.attach_builtin(ix, cx);
        if super::colors::supports(lang) {
            self.docs[ix].editor.update(cx, |e, _| e.lsp_mut().document_color_provider = Some(std::rc::Rc::new(super::colors::Swatches)));
        }
        self.attach_lsp(ix, cx);
        if let Some(items) = self.docs[ix].path.clone().and_then(|p| self.diags.get(&p).cloned()) {
            self.apply_diagnostics(ix, items, cx);
        }
        self.load_git_base(id, cx);
    }

    /// Puts a detached tab back into the main window (from outside any workspace update).
    pub(super) fn reattach_later(&mut self, id: usize, cx: &mut Context<Self>) {
        let main = self.main_window;
        let ws = cx.entity();
        cx.defer(move |cx| {
            let _ = main.update(cx, |_, window, cx| {
                ws.update(cx, |ws, cx| ws.reattach(id, window, cx));
            });
        });
    }

    /// Puts a detached tab back into the current split of the main window.
    fn reattach(&mut self, id: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.docs.iter().position(|d| d.id == id) else { return };
        if self.docs[ix].detached.is_none() {
            return;
        }
        self.docs[ix].detached = None;
        self.docs[ix].group = self.active_group;
        self.rebuild_editor(ix, window, cx);
        self.activate(ix, true, window, cx);
        window.activate_window();
        cx.notify();
    }

    /// Closes every detached window (when the main window closes).
    pub(super) fn close_detached_windows(&mut self, cx: &mut Context<Self>) {
        let windows: Vec<AnyWindowHandle> = self.docs.iter().filter_map(|d| d.detached).filter(|w| *w != self.main_window).collect();
        for d in &mut self.docs {
            d.detached = None;
        }
        cx.defer(move |cx| {
            for w in windows {
                let _ = w.update(cx, |_, window, _| window.remove_window());
            }
        });
    }

    fn render_detached(&self, id: usize, window: &mut Window, cx: &mut Context<Self>) -> Option<(String, bool, AnyElement)> {
        let ix = self.docs.iter().position(|d| d.id == id)?;
        let d = &self.docs[ix];
        Some((d.title(), d.dirty, self.render_doc(ix, window, cx)))
    }
}

/// The root view of a tab's own window.
pub struct DetachedTab {
    ws: WeakEntity<Workspace>,
    id: usize,
    _observe: Option<Subscription>,
}

impl DetachedTab {
    fn new(ws: WeakEntity<Workspace>, id: usize, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let observe = ws.upgrade().map(|w| cx.observe(&w, |_, _, cx| cx.notify()));
        // Closing the window puts the tab back into the main window.
        let (w2, id2) = (ws.clone(), id);
        window.on_window_should_close(cx, move |_, cx| {
            if let Some(ws) = w2.upgrade() {
                ws.update(cx, |ws, cx| ws.reattach_later(id2, cx));
            }
            true
        });
        Self { ws, id, _observe: observe }
    }

    /// Runs a workspace command on this window's tab.
    fn forward(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        f: impl FnOnce(&mut Workspace, &mut Window, &mut Context<Workspace>),
    ) {
        let Some(ws) = self.ws.upgrade() else { return };
        let id = self.id;
        ws.update(cx, |ws, cx| {
            if let Some(ix) = ws.docs.iter().position(|d| d.id == id) {
                ws.active = Some(ix);
                f(ws, window, cx);
            }
        });
    }
}

macro_rules! forward_actions {
    ($el:expr, $cx:expr, $( $action:ty => $method:ident ),* $(,)?) => {{
        let mut el = $el;
        $(
            el = el.on_action($cx.listener(|this: &mut DetachedTab, a: &$action, window, cx| {
                let a = a.clone();
                this.forward(window, cx, move |ws, window, cx| ws.$method(&a, window, cx));
            }));
        )*
        el
    }};
}

impl Render for DetachedTab {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let id = self.id;
        let shown = self.ws.upgrade().and_then(|ws| ws.update(cx, |ws, cx| ws.render_detached(id, window, cx)));
        let Some((title, dirty, body)) = shown else {
            return div().size_full().bg(theme.background).into_any_element();
        };
        window.set_window_title(&format!("{title} — Umbra"));
        let ws = self.ws.clone();
        let root = v_flex()
            .id("detached-tab")
            .key_context("Workspace")
            .size_full()
            .bg(theme.background)
            .text_color(theme.foreground)
            .font_family(theme.font_family.clone())
            .child(
                TitleBar::new().child(
                    h_flex()
                        .flex_1()
                        .gap_2()
                        .items_center()
                        .text_sm()
                        .child(Icon::new(super::file_icon(&title)).xsmall())
                        .child(title)
                        .when(dirty, |el| el.child(div().text_color(theme.muted_foreground).child("●")))
                        .child(div().flex_1())
                        .child(Button::new("back-to-main").ghost().xsmall().icon(Lucide::PanelLeft).label("Back to main window").on_click(
                            move |_, window, cx| {
                                if let Some(ws) = ws.upgrade() {
                                    ws.update(cx, |ws, cx| ws.reattach_later(id, cx));
                                }
                                window.remove_window();
                            },
                        )),
                ),
            )
            .child(div().flex_1().min_h_0().child(body));
        forward_actions!(
            root,
            cx,
            Save => on_save,
            SaveAll => on_save_all,
            CloseTab => on_close_tab,
            ToggleComment => on_toggle_comment,
            MoveLineUp => on_move_line_up,
            MoveLineDown => on_move_line_down,
            CopyLineDown => on_copy_line_down,
            SelectNextOccurrence => on_select_next,
            SelectAllOccurrences => on_select_all_occurrences,
            ToggleWordWrap => on_toggle_word_wrap,
            FormatDocument => on_format_document,
            FindReferences => on_find_references,
            RenameSymbol => on_rename_symbol,
            PickColor => on_pick_color,
            ToggleMarkdownPreview => on_md_preview,
            ZoomIn => on_zoom_in,
            ZoomOut => on_zoom_out,
            ZoomReset => on_zoom_reset,
        )
        .into_any_element()
    }
}
