//! The installer and uninstaller windows.

use std::{path::PathBuf, time::Duration};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable, StyledExt as _, Theme, TitleBar,
    button::{Button, ButtonVariants as _},
    checkbox::Checkbox,
    h_flex,
    input::{Input, InputState},
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{INSTALL_STEPS, Marker, Mode, Options, UNINSTALL_STEPS, VERSION};

/// Umbra's mark: the moon from the title bar on a softly lit tile.
pub fn brand_mark(size: Pixels, cx: &App) -> Div {
    let theme = cx.theme();
    div()
        .size(size)
        .flex()
        .items_center()
        .justify_center()
        .rounded(size * 0.28)
        .bg(theme.secondary)
        .border_1()
        .border_color(theme.border)
        .shadow(vec![BoxShadow {
            color: theme.foreground.opacity(0.10),
            offset: point(px(0.), px(0.)),
            blur_radius: size * 0.9,
            spread_radius: px(0.),
            inset: false,
        }])
        .child(Icon::new(Lucide::Moon).size(size * 0.5).text_color(theme.foreground))
}

/// An indeterminate progress bar: a soft highlight sliding across a thin track.
pub fn sliding_bar(id: &'static str, width: Pixels, cx: &App) -> impl IntoElement {
    let theme = cx.theme();
    let (track, glow) = (theme.foreground.opacity(0.08), theme.foreground.opacity(0.75));
    let seg = width * 0.35;
    div().w(width).h(px(3.)).rounded_full().bg(track).overflow_hidden().relative().child(
        div().absolute().top_0().h_full().w(seg).rounded_full().bg(glow).with_animation(
            id,
            Animation::new(Duration::from_millis(1400)).repeat().with_easing(ease_in_out),
            move |el, t| el.left(-seg + (width + seg) * t),
        ),
    )
}

#[derive(Clone, PartialEq)]
enum Stage {
    Ask,
    Working(usize),
    Done,
    Failed(String),
}

pub struct SetupView {
    uninstall: bool,
    /// Started by Umbra's updater: no questions, start Umbra when done.
    update: bool,
    quiet: bool,
    dir: PathBuf,
    dir_input: Entity<InputState>,
    existing: Option<Marker>,
    opts: Options,
    stage: Stage,
    launch: bool,
    remove_data: bool,
    _task: Option<Task<()>>,
}

impl SetupView {
    pub fn new(mode: Mode, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (uninstall, update, quiet, dir) = match mode {
            Mode::Install { dir, update, silent } => (false, update, silent, dir),
            Mode::Uninstall { quiet } => (true, false, quiet, None),
        };
        let dir = if uninstall {
            std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf())).unwrap_or_default()
        } else {
            dir.unwrap_or_else(super::default_dir)
        };
        let existing = super::existing(&dir);
        let opts = existing.as_ref().map(|m| m.options.clone()).unwrap_or_default();
        let path = dir.to_string_lossy().to_string();
        let dir_input = cx.new(|cx| InputState::new(window, cx).default_value(path));
        let mut this = Self {
            uninstall,
            update,
            quiet,
            dir,
            dir_input,
            existing,
            opts,
            stage: Stage::Ask,
            launch: true,
            remove_data: false,
            _task: None,
        };
        if update || quiet {
            this.start(cx);
        }
        this
    }

    fn steps(&self) -> &'static [&'static str] {
        if self.uninstall { &UNINSTALL_STEPS } else { &INSTALL_STEPS }
    }

    fn start(&mut self, cx: &mut Context<Self>) {
        if !self.uninstall {
            let typed = self.dir_input.read(cx).value().trim().to_string();
            if !typed.is_empty() {
                self.dir = PathBuf::from(typed);
            }
        }
        self.stage = Stage::Working(0);
        cx.notify();
        let (dir, opts, uninstall, remove_data) = (self.dir.clone(), self.opts.clone(), self.uninstall, self.remove_data);
        let n = self.steps().len();
        self._task = Some(cx.spawn(async move |this, cx| {
            for i in 0..n {
                let _ = this.update(cx, |this, cx| {
                    this.stage = Stage::Working(i);
                    cx.notify();
                });
                let (dir, opts) = (dir.clone(), opts.clone());
                let started = std::time::Instant::now();
                let result = cx
                    .background_spawn(async move {
                        if uninstall { super::uninstall_step(i, &dir, remove_data) } else { super::install_step(i, &dir, &opts) }
                    })
                    .await;
                // Each step stays on screen long enough to read.
                let min = Duration::from_millis(260);
                if let Some(rest) = min.checked_sub(started.elapsed()) {
                    cx.background_executor().timer(rest).await;
                }
                if let Err(e) = result {
                    let _ = this.update(cx, |this, cx| {
                        this.stage = Stage::Failed(e);
                        cx.notify();
                    });
                    return;
                }
            }
            let _ = this.update(cx, |this, cx| {
                this.stage = Stage::Done;
                cx.notify();
                if this.update || this.quiet {
                    this.finish(cx);
                }
            });
        }));
    }

    fn finish(&mut self, cx: &mut Context<Self>) {
        if self.uninstall {
            super::remove_folder_after_exit(&self.dir);
        } else if self.launch && (self.update || !self.quiet) {
            super::launch(&self.dir);
        }
        cx.quit();
    }

    fn browse(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Install here".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(mut p) = paths.into_iter().next() else { return };
            // A parent folder gets an "Umbra" folder inside it.
            if !p.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().contains("umbra")) {
                p = p.join("Umbra");
            }
            let _ = this.update_in(cx, |this, window, cx| {
                this.dir = p.clone();
                this.existing = super::existing(&p);
                this.dir_input.update(cx, |s, cx| s.set_value(p.to_string_lossy().to_string(), window, cx));
                cx.notify();
            });
        })
        .detach();
    }

    fn option(
        &self,
        id: &'static str,
        label: &'static str,
        detail: &'static str,
        on: bool,
        cx: &mut Context<Self>,
        set: fn(&mut Options, bool),
    ) -> impl IntoElement {
        let theme = cx.theme().clone();
        h_flex()
            .id(id)
            .gap_3()
            .items_start()
            .py_1()
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                set(&mut this.opts, !on);
                cx.notify();
            }))
            .child(Checkbox::new((id, 0usize)).checked(on).on_click(cx.listener(move |this, _, _, cx| {
                set(&mut this.opts, !on);
                cx.notify();
            })))
            .child(v_flex().child(div().text_sm().child(label)).child(div().text_xs().text_color(theme.muted_foreground).child(detail)))
    }

    fn render_ask(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        if self.uninstall {
            return v_flex()
                .gap_4()
                .child(div().text_sm().text_color(theme.muted_foreground).child(
                    "Umbra, its shortcuts, \"Open with Umbra\", its file types and its PATH entry will be removed from this computer.",
                ))
                .child(
                    h_flex()
                        .id("rm-data")
                        .gap_3()
                        .items_start()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.remove_data = !this.remove_data;
                            cx.notify();
                        }))
                        .child(Checkbox::new("rm-data-box").checked(self.remove_data).on_click(cx.listener(|this, _, _, cx| {
                            this.remove_data = !this.remove_data;
                            cx.notify();
                        })))
                        .child(
                            v_flex().child(div().text_sm().child("Also delete my settings")).child(
                                div()
                                    .text_xs()
                                    .text_color(theme.muted_foreground)
                                    .child(format!("Themes, favorites and downloaded tools in {}", crate::settings::data_dir().display())),
                            ),
                        ),
                )
                .into_any_element();
        }
        let o = &self.opts;
        v_flex()
            .gap_4()
            .child(
                v_flex().gap_1p5().child(div().text_xs().text_color(theme.muted_foreground).child("INSTALL LOCATION")).child(
                    h_flex()
                        .gap_2()
                        .child(div().flex_1().child(Input::new(&self.dir_input).small().prefix(Icon::new(Lucide::Folder).xsmall())))
                        .child(
                            Button::new("browse")
                                .outline()
                                .small()
                                .label("Browse…")
                                .on_click(cx.listener(|this, _, window, cx| this.browse(window, cx))),
                        ),
                ),
            )
            .child(
                v_flex()
                    .gap_1()
                    .child(div().text_xs().text_color(theme.muted_foreground).child("OPTIONS"))
                    .child(self.option("o-start", "Start menu shortcut", "Find Umbra in the Start menu", o.start_menu, cx, |o, v| {
                        o.start_menu = v
                    }))
                    .child(self.option("o-desk", "Desktop shortcut", "An Umbra icon on your desktop", o.desktop, cx, |o, v| o.desktop = v))
                    .child(self.option(
                        "o-open",
                        "\"Open with Umbra\" in Explorer",
                        "Right-click a folder or file to open it in Umbra",
                        o.open_with,
                        cx,
                        |o, v| o.open_with = v,
                    ))
                    .child(self.option(
                        "o-types",
                        "Open .luau and .lua files with Umbra",
                        "Windows may ask you to confirm the first time",
                        o.file_types,
                        cx,
                        |o, v| o.file_types = v,
                    ))
                    .child(self.option(
                        "o-path",
                        "Add Umbra to PATH",
                        "Type \"umbra .\" in a terminal to open a folder",
                        o.path,
                        cx,
                        |o, v| o.path = v,
                    )),
            )
            .into_any_element()
    }

    fn render_progress(&self, step: usize, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let steps = self.steps();
        let n = steps.len() as f32;
        let (from, to) = (step as f32 / n, (step as f32 + 1.) / n);
        let width = px(420.);
        v_flex()
            .gap_5()
            .items_center()
            .pt_6()
            .child(div().w(width).h(px(4.)).rounded_full().bg(theme.foreground.opacity(0.08)).overflow_hidden().child(
                div().h_full().rounded_full().bg(theme.foreground.opacity(0.85)).with_animation(
                    ("bar", step),
                    Animation::new(Duration::from_millis(250)).with_easing(ease_in_out),
                    move |el, t| el.w(width * (from + (to - from) * t)),
                ),
            ))
            .child(v_flex().gap_1p5().w(width).children(steps.iter().enumerate().map(|(i, s)| {
                let (icon, color) = if i < step {
                    (Lucide::Check, theme.green)
                } else if i == step {
                    (Lucide::Dot, theme.foreground)
                } else {
                    (Lucide::Dot, theme.muted_foreground.opacity(0.5))
                };
                h_flex()
                    .gap_2()
                    .text_sm()
                    .text_color(if i <= step { theme.foreground } else { theme.muted_foreground.opacity(0.7) })
                    .child(Icon::new(icon).xsmall().text_color(color))
                    .child(format!("{s}{}", if i == step { "…" } else { "" }))
            })))
            .into_any_element()
    }

    fn render_done(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let (title, text) = if self.uninstall {
            ("Umbra was uninstalled", "Thanks for using Umbra. Its folder is removed when you close this window.".to_string())
        } else if self.update {
            ("Umbra is up to date", "Starting Umbra…".to_string())
        } else {
            ("Umbra is installed", format!("Umbra {VERSION} is ready in {}.", self.dir.display()))
        };
        v_flex()
            .gap_3()
            .items_center()
            .pt_4()
            .child(
                div()
                    .size(px(52.))
                    .rounded_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .bg(theme.green.opacity(0.14))
                    .child(Icon::new(Lucide::Check).size(px(26.)).text_color(theme.green))
                    .with_animation("done", Animation::new(Duration::from_millis(380)).with_easing(ease_in_out), |el, t| {
                        el.opacity(t).mt(px(8.) * (1. - t))
                    }),
            )
            .child(div().pt_2().text_lg().font_semibold().child(title))
            .child(div().text_sm().text_color(theme.muted_foreground).child(text))
            .when(!self.uninstall && !self.update, |el| {
                el.child(
                    h_flex()
                        .id("launch")
                        .pt_2()
                        .gap_2()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.launch = !this.launch;
                            cx.notify();
                        }))
                        .child(Checkbox::new("launch-box").checked(self.launch).on_click(cx.listener(|this, _, _, cx| {
                            this.launch = !this.launch;
                            cx.notify();
                        })))
                        .child(div().text_sm().child("Start Umbra now")),
                )
            })
            .into_any_element()
    }
}

impl Render for SetupView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let heading = match (&self.stage, self.uninstall, self.update) {
            (Stage::Ask, true, _) => "Uninstall Umbra".to_string(),
            (Stage::Ask, false, _) if self.existing.is_some() => "Update Umbra".to_string(),
            (Stage::Ask, false, _) => "Install Umbra".to_string(),
            (Stage::Working(_), true, _) => "Uninstalling Umbra".to_string(),
            (Stage::Working(_), false, true) => "Updating Umbra".to_string(),
            (Stage::Working(_), false, false) => "Installing Umbra".to_string(),
            (Stage::Done, ..) => String::new(),
            (Stage::Failed(_), ..) => "Something went wrong".to_string(),
        };
        let sub = match (&self.stage, &self.existing) {
            (Stage::Ask, Some(m)) if !self.uninstall && !m.version.is_empty() => {
                format!("Umbra {} is installed here. This installs {VERSION}.", m.version)
            }
            (Stage::Ask, Some(_)) if !self.uninstall => format!("Umbra is installed here. This installs {VERSION}."),
            _ => format!("Version {VERSION}"),
        };
        let body = match &self.stage {
            Stage::Ask => self.render_ask(cx),
            Stage::Working(i) => self.render_progress(*i, cx),
            Stage::Done => self.render_done(cx),
            Stage::Failed(e) => div().text_sm().text_color(theme.red).child(e.clone()).into_any_element(),
        };
        let footer = match &self.stage {
            Stage::Ask => h_flex()
                .gap_2()
                .child(Button::new("cancel").ghost().label("Cancel").on_click(cx.listener(|_, _, _, cx| cx.quit())))
                .child(if self.uninstall {
                    Button::new("go").danger().label("Uninstall").on_click(cx.listener(|this, _, _, cx| this.start(cx)))
                } else {
                    Button::new("go")
                        .primary()
                        .icon(Lucide::Download)
                        .label(if self.existing.is_some() { "Update" } else { "Install" })
                        .on_click(cx.listener(|this, _, _, cx| this.start(cx)))
                }),
            Stage::Working(_) => h_flex(),
            Stage::Done => h_flex().when(!self.update, |el| {
                el.child(
                    Button::new("finish")
                        .primary()
                        .label(if self.uninstall { "Close" } else { "Finish" })
                        .on_click(cx.listener(|this, _, _, cx| this.finish(cx))),
                )
            }),
            Stage::Failed(_) => h_flex()
                .gap_2()
                .child(Button::new("close").ghost().label("Close").on_click(cx.listener(|_, _, _, cx| cx.quit())))
                .child(Button::new("retry").primary().label("Try Again").on_click(cx.listener(|this, _, _, cx| {
                    this.stage = Stage::Ask;
                    cx.notify();
                }))),
        };
        v_flex()
            .size_full()
            .bg(theme.background)
            .text_color(theme.foreground)
            .font_family(theme.font_family.clone())
            .child(
                TitleBar::new().child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .text_sm()
                        .text_color(theme.muted_foreground)
                        .child(Icon::new(Lucide::Moon).xsmall())
                        .child(if self.uninstall { "Umbra Uninstaller" } else { "Umbra Setup" }),
                ),
            )
            .child(
                v_flex()
                    .flex_1()
                    .min_h_0()
                    .px_10()
                    .pt_6()
                    .pb_6()
                    .gap_6()
                    .when(!heading.is_empty(), |el| {
                        el.child(
                            h_flex().gap_4().items_center().child(brand_mark(px(56.), cx)).child(
                                v_flex()
                                    .child(div().text_xl().font_semibold().child(heading))
                                    .child(div().text_sm().text_color(theme.muted_foreground).child(sub)),
                            ),
                        )
                    })
                    .child(div().flex_1().min_h_0().child(body))
                    .child(h_flex().justify_end().child(footer)),
            )
    }
}

/// Opens the installer or uninstaller window and runs it.
pub fn run(mode: Mode) {
    gpui_kit::application().with_assets(crate::assets::AppAssets).run(move |cx| {
        gpui_kit::init(cx);
        // Umbra's own dark theme.
        let t = crate::themes::presets()[0].clone();
        if let Ok(config) = serde_json::from_value::<gpui_kit::component::ThemeConfig>(crate::themes::to_gpui(&t)) {
            let config = std::rc::Rc::new(config);
            Theme::update(cx, |theme| theme.apply_config(&config));
        }
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        let bounds = Bounds::centered(None, size(px(640.), px(560.)), cx);
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            is_resizable: false,
            app_id: Some("umbra-setup".into()),
            ..TitleBar::window_options()
        };
        let mode2 = mode.clone();
        gpui_kit::open_window(options, cx, move |window, cx| cx.new(|cx| SetupView::new(mode2, window, cx))).detach_and_log_err(cx);
        cx.activate(true);
    });
}
