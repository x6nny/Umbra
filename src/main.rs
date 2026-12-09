// Release builds are GUI apps on Windows (no console window).
#![recursion_limit = "512"]
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod actions;
mod assets;
mod lsp;
mod luau_core;
mod mcp;
mod package;
mod pesde;
mod project;
mod roblox_api;
mod settings;
mod snippets;
mod sourcemap;
mod themes;
mod tools;
mod updater;
mod workspace;

use gpui_kit::component::{
    TitleBar,
    highlighter::{LanguageConfig, LanguageRegistry},
    input::{IndentationRules, set_language_config},
};
use gpui_kit::*;

const LUAU_HIGHLIGHTS: &str = include_str!("luau_highlights.scm");

/// Registers the Luau grammar (types, `continue`, compound assignment, string interpolation),
/// and its editing rules: indent after `then`/`do`/`function(...)`/`{`, outdent on `end`/`until`/`}`.
fn register_luau(cx: &mut App) {
    LanguageRegistry::singleton()
        .register("luau", &LanguageConfig::new("luau", tree_sitter_luau::LANGUAGE.into(), vec![], LUAU_HIGHLIGHTS, "", ""));
    let increase = regex::Regex::new(r"(\b(then|do|else|repeat)\s*$)|(\bfunction\b[^)]*\)\s*$)|(\{\s*$)|(\(\s*$)").unwrap();
    let decrease = regex::Regex::new(r"^\s*((\b(end|else|elseif|until)\b)|(\})|(\)))").unwrap();
    set_language_config(
        "luau",
        gpui_kit::base::input::language_config::LanguageConfig::default().indentation_rules(IndentationRules::new(increase, decrease)),
        cx,
    );
}

fn main() {
    // `umbra --mcp-stdio`: the stdio bridge AI apps launch (no window).
    if std::env::args().any(|a| a == "--mcp-stdio") {
        mcp::run_stdio_bridge();
        return;
    }
    gpui_kit::application().with_assets(assets::AppAssets).run(|cx| {
        gpui_kit::init(cx);
        register_luau(cx);
        // The full Roblox API (cached from an earlier download), for IntelliSense without luau-lsp.
        std::thread::spawn(|| {
            roblox_api::load_cached();
        });
        actions::bind_keys(cx);
        cx.on_action(|_: &actions::Quit, cx| cx.quit());
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        let bounds = Bounds::centered(None, size(px(1320.), px(840.)), cx);
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(640.), px(420.))),
            app_id: Some("umbra".into()),
            ..TitleBar::window_options()
        };
        gpui_kit::open_window(options, cx, |window, cx| cx.new(|cx| workspace::Workspace::new(window, cx))).detach_and_log_err(cx);
        cx.activate(true);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn luau_query_compiles() {
        let lang: tree_sitter::Language = tree_sitter_luau::LANGUAGE.into();
        tree_sitter::Query::new(&lang, super::LUAU_HIGHLIGHTS).expect("luau highlights query");
    }

    #[test]
    fn themes_parse() {
        assert_eq!(crate::themes::presets().len(), 16);
        for t in crate::themes::presets() {
            let v = crate::themes::to_gpui(t);
            serde_json::from_value::<gpui_kit::component::ThemeConfig>(v).expect(&t.name);
        }
    }
}
