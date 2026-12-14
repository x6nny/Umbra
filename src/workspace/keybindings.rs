//! The Keyboard Shortcuts page: every Umbra command with its shortcut, which you can change,
//! remove or reset. Changes are saved in keybindings.json (see `crate::keymap`).

use std::{collections::BTreeMap, time::Duration};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable, StyledExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::{Input, InputEvent, InputState},
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::Workspace;
use crate::keymap::{self, Override};

/// A new shortcut being pressed.
pub struct Capture {
    action: String,
    context: Option<String>,
    strokes: Vec<String>,
    focus: FocusHandle,
    _done: Option<Task<()>>,
}

pub struct KeysState {
    pub filter: Entity<InputState>,
    pub overrides: Vec<Override>,
    capture: Option<Capture>,
    _sub: Option<Subscription>,
}

impl KeysState {
    pub fn new(window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let filter = cx.new(|cx| InputState::new(window, cx).placeholder("Search commands and shortcuts"));
        Self { filter, overrides: keymap::load(), capture: None, _sub: None }
    }
}

#[derive(Clone)]
struct Row {
    action: &'static str,
    context: Option<String>,
    label: String,
    keys: Vec<String>,
    defaults: Vec<String>,
    changed: bool,
}

/// Where a shortcut works, in words.
fn context_label(ctx: Option<&str>) -> Option<&'static str> {
    match ctx {
        None | Some("Workspace") => None,
        Some("Terminal") => Some("Terminal"),
        Some("Input") => Some("Editor"),
        Some(c) if c.contains("Palette") => Some("Command palette"),
        Some(_) => Some("Panel"),
    }
}

impl Workspace {
    /// The shortcut currently bound to an action, for display (e.g. "Ctrl+Shift+P").
    pub(super) fn live_keys(action: &dyn Action, cx: &App) -> String {
        let keymap = cx.key_bindings();
        let keymap = keymap.borrow();
        keymap.bindings_for_action(action).last().map(|b| keymap::display(&keymap::keys_of(b, cx))).unwrap_or_default()
    }

    fn key_rows(&self, cx: &App) -> Vec<Row> {
        let labels: BTreeMap<&'static str, &'static str> = super::commands().iter().map(|c| (c.action.name(), c.label)).collect();
        let mut rows: BTreeMap<(&'static str, Option<String>), Row> = BTreeMap::new();
        for d in keymap::defaults() {
            let key = (d.action, d.context.clone());
            let row = rows.entry(key).or_insert_with(|| Row {
                action: d.action,
                context: d.context.clone(),
                label: labels.get(d.action).map(|l| l.to_string()).unwrap_or_else(|| keymap::humanize(d.action)),
                keys: Vec::new(),
                defaults: Vec::new(),
                changed: false,
            });
            row.defaults.push(d.keys.clone());
        }
        // Commands with no shortcut yet can get one too.
        for &name in cx.all_action_names() {
            if keymap::bindable(name, cx) && !rows.keys().any(|(a, _)| *a == name) && name != "umbra::OpenRecent" {
                rows.insert(
                    (name, None),
                    Row {
                        action: name,
                        context: None,
                        label: labels.get(name).map(|l| l.to_string()).unwrap_or_else(|| keymap::humanize(name)),
                        keys: Vec::new(),
                        defaults: Vec::new(),
                        changed: false,
                    },
                );
            }
        }
        let mut out: Vec<Row> = rows
            .into_values()
            .map(|mut r| {
                match self.keys.overrides.iter().find(|o| o.action == r.action && o.context == r.context) {
                    Some(o) => {
                        r.keys = if o.keys.trim().is_empty() { vec![] } else { vec![o.keys.clone()] };
                        r.changed = true;
                    }
                    None => r.keys = r.defaults.clone(),
                }
                r
            })
            .collect();
        out.sort_by(|a, b| a.label.to_lowercase().cmp(&b.label.to_lowercase()).then(a.context.cmp(&b.context)));
        out
    }

    fn set_override(&mut self, action: &str, context: Option<String>, keys: Option<String>, cx: &mut Context<Self>) {
        let list = &mut self.keys.overrides;
        list.retain(|o| !(o.action == action && o.context == context));
        if let Some(keys) = keys {
            list.push(Override { action: action.to_string(), context, keys });
        }
        let _ = keymap::save(list);
        keymap::apply(cx);
        cx.notify();
    }

    fn start_capture(&mut self, action: &'static str, context: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        // No shortcuts while the new one is pressed, so it doesn't run anything.
        keymap::suspend(cx);
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        self.keys.capture = Some(Capture { action: action.to_string(), context, strokes: Vec::new(), focus, _done: None });
        cx.notify();
    }

    fn end_capture(&mut self, save: bool, cx: &mut Context<Self>) {
        let Some(c) = self.keys.capture.take() else { return };
        if save && !c.strokes.is_empty() {
            self.set_override(&c.action, c.context, Some(c.strokes.join(" ")), cx);
        } else {
            keymap::apply(cx);
        }
        cx.notify();
    }

    fn on_capture_key(&mut self, ev: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = self.keys.capture.as_mut() else { return };
        cx.stop_propagation();
        let k = &ev.keystroke;
        if k.key == "escape" && !k.modifiers.modified() && c.strokes.is_empty() {
            self.end_capture(false, cx);
            return;
        }
        c.strokes.push(k.unparse(cx.platform_info().os));
        if c.strokes.len() >= 2 {
            self.end_capture(true, cx);
            return;
        }
        // A moment for a second key (Ctrl+K Ctrl+O), then it's saved.
        c._done = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(900)).await;
            let _ = this.update(cx, |this, cx| this.end_capture(true, cx));
        }));
        cx.notify();
    }

    /// The search box re-filters the list as you type.
    pub(super) fn keys_watch_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.keys._sub.is_none() {
            let f = self.keys.filter.clone();
            self.keys._sub = Some(cx.subscribe_in(&f, window, |_, _, e: &InputEvent, _, cx| {
                if matches!(e, InputEvent::Change) {
                    cx.notify();
                }
            }));
        }
    }

    pub(super) fn render_shortcuts_page(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let rows = self.key_rows(cx);
        let query = self.keys.filter.read(cx).value().to_lowercase();
        // Shortcuts used by more than one command (in the same place).
        let mut used: BTreeMap<(String, Option<&'static str>), Vec<String>> = BTreeMap::new();
        for r in &rows {
            for k in &r.keys {
                used.entry((k.clone(), context_label(r.context.as_deref()))).or_default().push(r.label.clone());
            }
        }
        let changed = !self.keys.overrides.is_empty();
        let capture = self.keys.capture.as_ref().map(|c| (c.action.clone(), c.context.clone(), c.strokes.clone(), c.focus.clone()));
        let mut list = v_flex();
        for (i, r) in rows.iter().enumerate() {
            let text = format!("{} {}", r.label, r.keys.iter().map(|k| keymap::display(k)).collect::<Vec<_>>().join(" ")).to_lowercase();
            if !query.is_empty() && !query.split_whitespace().all(|t| text.contains(t)) {
                continue;
            }
            let capturing = capture.as_ref().is_some_and(|(a, c, _, _)| a == r.action && *c == r.context);
            let conflict = r.keys.iter().find_map(|k| {
                let others: Vec<&String> =
                    used.get(&(k.clone(), context_label(r.context.as_deref())))?.iter().filter(|l| **l != r.label).collect();
                (!others.is_empty()).then(|| others.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "))
            });
            let (action, ctx) = (r.action, r.context.clone());
            let keys_el: AnyElement = if capturing {
                let (_, _, strokes, focus) = capture.clone().unwrap();
                div()
                    .id(("kb-capture", i))
                    .track_focus(&focus)
                    .key_context("KeyCapture")
                    .on_key_down(cx.listener(Self::on_capture_key))
                    .px_2()
                    .py_0p5()
                    .rounded(theme.radius)
                    .border_1()
                    .border_color(theme.ring)
                    .text_xs()
                    .child(if strokes.is_empty() {
                        "Press the new shortcut… (Esc cancels)".to_string()
                    } else {
                        format!("{} …", keymap::display(&strokes.join(" ")))
                    })
                    .into_any_element()
            } else if r.keys.is_empty() {
                div().text_xs().text_color(theme.muted_foreground).child("—").into_any_element()
            } else {
                h_flex()
                    .gap_1()
                    .children(r.keys.iter().map(|k| {
                        div()
                            .font_family(theme.mono_font_family.clone())
                            .text_xs()
                            .px_2()
                            .py_0p5()
                            .rounded(theme.radius)
                            .bg(theme.secondary)
                            .child(keymap::display(k))
                    }))
                    .into_any_element()
            };
            let (a2, c2, a3, c3) = (action, ctx.clone(), action, ctx.clone());
            list = list.child(
                h_flex()
                    .id(("kb-row", i))
                    .gap_2()
                    .py_1p5()
                    .border_b_1()
                    .border_color(theme.border)
                    .text_sm()
                    .child(
                        h_flex()
                            .flex_1()
                            .min_w_0()
                            .gap_2()
                            .child(r.label.clone())
                            .when_some(context_label(r.context.as_deref()), |el, c| {
                                el.child(
                                    div()
                                        .text_xs()
                                        .px_1p5()
                                        .rounded(px(4.))
                                        .bg(theme.secondary)
                                        .text_color(theme.muted_foreground)
                                        .child(c),
                                )
                            })
                            .when(r.changed, |el| el.child(div().text_xs().text_color(theme.blue).child("changed")))
                            .when_some(conflict, |el, c| {
                                el.child(
                                    h_flex()
                                        .gap_1()
                                        .text_xs()
                                        .text_color(theme.yellow)
                                        .child(Icon::new(Lucide::TriangleAlert).xsmall())
                                        .child(format!("Also used by {c}")),
                                )
                            }),
                    )
                    .child(keys_el)
                    .child(
                        h_flex()
                            .gap_0p5()
                            .w(px(84.))
                            .justify_end()
                            .child(
                                Button::new(("kb-edit", i))
                                    .ghost()
                                    .xsmall()
                                    .icon(Lucide::Pencil)
                                    .tooltip("Change shortcut")
                                    .on_click(cx.listener(move |this, _, window, cx| this.start_capture(action, ctx.clone(), window, cx))),
                            )
                            .when(!r.keys.is_empty(), |el| {
                                el.child(Button::new(("kb-del", i)).ghost().xsmall().icon(Lucide::X).tooltip("Remove shortcut").on_click(
                                    cx.listener(move |this, _, _, cx| this.set_override(a2, c2.clone(), Some(String::new()), cx)),
                                ))
                            })
                            .when(r.changed, |el| {
                                el.child(
                                    Button::new(("kb-reset", i))
                                        .ghost()
                                        .xsmall()
                                        .icon(Lucide::Undo2)
                                        .tooltip(if r.defaults.is_empty() {
                                            "Reset (no shortcut)".to_string()
                                        } else {
                                            format!(
                                                "Reset to {}",
                                                r.defaults.iter().map(|k| keymap::display(k)).collect::<Vec<_>>().join(", ")
                                            )
                                        })
                                        .on_click(cx.listener(move |this, _, _, cx| this.set_override(a3, c3.clone(), None, cx))),
                                )
                            }),
                    ),
            );
        }
        div()
            .id("shortcuts-page")
            .size_full()
            .overflow_y_scroll()
            .bg(theme.background)
            .child(
                v_flex()
                    .max_w(px(860.))
                    .mx_auto()
                    .px_8()
                    .py_6()
                    .gap_3()
                    .child(
                        h_flex()
                            .gap_2()
                            .items_center()
                            .child(div().flex_1().text_xl().font_semibold().child("Keyboard Shortcuts"))
                            .child(Button::new("kb-file").ghost().small().label("Open keybindings.json").on_click(cx.listener(
                                |this, _, window, cx| {
                                    let f = keymap::file();
                                    if !f.exists() {
                                        let _ = keymap::save(&this.keys.overrides);
                                    }
                                    this.open_path(f, true, window, cx);
                                },
                            )))
                            .when(changed, |el| {
                                el.child(Button::new("kb-reset-all").outline().small().icon(Lucide::Undo2).label("Reset All").on_click(cx.listener(
                                    |this, _, _, cx| {
                                        this.keys.overrides.clear();
                                        let _ = keymap::save(&[]);
                                        keymap::apply(cx);
                                        cx.notify();
                                    },
                                )))
                            }),
                    )
                    .child(div().text_sm().text_color(theme.muted_foreground).child(
                        "Click the pencil to change a shortcut, then press the new keys (a second key within a moment makes a two-key shortcut, like Ctrl+K Ctrl+O).",
                    ))
                    .child(Input::new(&self.keys.filter).small().prefix(Icon::new(Lucide::Search).xsmall()).cleanable(true))
                    .child(list),
            )
            .into_any_element()
    }
}
