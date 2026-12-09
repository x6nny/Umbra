//! The Theme Editor page (port of the Electron app's theme-editor.js): edit every UI and
//! syntax color with a live preview, bold / italic for syntax, duplicate / rename / delete,
//! import and export JSON (Umbra or VS Code themes), and the glass look. Editing a built-in
//! theme makes a custom copy first; custom themes save as you edit.

use std::path::PathBuf;

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Selectable as _, Sizable, WindowExt,
    button::{Button, ButtonVariants as _},
    color_picker::{ColorPicker, ColorPickerState},
    h_flex,
    input::{Editor, EditorState},
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    notification::Notification,
    switch::Switch,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{Page, Workspace};
use crate::themes::{self, UTheme};

const SAMPLE: &str = r#"--!strict
-- Theme preview: edit colors on the left and watch this update live
local Players = game:GetService("Players")
local TweenService = game:GetService("TweenService")

export type Stats = { coins: number, level: number }

local MAX_LEVEL = 100
local Shop = {}
Shop.__index = Shop

function Shop.new(owner: Player): Shop
	local self = setmetatable({}, Shop)
	self.owner = owner
	self.stats = { coins = 0, level = 1 } :: Stats
	return self
end

function Shop:Buy(price: number): boolean
	if self.stats.coins < price then
		warn(`{self.owner.Name} cannot afford {price}`)
		return false
	end
	self.stats.coins -= price
	local part = Instance.new("Part")
	part.Color = Color3.fromRGB(255, 170, 0)
	TweenService:Create(part, TweenInfo.new(0.5), { Transparency = 1 }):Play()
	return true
end

return Shop
"#;

pub struct ThemeEditor {
    /// The theme the pickers were made for.
    for_theme: String,
    pickers: Vec<(String, Entity<ColorPickerState>)>,
    sample: Entity<EditorState>,
    _subs: Vec<Subscription>,
}

fn hsla_of(hex: &str) -> Hsla {
    let c = themes::parse_hex(hex).unwrap_or(themes::Rgba8 { r: 0., g: 0., b: 0., a: 1. });
    Rgba { r: (c.r / 255.) as f32, g: (c.g / 255.) as f32, b: (c.b / 255.) as f32, a: c.a as f32 }.into()
}

fn hex_of(c: Hsla) -> String {
    let r = c.to_rgb();
    themes::to_hex(themes::Rgba8 { r: r.r as f64 * 255., g: r.g as f64 * 255., b: r.b as f64 * 255., a: r.a as f64 }, true)
}

impl Workspace {
    pub(super) fn open_theme_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.open_page("Theme Editor".into(), Page::ThemeEditor, window, cx);
        self.ensure_theme_editor(window, cx);
    }

    /// (Re)builds the pickers when the editor opens or the theme changes.
    pub(super) fn ensure_theme_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let name = self.settings.theme.clone();
        if self.theme_editor.as_ref().is_some_and(|t| t.for_theme == name) {
            return;
        }
        let t = themes::get(&name).unwrap_or_else(|| themes::presets()[0].clone());
        let mut keys: Vec<(String, String)> = Vec::new();
        for (_, items) in themes::UI_KEYS {
            for (k, _) in *items {
                keys.push((format!("ui.{k}"), t.ui(k).to_string()));
            }
        }
        for (k, _, _) in themes::SYNTAX_KEYS {
            keys.push((format!("syn.{k}"), t.syn(k).to_string()));
        }
        let mut pickers = Vec::new();
        let mut subs = Vec::new();
        for (key, hex) in keys {
            let state = cx.new(|cx| ColorPickerState::new(window, cx).default_value(hsla_of(&hex)));
            let k = key.clone();
            subs.push(cx.observe(&state, move |this, state, cx| {
                if let Some(c) = state.read(cx).displayed_color() {
                    this.set_theme_color(&k, hex_of(c), cx);
                }
            }));
            pickers.push((key, state));
        }
        let sample = match self.theme_editor.take() {
            Some(t) => t.sample,
            None => cx.new(|cx| EditorState::new(window, cx).language("luau").line_number(true).default_value(SAMPLE.to_string())),
        };
        self.theme_editor = Some(ThemeEditor { for_theme: name, pickers, sample, _subs: subs });
    }

    /// The theme being edited, as a custom theme: editing a built-in makes a copy first.
    fn editable_theme(&mut self, cx: &mut Context<Self>) -> UTheme {
        let name = self.settings.theme.clone();
        if themes::is_custom(&name) {
            return themes::get(&name).unwrap();
        }
        let mut t = themes::get(&name).unwrap_or_else(|| themes::presets()[0].clone());
        t.name = themes::unique_name(&t.name);
        t.id = String::new();
        themes::save_custom(t.clone());
        self.settings.theme = t.name.clone();
        self.settings.save();
        if let Some(ed) = self.theme_editor.as_mut() {
            // Same colors, new name: keep the pickers.
            ed.for_theme = t.name.clone();
        }
        cx.notify();
        t
    }

    fn set_theme_color(&mut self, key: &str, hex: String, cx: &mut Context<Self>) {
        let cur = themes::get(&self.settings.theme);
        let (group, k) = key.split_once('.').unwrap_or(("ui", key));
        let same = cur.as_ref().is_some_and(|t| {
            let old = if group == "ui" { t.ui(k) } else { t.syn(k) };
            themes::normalize_hex(old).as_deref() == Some(hex.as_str()) || old.eq_ignore_ascii_case(&hex)
        });
        if same {
            return;
        }
        let mut t = self.editable_theme(cx);
        if group == "ui" {
            t.ui.insert(k.to_string(), hex);
        } else {
            t.syntax.insert(k.to_string(), hex[..7].to_string());
        }
        themes::save_custom(t);
        self.apply_theme(cx);
        cx.notify();
    }

    fn toggle_style(&mut self, key: &str, style: &str, cx: &mut Context<Self>) {
        let mut t = self.editable_theme(cx);
        let cur = t.styles.get(key).cloned().unwrap_or_default();
        let mut parts: Vec<&str> = cur.split_whitespace().collect();
        if let Some(i) = parts.iter().position(|p| *p == style) {
            parts.remove(i);
        } else {
            parts.push(style);
        }
        if parts.is_empty() {
            t.styles.remove(key);
        } else {
            t.styles.insert(key.to_string(), parts.join(" "));
        }
        themes::save_custom(t);
        self.apply_theme(cx);
        cx.notify();
    }

    fn set_theme_mode(&mut self, dark: bool, cx: &mut Context<Self>) {
        let mut t = self.editable_theme(cx);
        t.kind = if dark { "dark" } else { "light" }.into();
        themes::save_custom(t);
        self.apply_theme(cx);
        cx.notify();
    }

    fn duplicate_theme(&mut self, cx: &mut Context<Self>) {
        let mut t = themes::get(&self.settings.theme).unwrap_or_else(|| themes::presets()[0].clone());
        t.name = themes::unique_name(&t.name);
        themes::save_custom(t.clone());
        self.set_theme(t.name.into(), cx);
    }

    fn rename_theme(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let old = self.settings.theme.clone();
        if !themes::is_custom(&old) {
            return;
        }
        self.prompt_name("Theme name", &old.clone(), window, cx, move |this, name, window, cx| {
            if name == old {
                return;
            }
            if themes::names().contains(&name) {
                window.push_notification(Notification::warning(format!("There's already a theme called {name}.")), cx);
                return;
            }
            let mut list = themes::custom();
            if let Some(t) = list.iter_mut().find(|t| t.name == old) {
                t.name = name.clone();
            }
            themes::set_custom(list);
            this.theme_editor = None;
            this.set_theme(name.into(), cx);
            this.ensure_theme_editor(window, cx);
        });
    }

    fn delete_theme(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let name = self.settings.theme.clone();
        if !themes::is_custom(&name) {
            return;
        }
        let view = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let (view, name) = (view.clone(), name.clone());
            dialog
                .title(format!("Delete {name}?"))
                .description("This custom theme is removed. You can't undo this.")
                .confirm()
                .ok_text("Delete")
                .ok_variant(gpui_kit::component::button::ButtonVariant::Danger)
                .on_ok(move |_, window, cx| {
                    let name = name.clone();
                    let _ = view.update(cx, |this, cx| {
                        themes::delete_custom(&name);
                        this.theme_editor = None;
                        this.set_theme(themes::presets()[0].name.clone().into(), cx);
                        this.ensure_theme_editor(window, cx);
                    });
                    true
                })
        });
    }

    fn import_theme(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some("Import".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                let mut last = None;
                for p in paths {
                    match import_file(&p) {
                        Ok(mut t) => {
                            t.name = if themes::names().contains(&t.name) { themes::unique_name(&t.name) } else { t.name };
                            themes::save_custom(t.clone());
                            last = Some(t.name);
                        }
                        Err(e) => window.push_notification(Notification::error(e).title(format!("Couldn't import {}", p.display())), cx),
                    }
                }
                if let Some(n) = last {
                    window.push_notification(Notification::success(format!("Imported {n}.")), cx);
                    this.set_theme(n.into(), cx);
                    this.ensure_theme_editor(window, cx);
                }
            });
        })
        .detach();
    }

    fn export_theme(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(t) = themes::get(&self.settings.theme) else { return };
        let dir = dirs::download_dir().or_else(dirs::home_dir).unwrap_or_else(|| PathBuf::from("."));
        let file = format!("{}.umbra-theme.json", t.name.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-"));
        let rx = cx.prompt_for_new_path(&dir, Some(&file));
        cx.spawn_in(window, async move |_, cx| {
            let Ok(Ok(Some(path))) = rx.await else { return };
            let text = serde_json::to_string_pretty(&t).unwrap_or_default();
            let res = std::fs::write(&path, text);
            let _ = cx.update(|window, cx| match res {
                Ok(()) => window.push_notification(Notification::success(format!("Exported to {}.", path.display())), cx),
                Err(e) => window.push_notification(Notification::error(e.to_string()), cx),
            });
        })
        .detach();
    }

    fn pick_wallpaper(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx =
            cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some("Use Image".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(p) = paths.into_iter().next() else { return };
            let _ = this.update(cx, |this, cx| {
                this.settings.wallpaper = p.to_string_lossy().to_string();
                this.settings.glass_backdrop = "image".into();
                this.settings.glass = true;
                this.settings.save();
                this.apply_theme(cx);
                cx.notify();
            });
        })
        .detach();
    }

    fn set_glass(&mut self, f: impl FnOnce(&mut crate::settings::Settings), cx: &mut Context<Self>) {
        f(&mut self.settings);
        self.settings.save();
        self.apply_theme(cx);
        cx.notify();
    }

    pub(super) fn glass_active(&self) -> bool {
        self.settings.glass
    }

    /// The layer behind see-through panels (gradient or image backdrops).
    pub(super) fn render_wallpaper(&self, cx: &App) -> Option<AnyElement> {
        if !self.settings.glass {
            return None;
        }
        let theme = cx.theme();
        let t = themes::get(&self.settings.theme)?;
        let dim = (self.settings.wallpaper_dim.clamp(0., 90.) / 100.).max(0.);
        let base = hsla_of(t.ui("editor"));
        match self.settings.glass_backdrop.as_str() {
            "gradient" => Some(
                div()
                    .absolute()
                    .inset_0()
                    .bg(base)
                    .child(div().absolute().inset_0().bg(linear_gradient(
                        135.,
                        linear_color_stop(hsla_of(t.ui("accent")).opacity(0.45), 0.),
                        linear_color_stop(hsla_of(t.syn("keyword")).opacity(0.10), 0.55),
                    )))
                    .child(div().absolute().inset_0().bg(linear_gradient(
                        315.,
                        linear_color_stop(hsla_of(t.syn("string")).opacity(0.35), 0.),
                        linear_color_stop(hsla_of(t.syn("function")).opacity(0.0), 0.6),
                    )))
                    .into_any_element(),
            ),
            "image" if !self.settings.wallpaper.is_empty() => Some(
                div()
                    .absolute()
                    .inset_0()
                    .bg(base)
                    .child(img(PathBuf::from(&self.settings.wallpaper)).absolute().inset_0().size_full().object_fit(ObjectFit::Cover))
                    .child(div().absolute().inset_0().bg(gpui_kit::black().opacity(dim)))
                    .into_any_element(),
            ),
            _ => {
                let _ = theme;
                None
            }
        }
    }

    pub(super) fn render_theme_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let Some(ed) = self.theme_editor.as_ref() else {
            return div().into_any_element();
        };
        let name = self.settings.theme.clone();
        let t = themes::get(&name).unwrap_or_else(|| themes::presets()[0].clone());
        let custom = themes::is_custom(&name);
        let picker = |key: &str| ed.pickers.iter().find(|(k, _)| k == key).map(|(_, s)| s.clone());
        let row = |label: &str, key: &str, hex: &str, extra: Option<AnyElement>| {
            h_flex()
                .h(px(30.))
                .px_2()
                .gap_2()
                .text_sm()
                .rounded(theme.radius)
                .hover(|s| s.bg(theme.list_hover))
                .children(picker(key).map(|s| ColorPicker::new(&s).small()))
                .child(div().flex_1().min_w_0().overflow_hidden().text_ellipsis().whitespace_nowrap().child(label.to_string()))
                .children(extra)
                .child(
                    div()
                        .w(px(76.))
                        .text_xs()
                        .font_family(theme.mono_font_family.clone())
                        .text_color(theme.muted_foreground)
                        .child(hex.to_uppercase()),
                )
        };
        let section = |title: &str| {
            div()
                .pt_4()
                .pb_1()
                .px_2()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(theme.muted_foreground)
                .child(title.to_uppercase())
        };

        let mut list = v_flex().gap_0p5().pb_6();
        // Appearance (glass)
        let s = &self.settings;
        let pct = |v: f32| format!("{}%", v.round() as i32);
        let stepper = |id: &'static str, value: f32, f: fn(&mut crate::settings::Settings, f32)| {
            h_flex()
                .gap_1()
                .child(
                    Button::new((id, 0usize))
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Minus)
                        .on_click(cx.listener(move |this, _, _, cx| this.set_glass(|s| f(s, -5.), cx))),
                )
                .child(div().w(px(38.)).text_center().text_xs().child(pct(value)))
                .child(
                    Button::new((id, 1usize))
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Plus)
                        .on_click(cx.listener(move |this, _, _, cx| this.set_glass(|s| f(s, 5.), cx))),
                )
        };
        list = list
            .child(section("Appearance"))
            .child(h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Dark theme")).child(
                Switch::new("te-dark").checked(t.is_dark()).on_click(cx.listener(|this, v: &bool, _, cx| this.set_theme_mode(*v, cx))),
            ))
            .child(h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Glass look")).child(
                Switch::new("te-glass").checked(s.glass).on_click(cx.listener(|this, v: &bool, _, cx| {
                    let v = *v;
                    this.set_glass(|s| s.glass = v, cx)
                })),
            ));
        if s.glass {
            let backdrop = s.glass_backdrop.clone();
            let label = match backdrop.as_str() {
                "acrylic" => "Blurred desktop",
                "mica" => "Mica (Windows 11)",
                "transparent" => "Clear desktop",
                "image" => "Image",
                _ => "Theme gradient",
            };
            let view = cx.entity().downgrade();
            list = list
                .child(h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Behind the glass")).child(
                    Button::new("te-backdrop").outline().xsmall().label(label).dropdown_menu(move |menu: PopupMenu, _, _| {
                        let mut m = menu;
                        for (id, text) in [
                            ("gradient", "Theme gradient"),
                            ("image", "Image"),
                            ("acrylic", "Blurred desktop"),
                            ("mica", "Mica (Windows 11)"),
                            ("transparent", "Clear desktop"),
                        ] {
                            let v = view.clone();
                            m = m.item(PopupMenuItem::new(text).checked(backdrop == id).on_click(move |_, window, cx| {
                                let _ = v.update(cx, |this, cx| {
                                    if id == "image" && this.settings.wallpaper.is_empty() {
                                        this.pick_wallpaper(window, cx);
                                    } else {
                                        this.set_glass(|s| s.glass_backdrop = id.to_string(), cx);
                                    }
                                });
                            }));
                        }
                        m
                    }),
                ))
                .child(h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Panel transparency")).child(stepper(
                    "te-pt",
                    s.glass_transparency,
                    |s, d| s.glass_transparency = (s.glass_transparency + d).clamp(0., 95.),
                )))
                .child(h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Editor transparency")).child(stepper(
                    "te-et",
                    s.glass_editor_transparency,
                    |s, d| s.glass_editor_transparency = (s.glass_editor_transparency + d).clamp(0., 95.),
                )))
                .when(s.glass_backdrop == "image", |el| {
                    let file =
                        PathBuf::from(&s.wallpaper).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "None".into());
                    el.child(
                        h_flex()
                            .h(px(30.))
                            .px_2()
                            .gap_2()
                            .text_sm()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .text_ellipsis()
                                    .whitespace_nowrap()
                                    .child(format!("Image: {file}")),
                            )
                            .child(
                                Button::new("te-wall")
                                    .outline()
                                    .xsmall()
                                    .label("Choose…")
                                    .on_click(cx.listener(|this, _, window, cx| this.pick_wallpaper(window, cx))),
                            ),
                    )
                    .child(
                        h_flex().h(px(30.)).px_2().gap_2().text_sm().child(div().flex_1().child("Darken image")).child(stepper(
                            "te-dim",
                            s.wallpaper_dim,
                            |s, d| s.wallpaper_dim = (s.wallpaper_dim + d).clamp(0., 90.),
                        )),
                    )
                })
                .child(div().px_2().text_xs().text_color(theme.muted_foreground).child(
                    "Blurred desktop and Mica need Windows; elsewhere they show the desktop unblurred or nothing, depending on the system.",
                ));
        }
        for (group, items) in themes::UI_KEYS {
            list = list.child(section(group));
            for (k, label) in *items {
                list = list.child(row(label, &format!("ui.{k}"), t.ui(k), None));
            }
        }
        list = list.child(section("Syntax"));
        for (k, label, sample) in themes::SYNTAX_KEYS {
            let st = t.styles.get(*k).cloned().unwrap_or_default();
            let (kb, ki) = (k.to_string(), k.to_string());
            let toggles = h_flex()
                .gap_0p5()
                .child(
                    Button::new(SharedString::from(format!("te-b-{k}")))
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Bold)
                        .selected(st.contains("bold"))
                        .tooltip("Bold")
                        .on_click(cx.listener(move |this, _, _, cx| this.toggle_style(&kb, "bold", cx))),
                )
                .child(
                    Button::new(SharedString::from(format!("te-i-{k}")))
                        .ghost()
                        .xsmall()
                        .icon(Lucide::Italic)
                        .selected(st.contains("italic"))
                        .tooltip("Italic")
                        .on_click(cx.listener(move |this, _, _, cx| this.toggle_style(&ki, "italic", cx))),
                )
                .into_any_element();
            let _ = sample;
            list = list.child(row(label, &format!("syn.{k}"), t.syn(k), Some(toggles)));
        }

        let names = themes::names();
        let view = cx.entity().downgrade();
        let current = name.clone();
        let header = h_flex()
            .h(px(44.))
            .flex_none()
            .px_3()
            .gap_2()
            .border_b_1()
            .border_color(theme.border)
            .child(Icon::new(Lucide::Paintbrush).small())
            .child(div().font_weight(FontWeight::SEMIBOLD).child("Theme Editor"))
            .child(Button::new("te-theme").outline().small().label(name.clone()).dropdown_menu(move |menu: PopupMenu, _, _| {
                let mut m = menu.scrollable(true).max_h(px(420.));
                for n in &names {
                    let v = view.clone();
                    let n2 = n.clone();
                    m = m.item(PopupMenuItem::new(n.clone()).checked(*n == current).on_click(move |_, window, cx| {
                        let n = n2.clone();
                        let _ = v.update(cx, |this, cx| {
                            this.set_theme(n.into(), cx);
                            this.ensure_theme_editor(window, cx);
                        });
                    }));
                }
                m
            }))
            .when(!custom, |el| el.child(div().text_xs().text_color(theme.muted_foreground).child("Built-in: editing makes a copy.")))
            .child(div().flex_1())
            .child(Button::new("te-dup").ghost().small().icon(Lucide::Copy).label("Duplicate").on_click(cx.listener(
                |this, _, window, cx| {
                    this.duplicate_theme(cx);
                    this.ensure_theme_editor(window, cx);
                },
            )))
            .when(custom, |el| {
                el.child(
                    Button::new("te-rename")
                        .ghost()
                        .small()
                        .icon(Lucide::Pencil)
                        .label("Rename")
                        .on_click(cx.listener(|this, _, window, cx| this.rename_theme(window, cx))),
                )
                .child(
                    Button::new("te-delete")
                        .ghost()
                        .small()
                        .icon(Lucide::Trash)
                        .label("Delete")
                        .on_click(cx.listener(|this, _, window, cx| this.delete_theme(window, cx))),
                )
            })
            .child(
                Button::new("te-import")
                    .ghost()
                    .small()
                    .icon(Lucide::Import)
                    .label("Import…")
                    .tooltip("Import an Umbra or VS Code theme (.json)")
                    .on_click(cx.listener(|this, _, window, cx| this.import_theme(window, cx))),
            )
            .child(
                Button::new("te-export")
                    .ghost()
                    .small()
                    .icon(Lucide::Share)
                    .label("Export…")
                    .on_click(cx.listener(|this, _, window, cx| this.export_theme(window, cx))),
            );

        v_flex()
            .size_full()
            .child(header)
            .child(
                h_flex()
                    .flex_1()
                    .min_h_0()
                    .child(
                        div()
                            .id("te-list")
                            .w(px(380.))
                            .h_full()
                            .flex_none()
                            .overflow_y_scroll()
                            .border_r_1()
                            .border_color(theme.border)
                            .px_2()
                            .child(list),
                    )
                    .child(
                        div().flex_1().h_full().min_w_0().child(
                            Editor::new(&ed.sample)
                                .bordered(false)
                                .h_full()
                                .font_family(theme.mono_font_family.clone())
                                .text_size(theme.mono_font_size),
                        ),
                    ),
            )
            .into_any_element()
    }
}

/// Reads an Umbra theme export or a VS Code color theme.
fn import_file(path: &std::path::Path) -> Result<UTheme, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let v = crate::sourcemap::parse_jsonc(&text).map_err(|e| format!("Not valid JSON: {e}"))?;
    let stem = path.file_stem().map(|s| s.to_string_lossy().replace(".umbra-theme", "")).unwrap_or_else(|| "Imported Theme".into());
    if v.get("ui").is_some() || v.get("syntax").is_some() {
        let mut t: UTheme = serde_json::from_value(v).map_err(|e| e.to_string())?;
        if t.name.trim().is_empty() {
            t.name = stem;
        }
        return Ok(themes::complete(t));
    }
    if v.get("colors").is_some() || v.get("tokenColors").is_some() {
        return Ok(themes::import_vscode(&v, &stem));
    }
    Err("This isn't an Umbra or VS Code color theme.".into())
}
