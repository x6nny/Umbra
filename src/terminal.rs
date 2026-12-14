//! The integrated terminal: a shell (PowerShell, cmd, bash…) in a pseudo console, shown in the
//! bottom panel.
//!
//! `alacritty_terminal` (the emulator Zed uses) runs the shell through ConPTY on Windows and a
//! pty elsewhere, parses its output and keeps the screen and scrollback. This file draws that
//! screen with GPUI and turns keys, mouse and clipboard into input for the shell.

use std::{
    borrow::Cow,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, RwLock},
};

use alacritty_terminal::{
    event::{Event as TermEvent, EventListener, WindowSize},
    event_loop::{EventLoop, EventLoopSender, Msg},
    grid::{Dimensions, Scroll},
    index::{Column, Direction, Point as TPoint},
    selection::{Selection, SelectionType},
    sync::FairMutex,
    term::{self, Term, TermMode, cell::Flags},
    tty,
    vte::ansi::{Color as AColor, CursorShape, NamedColor, Rgb},
};
use gpui_kit::component::ActiveTheme;
use gpui_kit::*;

// ---------------------------------------------------------------------------------------------
// Shells

/// A shell Umbra can start: a label for menus and the command line.
#[derive(Clone, Debug, PartialEq)]
pub struct ShellChoice {
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
}

fn on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// The shells found on this computer, the default first.
pub fn shells() -> Vec<ShellChoice> {
    let mut list = Vec::new();
    let mut add = |label: &str, program: String, args: &[&str]| {
        list.push(ShellChoice { label: label.into(), program, args: args.iter().map(|s| s.to_string()).collect() })
    };
    if cfg!(windows) {
        if let Some(p) = on_path("pwsh.exe") {
            add("PowerShell 7", p.display().to_string(), &["-NoLogo"]);
        }
        add("Windows PowerShell", "powershell.exe".into(), &["-NoLogo"]);
        add("Command Prompt", "cmd.exe".into(), &[]);
        for git_bash in [r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files (x86)\Git\bin\bash.exe"] {
            if Path::new(git_bash).is_file() {
                add("Git Bash", git_bash.into(), &["--login", "-i"]);
                break;
            }
        }
        if let Some(p) = on_path("wsl.exe") {
            add("WSL", p.display().to_string(), &[]);
        }
    } else {
        let default = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/bash".into());
        let name = Path::new(&default).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        add(&name, default.clone(), &["-l"]);
        for (label, exe) in [("bash", "bash"), ("zsh", "zsh"), ("fish", "fish"), ("pwsh", "pwsh")] {
            if let Some(p) = on_path(exe) {
                if p.display().to_string() != default && name != label {
                    add(label, p.display().to_string(), &[]);
                }
            }
        }
    }
    list
}

/// The shell to start: the one named in Settings (by label or path), else the default.
pub fn pick_shell(setting: &str) -> ShellChoice {
    let all = shells();
    let setting = setting.trim();
    if !setting.is_empty() {
        if let Some(s) = all.iter().find(|s| s.label.eq_ignore_ascii_case(setting)) {
            return s.clone();
        }
        // A path or command, with optional arguments after it.
        let (program, args) = match setting.strip_prefix('"').and_then(|r| r.split_once('"')) {
            Some((p, rest)) => (p.to_string(), rest),
            None => match setting.split_once(' ') {
                Some((p, rest)) if !Path::new(setting).exists() => (p.to_string(), rest),
                _ => (setting.to_string(), ""),
            },
        };
        let label = Path::new(&program).file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| program.clone());
        return ShellChoice { label, program, args: args.split_whitespace().map(str::to_string).collect() };
    }
    all.into_iter().next().unwrap_or(ShellChoice { label: "sh".into(), program: "/bin/sh".into(), args: vec![] })
}

// ---------------------------------------------------------------------------------------------
// Colors

/// The 16 ANSI colors, for dark and light themes (VS Code's defaults). A theme can override
/// them with `terminal.ansiBlack` … `terminal.ansiBrightWhite` in its UI colors.
const DARK: [u32; 16] = [
    0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5, //
    0x666666, 0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xe5e5e5,
];
const LIGHT: [u32; 16] = [
    0x000000, 0xcd3131, 0x00bc00, 0x949800, 0x0451a5, 0xbc05bc, 0x0598bc, 0x555555, //
    0x666666, 0xcd3131, 0x14ce14, 0xb5ba00, 0x0451a5, 0xbc05bc, 0x0598bc, 0xa5a5a5,
];
pub const ANSI_KEYS: [&str; 16] = [
    "terminal.ansiBlack",
    "terminal.ansiRed",
    "terminal.ansiGreen",
    "terminal.ansiYellow",
    "terminal.ansiBlue",
    "terminal.ansiMagenta",
    "terminal.ansiCyan",
    "terminal.ansiWhite",
    "terminal.ansiBrightBlack",
    "terminal.ansiBrightRed",
    "terminal.ansiBrightGreen",
    "terminal.ansiBrightYellow",
    "terminal.ansiBrightBlue",
    "terminal.ansiBrightMagenta",
    "terminal.ansiBrightCyan",
    "terminal.ansiBrightWhite",
];

static PALETTE: LazyLock<RwLock<[Rgb; 16]>> = LazyLock::new(|| RwLock::new(DARK.map(rgb_of)));

fn rgb_of(c: u32) -> Rgb {
    Rgb { r: (c >> 16) as u8, g: (c >> 8) as u8, b: c as u8 }
}

/// Sets the ANSI colors from an Umbra theme. Called whenever the theme changes.
pub fn set_palette(theme: &crate::themes::UTheme) {
    let base = if theme.is_dark() { DARK } else { LIGHT };
    let mut p = base.map(rgb_of);
    for (i, key) in ANSI_KEYS.iter().enumerate() {
        if let Some(hex) = theme.ui.get(*key) {
            if let Ok(v) = u32::from_str_radix(hex.trim_start_matches('#').get(..6).unwrap_or(""), 16) {
                p[i] = rgb_of(v);
            }
        }
    }
    *PALETTE.write().unwrap() = p;
}

fn hsla_of(c: Rgb) -> Hsla {
    Rgba { r: c.r as f32 / 255., g: c.g as f32 / 255., b: c.b as f32 / 255., a: 1. }.into()
}

/// The xterm 256-color table past the first 16.
fn indexed(i: u8) -> Rgb {
    match i {
        0..=15 => PALETTE.read().unwrap()[i as usize],
        16..=231 => {
            let i = i - 16;
            let step = |v: u8| if v == 0 { 0 } else { v * 40 + 55 };
            Rgb { r: step(i / 36), g: step((i / 6) % 6), b: step(i % 6) }
        }
        _ => {
            let v = (i - 232) * 10 + 8;
            Rgb { r: v, g: v, b: v }
        }
    }
}

struct Colors {
    fg: Hsla,
    bg: Hsla,
    cursor: Hsla,
    selection: Hsla,
}

fn resolve(c: AColor, overrides: &term::color::Colors, base: &Colors, bold: bool) -> Hsla {
    match c {
        AColor::Spec(rgb) => hsla_of(rgb),
        AColor::Indexed(i) => hsla_of(overrides[i as usize].unwrap_or_else(|| indexed(i))),
        AColor::Named(n) => {
            if let Some(rgb) = overrides[n as usize] {
                return hsla_of(rgb);
            }
            let ix = n as usize;
            match n {
                NamedColor::Foreground | NamedColor::BrightForeground => base.fg,
                NamedColor::Background => base.bg,
                NamedColor::Cursor => base.cursor,
                NamedColor::DimForeground => base.fg.opacity(0.66),
                _ if ix < 16 => {
                    // Bold text in one of the 8 normal colors uses its bright version.
                    let ix = if bold && ix < 8 { ix + 8 } else { ix };
                    hsla_of(PALETTE.read().unwrap()[ix])
                }
                // Dim colors (DimBlack…DimWhite follow Cursor).
                _ => {
                    let dim = ix - NamedColor::DimBlack as usize;
                    hsla_of(PALETTE.read().unwrap()[dim.min(7)]).opacity(0.66)
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The terminal

#[derive(Clone)]
struct Listener(smol::channel::Sender<TermEvent>);

impl EventListener for Listener {
    fn send_event(&self, event: TermEvent) {
        let _ = self.0.try_send(event);
    }
}

/// The size a terminal starts at, until it is first drawn.
const START_SIZE: Size = Size { cols: 100, rows: 24 };

#[derive(Clone, Copy, Debug, PartialEq)]
struct Size {
    cols: usize,
    rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

/// Where the grid was drawn last, so mouse positions can be turned into cells.
#[derive(Clone, Copy, Default)]
struct Layout {
    origin: Point<Pixels>,
    cell_w: Pixels,
    line_h: Pixels,
    cols: usize,
    rows: usize,
}

pub enum TerminalEvent {
    /// The shell exited.
    Exited,
    /// The title changed.
    Title,
    /// Ctrl+click on `path:line:col`.
    OpenFile(PathBuf, u32, u32),
}

pub struct TerminalView {
    term: Arc<FairMutex<Term<Listener>>>,
    sender: EventLoopSender,
    focus: FocusHandle,
    pub shell: ShellChoice,
    pub title: String,
    pub cwd: PathBuf,
    pub exited: bool,
    layout: Arc<Mutex<Layout>>,
    size: Arc<Mutex<Size>>,
    /// Scroll left over from wheel events smaller than a line.
    scroll_rest: f32,
    selecting: bool,
    font_size: f32,
    _events: Task<()>,
}

impl EventEmitter<TerminalEvent> for TerminalView {}

impl Focusable for TerminalView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

/// A shell that has been started, before its view exists.
pub struct Started {
    term: Arc<FairMutex<Term<Listener>>>,
    sender: EventLoopSender,
    rx: smol::channel::Receiver<TermEvent>,
    shell: ShellChoice,
    cwd: PathBuf,
}

/// Starts a shell in `cwd`.
pub fn start(shell: ShellChoice, cwd: PathBuf) -> anyhow::Result<Started> {
    let (tx, rx) = smol::channel::unbounded();
    let listener = Listener(tx);
    let size = START_SIZE;
    let mut env = HashMap::new();
    env.insert("TERM".into(), "xterm-256color".into());
    env.insert("COLORTERM".into(), "truecolor".into());
    env.insert("TERM_PROGRAM".into(), "Umbra".into());
    // Tools Umbra downloaded (rojo, wally, luau-lsp…) work in the terminal too.
    if let Some(path) = std::env::var_os("PATH") {
        let data = crate::settings::data_dir();
        let mut dirs: Vec<PathBuf> = ["rojo", "wally", "pesde", "luau-lsp", "stylua", "selene", "lune", "darklua"]
            .iter()
            .map(|t| data.join(t))
            .filter(|d| d.is_dir())
            .collect();
        dirs.extend(std::env::split_paths(&path));
        if let Ok(joined) = std::env::join_paths(dirs) {
            env.insert("PATH".into(), joined.to_string_lossy().to_string());
        }
    }
    let options = tty::Options {
        shell: Some(tty::Shell::new(shell.program.clone(), shell.args.clone())),
        working_directory: Some(cwd.clone()),
        drain_on_exit: true,
        env,
        #[cfg(target_os = "windows")]
        escape_args: true,
    };
    let ws = WindowSize { num_lines: size.rows as u16, num_cols: size.cols as u16, cell_width: 8, cell_height: 16 };
    let pty = tty::new(&options, ws, 0)?;
    let config = term::Config { scrolling_history: 10_000, ..Default::default() };
    let term = Arc::new(FairMutex::new(Term::new(config, &size, listener.clone())));
    let event_loop = EventLoop::new(term.clone(), listener, pty, true, false)?;
    let sender = event_loop.channel();
    let _io = event_loop.spawn();
    Ok(Started { term, sender, rx, shell, cwd })
}

impl Drop for TerminalView {
    fn drop(&mut self) {
        // Ends the I/O thread, which closes the pseudo console and the shell with it.
        let _ = self.sender.send(Msg::Shutdown);
    }
}

impl TerminalView {
    pub fn new(started: Started, font_size: f32, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let Started { term, sender, rx, shell, cwd } = started;
        let size = START_SIZE;
        let events = cx.spawn_in(window, async move |this, cx| {
            while let Ok(first) = rx.recv().await {
                let mut batch = vec![first];
                while let Ok(e) = rx.try_recv() {
                    batch.push(e);
                }
                let alive = this.update(cx, |this, cx| this.handle_events(batch, cx)).is_ok();
                if !alive {
                    break;
                }
            }
        });

        Self {
            term,
            sender,
            focus: cx.focus_handle(),
            title: shell.label.clone(),
            shell,
            cwd,
            exited: false,
            layout: Arc::default(),
            size: Arc::new(Mutex::new(size)),
            scroll_rest: 0.,
            selecting: false,
            font_size,
            _events: events,
        }
    }

    fn handle_events(&mut self, events: Vec<TermEvent>, cx: &mut Context<Self>) {
        let mut redraw = false;
        for e in events {
            match e {
                TermEvent::Wakeup | TermEvent::MouseCursorDirty | TermEvent::CursorBlinkingChange => redraw = true,
                TermEvent::Title(t) => {
                    self.title = t;
                    cx.emit(TerminalEvent::Title);
                }
                TermEvent::ResetTitle => {
                    self.title = self.shell.label.clone();
                    cx.emit(TerminalEvent::Title);
                }
                TermEvent::PtyWrite(s) => self.write(s.into_bytes()),
                TermEvent::ClipboardStore(_, text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
                TermEvent::ClipboardLoad(_, format) => {
                    let text = cx.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
                    self.write(format(&text).into_bytes());
                }
                TermEvent::ColorRequest(ix, format) => {
                    let theme = cx.theme();
                    let base = Colors { fg: theme.foreground, bg: theme.background, cursor: theme.foreground, selection: theme.selection };
                    let c = resolve(AColor::Indexed(0), &term::color::Colors::default(), &base, false);
                    let hsla = match ix {
                        256 => base.fg,
                        257 => base.bg,
                        258 => base.cursor,
                        i if i < 256 => resolve(AColor::Indexed(i as u8), &term::color::Colors::default(), &base, false),
                        _ => c,
                    };
                    let rgba = hsla.to_rgb();
                    let rgb = Rgb { r: (rgba.r * 255.) as u8, g: (rgba.g * 255.) as u8, b: (rgba.b * 255.) as u8 };
                    self.write(format(rgb).into_bytes());
                }
                TermEvent::TextAreaSizeRequest(format) => {
                    let l = *self.layout.lock().unwrap();
                    let ws = WindowSize {
                        num_lines: l.rows as u16,
                        num_cols: l.cols as u16,
                        cell_width: f32::from(l.cell_w) as u16,
                        cell_height: f32::from(l.line_h) as u16,
                    };
                    self.write(format(ws).into_bytes());
                }
                TermEvent::Bell => {}
                TermEvent::Exit | TermEvent::ChildExit(_) => {
                    if !self.exited {
                        self.exited = true;
                        cx.emit(TerminalEvent::Exited);
                    }
                }
            }
        }
        if redraw {
            cx.notify();
        }
    }

    pub fn write(&self, bytes: impl Into<Cow<'static, [u8]>>) {
        let _ = self.sender.send(Msg::Input(bytes.into()));
    }

    /// Sends text typed or pasted by the user: scrolls to the bottom and clears the selection.
    fn input(&mut self, bytes: Vec<u8>, cx: &mut Context<Self>) {
        {
            let mut t = self.term.lock();
            t.scroll_display(Scroll::Bottom);
            t.selection = None;
        }
        self.write(bytes);
        cx.notify();
    }

    pub fn set_font_size(&mut self, size: f32, cx: &mut Context<Self>) {
        self.font_size = size;
        cx.notify();
    }

    pub fn clear(&mut self, cx: &mut Context<Self>) {
        {
            let mut t = self.term.lock();
            t.grid_mut().clear_history();
            t.selection = None;
        }
        // Form feed: the shell redraws its prompt on a clean screen (Ctrl+L).
        self.write(b"\x0c".as_slice());
        cx.notify();
    }

    pub fn copy(&mut self, cx: &mut Context<Self>) -> bool {
        let text = self.term.lock().selection_to_string();
        match text {
            Some(t) if !t.is_empty() => {
                cx.write_to_clipboard(ClipboardItem::new_string(t));
                self.term.lock().selection = None;
                cx.notify();
                true
            }
            _ => false,
        }
    }

    pub fn paste(&mut self, cx: &mut Context<Self>) {
        let Some(text) = cx.read_from_clipboard().and_then(|c| c.text()) else { return };
        let bracketed = self.term.lock().mode().contains(TermMode::BRACKETED_PASTE);
        let bytes = if bracketed {
            // A paste can't end the bracket early.
            format!("\x1b[200~{}\x1b[201~", text.replace('\x1b', "")).into_bytes()
        } else {
            text.replace("\r\n", "\r").replace('\n', "\r").into_bytes()
        };
        self.input(bytes, cx);
    }

    pub fn select_all(&mut self, cx: &mut Context<Self>) {
        let mut t = self.term.lock();
        let start = TPoint::new(t.topmost_line(), Column(0));
        let end = TPoint::new(t.bottommost_line(), t.last_column());
        let mut sel = Selection::new(SelectionType::Simple, start, Direction::Left);
        sel.update(end, Direction::Right);
        t.selection = Some(sel);
        drop(t);
        cx.notify();
    }

    fn on_key_down(&mut self, ev: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &ev.keystroke;
        let m = k.modifiers;
        if self.exited {
            return;
        }
        let mode = *self.term.lock().mode();
        // Scrolling the view.
        if m.shift && !m.control && !m.alt {
            let scroll = match k.key.as_str() {
                "pageup" => Some(Scroll::PageUp),
                "pagedown" => Some(Scroll::PageDown),
                "home" if !mode.contains(TermMode::ALT_SCREEN) => Some(Scroll::Top),
                "end" if !mode.contains(TermMode::ALT_SCREEN) => Some(Scroll::Bottom),
                _ => None,
            };
            if let Some(s) = scroll {
                self.term.lock().scroll_display(s);
                cx.notify();
                cx.stop_propagation();
                return;
            }
        }
        if m.control && !m.alt && k.key == "c" && !m.shift && self.copy(cx) {
            cx.stop_propagation();
            return;
        }
        if (m.control && !m.alt && k.key == "v" && !m.shift) || (m.shift && k.key == "insert") {
            self.paste(cx);
            cx.stop_propagation();
            return;
        }
        if let Some(bytes) = key_bytes(k, mode) {
            self.input(bytes, cx);
            cx.stop_propagation();
        }
    }

    fn cell_at(&self, pos: Point<Pixels>, clamp: bool) -> Option<(TPoint, Direction)> {
        let l = *self.layout.lock().unwrap();
        if l.cols == 0 || l.rows == 0 || l.cell_w <= px(0.) {
            return None;
        }
        let x = f32::from(pos.x - l.origin.x) / f32::from(l.cell_w);
        let y = f32::from(pos.y - l.origin.y) / f32::from(l.line_h);
        if !clamp && (x < 0. || y < 0. || x >= l.cols as f32 || y >= l.rows as f32) {
            return None;
        }
        let col = (x.max(0.) as usize).min(l.cols - 1);
        let row = (y.max(0.) as usize).min(l.rows - 1);
        let side = if x.fract() < 0.5 { Direction::Left } else { Direction::Right };
        let offset = self.term.lock().grid().display_offset();
        Some((term::viewport_to_point(offset, TPoint::new(row, Column(col))), side))
    }

    /// The viewport cell (1-based column, row) for mouse reports.
    fn report_cell(&self, pos: Point<Pixels>) -> (usize, usize) {
        let l = *self.layout.lock().unwrap();
        let x = (f32::from(pos.x - l.origin.x) / f32::from(l.cell_w)).max(0.) as usize;
        let y = (f32::from(pos.y - l.origin.y) / f32::from(l.line_h)).max(0.) as usize;
        (x.min(l.cols.saturating_sub(1)) + 1, y.min(l.rows.saturating_sub(1)) + 1)
    }

    fn mouse_report(&self, button: u8, pressed: bool, pos: Point<Pixels>, mods: Modifiers) {
        let mode = *self.term.lock().mode();
        let (col, row) = self.report_cell(pos);
        let mut b = button;
        if mods.shift {
            b += 4;
        }
        if mods.alt {
            b += 8;
        }
        if mods.control {
            b += 16;
        }
        if mode.contains(TermMode::SGR_MOUSE) {
            self.write(format!("\x1b[<{b};{col};{row}{}", if pressed { 'M' } else { 'm' }).into_bytes());
        } else if col < 223 && row < 223 {
            let b = if pressed { b } else { 3 + (b & !3) };
            self.write(vec![0x1b, b'[', b'M', 32 + b, 32 + col as u8, 32 + row as u8]);
        }
    }

    fn mouse_mode(&self, mods: Modifiers) -> bool {
        !mods.shift && self.term.lock().mode().intersects(TermMode::MOUSE_MODE)
    }

    fn on_mouse_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        if ev.button == MouseButton::Left && ev.modifiers.secondary(cx) && !ev.modifiers.shift {
            if let Some(hit) = self.link_at(ev.position) {
                cx.emit(TerminalEvent::OpenFile(hit.0, hit.1, hit.2));
                return;
            }
        }
        if self.mouse_mode(ev.modifiers) {
            let button = match ev.button {
                MouseButton::Left => 0,
                MouseButton::Middle => 1,
                MouseButton::Right => 2,
                _ => return,
            };
            self.mouse_report(button, true, ev.position, ev.modifiers);
            return;
        }
        match ev.button {
            MouseButton::Left => {
                let Some((point, side)) = self.cell_at(ev.position, true) else { return };
                let ty = match ev.click_count {
                    2 => SelectionType::Semantic,
                    3.. => SelectionType::Lines,
                    _ => SelectionType::Simple,
                };
                let mut t = self.term.lock();
                if ev.modifiers.shift && ev.click_count == 1 {
                    if let Some(sel) = t.selection.as_mut() {
                        sel.update(point, side);
                        drop(t);
                        cx.notify();
                        return;
                    }
                }
                t.selection = Some(Selection::new(ty, point, side));
                self.selecting = true;
                drop(t);
                cx.notify();
            }
            // Windows Terminal / VS Code on Windows: right-click copies a selection, or pastes.
            MouseButton::Right => {
                if !self.copy(cx) {
                    self.paste(cx);
                }
            }
            MouseButton::Middle => self.paste(cx),
            _ => {}
        }
    }

    fn on_mouse_move(&mut self, ev: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.mouse_mode(ev.modifiers) {
            let mode = *self.term.lock().mode();
            let pressed = ev.pressed_button.is_some();
            if (pressed && mode.intersects(TermMode::MOUSE_DRAG | TermMode::MOUSE_MOTION))
                || (!pressed && mode.contains(TermMode::MOUSE_MOTION))
            {
                let b = match ev.pressed_button {
                    Some(MouseButton::Left) => 32,
                    Some(MouseButton::Middle) => 33,
                    Some(MouseButton::Right) => 34,
                    _ => 35,
                };
                self.mouse_report(b, true, ev.position, ev.modifiers);
            }
            return;
        }
        if !self.selecting || ev.pressed_button != Some(MouseButton::Left) {
            return;
        }
        let Some((point, side)) = self.cell_at(ev.position, true) else { return };
        // Dragging above or below scrolls.
        let l = *self.layout.lock().unwrap();
        let mut t = self.term.lock();
        if ev.position.y < l.origin.y {
            t.scroll_display(Scroll::Delta(1));
        } else if ev.position.y > l.origin.y + l.line_h * l.rows as f32 {
            t.scroll_display(Scroll::Delta(-1));
        }
        if let Some(sel) = t.selection.as_mut() {
            sel.update(point, side);
        }
        drop(t);
        cx.notify();
    }

    fn on_mouse_up(&mut self, ev: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.mouse_mode(ev.modifiers) {
            let button = match ev.button {
                MouseButton::Left => 0,
                MouseButton::Middle => 1,
                MouseButton::Right => 2,
                _ => return,
            };
            self.mouse_report(button, false, ev.position, ev.modifiers);
            return;
        }
        if self.selecting {
            self.selecting = false;
            let mut t = self.term.lock();
            if t.selection.as_ref().is_some_and(|s| s.is_empty()) {
                t.selection = None;
            }
            drop(t);
            cx.notify();
        }
    }

    fn on_scroll(&mut self, ev: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        let l = *self.layout.lock().unwrap();
        let line_h = if l.line_h > px(0.) { l.line_h } else { px(16.) };
        let lines = match ev.delta {
            // Already in lines: the system wheel setting (3 per notch by default).
            ScrollDelta::Lines(p) => p.y,
            ScrollDelta::Pixels(p) => f32::from(p.y) / f32::from(line_h),
        } + self.scroll_rest;
        let n = lines.trunc() as i32;
        self.scroll_rest = lines.fract();
        if n == 0 {
            return;
        }
        let mode = *self.term.lock().mode();
        if self.mouse_mode(ev.modifiers) {
            let button = if n > 0 { 64 } else { 65 };
            for _ in 0..n.unsigned_abs().min(10) {
                self.mouse_report(button, true, ev.position, ev.modifiers);
            }
        } else if mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL) && !ev.modifiers.shift {
            // Full-screen programs (less, vim…) get arrow keys.
            let key: &[u8] = match (n > 0, mode.contains(TermMode::APP_CURSOR)) {
                (true, true) => b"\x1bOA",
                (true, false) => b"\x1b[A",
                (false, true) => b"\x1bOB",
                (false, false) => b"\x1b[B",
            };
            self.write(key.repeat(n.unsigned_abs() as usize));
        } else {
            self.term.lock().scroll_display(Scroll::Delta(n));
            cx.notify();
        }
    }

    /// A `path:line:col` under the mouse that names a file that exists.
    fn link_at(&self, pos: Point<Pixels>) -> Option<(PathBuf, u32, u32)> {
        let (point, _) = self.cell_at(pos, false)?;
        let t = self.term.lock();
        let line = point.line;
        let text = t.bounds_to_string(TPoint::new(line, Column(0)), TPoint::new(line, t.last_column()));
        drop(t);
        let col = point.column.0;
        // Character index → byte index.
        let byte = text.char_indices().nth(col).map(|(b, _)| b).unwrap_or(text.len());
        find_link(&text, byte, &self.cwd)
    }
}

/// Finds a file reference (`src/a.luau:12:5`, `"C:\x\y.lua", line 3`) around byte `at` of a
/// line and resolves it against `cwd`.
pub fn find_link(text: &str, at: usize, cwd: &Path) -> Option<(PathBuf, u32, u32)> {
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(?:[A-Za-z]:)?[\w.\-~/\\@]*[\w\-]\.[A-Za-z]{1,6}(?:(?::|\(|, line )(\d+)(?:[:,](\d+))?\)?)?"#).unwrap()
    });
    for m in RE.captures_iter(text) {
        let whole = m.get(0).unwrap();
        if at < whole.start() || at > whole.end() {
            continue;
        }
        let raw = whole.as_str();
        let path_part = raw.split([':', '(', ',']).next().unwrap_or(raw);
        // Keep a drive letter ("C:\…").
        let path_part = if raw.len() > 2 && raw.as_bytes()[1] == b':' && (raw.as_bytes()[2] == b'\\' || raw.as_bytes()[2] == b'/') {
            let rest = &raw[2..];
            &raw[..2 + rest.split([':', '(', ',']).next().unwrap_or(rest).len()]
        } else {
            path_part
        };
        let p = Path::new(path_part);
        let full = if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) };
        if !full.is_file() {
            continue;
        }
        let line = m.get(1).and_then(|s| s.as_str().parse::<u32>().ok()).unwrap_or(1);
        let col = m.get(2).and_then(|s| s.as_str().parse::<u32>().ok()).unwrap_or(1);
        return Some((full, line, col));
    }
    None
}

/// The bytes a key sends to the shell (xterm sequences).
pub fn key_bytes(k: &Keystroke, mode: TermMode) -> Option<Vec<u8>> {
    let m = k.modifiers;
    if m.platform {
        return None;
    }
    let modifier_code = 1 + m.shift as u8 + 2 * m.alt as u8 + 4 * m.control as u8;
    let app_cursor = mode.contains(TermMode::APP_CURSOR);
    let csi = |final_char: char| -> Vec<u8> {
        if modifier_code > 1 {
            format!("\x1b[1;{modifier_code}{final_char}").into_bytes()
        } else if app_cursor {
            format!("\x1bO{final_char}").into_bytes()
        } else {
            format!("\x1b[{final_char}").into_bytes()
        }
    };
    let tilde = |n: u8| -> Vec<u8> {
        if modifier_code > 1 { format!("\x1b[{n};{modifier_code}~").into_bytes() } else { format!("\x1b[{n}~").into_bytes() }
    };
    let ss3 = |final_char: char| -> Vec<u8> {
        if modifier_code > 1 {
            format!("\x1b[1;{modifier_code}{final_char}").into_bytes()
        } else {
            format!("\x1bO{final_char}").into_bytes()
        }
    };
    let alt_prefix = |mut b: Vec<u8>| {
        if m.alt {
            b.insert(0, 0x1b);
        }
        b
    };
    let bytes = match k.key.as_str() {
        "enter" => alt_prefix(b"\r".to_vec()),
        "tab" if m.shift => b"\x1b[Z".to_vec(),
        "tab" => b"\t".to_vec(),
        // Windows Terminal: Backspace is DEL, Ctrl+Backspace is ^H (delete word in PowerShell).
        "backspace" if m.control => alt_prefix(b"\x08".to_vec()),
        "backspace" => alt_prefix(b"\x7f".to_vec()),
        "escape" => b"\x1b".to_vec(),
        "up" => csi('A'),
        "down" => csi('B'),
        "right" => csi('C'),
        "left" => csi('D'),
        "home" => csi('H'),
        "end" => csi('F'),
        "insert" => tilde(2),
        "delete" => tilde(3),
        "pageup" => tilde(5),
        "pagedown" => tilde(6),
        "f1" => ss3('P'),
        "f2" => ss3('Q'),
        "f3" => ss3('R'),
        "f4" => ss3('S'),
        "f5" => tilde(15),
        "f6" => tilde(17),
        "f7" => tilde(18),
        "f8" => tilde(19),
        "f9" => tilde(20),
        "f10" => tilde(21),
        "f11" => tilde(23),
        "f12" => tilde(24),
        "space" if m.control => vec![0],
        key if m.control && !m.shift || (m.control && key.len() == 1 && !key.as_bytes()[0].is_ascii_alphabetic()) => {
            let c = key.chars().next()?;
            if key.chars().count() != 1 {
                return None;
            }
            let code = match c.to_ascii_lowercase() {
                c @ 'a'..='z' => c as u8 - b'a' + 1,
                '@' | '2' => 0,
                '[' | '3' => 0x1b,
                '\\' | '4' => 0x1c,
                ']' | '5' => 0x1d,
                '^' | '6' => 0x1e,
                '_' | '-' | '/' | '7' => 0x1f,
                '8' | '?' => 0x7f,
                _ => return None,
            };
            alt_prefix(vec![code])
        }
        _ => {
            if m.control {
                return None;
            }
            // With Alt held some platforms give no typed character: use the key itself.
            let ch = k.key_char.clone().or_else(|| match k.key.as_str() {
                "space" => Some(" ".to_string()),
                key if key.chars().count() == 1 => Some(if m.shift { key.to_uppercase() } else { key.to_string() }),
                _ => None,
            })?;
            alt_prefix(ch.into_bytes())
        }
    };
    Some(bytes)
}

// ---------------------------------------------------------------------------------------------
// Drawing

struct Row {
    text: String,
    runs: Vec<TextRun>,
    /// (first column, columns, color)
    backgrounds: Vec<(usize, usize, Hsla)>,
}

struct Frame {
    rows: Vec<Row>,
    cursor: Option<(usize, usize, CursorShape, Hsla, Option<(char, TextRun)>)>,
    font_size: Pixels,
    cell_w: Pixels,
    line_h: Pixels,
    focused: bool,
}

/// The font size and cell size for the terminal font.
fn metrics(font: &Font, size: Pixels, window: &Window) -> (Pixels, Pixels) {
    let ts = window.text_system();
    let id = ts.resolve_font(font);
    let w = ts.advance(id, size, 'm').map(|s| s.width).unwrap_or(size * 0.6);
    let line_h = (size * 1.3).round();
    (w, line_h)
}

impl Render for TerminalView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let focused = self.focus.is_focused(window);
        let mut font = font(theme.mono_font_family.clone());
        font.features = FontFeatures::disable_ligatures();
        let font_size = px(self.font_size);
        let (cell_w, line_h) = metrics(&font, font_size, window);
        let base = Colors { fg: theme.foreground, bg: theme.background, cursor: theme.foreground, selection: theme.selection };
        let (term, sender, layout, grid_size) = (self.term.clone(), self.sender.clone(), self.layout.clone(), self.size.clone());
        let exited = self.exited;

        let grid = canvas(
            move |bounds, _window, _cx| {
                // Fit the grid to the panel.
                let cols = ((f32::from(bounds.size.width) / f32::from(cell_w)).floor() as usize).max(2);
                let rows = ((f32::from(bounds.size.height) / f32::from(line_h)).floor() as usize).max(1);
                *layout.lock().unwrap() = Layout { origin: bounds.origin, cell_w, line_h, cols, rows };
                let new = Size { cols, rows };
                let mut last = grid_size.lock().unwrap();
                if *last != new {
                    *last = new;
                    term.lock().resize(new);
                    let _ = sender.send(Msg::Resize(WindowSize {
                        num_lines: rows as u16,
                        num_cols: cols as u16,
                        cell_width: f32::from(cell_w) as u16,
                        cell_height: f32::from(line_h) as u16,
                    }));
                }
                drop(last);
                build_frame(&term.lock(), rows, cols, &font, font_size, cell_w, line_h, &base, focused && !exited)
            },
            move |bounds, frame, window, cx| {
                let origin = bounds.origin;
                for (r, row) in frame.rows.iter().enumerate() {
                    let y = origin.y + frame.line_h * r as f32;
                    for &(c, n, color) in &row.backgrounds {
                        window.paint_quad(fill(
                            Bounds::new(point(origin.x + frame.cell_w * c as f32, y), size(frame.cell_w * n as f32, frame.line_h)),
                            color,
                        ));
                    }
                }
                if let Some((c, r, shape, color, _)) = &frame.cursor {
                    let at = point(origin.x + frame.cell_w * *c as f32, origin.y + frame.line_h * *r as f32);
                    let cell = Bounds::new(at, size(frame.cell_w, frame.line_h));
                    match shape {
                        CursorShape::Block if frame.focused => window.paint_quad(fill(cell, *color)),
                        CursorShape::Beam => window.paint_quad(fill(Bounds::new(at, size(px(2.), frame.line_h)), *color)),
                        CursorShape::Underline => window
                            .paint_quad(fill(Bounds::new(point(at.x, at.y + frame.line_h - px(2.)), size(frame.cell_w, px(2.))), *color)),
                        _ => window.paint_quad(outline(cell, *color, BorderStyle::Solid)),
                    }
                }
                for (r, row) in frame.rows.iter().enumerate() {
                    if row.text.trim_end().is_empty() {
                        continue;
                    }
                    let y = origin.y + frame.line_h * r as f32;
                    let line = window.text_system().shape_line(row.text.clone().into(), frame.font_size, &row.runs, Some(frame.cell_w));
                    let _ = line.paint(point(origin.x, y), frame.line_h, TextAlign::Left, None, window, cx);
                }
                // The character under a block cursor, in the background color.
                if let Some((c, r, CursorShape::Block, _, Some((ch, run)))) = &frame.cursor {
                    if frame.focused {
                        let s: SharedString = ch.to_string().into();
                        let run = TextRun { len: s.len(), ..run.clone() };
                        let line = window.text_system().shape_line(s, frame.font_size, &[run], Some(frame.cell_w));
                        let at = point(origin.x + frame.cell_w * *c as f32, origin.y + frame.line_h * *r as f32);
                        let _ = line.paint(at, frame.line_h, TextAlign::Left, None, window, cx);
                    }
                }
            },
        )
        .size_full();

        div()
            .id("terminal")
            .key_context("Terminal")
            .track_focus(&self.focus)
            .size_full()
            .pl_2()
            .pt_1()
            .bg(theme.background)
            .cursor(CursorStyle::IBeam)
            .on_key_down(cx.listener(Self::on_key_down))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_down(MouseButton::Right, cx.listener(Self::on_mouse_down))
            .on_mouse_down(MouseButton::Middle, cx.listener(Self::on_mouse_down))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_up(MouseButton::Right, cx.listener(Self::on_mouse_up))
            .on_mouse_up(MouseButton::Middle, cx.listener(Self::on_mouse_up))
            .on_scroll(cx.listener(Self::on_scroll))
            .on_action(cx.listener(|this, _: &crate::actions::TerminalCopy, _, cx| {
                this.copy(cx);
            }))
            .on_action(cx.listener(|this, _: &crate::actions::TerminalPaste, _, cx| this.paste(cx)))
            .on_action(cx.listener(|this, _: &crate::actions::TerminalSelectAll, _, cx| this.select_all(cx)))
            .on_action(cx.listener(|this, _: &crate::actions::TerminalClear, _, cx| this.clear(cx)))
            .child(div().size_full().overflow_hidden().child(grid))
    }
}

#[allow(clippy::too_many_arguments)]
fn build_frame(
    t: &Term<Listener>,
    rows: usize,
    cols: usize,
    font: &Font,
    font_size: Pixels,
    cell_w: Pixels,
    line_h: Pixels,
    base: &Colors,
    focused: bool,
) -> Frame {
    let content = t.renderable_content();
    let offset = content.display_offset;
    let colors = content.colors;
    let selection = content.selection;
    let cursor_point = content.cursor.point;
    let cursor_shape = content.cursor.shape;
    let mut out: Vec<Row> = (0..rows).map(|_| Row { text: String::new(), runs: Vec::new(), backgrounds: Vec::new() }).collect();
    let mut cursor_glyph = None;
    let mut last_col = vec![0usize; rows];
    for ind in content.display_iter {
        let Some(vp) = term::point_to_viewport(offset, ind.point) else { continue };
        let (r, c) = (vp.line, vp.column.0);
        if r >= rows || c >= cols {
            continue;
        }
        let cell = ind.cell;
        let flags = cell.flags;
        let row = &mut out[r];
        // Cells the iterator skipped (shouldn't happen) are padded with spaces.
        while last_col[r] < c {
            push_char(row, ' ', base.fg, font, flags_none());
            last_col[r] += 1;
        }
        let bold = flags.contains(Flags::BOLD);
        let mut fg = resolve(cell.fg, colors, base, bold);
        let mut bg = resolve(cell.bg, colors, base, false);
        if flags.contains(Flags::INVERSE) {
            std::mem::swap(&mut fg, &mut bg);
        }
        if flags.contains(Flags::DIM) {
            fg = fg.opacity(0.66);
        }
        let selected = selection.is_some_and(|s| s.contains(ind.point));
        if selected {
            bg = base.selection;
        }
        if bg != base.bg {
            match row.backgrounds.last_mut() {
                Some((start, n, color)) if *color == bg && *start + *n == c => *n += 1,
                _ => row.backgrounds.push((c, 1, bg)),
            }
        }
        let ch = if flags.intersects(Flags::HIDDEN | Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) || cell.c == '\0' {
            ' '
        } else {
            cell.c
        };
        if ind.point == cursor_point {
            let mut f = font.clone();
            if bold {
                f.weight = FontWeight::BOLD;
            }
            cursor_glyph =
                Some((ch, TextRun { len: 0, font: f, color: base.bg, background_color: None, underline: None, strikethrough: None }));
        }
        push_char(row, ch, fg, font, flags);
        last_col[r] = c + 1;
    }
    let cursor = match cursor_shape {
        CursorShape::Hidden => None,
        shape => term::point_to_viewport(offset, cursor_point).filter(|p| p.line < rows && p.column.0 < cols).map(|p| {
            let shape = if focused { shape } else { CursorShape::HollowBlock };
            (p.column.0, p.line, shape, base.cursor, cursor_glyph)
        }),
    };
    Frame { rows: out, cursor, font_size, cell_w, line_h, focused }
}

fn flags_none() -> Flags {
    Flags::empty()
}

fn push_char(row: &mut Row, ch: char, color: Hsla, font: &Font, flags: Flags) {
    let mut f = font.clone();
    if flags.contains(Flags::BOLD) {
        f.weight = FontWeight::BOLD;
    }
    if flags.contains(Flags::ITALIC) {
        f.style = FontStyle::Italic;
    }
    let underline = flags.intersects(Flags::ALL_UNDERLINES).then(|| UnderlineStyle {
        thickness: px(1.),
        color: Some(color),
        wavy: flags.contains(Flags::UNDERCURL),
    });
    let strikethrough = flags.contains(Flags::STRIKEOUT).then(|| StrikethroughStyle { thickness: px(1.), color: Some(color) });
    let len = ch.len_utf8();
    row.text.push(ch);
    if let Some(last) = row.runs.last_mut() {
        if last.color == color && last.font == f && last.underline == underline && last.strikethrough == strikethrough {
            last.len += len;
            return;
        }
    }
    row.runs.push(TextRun { len, font: f, color, background_color: None, underline, strikethrough });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ks(s: &'static str) -> Keystroke {
        let mut k = Keystroke::parse(s).unwrap();
        if k.key.len() == 1 && !k.modifiers.control && !k.modifiers.alt {
            k.key_char = Some(if k.modifiers.shift { k.key.to_uppercase() } else { k.key.clone() });
        }
        k
    }

    #[::core::prelude::v1::test]
    fn keys() {
        let none = TermMode::empty();
        assert_eq!(key_bytes(&ks("a"), none).unwrap(), b"a");
        assert_eq!(key_bytes(&ks("shift-a"), none).unwrap(), b"A");
        assert_eq!(key_bytes(&ks("ctrl-c"), none).unwrap(), b"\x03");
        assert_eq!(key_bytes(&ks("ctrl-l"), none).unwrap(), b"\x0c");
        assert_eq!(key_bytes(&ks("alt-b"), none).unwrap(), b"\x1bb");
        assert_eq!(key_bytes(&ks("enter"), none).unwrap(), b"\r");
        assert_eq!(key_bytes(&ks("backspace"), none).unwrap(), b"\x7f");
        assert_eq!(key_bytes(&ks("ctrl-backspace"), none).unwrap(), b"\x08");
        assert_eq!(key_bytes(&ks("up"), none).unwrap(), b"\x1b[A");
        assert_eq!(key_bytes(&ks("up"), TermMode::APP_CURSOR).unwrap(), b"\x1bOA");
        assert_eq!(key_bytes(&ks("ctrl-left"), none).unwrap(), b"\x1b[1;5D");
        assert_eq!(key_bytes(&ks("delete"), none).unwrap(), b"\x1b[3~");
        assert_eq!(key_bytes(&ks("shift-tab"), none).unwrap(), b"\x1b[Z");
        assert_eq!(key_bytes(&ks("f5"), none).unwrap(), b"\x1b[15~");
        assert_eq!(key_bytes(&ks("ctrl-space"), none).unwrap(), b"\0");
        assert_eq!(key_bytes(&ks("ctrl-["), none).unwrap(), b"\x1b");
    }

    #[::core::prelude::v1::test]
    fn links() {
        let dir = std::env::temp_dir().join(format!("umbra-term-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/main.luau"), "print(1)").unwrap();
        let line = "error: src/main.luau:12:5 - TypeError";
        let (p, l, c) = find_link(line, 12, &dir).unwrap();
        assert_eq!((p, l, c), (dir.join("src/main.luau"), 12, 5));
        assert!(find_link(line, 0, &dir).is_none());
        assert_eq!(find_link("at src/main.luau", 6, &dir).unwrap().1, 1);
        assert!(find_link("missing/file.luau:3", 3, &dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[::core::prelude::v1::test]
    fn colors() {
        assert_eq!(indexed(16), Rgb { r: 0, g: 0, b: 0 });
        assert_eq!(indexed(21), Rgb { r: 0, g: 0, b: 255 });
        assert_eq!(indexed(232), Rgb { r: 8, g: 8, b: 8 });
        assert_eq!(indexed(255), Rgb { r: 238, g: 238, b: 238 });
    }
}
