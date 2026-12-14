//! Persisted settings and session, stored as JSON in the app's own data folder
//! (`%APPDATA%\Umbra GPUI` on Windows), so the Electron Umbra's settings are never touched.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};

const SETTINGS_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
    pub font_size: f32,
    pub font_family: String,
    pub ui_font_size: f32,
    pub tab_size: usize,
    pub word_wrap: bool,
    pub line_numbers: bool,
    pub indent_guides: bool,
    /// Run luau-lsp for IntelliSense (completion, hover, diagnostics, go to definition).
    pub luau_lsp: bool,
    /// Use Luau's new type solver (FFlag LuauSolverV2). It uses far less memory: luau-lsp
    /// runs in about 60 MB with it, 110 MB with the old one.
    pub new_solver: bool,
    /// The terminal's shell: a name from the shell list ("PowerShell 7", "Command Prompt"…) or a
    /// command. Empty: PowerShell on Windows, $SHELL elsewhere.
    pub terminal_shell: String,
    /// Lint Luau with Selene (its warnings in Problems).
    pub selene: bool,
    /// Format Luau with StyLua (on save and Format Document).
    pub stylua: bool,
    /// The loading screen while Umbra opens.
    pub splash: bool,
    pub terminal_font_size: f32,
    /// Which one-time settings changes have run (see `load`). Files from before it existed
    /// read as 0, not as the current version.
    #[serde(default)]
    pub settings_version: u32,
    /// Offer services and modules in completions, adding the `local X = ...` line for you.
    pub auto_import: bool,
    /// Height of the bottom panel (Problems / Output).
    pub bottom_height: f32,
    pub auto_save: bool,
    pub format_on_save: bool,
    pub breadcrumbs: bool,
    /// Programming ligatures (=> != …) in fonts that have them.
    pub font_ligatures: bool,
    /// How Markdown files open: "edit", "preview" or "split".
    pub markdown_open: String,
    /// Added / modified / deleted markers next to the line numbers.
    pub git_gutter: bool,
    /// Color Explorer names by their Git status and dim ignored files.
    pub git_decorations: bool,
    /// Show diffs as two columns instead of one.
    pub diff_side_by_side: bool,
    /// Glass look: see-through panels over a wallpaper or the desktop.
    pub glass: bool,
    /// "acrylic" (blurred desktop), "mica" (Windows 11), "transparent", "gradient" or "image".
    pub glass_backdrop: String,
    /// How see-through the panels / the editor are, 0–95 %.
    pub glass_transparency: f32,
    pub glass_editor_transparency: f32,
    /// Wallpaper image for the "image" backdrop, and how much to darken it (0–90 %).
    pub wallpaper: String,
    pub wallpaper_dim: f32,
    /// Run `rojo serve` when a folder with a Rojo project opens.
    pub rojo_auto_start: bool,
    /// In roblox-ts projects, run `rbxtsc -w` while Rojo serves.
    pub rojo_with_rbxtsc: bool,
    /// "rbxlx" or "rbxl" for Build Place File.
    pub rojo_build_format: String,
    /// The package registry the Packages panel browses: "wally" or "pesde".
    pub pkg_source: String,
    /// Look for new Umbra releases on GitHub (on startup and every 6 hours).
    pub update_check: bool,
    /// The GitHub repository releases come from (owner/name).
    pub update_repo: String,
    /// A version the user chose to skip.
    pub update_skip: Option<String>,
    /// Unix time of the last check.
    pub update_last_check: u64,
    /// Sync back choices per project folder.
    pub syncback: std::collections::HashMap<String, crate::workspace::SyncbackCfg>,
    pub sidebar_visible: bool,
    pub sidebar_width: f32,
    pub restore_session: bool,
    // Session
    pub last_folder: Option<PathBuf>,
    pub open_files: Vec<PathBuf>,
    /// Starred packages in the Package Explorer: `wally:scope/name` or `pesde:scope/name`.
    pub favorite_packages: Vec<String>,
    /// The split each of `open_files` was in.
    pub open_file_groups: Vec<usize>,
    pub active_file: Option<PathBuf>,
    pub recent_folders: Vec<PathBuf>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "Umbra".into(),
            font_size: 14.0,
            font_family: String::new(),
            ui_font_size: 13.0,
            tab_size: 4,
            word_wrap: false,
            line_numbers: true,
            indent_guides: true,
            luau_lsp: true,
            new_solver: true,
            settings_version: SETTINGS_VERSION,
            terminal_shell: String::new(),
            splash: true,
            selene: false,
            stylua: false,
            terminal_font_size: 13.0,
            auto_import: true,
            bottom_height: 220.0,
            auto_save: false,
            format_on_save: false,
            breadcrumbs: true,
            font_ligatures: true,
            markdown_open: "edit".into(),
            git_gutter: true,
            git_decorations: true,
            diff_side_by_side: false,
            glass: false,
            glass_backdrop: "gradient".into(),
            glass_transparency: 35.0,
            glass_editor_transparency: 25.0,
            wallpaper: String::new(),
            wallpaper_dim: 35.0,
            rojo_auto_start: false,
            rojo_with_rbxtsc: true,
            rojo_build_format: "rbxlx".into(),
            pkg_source: "wally".into(),
            update_check: true,
            update_repo: crate::updater::DEFAULT_REPO.into(),
            update_skip: None,
            update_last_check: 0,
            syncback: Default::default(),
            sidebar_visible: true,
            sidebar_width: 260.0,
            restore_session: true,
            last_folder: None,
            open_files: Vec::new(),
            open_file_groups: Vec::new(),
            favorite_packages: Vec::new(),
            active_file: None,
            recent_folders: Vec::new(),
        }
    }
}

/// `%APPDATA%\Umbra GPUI` (Windows), `~/.config/Umbra GPUI` (Linux), `~/Library/Application Support/Umbra GPUI` (macOS).
pub fn data_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("Umbra GPUI")
}

/// The Electron Umbra's data folder; only read, to reuse tools it already downloaded.
pub fn electron_data_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("Umbra")
}

fn file() -> PathBuf {
    data_dir().join("settings.json")
}

impl Settings {
    pub fn load() -> Self {
        let Some(mut s) = fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str::<Self>(&t).ok()) else {
            return Self::default();
        };
        if s.settings_version < 1 {
            // Version 1: the new type solver became the default, since luau-lsp needs about
            // half the memory with it. Files from before had `new_solver: false` saved.
            s.new_solver = true;
        }
        if s.settings_version < SETTINGS_VERSION {
            s.settings_version = SETTINGS_VERSION;
            s.save();
        }
        s
    }

    pub fn save(&self) {
        let dir = data_dir();
        let _ = fs::create_dir_all(&dir);
        if let Ok(text) = serde_json::to_string_pretty(self) {
            // Write then rename, so a crash mid-write never leaves a broken settings file.
            let tmp = dir.join("settings.json.tmp");
            if fs::write(&tmp, text).is_ok() {
                let _ = fs::rename(&tmp, file());
            }
        }
    }

    pub fn remember_folder(&mut self, folder: &PathBuf) {
        self.recent_folders.retain(|f| f != folder);
        self.recent_folders.insert(0, folder.clone());
        self.recent_folders.truncate(10);
        self.last_folder = Some(folder.clone());
    }
}
