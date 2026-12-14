//! The bottom panel: Problems (all luau-lsp diagnostics) and Output (luau-lsp, Rojo and Git logs).

use std::path::PathBuf;

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::Position,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::Workspace;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BottomTab {
    Problems,
    Output,
    References,
    Terminal,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum OutputLog {
    Lsp,
    Rojo,
    Git,
}

impl Workspace {
    pub(super) fn problem_counts(&self) -> (usize, usize) {
        let mut e = 0;
        let mut w = 0;
        for list in self.all_problems().values() {
            for d in list {
                match d.severity {
                    Some(lsp_types::DiagnosticSeverity::ERROR) => e += 1,
                    Some(lsp_types::DiagnosticSeverity::WARNING) => w += 1,
                    _ => {}
                }
            }
        }
        (e, w)
    }

    pub(super) fn toggle_bottom(&mut self, tab: BottomTab, cx: &mut Context<Self>) {
        if self.bottom == Some(tab) {
            self.bottom = None;
        } else {
            self.set_bottom(tab);
        }
        cx.notify();
    }

    pub(super) fn set_bottom(&mut self, tab: BottomTab) {
        self.bottom = Some(tab);
        self.last_bottom = tab;
    }

    pub(super) fn render_bottom(&self, tab: BottomTab, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let (e, w) = self.problem_counts();
        let tab_btn = |id: &'static str, label: String, t: BottomTab, cx: &mut Context<Self>| {
            let active = tab == t;
            div()
                .id(id)
                .px_2()
                .h_full()
                .flex()
                .items_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .cursor_pointer()
                .border_b_1()
                .border_color(if active { theme.foreground } else { theme.transparent })
                .text_color(if active { theme.foreground } else { theme.muted_foreground })
                .child(label)
                .on_click(cx.listener(move |this, _, window, cx| {
                    if t == BottomTab::Terminal {
                        this.show_terminal(window, cx);
                    } else {
                        this.set_bottom(t);
                        cx.notify();
                    }
                }))
        };
        let header =
            h_flex()
                .h(px(32.))
                .flex_none()
                .px_2()
                .gap_2()
                .border_b_1()
                .border_color(theme.border)
                .child(tab_btn(
                    "bt-problems",
                    format!("PROBLEMS{}", if e + w > 0 { format!(" {}", e + w) } else { String::new() }),
                    BottomTab::Problems,
                    cx,
                ))
                .child(tab_btn("bt-output", "OUTPUT".into(), BottomTab::Output, cx))
                .child(tab_btn("bt-terminal", "TERMINAL".into(), BottomTab::Terminal, cx))
                .when(!self.references.is_empty(), |el| {
                    el.child(tab_btn("bt-refs", format!("REFERENCES {}", self.references.len()), BottomTab::References, cx))
                })
                .child(div().flex_1())
                .when(tab == BottomTab::Terminal, |el| el.child(self.terminal_header(cx)))
                .when(tab == BottomTab::Output, |el| {
                    let log = self.output_log;
                    let pick = |id: &'static str, label: &'static str, l: OutputLog, cx: &mut Context<Self>| {
                        Button::new(id).xsmall().label(label).when(log == l, |b| b.primary()).when(log != l, |b| b.ghost()).on_click(
                            cx.listener(move |this, _, _, cx| {
                                this.output_log = l;
                                cx.notify();
                            }),
                        )
                    };
                    el.child(pick("ol-lsp", "luau-lsp", OutputLog::Lsp, cx))
                        .child(pick("ol-rojo", "Rojo", OutputLog::Rojo, cx))
                        .child(pick("ol-git", "Git", OutputLog::Git, cx))
                })
                .child(Button::new("bt-close").ghost().xsmall().icon(Lucide::X).tooltip("Close Panel").on_click(cx.listener(
                    |this, _, window, cx| {
                        this.bottom = None;
                        window.focus(&this.focus, cx);
                        cx.notify();
                    },
                )));
        let body = match tab {
            BottomTab::Problems => self.render_problems(cx),
            BottomTab::References => self.render_references(cx),
            BottomTab::Terminal => self.render_terminal(cx),
            BottomTab::Output => {
                let lines: Vec<SharedString> = match self.output_log {
                    OutputLog::Lsp => self.lsp_log.iter().map(|s| SharedString::from(s.clone())).collect(),
                    OutputLog::Rojo => self.rojo.log.clone(),
                    OutputLog::Git => self.git.log.clone(),
                };
                let n = lines.len();
                uniform_list("output-lines", n, move |range, _, _| {
                    range.map(|i| div().h(px(18.)).px_3().whitespace_nowrap().child(lines[i].clone())).collect()
                })
                .track_scroll(&self.output_scroll)
                .flex_1()
                .min_h_0()
                .font_family(theme.mono_font_family.clone())
                .text_xs()
                .into_any_element()
            }
        };
        v_flex().size_full().bg(theme.background).child(header).child(body).into_any_element()
    }

    fn render_references(&self, cx: &mut Context<Self>) -> AnyElement {
        let view = cx.entity().downgrade();
        let n = self.references.len();
        uniform_list("references", n, move |range, _, cx| {
            let Some(view) = view.upgrade() else { return Vec::new() };
            let theme = cx.theme().clone();
            let ws = view.read(cx);
            range
                .map(|i| {
                    let r = &ws.references[i];
                    let (path, line, col, len) = (r.path.clone(), r.line, r.col, r.len);
                    let v = view.downgrade();
                    h_flex()
                        .id(("ref", i))
                        .h(px(22.))
                        .px_3()
                        .gap_2()
                        .text_sm()
                        .cursor_pointer()
                        .hover(|s| s.bg(theme.list_hover))
                        .child(div().flex_none().text_xs().text_color(theme.muted_foreground).child(format!("{}:{}", r.rel, r.line + 1)))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .overflow_hidden()
                                .text_ellipsis()
                                .whitespace_nowrap()
                                .font_family(theme.mono_font_family.clone())
                                .text_xs()
                                .child(r.preview.clone()),
                        )
                        .on_click(move |_, window, cx| {
                            let p = path.clone();
                            let _ = v.update(cx, |this, cx| this.open_hit(p, line, col, len, window, cx));
                        })
                })
                .collect()
        })
        .flex_1()
        .min_h_0()
        .into_any_element()
    }

    fn render_problems(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let problems = self.all_problems();
        if problems.values().all(|v| v.is_empty()) {
            let msg = match self.lsp_state {
                crate::lsp::LspState::Ready => "No problems have been detected in the open files.",
                _ => "Problems appear here once luau-lsp is running.",
            };
            return div().p_3().text_sm().text_color(theme.muted_foreground).child(msg).into_any_element();
        }
        #[derive(Clone)]
        enum Row {
            File(PathBuf, usize),
            Diag(PathBuf, lsp_types::Diagnostic),
        }
        let mut rows = Vec::new();
        for (path, list) in &problems {
            if list.is_empty() {
                continue;
            }
            rows.push(Row::File(path.clone(), list.len()));
            let mut sorted = list.clone();
            sorted.sort_by_key(|d| {
                (
                    d.severity.map(|s| match s {
                        lsp_types::DiagnosticSeverity::ERROR => 0,
                        lsp_types::DiagnosticSeverity::WARNING => 1,
                        _ => 2,
                    }),
                    d.range.start.line,
                )
            });
            rows.extend(sorted.into_iter().map(|d| Row::Diag(path.clone(), d)));
        }
        let root = self.root.clone();
        let view = cx.entity().downgrade();
        uniform_list("problems", rows.len(), move |range, _, cx| {
            let theme = cx.theme().clone();
            range
                .map(|i| match &rows[i] {
                    Row::File(path, n) => {
                        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                        let dir = path
                            .parent()
                            .map(|p| root.as_ref().and_then(|r| p.strip_prefix(r).ok()).unwrap_or(p).to_string_lossy().replace('\\', "/"))
                            .unwrap_or_default();
                        h_flex()
                            .id(("pr-file", i))
                            .h(px(22.))
                            .px_3()
                            .gap_1p5()
                            .text_sm()
                            .child(Icon::new(super::file_icon(&name)).xsmall().text_color(theme.muted_foreground))
                            .child(name)
                            .child(div().text_xs().text_color(theme.muted_foreground).child(dir))
                            .child(div().px_1p5().rounded_full().bg(theme.secondary).text_xs().child(format!("{n}")))
                            .into_any_element()
                    }
                    Row::Diag(path, d) => {
                        let (icon, color) = match d.severity {
                            Some(lsp_types::DiagnosticSeverity::ERROR) => (Lucide::CircleX, theme.red),
                            Some(lsp_types::DiagnosticSeverity::WARNING) => (Lucide::TriangleAlert, theme.yellow),
                            _ => (Lucide::Info, theme.blue),
                        };
                        let code = d.code.as_ref().map(|c| match c {
                            lsp_types::NumberOrString::Number(n) => n.to_string(),
                            lsp_types::NumberOrString::String(s) => s.clone(),
                        });
                        let start = d.range.start;
                        let msg = d.message.lines().next().unwrap_or("").to_string();
                        let (path, v) = (path.clone(), view.clone());
                        h_flex()
                            .id(("pr-diag", i))
                            .h(px(22.))
                            .pl(px(34.))
                            .pr_3()
                            .gap_1p5()
                            .text_sm()
                            .cursor_pointer()
                            .hover(|s| s.bg(theme.list_hover))
                            .child(Icon::new(icon).xsmall().text_color(color))
                            .child(div().flex_1().min_w_0().overflow_hidden().text_ellipsis().whitespace_nowrap().child(msg))
                            .child(div().flex_none().text_xs().text_color(theme.muted_foreground).child(format!(
                                "{}[Ln {}, Col {}]",
                                code.map(|c| format!("{c} ")).unwrap_or_default(),
                                start.line + 1,
                                start.character + 1
                            )))
                            .on_click(move |_, window, cx| {
                                let p = path.clone();
                                let _ = v.update(cx, |this, cx| {
                                    if let Some(ix) = this.open_path(p, true, window, cx) {
                                        this.reveal_range(ix, Position { line: start.line, character: start.character }, 0, window, cx);
                                    }
                                });
                            })
                            .into_any_element()
                    }
                })
                .collect()
        })
        .flex_1()
        .min_h_0()
        .into_any_element()
    }
}
