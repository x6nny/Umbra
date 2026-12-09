//! Color3 swatches in Luau / roblox-ts code and the Pick Color command, ported from the
//! Electron app's colorpicker.js. Swatches come from Umbra's own scan (they work without
//! luau-lsp); picking edits the call in place and keeps its form (fromRGB / new / fromHex).

use std::sync::LazyLock;

use gpui_kit::component::{
    ActiveTheme, Colorize as _, Sizable, WindowExt,
    button::{Button, ButtonVariants as _},
    color_picker::{ColorPicker, ColorPickerState},
    h_flex,
    input::{DocumentColorProvider, EditorState, InputEvent, Rope, RopeExt},
    v_flex,
};
use gpui_kit::*;
use lsp_types::{Color, ColorInformation};

use super::Workspace;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    FromRgb,
    New,
    FromHex,
}

impl Kind {
    fn title(self) -> &'static str {
        match self {
            Kind::FromRgb => "Color3.fromRGB",
            Kind::New => "Color3.new",
            Kind::FromHex => "Color3.fromHex",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    /// Byte range of the whole `Color3.x(...)` call.
    pub range: std::ops::Range<usize>,
    pub kind: Kind,
    pub quote: char,
    /// 0–255 per channel.
    pub rgb: [f32; 3],
}

static COLOR_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"Color3\.(fromRGB|new|fromHex)\(\s*([^)]*?)\s*\)").unwrap());
static NUM_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^-?\d*\.?\d+$").unwrap());
static HEX_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"^(["'])#?([0-9a-fA-F]{6})(["'])$"#).unwrap());

/// Every literal Color3 call in `text`.
pub fn scan(text: &str) -> Vec<Found> {
    if text.len() > 2_000_000 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for m in COLOR_RE.captures_iter(text) {
        let all = m.get(0).unwrap();
        let args = m.get(2).map(|a| a.as_str()).unwrap_or("");
        let (kind, quote, rgb) = match &m[1] {
            "fromHex" => {
                let Some(h) = HEX_RE.captures(args) else { continue };
                if h[1] != h[3] {
                    continue;
                }
                let v = u32::from_str_radix(&h[2], 16).unwrap_or(0);
                (Kind::FromHex, h[1].chars().next().unwrap_or('"'), [(v >> 16 & 255) as f32, (v >> 8 & 255) as f32, (v & 255) as f32])
            }
            k => {
                let nums: Vec<&str> = args.split(',').map(str::trim).collect();
                if nums.len() != 3 || !nums.iter().all(|n| NUM_RE.is_match(n)) {
                    continue;
                }
                let div = if k == "fromRGB" { 255.0 } else { 1.0 };
                let c = |s: &str| (s.parse::<f32>().unwrap_or(0.0) / div).clamp(0.0, 1.0) * 255.0;
                (if k == "fromRGB" { Kind::FromRgb } else { Kind::New }, '"', [c(nums[0]), c(nums[1]), c(nums[2])])
            }
        };
        out.push(Found { range: all.start()..all.end(), kind, quote, rgb });
    }
    out
}

/// The call text for a color in a given form.
pub fn format(kind: Kind, rgb: [f32; 3], quote: char) -> String {
    let r = rgb.map(|v| v.clamp(0.0, 255.0).round() as u32);
    match kind {
        Kind::FromHex => format!("Color3.fromHex({quote}#{:02X}{:02X}{:02X}{quote})", r[0], r[1], r[2]),
        Kind::New => {
            let f = |v: f32| {
                let s = format!("{:.3}", (v / 255.0).clamp(0.0, 1.0));
                let s = s.trim_end_matches('0').trim_end_matches('.').to_string();
                if s.is_empty() { "0".to_string() } else { s }
            };
            format!("Color3.new({}, {}, {})", f(rgb[0]), f(rgb[1]), f(rgb[2]))
        }
        Kind::FromRgb => format!("Color3.fromRGB({}, {}, {})", r[0], r[1], r[2]),
    }
}

fn to_hsla(rgb: [f32; 3]) -> Hsla {
    Rgba { r: rgb[0] / 255.0, g: rgb[1] / 255.0, b: rgb[2] / 255.0, a: 1.0 }.into()
}

fn from_hsla(c: Hsla) -> [f32; 3] {
    let r = c.to_rgb();
    [r.r * 255.0, r.g * 255.0, r.b * 255.0]
}

/// Paints a swatch before every Color3 call.
pub struct Swatches;

impl DocumentColorProvider for Swatches {
    fn document_colors(&self, text: &Rope, _window: &mut Window, _cx: &mut App) -> Task<Result<Vec<ColorInformation>>> {
        let src = text.to_string();
        let list = scan(&src)
            .into_iter()
            .map(|f| {
                // The editor fills the range with the color, so only the `(` is covered: it
                // reads as a swatch and keeps the arguments legible.
                let paren = src[f.range.clone()].find('(').map(|i| f.range.start + i).unwrap_or(f.range.start);
                (f, paren)
            })
            .map(|(f, paren)| ColorInformation {
                range: lsp_types::Range { start: text.offset_to_position(paren), end: text.offset_to_position(paren + 1) },
                color: Color { red: f.rgb[0] / 255.0, green: f.rgb[1] / 255.0, blue: f.rgb[2] / 255.0, alpha: 1.0 },
            })
            .collect();
        Task::ready(Ok(list))
    }
}

/// An open Pick Color card.
pub struct ColorEdit {
    doc_id: usize,
    editor: Entity<EditorState>,
    start: usize,
    len: usize,
    kind: Kind,
    quote: char,
    original: String,
    state: Entity<ColorPickerState>,
    _sub: Subscription,
}

pub fn supports(lang: &str) -> bool {
    matches!(lang, "luau" | "typescript" | "tsx")
}

impl Workspace {
    /// Pick Color (Ctrl+Shift+C): edits the Color3 call under the cursor, or inserts one.
    pub(super) fn on_pick_color(&mut self, _: &crate::actions::PickColor, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.active else { return };
        let Some(d) = self.docs.get(ix) else { return };
        if d.is_page() || !supports(d.lang) {
            window.push_notification("Pick Color works in Luau and roblox-ts files.", cx);
            return;
        }
        let editor = d.editor.clone();
        let doc_id = d.id;
        self.close_color_edit(true, window, cx);
        let (text, cursor) = {
            let e = editor.read(cx);
            (e.value().to_string(), e.selected_range().start)
        };
        let found = scan(&text).into_iter().find(|f| f.range.start <= cursor && cursor <= f.range.end);
        let (start, len, kind, quote, rgb, original) = match found {
            Some(f) => (f.range.start, f.range.len(), f.kind, f.quote, f.rgb, text[f.range.clone()].to_string()),
            None => {
                // Nothing under the cursor: insert a white fromRGB and pick its color.
                let rgb = [255.0, 255.0, 255.0];
                let t = format(Kind::FromRgb, rgb, '"');
                editor.update(cx, |e, cx| {
                    let rope = e.text().clone();
                    let p = rope.offset_to_position(cursor);
                    e.apply_lsp_edits(
                        &vec![lsp_types::TextEdit { range: lsp_types::Range { start: p, end: p }, new_text: t.clone() }],
                        window,
                        cx,
                    );
                    cx.emit(InputEvent::Change);
                });
                (cursor, t.len(), Kind::FromRgb, '"', rgb, String::new())
            }
        };
        let state = cx.new(|cx| ColorPickerState::new(window, cx).default_value(to_hsla(rgb)));
        state.update(cx, |s, cx| s.set_open(true, cx));
        let sub = cx.observe_in(&state, window, |this, state, window, cx| {
            let Some(c) = state.read(cx).displayed_color() else { return };
            this.write_color(from_hsla(c), window, cx);
        });
        self.color_edit = Some(ColorEdit { doc_id, editor, start, len, kind, quote, original, state, _sub: sub });
        cx.notify();
    }

    fn write_color(&mut self, rgb: [f32; 3], window: &mut Window, cx: &mut Context<Self>) {
        let Some(ed) = self.color_edit.as_mut() else { return };
        let text = format(ed.kind, rgb, ed.quote);
        let (start, len) = (ed.start, ed.len);
        let current = ed.editor.read(cx).value().get(start..start + len).map(str::to_string);
        if current.as_deref() == Some(text.as_str()) {
            return;
        }
        ed.len = text.len();
        ed.editor.update(cx, |e, cx| {
            let rope = e.text().clone();
            let range = lsp_types::Range { start: rope.offset_to_position(start), end: rope.offset_to_position(start + len) };
            e.apply_lsp_edits(&vec![lsp_types::TextEdit { range, new_text: text }], window, cx);
            cx.emit(InputEvent::Change);
            cx.notify();
        });
    }

    /// Closes the card; `keep` false puts the original text back.
    pub(super) fn close_color_edit(&mut self, keep: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ed) = self.color_edit.take() else { return };
        if !keep {
            let (start, len, original) = (ed.start, ed.len, ed.original.clone());
            ed.editor.update(cx, |e, cx| {
                let rope = e.text().clone();
                let range = lsp_types::Range { start: rope.offset_to_position(start), end: rope.offset_to_position(start + len) };
                e.apply_lsp_edits(&vec![lsp_types::TextEdit { range, new_text: original }], window, cx);
                cx.emit(InputEvent::Change);
            });
        }
        ed.editor.update(cx, |e, cx| e.focus(window, cx));
        cx.notify();
    }

    pub(super) fn render_color_edit(&self, doc_id: usize, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ed = self.color_edit.as_ref().filter(|e| e.doc_id == doc_id)?;
        let theme = cx.theme();
        let hex = ed.state.read(cx).displayed_color().map(|c| c.to_hex()).unwrap_or_default();
        Some(
            v_flex()
                .absolute()
                .top_2()
                .right_4()
                .w(px(250.))
                .p_2()
                .gap_2()
                .rounded(theme.radius_lg)
                .bg(theme.popover)
                .border_1()
                .border_color(theme.border)
                .shadow_lg()
                .text_sm()
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                    if ev.keystroke.key == "escape" {
                        this.close_color_edit(false, window, cx);
                    }
                }))
                .child(
                    h_flex()
                        .gap_2()
                        .child(ColorPicker::new(&ed.state).small())
                        .child(div().flex_1().child(ed.kind.title()))
                        .child(div().text_xs().text_color(theme.muted_foreground).child(hex)),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .justify_end()
                        .child(
                            Button::new("color-cancel")
                                .ghost()
                                .xsmall()
                                .label("Cancel")
                                .on_click(cx.listener(|this, _, window, cx| this.close_color_edit(false, window, cx))),
                        )
                        .child(
                            Button::new("color-done")
                                .primary()
                                .xsmall()
                                .label("Done")
                                .on_click(cx.listener(|this, _, window, cx| this.close_color_edit(true, window, cx))),
                        ),
                )
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn scans_and_formats() {
        let src = r#"local a = Color3.fromRGB(255, 0, 10) local b = Color3.new(1, 0.5, 0) local c = Color3.fromHex('#00ff80') local d = Color3.new(x, 1, 1)"#;
        let f = scan(src);
        assert_eq!(f.len(), 3);
        assert_eq!(f[0].kind, Kind::FromRgb);
        assert_eq!(&src[f[0].range.clone()], "Color3.fromRGB(255, 0, 10)");
        assert_eq!(f[1].rgb, [255.0, 127.5, 0.0]);
        assert_eq!((f[2].kind, f[2].quote), (Kind::FromHex, '\''));
        assert_eq!(format(Kind::FromHex, f[2].rgb, '\''), "Color3.fromHex('#00FF80')");
        assert_eq!(format(Kind::New, f[1].rgb, '"'), "Color3.new(1, 0.5, 0)");
        assert_eq!(format(Kind::FromRgb, [12.4, 0.0, 255.0], '"'), "Color3.fromRGB(12, 0, 255)");
    }
}
