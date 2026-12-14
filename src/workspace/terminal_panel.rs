//! The Terminal tab of the bottom panel: several terminals, one shown at a time.

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Sizable, WindowExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::Position,
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{Workspace, bottom::BottomTab};
use crate::actions::{KillTerminal, NewTerminal, TerminalClear, ToggleTerminal};
use crate::terminal::{ShellChoice, TerminalEvent, TerminalView};

pub struct TerminalTab {
    pub view: Entity<TerminalView>,
    _sub: Subscription,
}

impl Workspace {
    /// Starts a terminal in the project folder and shows it. `None` uses the shell from Settings.
    pub(super) fn new_terminal(&mut self, shell: Option<ShellChoice>, window: &mut Window, cx: &mut Context<Self>) {
        let shell = shell.unwrap_or_else(|| crate::terminal::pick_shell(&self.settings.terminal_shell));
        let cwd = self.root.clone().or_else(dirs::home_dir).unwrap_or_else(|| std::path::PathBuf::from("."));
        let label = shell.label.clone();
        let started = match crate::terminal::start(shell, cwd) {
            Ok(s) => s,
            Err(e) => {
                window
                    .push_notification(gpui_kit::component::notification::Notification::error(format!("Couldn't start {label}: {e}")), cx);
                return;
            }
        };
        let size = self.settings.terminal_font_size;
        let view = cx.new(|cx| TerminalView::new(started, size, window, cx));
        let sub = cx.subscribe_in(&view, window, |this, view, e: &TerminalEvent, window, cx| match e {
            TerminalEvent::Exited => this.remove_terminal(view.entity_id(), window, cx),
            TerminalEvent::Title => cx.notify(),
            TerminalEvent::OpenFile(path, line, col) => {
                let (line, col) = (line.saturating_sub(1), col.saturating_sub(1));
                if let Some(ix) = this.open_path(path.clone(), true, window, cx) {
                    this.reveal_range(ix, Position { line, character: col }, 0, window, cx);
                }
            }
        });
        self.terminals.push(TerminalTab { view: view.clone(), _sub: sub });
        self.active_terminal = self.terminals.len() - 1;
        self.set_bottom(BottomTab::Terminal);
        window.focus(&view.focus_handle(cx), cx);
        cx.notify();
    }

    fn remove_terminal(&mut self, id: EntityId, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.terminals.iter().position(|t| t.view.entity_id() == id) else { return };
        self.terminals.remove(ix);
        if self.active_terminal >= ix && self.active_terminal > 0 {
            self.active_terminal -= 1;
        }
        if self.terminals.is_empty() {
            // Like VS Code: the panel closes with the last terminal.
            if self.bottom == Some(BottomTab::Terminal) {
                self.bottom = None;
            }
            window.focus(&self.focus, cx);
        } else if self.bottom == Some(BottomTab::Terminal) {
            self.focus_terminal(window, cx);
        }
        cx.notify();
    }

    pub(super) fn focus_terminal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.terminals.get(self.active_terminal) {
            window.focus(&t.view.focus_handle(cx), cx);
        }
    }

    /// Shows the Terminal tab, starting a terminal if there is none.
    pub(super) fn show_terminal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.terminals.is_empty() {
            self.new_terminal(None, window, cx);
        } else {
            self.set_bottom(BottomTab::Terminal);
            self.focus_terminal(window, cx);
            cx.notify();
        }
    }

    pub(super) fn on_toggle_terminal(&mut self, _: &ToggleTerminal, window: &mut Window, cx: &mut Context<Self>) {
        let focused = self.terminals.get(self.active_terminal).is_some_and(|t| t.view.focus_handle(cx).contains_focused(window, cx));
        if self.bottom == Some(BottomTab::Terminal) && focused {
            self.bottom = None;
            window.focus(&self.focus, cx);
            cx.notify();
        } else {
            self.show_terminal(window, cx);
        }
    }

    pub(super) fn on_new_terminal(&mut self, _: &NewTerminal, window: &mut Window, cx: &mut Context<Self>) {
        self.new_terminal(None, window, cx);
    }

    pub(super) fn on_kill_terminal(&mut self, _: &KillTerminal, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.terminals.get(self.active_terminal) {
            let id = t.view.entity_id();
            self.remove_terminal(id, window, cx);
        }
    }

    pub(super) fn on_terminal_clear(&mut self, _: &TerminalClear, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.terminals.get(self.active_terminal) {
            t.view.update(cx, |v, cx| v.clear(cx));
        }
    }

    pub(super) fn set_terminal_font_size(&mut self, size: f32, cx: &mut Context<Self>) {
        self.settings.terminal_font_size = size.clamp(8., 32.);
        self.settings.save();
        let size = self.settings.terminal_font_size;
        for t in &self.terminals {
            t.view.update(cx, |v, cx| v.set_font_size(size, cx));
        }
        cx.notify();
    }

    /// The terminal list, + (with a shell menu), and kill, for the panel header.
    pub(super) fn terminal_header(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let mut row = h_flex().gap_1().items_center();
        if self.terminals.len() > 1 {
            for (i, t) in self.terminals.iter().enumerate() {
                let title = t.view.read(cx).title.clone();
                let title: String =
                    if title.chars().count() > 24 { format!("{}…", title.chars().take(23).collect::<String>()) } else { title };
                row = row.child(
                    Button::new(("term-tab", i))
                        .xsmall()
                        .label(format!("{}: {title}", i + 1))
                        .when(i == self.active_terminal, |b| b.primary())
                        .when(i != self.active_terminal, |b| b.ghost())
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.active_terminal = i;
                            this.focus_terminal(window, cx);
                            cx.notify();
                        })),
                );
            }
            row = row.child(div().w(px(1.)).h(px(14.)).bg(theme.border));
        } else if let Some(t) = self.terminals.first() {
            row = row.child(div().text_xs().text_color(theme.muted_foreground).child(t.view.read(cx).title.clone()));
        }
        let view = cx.entity().downgrade();
        row.child(
            Button::new("term-new")
                .ghost()
                .xsmall()
                .icon(Lucide::Plus)
                .tooltip("New Terminal (Ctrl+Shift+`)")
                .on_click(cx.listener(|this, _, window, cx| this.new_terminal(None, window, cx))),
        )
        .child(Button::new("term-shells").ghost().xsmall().icon(Lucide::ChevronDown).tooltip("New Terminal With…").dropdown_menu(
            move |menu: PopupMenu, _, _| {
                let mut m = menu;
                for shell in crate::terminal::shells() {
                    let v = view.clone();
                    m = m.item(PopupMenuItem::new(shell.label.clone()).on_click(move |_, window, cx| {
                        let shell = shell.clone();
                        let _ = v.update(cx, |this, cx| this.new_terminal(Some(shell), window, cx));
                    }));
                }
                m.separator().menu("Clear Terminal", Box::new(TerminalClear))
            },
        ))
        .when(!self.terminals.is_empty(), |el| {
            el.child(
                Button::new("term-kill")
                    .ghost()
                    .xsmall()
                    .icon(Lucide::Trash)
                    .tooltip("Kill Terminal")
                    .on_click(cx.listener(|this, _, window, cx| this.on_kill_terminal(&KillTerminal, window, cx))),
            )
        })
    }

    pub(super) fn render_terminal(&self, cx: &mut Context<Self>) -> AnyElement {
        match self.terminals.get(self.active_terminal) {
            Some(t) => div().flex_1().min_h_0().child(t.view.clone()).into_any_element(),
            None => div()
                .p_3()
                .text_sm()
                .text_color(cx.theme().muted_foreground)
                .child("No terminal is running. Press Ctrl+Shift+` or + to start one.")
                .into_any_element(),
        }
    }
}
