//! The loading screen shown while Umbra opens: the moon, the name, a sliding bar and what's
//! happening, fading into the editor when the project and luau-lsp are ready.

use std::time::{Duration, Instant};

use gpui_kit::component::{ActiveTheme, StyledExt as _, v_flex};
use gpui_kit::*;

use super::{LspState, Workspace};

/// Shown at least this long (no flash), at most `MAX` (never in the way).
const MIN: Duration = Duration::from_millis(900);
const MAX: Duration = Duration::from_secs(4);
const FADE: Duration = Duration::from_millis(320);

pub struct Splash {
    started: Instant,
    hiding: bool,
    _task: Task<()>,
}

impl Workspace {
    pub(super) fn start_splash(&mut self, cx: &mut Context<Self>) {
        if !self.settings.splash {
            return;
        }
        let task = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(100)).await;
                let state = this.update(cx, |this, cx| {
                    let Some(s) = &this.splash else { return None };
                    let t = s.started.elapsed();
                    let lsp_settled = matches!(this.lsp_state, LspState::Ready | LspState::Error)
                        || (this.lsp_state == LspState::Off && t > Duration::from_millis(1500));
                    let ready = t >= MIN && (this.root.is_none() || lsp_settled);
                    if (ready || t >= MAX) && !s.hiding {
                        if let Some(s) = this.splash.as_mut() {
                            s.hiding = true;
                        }
                        cx.notify();
                        return Some(true);
                    }
                    cx.notify();
                    Some(false)
                });
                match state {
                    Ok(Some(true)) => break,
                    Ok(Some(false)) => {}
                    _ => return,
                }
            }
            cx.background_executor().timer(FADE).await;
            let _ = this.update(cx, |this, cx| {
                this.splash = None;
                cx.notify();
            });
        });
        self.splash = Some(Splash { started: Instant::now(), hiding: false, _task: task });
    }

    pub(super) fn render_splash(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let s = self.splash.as_ref()?;
        let theme = cx.theme().clone();
        let status = match (&self.root, self.lsp_state) {
            (None, _) => "Starting…".to_string(),
            (Some(_), LspState::Starting) => "Starting luau-lsp…".to_string(),
            (Some(r), _) => format!("Opening {}…", r.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()),
        };
        let content = v_flex()
            .items_center()
            .gap_3()
            .child(crate::setup::ui::brand_mark(px(76.), cx))
            .child(div().pt_2().text_2xl().font_semibold().child("Umbra"))
            .child(div().text_xs().text_color(theme.muted_foreground).child(format!("Version {}", crate::setup::VERSION)))
            .child(div().pt_4().child(crate::setup::ui::sliding_bar("splash-bar", px(180.), cx)))
            .child(div().text_xs().text_color(theme.muted_foreground).child(status))
            // Rises in gently.
            .with_animation("splash-in", Animation::new(Duration::from_millis(450)).with_easing(ease_in_out), |el, t| {
                el.opacity(t).mt(px(10.) * (1. - t))
            });
        let overlay = div()
            .id("splash")
            .absolute()
            // Below the title bar, which stays usable (move, close).
            .top(px(34.))
            .left_0()
            .right_0()
            .bottom_0()
            .occlude()
            .bg(theme.background)
            .flex()
            .items_center()
            .justify_center()
            .child(content);
        Some(if s.hiding {
            overlay
                .with_animation("splash-out", Animation::new(FADE).with_easing(ease_in_out), |el, t| el.opacity(1. - t))
                .into_any_element()
        } else {
            overlay.into_any_element()
        })
    }
}
