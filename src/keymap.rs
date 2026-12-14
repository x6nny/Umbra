//! Custom keybindings: changes to Umbra's shortcuts, kept in `keybindings.json` in the data
//! folder and applied over the defaults.

use std::{
    path::PathBuf,
    rc::Rc,
    sync::{LazyLock, Mutex},
};

use gpui_kit::{App, Global, KeyBinding, KeyBindingContextPredicate};
use serde::{Deserialize, Serialize};

/// One change: `action` (e.g. `umbra::Save`) in `context` gets `keys` instead of its default
/// (`ctrl-s`, `ctrl-k ctrl-o`); empty `keys` removes the shortcut.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Override {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    pub keys: String,
}

pub fn file() -> PathBuf {
    crate::settings::data_dir().join("keybindings.json")
}

pub fn load() -> Vec<Override> {
    std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save(list: &[Override]) -> std::io::Result<()> {
    std::fs::create_dir_all(crate::settings::data_dir())?;
    std::fs::write(file(), serde_json::to_string_pretty(list).unwrap_or_else(|_| "[]".into()))
}

/// A default binding: (action name, context, keys).
#[derive(Clone, Debug, PartialEq)]
pub struct DefaultBinding {
    pub action: &'static str,
    pub context: Option<String>,
    pub keys: String,
}

/// Umbra's default bindings, as they were before the changes (for "Reset").
static DEFAULTS: LazyLock<Mutex<Vec<DefaultBinding>>> = LazyLock::new(Default::default);

pub fn defaults() -> Vec<DefaultBinding> {
    DEFAULTS.lock().unwrap().clone()
}

pub fn keys_of(b: &KeyBinding, cx: &App) -> String {
    let os = cx.platform_info().os;
    b.keystrokes().iter().map(|k| k.inner().unparse(os)).collect::<Vec<_>>().join(" ")
}

fn is_umbra(name: &str) -> bool {
    name.starts_with("umbra::")
}

/// Every binding before the changes (gpui-kit's and Umbra's), kept to rebuild the keymap.
struct Base(Vec<KeyBinding>);
impl Global for Base {}

/// Applies the changes in keybindings.json over the default bindings. The first call (at
/// startup, after the defaults are bound) keeps the defaults. Bindings keep their order, and
/// changed ones go last so they win.
pub fn apply(cx: &mut App) {
    if !cx.has_global::<Base>() {
        let all: Vec<KeyBinding> = cx.key_bindings().borrow().bindings().cloned().collect();
        cx.set_global(Base(all));
    }
    let base = cx.global::<Base>().0.clone();
    *DEFAULTS.lock().unwrap() = base
        .iter()
        .filter(|b| is_umbra(b.action().name()))
        .map(|b| DefaultBinding { action: b.action().name(), context: b.predicate().map(|p| p.to_string()), keys: keys_of(b, cx) })
        .collect();
    let overrides = load();
    let changed = |b: &KeyBinding| {
        let ctx = b.predicate().map(|p| p.to_string());
        overrides.iter().any(|o| o.action == b.action().name() && o.context == ctx)
    };
    let mut out: Vec<KeyBinding> = base.into_iter().filter(|b| !changed(b)).collect();
    for o in &overrides {
        if o.keys.trim().is_empty() {
            continue;
        }
        let Ok(action) = cx.build_action(&o.action, None) else { continue };
        let predicate = o.context.as_deref().and_then(|c| KeyBindingContextPredicate::parse(c).ok()).map(Rc::new);
        if let Ok(b) = KeyBinding::load(&o.keys, action, predicate, false, None, cx) {
            out.push(b);
        }
    }
    cx.clear_key_bindings();
    cx.bind_keys(out);
}

/// No shortcuts at all, while a new one is being pressed. `apply` brings them back.
pub fn suspend(cx: &mut App) {
    cx.clear_key_bindings();
}

/// "ctrl-shift-p ctrl-k" → "Ctrl+Shift+P Ctrl+K".
pub fn display(keys: &str) -> String {
    keys.split_whitespace()
        .map(|stroke| {
            stroke
                .split('-')
                .filter(|p| !p.is_empty())
                .map(|p| match p {
                    "ctrl" => "Ctrl".to_string(),
                    "shift" => "Shift".to_string(),
                    "alt" => "Alt".to_string(),
                    "cmd" | "super" | "win" => "Win".to_string(),
                    "fn" => "Fn".to_string(),
                    "space" => "Space".to_string(),
                    "enter" => "Enter".to_string(),
                    "escape" => "Esc".to_string(),
                    "backspace" => "Backspace".to_string(),
                    "delete" => "Delete".to_string(),
                    "tab" => "Tab".to_string(),
                    "up" => "↑".to_string(),
                    "down" => "↓".to_string(),
                    "left" => "←".to_string(),
                    "right" => "→".to_string(),
                    "pageup" => "PageUp".to_string(),
                    "pagedown" => "PageDown".to_string(),
                    "home" => "Home".to_string(),
                    "end" => "End".to_string(),
                    k if k.len() == 1 => k.to_uppercase(),
                    k => {
                        let mut c = k.chars();
                        c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
                    }
                })
                .collect::<Vec<_>>()
                .join("+")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// "umbra::ToggleWordWrap" → "Toggle Word Wrap".
pub fn humanize(action: &str) -> String {
    let name = action.rsplit("::").next().unwrap_or(action);
    let mut out = String::new();
    for (i, c) in name.chars().enumerate() {
        if i > 0 && c.is_uppercase() {
            out.push(' ');
        }
        out.push(c);
    }
    out
}

/// Whether an action can be bound by name (actions that need data, like Open Recent, can't).
pub fn bindable(name: &str, cx: &App) -> bool {
    is_umbra(name) && cx.build_action(name, None).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn names() {
        assert_eq!(display("ctrl-shift-p"), "Ctrl+Shift+P");
        assert_eq!(display("ctrl-k ctrl-o"), "Ctrl+K Ctrl+O");
        assert_eq!(display("alt-up"), "Alt+↑");
        assert_eq!(display("f5"), "F5");
        assert_eq!(display("ctrl-`"), "Ctrl+`");
        assert_eq!(humanize("umbra::ToggleWordWrap"), "Toggle Word Wrap");
        let o = Override { action: "umbra::Save".into(), context: None, keys: "ctrl-alt-s".into() };
        let json = serde_json::to_string(&[o.clone()]).unwrap();
        assert_eq!(json, r#"[{"action":"umbra::Save","keys":"ctrl-alt-s"}]"#);
        assert_eq!(serde_json::from_str::<Vec<Override>>(&json).unwrap(), vec![o]);
    }
}
