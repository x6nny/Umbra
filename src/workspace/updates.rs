//! Update checks and the update window (port of the Electron app's updater.js UI).

use std::{path::PathBuf, time::Duration};

use gpui_kit::component::{
    ActiveTheme, WindowExt,
    button::{Button, ButtonVariants as _},
    notification::Notification,
    text::TextView,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::Workspace;
use crate::updater::{self, Release};

#[derive(Clone, Debug, Default)]
pub enum UpdateStatus {
    #[default]
    Idle,
    Checking,
    UpToDate,
    NoReleases,
    Available(Release),
    Downloading(Release),
    Ready(Release, PathBuf),
    Error(String),
}

impl Workspace {
    /// Checks GitHub for a newer Umbra. `manual`: the user asked (show the result either way).
    pub(super) fn check_updates(&mut self, manual: bool, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.update, UpdateStatus::Checking | UpdateStatus::Downloading(_)) {
            return;
        }
        let repo = self.settings.update_repo.clone();
        self.update = UpdateStatus::Checking;
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            let r = repo.clone();
            let res = smol::unblock(move || updater::check(&r)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.settings.update_last_check =
                    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                this.settings.save();
                this.update = match res {
                    Ok(None) => UpdateStatus::NoReleases,
                    Ok(Some(rel)) if updater::compare(&rel.version, updater::current()) > 0 => UpdateStatus::Available(rel),
                    Ok(Some(_)) => UpdateStatus::UpToDate,
                    Err(e) => UpdateStatus::Error(e.to_string()),
                };
                match &this.update {
                    UpdateStatus::Available(rel) if manual || this.settings.update_skip.as_deref() != Some(rel.version.as_str()) => {
                        this.show_update_window(window, cx);
                    }
                    UpdateStatus::UpToDate if manual => {
                        window.push_notification(Notification::success(format!("Umbra {} is up to date.", updater::current())), cx)
                    }
                    UpdateStatus::NoReleases if manual => window.push_notification(format!("{repo} has no releases yet."), cx),
                    UpdateStatus::Error(e) if manual => {
                        window.push_notification(Notification::error(e.clone()).title("Couldn't check for updates"), cx)
                    }
                    _ => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Checks on startup (and every 6 hours) when automatic checks are on.
    pub(super) fn schedule_update_checks(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self._update_timer = Some(cx.spawn_in(window, async move |this, cx| {
            smol::Timer::after(Duration::from_secs(8)).await;
            loop {
                let Ok(go) = this.update(cx, |this, _| {
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                    this.settings.update_check && now.saturating_sub(this.settings.update_last_check) > 6 * 3600
                }) else {
                    break;
                };
                if go {
                    let _ = this.update_in(cx, |this, window, cx| this.check_updates(false, window, cx));
                }
                smol::Timer::after(Duration::from_secs(1800)).await;
            }
        }));
    }

    pub(super) fn show_update_window(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rel = match &self.update {
            UpdateStatus::Available(r) | UpdateStatus::Downloading(r) | UpdateStatus::Ready(r, _) => r.clone(),
            _ => return,
        };
        let view = cx.entity().downgrade();
        let installed = updater::installed();
        let can_install = cfg!(windows) && installed && rel.asset.is_some();
        let notes = rel.notes.clone();
        let url = rel.url.clone();
        window.open_alert_dialog(cx, move |dialog, _, cx| {
            let (v1, v2, url) = (view.clone(), view.clone(), url.clone());
            let version = rel.version.clone();
            let muted = cx.theme().muted_foreground;
            dialog
                .title(format!("Umbra {} is available", rel.version))
                .w(px(560.))
                .child(
                    v_flex()
                        .gap_2()
                        .text_sm()
                        .when(rel.name != format!("Umbra {}", rel.version), |el| el.child(div().font_weight(FontWeight::SEMIBOLD).child(rel.name.clone())))
                        .child(div().text_color(muted).child(format!("You have {}.", updater::current())))
                        .when(!can_install, |el| {
                            el.child(div().text_xs().text_color(muted).child(if installed {
                                "This release has no installer for this computer, so the download page opens instead."
                            } else {
                                "This copy of Umbra wasn't installed with the Umbra installer, so it can't update itself: the download page opens instead."
                            }))
                        })
                        .when(!notes.trim().is_empty(), |el| {
                            el.child(
                                div()
                                    .id("upd-notes")
                                    .max_h(px(300.))
                                    .overflow_y_scroll()
                                    .child(TextView::markdown("upd-notes-md", notes.clone()).selectable(true)),
                            )
                        }),
                )
                .confirm()
                .ok_text(if can_install { "Download and Install" } else { "Open Download Page" })
                .cancel_text("Skip This Version")
                .on_ok(move |_, window, cx| {
                    let url = url.clone();
                    let _ = v1.update(cx, |this, cx| {
                        if can_install {
                            this.download_update(window, cx);
                        } else {
                            cx.open_url(&url);
                        }
                    });
                    true
                })
                .on_cancel(move |_, _, cx| {
                    let version = version.clone();
                    let _ = v2.update(cx, |this, cx| {
                        this.settings.update_skip = Some(version);
                        this.settings.save();
                        cx.notify();
                    });
                    true
                })
        });
    }

    fn download_update(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let UpdateStatus::Available(rel) = self.update.clone() else { return };
        self.update = UpdateStatus::Downloading(rel.clone());
        window.push_notification(format!("Downloading Umbra {}…", rel.version), cx);
        let repo = self.settings.update_repo.clone();
        cx.spawn_in(window, async move |this, cx| {
            let r2 = rel.clone();
            let res = smol::unblock(move || updater::download(&repo, &r2)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                match res {
                    Ok(file) => {
                        this.update = UpdateStatus::Ready(rel.clone(), file);
                        this.confirm_install(window, cx);
                    }
                    Err(e) => {
                        this.update = UpdateStatus::Available(rel.clone());
                        window.push_notification(Notification::error(e.to_string()).title("Couldn't download the update"), cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn confirm_install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let UpdateStatus::Ready(rel, file) = self.update.clone() else { return };
        let dirty = self.docs.iter().any(|d| d.dirty);
        let view = cx.entity().downgrade();
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let (view, file) = (view.clone(), file.clone());
            dialog
                .title(format!("Install Umbra {}?", rel.version))
                .description(if dirty {
                    "Umbra closes while it updates and starts again afterwards. Your unsaved files are saved first."
                } else {
                    "Umbra closes while it updates and starts again afterwards."
                })
                .confirm()
                .ok_text("Restart and Update")
                .cancel_text("Later")
                .on_ok(move |_, window, cx| {
                    let file = file.clone();
                    let _ = view.update(cx, |this, cx| {
                        let dirty: Vec<usize> =
                            (0..this.docs.len()).filter(|&i| this.docs[i].dirty && this.docs[i].path.is_some()).collect();
                        for i in dirty {
                            if let Err(e) = this.write_doc(i, cx) {
                                window.push_notification(Notification::error(format!("{e} The update wasn't started.")), cx);
                                return;
                            }
                        }
                        match updater::install(&file) {
                            Ok(()) => {
                                this.shutdown();
                                cx.quit();
                            }
                            Err(e) => window.push_notification(Notification::error(e.to_string()).title("Couldn't start the update"), cx),
                        }
                    });
                    true
                })
        });
    }

    /// The Updates section of Settings.
    pub(super) fn render_update_settings(&self, cx: &mut Context<Self>) -> AnyElement {
        use gpui_kit::component::{Disableable as _, Sizable, h_flex};
        let theme = cx.theme().clone();
        let status = match &self.update {
            UpdateStatus::Idle => format!("Umbra {}.", updater::current()),
            UpdateStatus::Checking => "Checking for updates…".into(),
            UpdateStatus::UpToDate => format!("Umbra {} is up to date.", updater::current()),
            UpdateStatus::NoReleases => format!("{} has no releases yet.", self.settings.update_repo),
            UpdateStatus::Available(r) => format!("Umbra {} is available.", r.version),
            UpdateStatus::Downloading(r) => format!("Downloading Umbra {}…", r.version),
            UpdateStatus::Ready(r, _) => format!("Umbra {} is ready to install.", r.version),
            UpdateStatus::Error(e) => format!("Couldn't check: {e}"),
        };
        let available = matches!(self.update, UpdateStatus::Available(_) | UpdateStatus::Ready(..));
        v_flex()
            .gap_2()
            .text_sm()
            .child(self.setting_switch("s-upd", "Check for updates automatically", self.settings.update_check, cx, |this, v, _, _| {
                this.settings.update_check = v
            }))
            .child(
                h_flex()
                    .gap_2()
                    .child(div().text_xs().text_color(theme.muted_foreground).child("Releases from"))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .font_family(theme.mono_font_family.clone())
                            .text_xs()
                            .child(format!("github.com/{}", self.settings.update_repo)),
                    )
                    .child(Button::new("upd-repo").ghost().xsmall().label("Change…").on_click(cx.listener(|this, _, window, cx| {
                        let cur = this.settings.update_repo.clone();
                        this.prompt_name("GitHub repository for updates (owner/name)", &cur, window, cx, |this, name, _, cx| {
                            this.settings.update_repo = name.trim().trim_start_matches("https://github.com/").trim_matches('/').to_string();
                            this.settings.update_skip = None;
                            this.settings.save();
                            cx.notify();
                        });
                    }))),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(if matches!(self.update, UpdateStatus::Error(_)) { theme.red } else { theme.muted_foreground })
                    .child(status),
            )
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("upd-check")
                            .outline()
                            .xsmall()
                            .label("Check Now")
                            .disabled(matches!(self.update, UpdateStatus::Checking | UpdateStatus::Downloading(_)))
                            .on_click(cx.listener(|this, _, window, cx| this.check_updates(true, window, cx))),
                    )
                    .when(available, |el| {
                        el.child(Button::new("upd-show").primary().xsmall().label("Update…").on_click(cx.listener(
                            |this, _, window, cx| {
                                if matches!(this.update, UpdateStatus::Ready(..)) {
                                    this.confirm_install(window, cx)
                                } else {
                                    this.show_update_window(window, cx)
                                }
                            },
                        )))
                    }),
            )
            .into_any_element()
    }
}
