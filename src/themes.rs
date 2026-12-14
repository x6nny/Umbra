//! Umbra's theme model, ported from the Electron app's themes.js: a theme is a small set of
//! named UI and syntax colors (plus bold / italic styles), turned into a GPUI Kit theme when
//! it is applied. Built-in presets come from `themes/umbra-presets.json` and
//! `themes/gpui-kit-presets.json` (the gpui-kit.com themes); custom themes made
//! in the Theme Editor (or imported from VS Code) are saved in `custom-themes.json` in the
//! data folder.

use std::{collections::BTreeMap, sync::Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::data_dir;

/// The 16 built-in themes (exported from the Electron app by tools/export-presets.js).
const PRESETS: &str = include_str!("../themes/umbra-presets.json");
/// The GPUI Kit themes from gpui-kit.com that Umbra didn't already have
/// (converted by tools/convert-gpui-kit-themes.py).
const GPUI_KIT_PRESETS: &str = include_str!("../themes/gpui-kit-presets.json");

/// Where a theme comes from, for grouping the theme menu.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    Umbra,
    GpuiKit,
    Custom,
}

impl Group {
    pub fn label(self) -> &'static str {
        match self {
            Group::Umbra => "Umbra",
            Group::GpuiKit => "GPUI Kit",
            Group::Custom => "Custom",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct UTheme {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// "dark" or "light".
    #[serde(rename = "type", default = "dark")]
    pub kind: String,
    #[serde(default)]
    pub ui: BTreeMap<String, String>,
    #[serde(default)]
    pub syntax: BTreeMap<String, String>,
    /// "bold", "italic" or "bold italic" per syntax key.
    #[serde(default)]
    pub styles: BTreeMap<String, String>,
}

fn dark() -> String {
    "dark".into()
}

impl UTheme {
    pub fn is_dark(&self) -> bool {
        self.kind != "light"
    }
    pub fn ui(&self, k: &str) -> &str {
        self.ui.get(k).map(String::as_str).unwrap_or("#000000")
    }
    pub fn syn(&self, k: &str) -> &str {
        self.syntax.get(k).map(String::as_str).unwrap_or("#FFFFFF")
    }
}

/// The colors the Theme Editor shows, grouped, with labels.
pub const UI_KEYS: &[(&str, &[(&str, &str)])] = &[
    (
        "Workbench",
        &[
            ("titleBar", "Title bar"),
            ("titleBarFg", "Title bar text"),
            ("activityBar", "Activity bar"),
            ("activityBarFg", "Activity bar icons"),
            ("sideBar", "Side bar"),
            ("sideBarFg", "Side bar text"),
            ("listHover", "List hover"),
            ("listActive", "List selection"),
            ("tabBar", "Tab bar"),
            ("tabActive", "Active tab"),
            ("tabActiveFg", "Active tab text"),
            ("tabInactive", "Inactive tab"),
            ("tabInactiveFg", "Inactive tab text"),
            ("statusBar", "Status bar"),
            ("statusBarFg", "Status bar text"),
            ("widget", "Popups & menus"),
            ("widgetFg", "Popups & menus text"),
            ("accent", "Accent / buttons"),
            ("border", "Borders"),
            ("scrollbar", "Scrollbar"),
        ],
    ),
    (
        "Editor",
        &[
            ("editor", "Background"),
            ("editorFg", "Default text"),
            ("lineHighlight", "Current line"),
            ("selection", "Selection"),
            ("lineNumber", "Line numbers"),
            ("lineNumberActive", "Active line number"),
            ("cursor", "Cursor"),
        ],
    ),
];

/// Syntax colors: key, label, sample.
pub const SYNTAX_KEYS: &[(&str, &str, &str)] = &[
    ("comment", "Comments", "-- comment"),
    ("keyword", "Keywords", "local function if then end"),
    ("string", "Strings", "\"text\""),
    ("number", "Numbers", "42"),
    ("constant", "Constants", "true nil"),
    ("function", "Functions", "print()"),
    ("type", "Types", ": number"),
    ("builtin", "Built-ins", "game workspace self"),
    ("property", "Properties", ".Parent"),
    ("operator", "Operators", "= + .."),
];

// ---------------------------------------------------------------------------------------------
// Color helpers (same math as the Electron app so converted themes match)

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rgba8 {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

pub fn parse_hex(h: &str) -> Option<Rgba8> {
    let mut h = h.trim().trim_start_matches('#').to_string();
    if h.len() == 3 || h.len() == 4 {
        h = h.chars().flat_map(|c| [c, c]).collect();
    }
    if !(h.len() == 6 || h.len() == 8) || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).unwrap() as f64;
    Some(Rgba8 { r: p(0), g: p(2), b: p(4), a: if h.len() == 8 { p(6) / 255.0 } else { 1.0 } })
}

/// JavaScript's Math.round (halves round up).
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn to_hex(c: Rgba8, with_alpha: bool) -> String {
    let hx = |n: f64| format!("{:02X}", js_round(n.clamp(0.0, 255.0)) as u8);
    let mut s = format!("#{}{}{}", hx(c.r), hx(c.g), hx(c.b));
    if with_alpha && c.a < 1.0 {
        s.push_str(&hx(c.a * 255.0));
    }
    s
}

/// t of a, (1 - t) of b.
pub fn mix(a: &str, b: &str, t: f64) -> String {
    match (parse_hex(a), parse_hex(b)) {
        (Some(x), Some(y)) => {
            to_hex(Rgba8 { r: x.r * t + y.r * (1.0 - t), g: x.g * t + y.g * (1.0 - t), b: x.b * t + y.b * (1.0 - t), a: 1.0 }, false)
        }
        _ => {
            if a.is_empty() {
                b.to_string()
            } else {
                a.to_string()
            }
        }
    }
}

pub fn alpha(c: &str, a: f64) -> String {
    parse_hex(c).map(|p| to_hex(Rgba8 { a, ..p }, true)).unwrap_or_else(|| c.to_string())
}

pub fn luminance(c: &str) -> f64 {
    parse_hex(c).map(|p| (0.299 * p.r + 0.587 * p.g + 0.114 * p.b) / 255.0).unwrap_or(0.0)
}

pub fn normalize_hex(c: &str) -> Option<String> {
    parse_hex(c).map(|p| to_hex(p, true))
}

/// `#RRGGBB` + a two-digit alpha.
fn a(hex: &str, aa: &str) -> String {
    format!("{}{aa}", &hex[..7.min(hex.len())])
}

// ---------------------------------------------------------------------------------------------
// Completion and conversion

/// Fills in every key a theme doesn't define, derived from the ones it does.
pub fn complete(mut t: UTheme) -> UTheme {
    let dark = t.is_dark();
    let u = &mut t.ui;
    macro_rules! def {
        ($k:literal, $v:expr) => {
            if u.get($k).is_none_or(|v| v.is_empty()) {
                let v = $v;
                u.insert($k.into(), v);
            }
        };
    }
    let g = |u: &BTreeMap<String, String>, k: &str| u.get(k).cloned().unwrap_or_default();
    def!("editor", (if dark { "#1E1E1E" } else { "#FFFFFF" }).to_string());
    def!("editorFg", (if dark { "#D4D4D4" } else { "#333333" }).to_string());
    def!("sideBar", mix(&g(u, "editorFg"), &g(u, "editor"), if dark { 0.03 } else { 0.04 }));
    def!("sideBarFg", g(u, "editorFg"));
    def!("accent", "#0078D4".to_string());
    def!("activityBar", g(u, "sideBar"));
    def!("activityBarFg", g(u, "sideBarFg"));
    def!("activityBarInactiveFg", mix(&g(u, "activityBarFg"), &g(u, "activityBar"), 0.5));
    def!("titleBar", g(u, "activityBar"));
    def!("titleBarFg", g(u, "sideBarFg"));
    def!("sideBarHeader", g(u, "sideBar"));
    def!("listHover", mix(&g(u, "sideBarFg"), &g(u, "sideBar"), 0.08));
    def!("listActive", mix(&g(u, "accent"), &g(u, "sideBar"), 0.3));
    def!("tabBar", g(u, "sideBar"));
    def!("tabActive", g(u, "editor"));
    def!("tabActiveFg", g(u, "editorFg"));
    def!("tabInactive", g(u, "tabBar"));
    def!("tabInactiveFg", mix(&g(u, "editorFg"), &g(u, "tabInactive"), 0.55));
    def!("statusBar", g(u, "accent"));
    def!("statusBarFg", (if luminance(&g(u, "statusBar")) > 0.6 { "#1F1F1F" } else { "#FFFFFF" }).to_string());
    def!("widget", mix(&g(u, "editorFg"), &g(u, "sideBar"), if dark { 0.04 } else { 0.02 }));
    def!("widgetFg", g(u, "sideBarFg"));
    def!("input", mix(&g(u, "editorFg"), &g(u, "editor"), if dark { 0.07 } else { 0.05 }));
    def!("border", mix(&g(u, "editorFg"), &g(u, "editor"), if dark { 0.12 } else { 0.14 }));
    def!("scrollbar", mix(&g(u, "editorFg"), &g(u, "editor"), 0.25));
    def!("lineHighlight", mix(&g(u, "editorFg"), &g(u, "editor"), if dark { 0.05 } else { 0.04 }));
    def!("selection", alpha(&g(u, "accent"), 0.35));
    def!("lineNumber", mix(&g(u, "editorFg"), &g(u, "editor"), 0.4));
    def!("lineNumberActive", g(u, "editorFg"));
    def!("cursor", g(u, "editorFg"));
    def!("indentGuide", mix(&g(u, "editorFg"), &g(u, "editor"), 0.12));
    let (fg, bg, accent) = (g(u, "editorFg"), g(u, "editor"), g(u, "accent"));
    let s = &mut t.syntax;
    let sg = |s: &BTreeMap<String, String>, k: &str| s.get(k).cloned().filter(|v| !v.is_empty());
    let set = |s: &mut BTreeMap<String, String>, k: &str, v: String| {
        if sg(s, k).is_none() {
            s.insert(k.into(), v);
        }
    };
    set(s, "comment", mix(&fg, &bg, 0.5));
    set(s, "keyword", accent);
    let kw = sg(s, "keyword").unwrap();
    set(s, "control", kw);
    set(s, "string", "#CE9178".into());
    set(s, "number", "#B5CEA8".into());
    let num = sg(s, "number").unwrap();
    set(s, "constant", num);
    set(s, "function", fg.clone());
    let ty = sg(s, "type").or_else(|| sg(s, "builtin")).unwrap_or(fg.clone());
    set(s, "type", ty);
    let bi = sg(s, "type").unwrap();
    set(s, "builtin", bi);
    set(s, "property", fg.clone());
    set(s, "variable", fg.clone());
    set(s, "operator", fg);
    t
}

/// The GPUI Kit theme JSON for a theme (port of tools/convert-themes.js, plus bold / italic).
pub fn to_gpui(t: &UTheme) -> Value {
    let dark = t.is_dark();
    let u = |k: &str| t.ui(k).to_string();
    let s = |k: &str| t.syn(k).to_string();
    let syn = |color: String, key: Option<&str>| {
        let mut o = json!({ "color": color });
        if let Some(st) = key.and_then(|k| t.styles.get(k)) {
            if st.contains("italic") {
                o["font_style"] = json!("italic");
            }
            if st.contains("bold") {
                o["font_weight"] = json!(700);
            }
        }
        o
    };
    let pick = |d: &str, l: &str| (if dark { d } else { l }).to_string();
    let on_accent = if dark { u("activityBar") } else { "#FFFFFF".into() };
    json!({
        "name": t.name,
        "mode": if dark { "dark" } else { "light" },
        "umbra": { "status_bar.foreground": u("statusBarFg"), "title_bar.foreground": u("titleBarFg") },
        "colors": {
            "background": u("editor"), "foreground": u("editorFg"), "border": u("border"), "window.border": u("border"),
            "accent.background": u("listHover"), "accent.foreground": u("editorFg"),
            "muted.background": u("widget"), "muted.foreground": u("tabInactiveFg"),
            "popover.background": u("widget"), "popover.foreground": u("widgetFg"),
            "primary.background": u("accent"), "primary.foreground": on_accent,
            "primary.hover.background": a(&u("accent"), "E6"), "primary.active.background": a(&u("accent"), "CC"),
            "secondary.background": u("widget"), "secondary.foreground": u("editorFg"),
            "secondary.hover.background": u("listHover"), "secondary.active.background": u("listActive"),
            "input.border": u("border"), "ring": a(&u("accent"), "99"), "caret": u("cursor"),
            "selection.background": a(&u("selection"), "AA"),
            "list.background": u("sideBar"), "list.hover.background": u("listHover"), "list.active.background": u("listActive"),
            "list.active.border": a(&u("accent"), "00"), "list.even.background": u("sideBar"),
            "scrollbar.background": a(&u("editor"), "00"), "scrollbar.thumb.background": a(&u("scrollbar"), "99"),
            "scrollbar.thumb.hover.background": a(&u("scrollbar"), "DD"),
            "sidebar.background": u("sideBar"), "sidebar.foreground": u("sideBarFg"), "sidebar.border": u("border"),
            "sidebar.accent.background": u("listHover"), "sidebar.accent.foreground": u("sideBarFg"),
            "sidebar.primary.background": u("accent"), "sidebar.primary.foreground": on_accent,
            "tab_bar.background": u("tabBar"), "tab.background": u("tabInactive"), "tab.foreground": u("tabInactiveFg"),
            "tab.active.background": u("tabActive"), "tab.active.foreground": u("tabActiveFg"),
            "title_bar.background": u("titleBar"), "title_bar.border": u("border"),
            "status_bar.background": u("statusBar"), "status_bar.border": u("border"),
            "switch.background": u("border"), "progress.bar.background": u("accent"), "link": u("accent"),
            "base.red": pick("#F85149", "#CF222E"), "base.green": pick("#3FB950", "#1A7F37"), "base.yellow": pick("#D29922", "#9A6700"),
            "base.blue": pick("#4493F8", "#0969DA"), "base.magenta": pick("#AB7DF8", "#8250DF"), "base.cyan": pick("#39C5CF", "#1B7C83"),
        },
        "highlight": {
            "editor.foreground": u("editorFg"), "editor.background": u("editor"),
            "editor.active_line.background": u("lineHighlight"), "editor.line_number": u("lineNumber"),
            "editor.active_line_number": u("lineNumberActive"), "editor.invisible": a(&u("lineNumber"), "66"),
            "error": pick("#F85149", "#CF222E"), "warning": pick("#D29922", "#9A6700"), "info": pick("#4493F8", "#0969DA"),
            "hint": a(&u("editorFg"), "99"), "success": pick("#3FB950", "#1A7F37"),
            "modified": pick("#D29922", "#9A6700"), "created": pick("#3FB950", "#1A7F37"), "deleted": pick("#F85149", "#CF222E"),
            "syntax": {
                "comment": syn(s("comment"), Some("comment")), "comment.doc": syn(s("comment"), Some("comment")),
                "keyword": syn(s("keyword"), Some("keyword")), "string": syn(s("string"), Some("string")),
                "string.escape": syn(s("constant"), None), "string.special": syn(s("string"), None),
                "number": syn(s("number"), Some("number")), "boolean": syn(s("constant"), Some("constant")), "constant": syn(s("constant"), Some("constant")),
                "function": syn(s("function"), Some("function")), "constructor": syn(s("type"), None), "type": syn(s("type"), Some("type")),
                "property": syn(s("property"), Some("property")), "attribute": syn(s("property"), None),
                "variable.special": syn(s("builtin"), Some("builtin")), "tag": syn(s("keyword"), None),
                "operator": syn(s("operator"), Some("operator")),
                "title": syn(s("function"), None), "link_text": syn(s("string"), None), "link_uri": syn(s("type"), None),
                "text.literal": syn(s("string"), None), "embedded": syn(u("editorFg"), None),
            }
        }
    })
}

/// Makes a theme see-through for the glass look: panels at `panel` opacity, the editor at
/// `editor` opacity (0–1). Popups and menus stay solid so they stay readable.
pub fn glassify(theme: &mut Value, panel: f64, editor: f64) {
    let fade = |v: &mut Value, op: f64| {
        if let Some(c) = v.as_str().and_then(parse_hex) {
            *v = json!(to_hex(Rgba8 { a: c.a * op, ..c }, true));
        }
    };
    for k in [
        "background",
        "sidebar.background",
        "list.background",
        "list.even.background",
        "tab_bar.background",
        "tab.background",
        "title_bar.background",
        "status_bar.background",
    ] {
        if let Some(v) = theme["colors"].get_mut(k) {
            fade(v, if k == "background" { editor } else { panel });
        }
    }
    if let Some(v) = theme["colors"].get_mut("tab.active.background") {
        fade(v, editor);
    }
    for k in ["editor.background", "editor.active_line.background"] {
        if let Some(v) = theme["highlight"].get_mut(k) {
            fade(v, editor);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// VS Code import

/// Converts a VS Code color theme (its JSON) into an Umbra theme.
pub fn import_vscode(json: &Value, fallback_name: &str) -> UTheme {
    let c = json.get("colors").cloned().unwrap_or(json!({}));
    let pick = |keys: &[&str]| keys.iter().find_map(|k| c.get(*k).and_then(Value::as_str).and_then(normalize_hex));
    let kind = match json.get("type").and_then(Value::as_str) {
        Some("light") | Some("hc-light") => "light",
        _ => "dark",
    };
    let mut ui = BTreeMap::new();
    let pairs: &[(&str, &[&str])] = &[
        ("editor", &["editor.background"]),
        ("editorFg", &["editor.foreground", "foreground"]),
        ("titleBar", &["titleBar.activeBackground"]),
        ("titleBarFg", &["titleBar.activeForeground"]),
        ("activityBar", &["activityBar.background"]),
        ("activityBarFg", &["activityBar.foreground"]),
        ("activityBarInactiveFg", &["activityBar.inactiveForeground"]),
        ("sideBar", &["sideBar.background"]),
        ("sideBarFg", &["sideBar.foreground", "foreground"]),
        ("sideBarHeader", &["sideBarSectionHeader.background"]),
        ("listHover", &["list.hoverBackground"]),
        ("listActive", &["list.activeSelectionBackground"]),
        ("tabBar", &["editorGroupHeader.tabsBackground"]),
        ("tabActive", &["tab.activeBackground"]),
        ("tabActiveFg", &["tab.activeForeground"]),
        ("tabInactive", &["tab.inactiveBackground"]),
        ("tabInactiveFg", &["tab.inactiveForeground"]),
        ("statusBar", &["statusBar.background"]),
        ("statusBarFg", &["statusBar.foreground"]),
        ("widget", &["editorWidget.background", "quickInput.background"]),
        ("widgetFg", &["editorWidget.foreground", "foreground"]),
        ("input", &["input.background"]),
        ("accent", &["focusBorder", "activityBarBadge.background", "button.background", "progressBar.background"]),
        ("border", &["sideBar.border", "panel.border", "editorGroup.border", "contrastBorder"]),
        ("scrollbar", &["scrollbarSlider.background"]),
        ("lineHighlight", &["editor.lineHighlightBackground"]),
        ("selection", &["editor.selectionBackground"]),
        ("lineNumber", &["editorLineNumber.foreground"]),
        ("lineNumberActive", &["editorLineNumber.activeForeground"]),
        ("cursor", &["editorCursor.foreground"]),
        ("indentGuide", &["editorIndentGuide.background1", "editorIndentGuide.background"]),
    ];
    for (k, keys) in pairs {
        if let Some(v) = pick(keys) {
            ui.insert(k.to_string(), v);
        }
    }
    // The terminal's ANSI colors keep VS Code's names.
    for k in crate::terminal::ANSI_KEYS {
        if let Some(v) = pick(&[k]) {
            ui.insert(k.to_string(), v);
        }
    }
    // tokenColors → (scope, foreground, fontStyle)
    let mut entries: Vec<(String, Option<String>, Option<String>)> = Vec::new();
    for tc in json.get("tokenColors").and_then(Value::as_array).into_iter().flatten() {
        let Some(st) = tc.get("settings") else { continue };
        let scopes: Vec<String> = match tc.get("scope") {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            Some(Value::String(s)) => s.split(',').map(str::to_string).collect(),
            _ => vec![String::new()],
        };
        for sc in scopes {
            entries.push((
                sc.trim().to_string(),
                st.get("foreground").and_then(Value::as_str).map(str::to_string),
                st.get("fontStyle").and_then(Value::as_str).map(str::to_string),
            ));
        }
    }
    let find = |cands: &[&str]| {
        for cand in cands {
            if let Some(e) = entries.iter().find(|e| e.1.is_some() && e.0 == *cand) {
                return Some(e.clone());
            }
            if let Some(e) = entries.iter().find(|e| {
                e.1.is_some() && !e.0.is_empty() && (e.0.starts_with(&format!("{cand}.")) || cand.starts_with(&format!("{}.", e.0)))
            }) {
                return Some(e.clone());
            }
        }
        None
    };
    let map: &[(&str, &[&str])] = &[
        ("comment", &["comment", "punctuation.definition.comment"]),
        ("keyword", &["storage.type", "keyword", "storage"]),
        ("control", &["keyword.control", "keyword"]),
        ("string", &["string", "string.quoted"]),
        ("number", &["constant.numeric"]),
        ("constant", &["constant.language", "constant"]),
        ("function", &["entity.name.function", "support.function", "meta.function-call"]),
        ("type", &["entity.name.type", "support.type", "entity.name.class", "storage.type"]),
        ("builtin", &["support.function", "support.class", "variable.language", "support.variable", "support.constant"]),
        (
            "property",
            &[
                "variable.other.property",
                "support.variable.property",
                "variable.other.object.property",
                "meta.property-name",
                "variable.other.member",
            ],
        ),
        ("variable", &["variable", "variable.other", "variable.other.readwrite"]),
        ("operator", &["keyword.operator", "punctuation"]),
    ];
    let mut syntax = BTreeMap::new();
    let mut styles = BTreeMap::new();
    for (k, cands) in map {
        if let Some((_, Some(fg), style)) = find(cands) {
            if let Some(n) = normalize_hex(&fg) {
                syntax.insert(k.to_string(), n[..7].to_string());
                if let Some(st) = style.filter(|s| s.contains("italic") || s.contains("bold")) {
                    styles.insert(k.to_string(), st.replace("underline", "").replace("strikethrough", "").trim().to_string());
                }
            }
        }
    }
    let name = json.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty()).unwrap_or(fallback_name).to_string();
    complete(UTheme { id: String::new(), name, kind: kind.into(), ui, syntax, styles })
}

// ---------------------------------------------------------------------------------------------
// Built-in and custom themes

fn parse_presets(json: &str) -> Vec<UTheme> {
    let v: Value = serde_json::from_str(json).expect("preset JSON");
    serde_json::from_value::<Vec<UTheme>>(v["themes"].clone()).expect("presets").into_iter().map(complete).collect()
}

/// Every built-in theme: Umbra's own first, then the GPUI Kit ones.
pub fn presets() -> &'static [UTheme] {
    static P: std::sync::LazyLock<Vec<UTheme>> = std::sync::LazyLock::new(|| {
        let mut v = parse_presets(PRESETS);
        v.extend(parse_presets(GPUI_KIT_PRESETS));
        v
    });
    &P
}

/// How many of `presets()` are Umbra's own.
fn umbra_count() -> usize {
    static N: std::sync::LazyLock<usize> = std::sync::LazyLock::new(|| parse_presets(PRESETS).len());
    *N
}

/// Which group a theme name belongs to, by where `names()` lists it.
pub fn group(name: &str) -> Group {
    match presets().iter().position(|t| t.name == name) {
        Some(i) if i < umbra_count() => Group::Umbra,
        Some(_) => Group::GpuiKit,
        None => Group::Custom,
    }
}

static CUSTOM: Mutex<Option<Vec<UTheme>>> = Mutex::new(None);

fn custom_path() -> std::path::PathBuf {
    data_dir().join("custom-themes.json")
}

/// The custom themes (loaded from disk the first time).
pub fn custom() -> Vec<UTheme> {
    let mut g = CUSTOM.lock().unwrap();
    g.get_or_insert_with(|| {
        std::fs::read_to_string(custom_path())
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| serde_json::from_value::<Vec<UTheme>>(v["themes"].clone()).ok())
            .unwrap_or_default()
            .into_iter()
            .map(complete)
            .collect()
    })
    .clone()
}

pub fn set_custom(list: Vec<UTheme>) {
    let _ = std::fs::create_dir_all(data_dir());
    let _ = std::fs::write(custom_path(), serde_json::to_string_pretty(&json!({ "themes": list })).unwrap_or_default());
    *CUSTOM.lock().unwrap() = Some(list);
}

/// Saves (adds or replaces by name) one custom theme.
pub fn save_custom(t: UTheme) {
    let mut list = custom();
    match list.iter_mut().find(|x| x.name == t.name) {
        Some(x) => *x = t,
        None => list.push(t),
    }
    set_custom(list);
}

pub fn delete_custom(name: &str) {
    let mut list = custom();
    list.retain(|t| t.name != name);
    set_custom(list);
}

pub fn is_custom(name: &str) -> bool {
    custom().iter().any(|t| t.name == name)
}

/// Every theme name: built-ins in Umbra's order, then custom themes.
pub fn names() -> Vec<String> {
    let mut v: Vec<String> = presets().iter().map(|t| t.name.clone()).collect();
    for t in custom() {
        if !v.contains(&t.name) {
            v.push(t.name);
        }
    }
    v
}

pub fn get(name: &str) -> Option<UTheme> {
    custom().into_iter().find(|t| t.name == name).or_else(|| presets().iter().find(|t| t.name == name).cloned())
}

/// A name not used by any theme yet: "Base (Custom)", "Base (Custom 2)", …
pub fn unique_name(base: &str) -> String {
    let all = names();
    let stem = base.trim_end_matches(" (Custom)").to_string();
    let mut n = format!("{stem} (Custom)");
    let mut i = 2;
    while all.contains(&n) {
        n = format!("{stem} (Custom {i})");
        i += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Rust conversion matches what tools/convert-themes.js produced for every preset
    /// (colors only: the old JSON had no bold / italic).
    #[::core::prelude::v1::test]
    fn presets_match_the_converted_json() {
        let old: Value = serde_json::from_str(include_str!("../tests/umbra-themes.json")).unwrap();
        for (t, o) in presets().iter().zip(old["themes"].as_array().unwrap()) {
            let n = to_gpui(t);
            assert_eq!(n["name"], o["name"]);
            assert_eq!(n["colors"], o["colors"], "{}", t.name);
            for (k, v) in o["highlight"].as_object().unwrap() {
                if k == "syntax" {
                    for (sk, sv) in v.as_object().unwrap() {
                        assert_eq!(n["highlight"]["syntax"][sk]["color"], sv["color"], "{} {sk}", t.name);
                    }
                } else {
                    assert_eq!(&n["highlight"][k], v, "{} {k}", t.name);
                }
            }
            assert_eq!(n["umbra"], o["umbra"]);
        }
    }

    #[::core::prelude::v1::test]
    fn gpui_kit_presets() {
        let all = presets();
        assert_eq!(all.len(), 16 + 34);
        // Names are unique and none repeats one of Umbra's own.
        let mut names: Vec<&str> = all.iter().map(|t| t.name.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), all.len());
        assert_eq!(group("Umbra"), Group::Umbra);
        assert_eq!(group("Tokyo Night"), Group::Umbra);
        assert_eq!(group("Tokyo Moon"), Group::GpuiKit);
        assert_eq!(group("Catppuccin Latte"), Group::GpuiKit);
        let t = get("Everforest Light").unwrap();
        assert!(!t.is_dark());
        assert_eq!(t.ui("editor"), "#FEFCEE");
        assert_eq!(t.styles.get("comment").map(String::as_str), Some("italic"));
        for t in all {
            for (k, v) in t.ui.iter().chain(t.syntax.iter()) {
                assert!(parse_hex(v).is_some(), "{} {k} = {v}", t.name);
            }
        }
    }

    #[::core::prelude::v1::test]
    fn complete_and_import() {
        let t = complete(UTheme { name: "X".into(), kind: "dark".into(), ..Default::default() });
        assert_eq!(t.ui("editor"), "#1E1E1E");
        assert_eq!(t.ui("selection"), "#0078D459");
        assert_eq!(mix("#FFFFFF", "#000000", 0.5), "#808080");
        let vs = json!({
            "name": "Test VS", "type": "dark",
            "colors": { "editor.background": "#101010", "editor.foreground": "#eeeeee", "focusBorder": "#ff0000" },
            "tokenColors": [
                { "scope": ["comment"], "settings": { "foreground": "#00ff00", "fontStyle": "italic" } },
                { "scope": "keyword.control, storage.type", "settings": { "foreground": "#ff00ff" } },
                { "scope": "string.quoted.double", "settings": { "foreground": "#ffff00" } }
            ]
        });
        let t = import_vscode(&vs, "fallback");
        assert_eq!(t.name, "Test VS");
        assert_eq!(t.ui("editor"), "#101010");
        assert_eq!(t.ui("accent"), "#FF0000");
        assert_eq!(t.syn("comment"), "#00FF00");
        assert_eq!(t.styles.get("comment").map(String::as_str), Some("italic"));
        assert_eq!(t.syn("keyword"), "#FF00FF");
        assert_eq!(t.syn("string"), "#FFFF00");
        let g = to_gpui(&t);
        assert_eq!(g["highlight"]["syntax"]["comment"]["font_style"], "italic");
        let mut g2 = g.clone();
        glassify(&mut g2, 0.5, 1.0);
        assert_eq!(g2["colors"]["sidebar.background"].as_str().unwrap().len(), 9);
    }
}
