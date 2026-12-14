//! Built-in Roblox API IntelliSense for when luau-lsp is off or not running, ported from the
//! Electron app's roblox-api.js / roblox-dump.js / luau.js: completions and hover for globals,
//! libraries, datatypes, services, Instance members, Enum items and the class names in
//! GetService / Instance.new strings, with deprecated members struck through.
//!
//! A compact API list ships with Umbra (src/roblox-api.json). "Roblox: Update API Data"
//! downloads the full API dump and docs Roblox Studio exports (Roblox Client Tracker), cached
//! in the data folder so it also works offline.
//!
//! (The Electron app also had its own Luau type checker; in Umbra GPUI luau-lsp does that job.)

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    rc::Rc,
    sync::{Arc, LazyLock, RwLock},
};

use anyhow::{Result, anyhow};
use gpui_kit::component::input::{CompletionProvider, HoverProvider, Rope, RopeExt};
use gpui_kit::*;
use lsp_types::{
    CompletionContext, CompletionItem, CompletionItemKind, CompletionItemTag, CompletionResponse, CompletionTextEdit, Documentation, Hover,
    HoverContents, MarkupContent, MarkupKind,
};
use serde::Deserialize;
use serde_json::Value;

use crate::settings::data_dir;

const TRACKER: &str = "https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/";

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Entry {
    /// fn, prop, method, event
    pub kind: String,
    #[serde(default)]
    pub sig: String,
    #[serde(default)]
    pub doc: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub deprecated: bool,
}

type Table = BTreeMap<String, Entry>;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Api {
    pub globals: Table,
    pub libs: BTreeMap<String, Table>,
    pub datatypes: BTreeMap<String, Table>,
    pub services: BTreeMap<String, Table>,
    pub instance: Table,
    pub common: Table,
    #[serde(rename = "commonMethods")]
    pub common_methods: Table,
    #[serde(rename = "dataModel")]
    pub data_model: Table,
    pub enums: BTreeMap<String, Vec<String>>,
    pub classes: Vec<String>,
    /// From the full API dump: every class's own members and its superclass.
    #[serde(skip)]
    pub class_members: HashMap<String, Table>,
    #[serde(skip)]
    pub superclass: HashMap<String, String>,
    #[serde(skip)]
    pub version: Option<String>,
}

static API: LazyLock<RwLock<Arc<Api>>> =
    LazyLock::new(|| RwLock::new(Arc::new(serde_json::from_str(include_str!("roblox-api.json")).expect("roblox-api.json"))));

pub fn api() -> Arc<Api> {
    API.read().unwrap().clone()
}

const KEYWORDS: &[&str] = &[
    "and", "break", "continue", "do", "else", "elseif", "end", "export", "false", "for", "function", "if", "in", "local", "nil", "not",
    "or", "repeat", "return", "then", "true", "type", "typeof", "until", "while",
];

impl Api {
    /// Members of a class, its own first, then inherited (from the dump), else the built-in
    /// service / Instance lists.
    pub fn members_of(&self, class: &str) -> Vec<(String, Entry)> {
        let mut out: Vec<(String, Entry)> = Vec::new();
        let mut seen = BTreeSet::new();
        let mut push = |t: &Table, out: &mut Vec<(String, Entry)>| {
            for (k, e) in t {
                if seen.insert(k.clone()) {
                    out.push((k.clone(), e.clone()));
                }
            }
        };
        let mut cur = Some(class.to_string());
        let mut depth = 0;
        while let Some(c) = cur {
            if let Some(t) = self.class_members.get(&c) {
                push(t, &mut out);
            }
            cur = self.superclass.get(&c).cloned();
            depth += 1;
            if depth > 30 {
                break;
            }
        }
        if let Some(t) = self.services.get(class) {
            push(t, &mut out);
        }
        if class == "DataModel" {
            push(&self.data_model, &mut out);
        }
        push(&self.instance, &mut out);
        out
    }

    pub fn service_names(&self) -> Vec<String> {
        let mut v: BTreeSet<String> = self.services.keys().cloned().collect();
        for (c, m) in &self.class_members {
            if m.contains_key("\u{0}service") {
                v.insert(c.clone());
            }
        }
        v.into_iter().collect()
    }

    /// Applies a Roblox API dump (+ docs) on top of the built-in list.
    fn apply(&mut self, dump: &Value, docs: &Value, version: Option<String>) -> Result<()> {
        let classes = dump["Classes"].as_array().ok_or_else(|| anyhow!("not an API dump"))?;
        let enums = dump["Enums"].as_array().ok_or_else(|| anyhow!("not an API dump"))?;
        let tags = |x: &Value| {
            x["Tags"].as_array().cloned().unwrap_or_default().into_iter().filter_map(|t| t.as_str().map(str::to_string)).collect::<Vec<_>>()
        };
        let doc_of = |key: &str| docs[key]["documentation"].as_str().unwrap_or("").to_string();
        for e in enums {
            let t = tags(e);
            let Some(name) = e["Name"].as_str() else { continue };
            if t.iter().any(|x| x == "Hidden") {
                continue;
            }
            let mut items: Vec<(i64, String)> = e["Items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|i| !tags(i).iter().any(|x| x == "Hidden"))
                .filter_map(|i| Some((i["Value"].as_i64().unwrap_or(0), i["Name"].as_str()?.to_string())))
                .collect();
            items.sort();
            self.enums.insert(name.to_string(), items.into_iter().map(|(_, n)| n).collect());
        }
        let mut names: BTreeSet<String> = self.classes.iter().cloned().collect();
        for c in classes {
            let t = tags(c);
            let Some(name) = c["Name"].as_str() else { continue };
            if t.iter().any(|x| x == "Hidden" || x == "NotScriptable") {
                continue;
            }
            names.insert(name.to_string());
            if let Some(sup) = c["Superclass"].as_str().filter(|s| *s != "<<<ROOT>>>") {
                self.superclass.insert(name.to_string(), sup.to_string());
            }
            let mut table = Table::new();
            if t.iter().any(|x| x == "Service") {
                table.insert("\u{0}service".into(), Entry::default());
            }
            for m in c["Members"].as_array().into_iter().flatten() {
                let mt = tags(m);
                let Some(mname) = m["Name"].as_str() else { continue };
                if mt.iter().any(|x| x == "Hidden" || x == "NotScriptable") {
                    continue;
                }
                let sec = &m["Security"];
                let read = sec.as_str().or(sec["Read"].as_str()).unwrap_or("None");
                if read != "None" {
                    continue;
                }
                let params: Vec<String> = m["Parameters"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|p| {
                        format!(
                            "{}{}: {}",
                            p["Name"].as_str().unwrap_or("_"),
                            if p.get("Default").is_some() { "?" } else { "" },
                            type_text(&p["Type"])
                        )
                    })
                    .collect();
                let (kind, sig) = match m["MemberType"].as_str().unwrap_or("") {
                    "Property" => ("prop", format!(": {}", type_text(&m["ValueType"]))),
                    "Function" => {
                        let ret = &m["ReturnType"];
                        let r = if ret["Name"].as_str().is_some_and(|n| n != "void") {
                            format!(" -> {}", type_text(ret))
                        } else {
                            String::new()
                        };
                        ("method", format!("({}){r}", params.join(", ")))
                    }
                    "Event" => ("event", format!("({})", params.join(", "))),
                    "Callback" => ("prop", format!(": ({}) -> ()", params.join(", "))),
                    _ => continue,
                };
                table.insert(
                    mname.to_string(),
                    Entry {
                        kind: kind.into(),
                        sig,
                        doc: doc_of(&format!("@roblox/globaltype/{name}.{mname}")),
                        owner: Some(name.to_string()),
                        deprecated: mt.iter().any(|x| x == "Deprecated"),
                    },
                );
            }
            self.class_members.insert(name.to_string(), table);
        }
        self.classes = names.into_iter().collect();
        self.version = version;
        Ok(())
    }
}

fn type_text(vt: &Value) -> String {
    let name = vt["Name"].as_str().unwrap_or("any");
    match vt["Category"].as_str() {
        Some("Primitive") => match name {
            "bool" => "boolean",
            "int" | "int64" | "float" | "double" => "number",
            "void" => "()",
            "null" => "nil",
            n => n,
        }
        .to_string(),
        Some("Enum") => format!("Enum.{name}"),
        _ => match name {
            "Array" => "{any}".into(),
            "Dictionary" | "Map" => "{[string]: any}".into(),
            "Objects" => "{Instance}".into(),
            "Tuple" | "Variant" => "any".into(),
            n => n.into(),
        },
    }
}

fn cache_dir() -> std::path::PathBuf {
    data_dir().join("roblox-api")
}

/// Applies the cached full API, if there is one. Blocking.
pub fn load_cached() -> Option<String> {
    let dir = cache_dir();
    let dump: Value = serde_json::from_slice(&std::fs::read(dir.join("API-Dump.json")).ok()?).ok()?;
    let docs: Value = std::fs::read(dir.join("docs.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let version = std::fs::read_to_string(dir.join("version.txt")).ok().map(|s| s.trim().to_string());
    let mut a = (*api()).clone();
    a.apply(&dump, &docs, version.clone()).ok()?;
    *API.write().unwrap() = Arc::new(a);
    version
}

/// Downloads the latest API dump and docs when Roblox has a newer version (or `force`).
/// Returns (version, counts text). Blocking.
pub fn update(force: bool) -> Result<(String, String)> {
    let dir = cache_dir();
    std::fs::create_dir_all(&dir)?;
    let version = String::from_utf8_lossy(&crate::tools::http_get(&format!("{TRACKER}version.txt"), &[])?).trim().to_string();
    let have = std::fs::read_to_string(dir.join("version.txt")).ok().map(|s| s.trim().to_string());
    if force || have.as_deref() != Some(version.as_str()) || !dir.join("API-Dump.json").exists() {
        let dump = crate::tools::http_get(&format!("{TRACKER}API-Dump.json"), &[])?;
        let _: Value = serde_json::from_slice(&dump).map_err(|e| anyhow!("the API dump isn't valid JSON: {e}"))?;
        std::fs::write(dir.join("API-Dump.json"), &dump)?;
        let docs = crate::tools::http_get("https://luau-lsp.pages.dev/api-docs/en-us.json", &[])
            .or_else(|_| crate::tools::http_get(&format!("{TRACKER}api-docs/en-us.json"), &[]));
        if let Ok(d) = docs {
            std::fs::write(dir.join("docs.json"), d)?;
        }
        std::fs::write(dir.join("version.txt"), &version)?;
    }
    load_cached();
    let a = api();
    let members: usize = a.class_members.values().map(|t| t.len()).sum();
    Ok((version, format!("{} classes, {} enums, {members} members", a.classes.len(), a.enums.len())))
}

// ---------------------------------------------------------------------------------------------
// Completions

fn item(label: &str, e: Option<&Entry>, kind: CompletionItemKind) -> CompletionItem {
    let detail = e.map(|e| display(label, e));
    CompletionItem {
        label: label.to_string(),
        kind: Some(e.map(|e| kind_of(&e.kind)).unwrap_or(kind)),
        detail,
        documentation: e
            .filter(|e| !e.doc.is_empty())
            .map(|e| Documentation::MarkupContent(MarkupContent { kind: MarkupKind::Markdown, value: e.doc.clone() })),
        tags: e.filter(|e| e.deprecated).map(|_| vec![CompletionItemTag::DEPRECATED]),
        deprecated: e.map(|e| e.deprecated).filter(|d| *d),
        ..Default::default()
    }
}

fn kind_of(k: &str) -> CompletionItemKind {
    match k {
        "fn" => CompletionItemKind::FUNCTION,
        "method" => CompletionItemKind::METHOD,
        "event" => CompletionItemKind::EVENT,
        _ => CompletionItemKind::PROPERTY,
    }
}

/// A Luau-ish signature line for an entry.
pub fn display(name: &str, e: &Entry) -> String {
    let prefix = e.owner.as_ref().map(|o| format!("{o}{}", if e.kind == "method" { ":" } else { "." })).unwrap_or_default();
    match e.kind.as_str() {
        "prop" => format!("{prefix}{name}{}", if e.sig.starts_with(':') { e.sig.clone() } else { format!(": {}", e.sig) }),
        "event" => format!("{prefix}{name}: RBXScriptSignal{}", e.sig),
        _ => format!("function {prefix}{name}{}", e.sig),
    }
}

/// What a name refers to, from `local X = game:GetService("Y")`, `Instance.new("Y")`, or the
/// well-known globals.
fn class_of(text: &str, name: &str) -> Option<String> {
    match name {
        "game" => return Some("DataModel".into()),
        "workspace" => return Some("Workspace".into()),
        "script" => return Some("LuaSourceContainer".into()),
        _ => {}
    }
    let re = regex::Regex::new(&format!(
        r#"(?m)\blocal\s+{}\s*(?::\s*\w+\s*)?=\s*(?:game:GetService\(\s*["'](\w+)["']\s*\)|game\.(\w+)\b|Instance\.new\(\s*["'](\w+)["']|workspace\b)"#,
        regex::escape(name)
    ))
    .ok()?;
    let c = re.captures(text)?;
    Some(c.get(1).or(c.get(2)).or(c.get(3)).map(|m| m.as_str().to_string()).unwrap_or_else(|| "Workspace".into()))
}

/// Built-in completions at `offset`: (items, start of the word they replace).
pub fn complete(text: &str, offset: usize) -> (Vec<CompletionItem>, usize) {
    let a = api();
    let offset = offset.min(text.len());
    let head = &text[..offset];
    let word_len: usize = head.chars().rev().take_while(|c| c.is_alphanumeric() || *c == '_').map(char::len_utf8).sum();
    let start = offset - word_len;
    let before = &head[..start];
    let line = before.rsplit('\n').next().unwrap_or("");
    let mut out: Vec<CompletionItem> = Vec::new();

    // Inside a string: GetService("…") / Instance.new("…") / IsA("…") …
    static STR_CTX: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(GetService|FindService|new|IsA|FindFirstChildOfClass|FindFirstChildWhichIsA|FindFirstAncestorOfClass|GetPropertyChangedSignal)\(\s*["']$"#).unwrap()
    });
    if let Some(c) = STR_CTX.captures(line) {
        let names = match &c[1] {
            "GetService" | "FindService" => a.service_names(),
            "GetPropertyChangedSignal" => vec![],
            _ => a.classes.clone(),
        };
        for n in names {
            out.push(item(&n, None, CompletionItemKind::CLASS));
        }
        return (out, start);
    }
    if line.chars().filter(|c| *c == '"').count() % 2 == 1 || line.chars().filter(|c| *c == '\'').count() % 2 == 1 {
        return (out, start);
    }
    if line.trim_start().starts_with("--") || line.contains("--") && !line.contains('"') {
        return (out, start);
    }

    // `x.` / `x:` (the receiver is the identifier chain before the separator)
    if let Some(sep) = before.chars().last().filter(|c| *c == '.' || *c == ':') {
        let recv_part = &before[..before.len() - 1];
        let recv: String = recv_part
            .chars()
            .rev()
            .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '.')
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        let parts: Vec<&str> = recv.split('.').collect();
        // Enum.X / Enum.X.Y
        if parts.first() == Some(&"Enum") {
            match parts.len() {
                1 => {
                    for n in a.enums.keys() {
                        out.push(item(n, None, CompletionItemKind::ENUM));
                    }
                }
                2 => {
                    for n in a.enums.get(parts[1]).into_iter().flatten() {
                        out.push(item(n, None, CompletionItemKind::ENUM_MEMBER));
                    }
                }
                _ => {}
            }
            return (out, start);
        }
        let last = parts.last().copied().unwrap_or("");
        if parts.len() == 1 && sep == '.' {
            if let Some(t) = a.libs.get(last).or_else(|| a.datatypes.get(last)) {
                for (k, e) in t {
                    out.push(item(k, Some(e), CompletionItemKind::FUNCTION));
                }
                return (out, start);
            }
        }
        // game.Players / game:GetService("X") already bound, workspace, script…
        let class = if parts.len() == 2 && parts[0] == "game" && a.service_names().iter().any(|s| s == parts[1]) {
            Some(parts[1].to_string())
        } else if parts.len() == 1 {
            class_of(text, last)
        } else {
            None
        };
        let members: Vec<(String, Entry)> = match &class {
            Some(c) => a.members_of(c),
            None => {
                let mut v: Vec<(String, Entry)> = a.instance.iter().map(|(k, e)| (k.clone(), e.clone())).collect();
                if sep == ':' {
                    v.extend(a.common_methods.iter().map(|(k, e)| (k.clone(), e.clone())));
                } else {
                    v.extend(a.common.iter().map(|(k, e)| (k.clone(), e.clone())));
                }
                v
            }
        };
        for (k, e) in &members {
            if k.starts_with('\u{0}') {
                continue;
            }
            let is_call = e.kind == "method" || e.kind == "fn";
            if (sep == ':') == is_call {
                out.push(item(k, Some(e), CompletionItemKind::PROPERTY));
            }
        }
        if class.as_deref() == Some("DataModel") && sep == '.' {
            for s in a.service_names() {
                out.push(item(&s, None, CompletionItemKind::MODULE));
            }
        }
        return (out, start);
    }

    // A plain word: keywords, globals, libraries, datatypes, Enum, locals of this file.
    for k in KEYWORDS {
        out.push(item(k, None, CompletionItemKind::KEYWORD));
    }
    for (k, e) in &a.globals {
        out.push(item(k, Some(e), CompletionItemKind::FUNCTION));
    }
    for k in a.libs.keys().chain(a.datatypes.keys()) {
        out.push(item(k, None, CompletionItemKind::MODULE));
    }
    for k in ["game", "workspace", "script", "Enum", "Instance", "shared", "plugin"] {
        out.push(item(k, None, CompletionItemKind::VARIABLE));
    }
    static LOCALS: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"\b(?:local\s+(?:function\s+)?|function\s+)([A-Za-z_][A-Za-z0-9_]*)").unwrap());
    let mut seen: BTreeSet<String> = out.iter().map(|i| i.label.clone()).collect();
    for c in LOCALS.captures_iter(text) {
        let n = c[1].to_string();
        if n.len() > 1 && seen.insert(n.clone()) && c.get(1).unwrap().end() != offset {
            out.push(item(&n, None, CompletionItemKind::VARIABLE));
        }
    }
    (out, start)
}

/// The entry for the name at `offset` ("math.floor", "Players:GetPlayers", "print"…).
pub fn hover_at(text: &str, offset: usize) -> Option<(String, Entry)> {
    let a = api();
    let offset = offset.min(text.len());
    let is_w = |c: char| c.is_alphanumeric() || c == '_';
    let s = text[..offset].char_indices().rev().take_while(|(_, c)| is_w(*c)).last().map(|(i, _)| i).unwrap_or(offset);
    let e = text[offset..].char_indices().find(|(_, c)| !is_w(*c)).map(|(i, _)| offset + i).unwrap_or(text.len());
    let word = &text[s..e];
    if word.is_empty() {
        return None;
    }
    let sep = text[..s].chars().last();
    if let Some(sep @ ('.' | ':')) = sep {
        let recv: String = text[..s - 1].chars().rev().take_while(|c| is_w(*c)).collect::<String>().chars().rev().collect();
        if sep == '.' {
            if let Some(e) = a.libs.get(&recv).or_else(|| a.datatypes.get(&recv)).and_then(|t| t.get(word)) {
                return Some((word.to_string(), e.clone()));
            }
        }
        let class = class_of(text, &recv);
        let list = match &class {
            Some(c) => a.members_of(c),
            None => a.instance.iter().chain(&a.common).chain(&a.common_methods).map(|(k, e)| (k.clone(), e.clone())).collect(),
        };
        return list.into_iter().find(|(k, _)| k == word);
    }
    a.globals.get(word).map(|e| (word.to_string(), e.clone()))
}

/// Completions and hover from the built-in API, for Luau files while luau-lsp is off.
pub struct BuiltinProvider {
    pub uri: String,
    pub indent_unit: String,
    pub snippet_hits: Arc<std::sync::Mutex<Vec<(String, usize)>>>,
}

impl CompletionProvider for BuiltinProvider {
    fn completions(
        &self,
        rope: &Rope,
        offset: usize,
        _trigger: CompletionContext,
        _window: &mut Window,
        cx: &mut App,
    ) -> Task<Result<CompletionResponse>> {
        let text = rope.to_string();
        let (items, start) = complete(&text, offset);
        let prefix = text[start..offset.min(text.len())].to_string();
        let range = lsp_types::Range { start: rope.offset_to_position(start), end: rope.offset_to_position(offset) };
        let mut items = items;
        items.extend(crate::lsp::snippet_items(rope, offset, start, &prefix, range, &self.uri, &self.indent_unit, &self.snippet_hits));
        cx.background_spawn(async move {
            let items: Vec<CompletionItem> = items
                .into_iter()
                .map(|mut i| {
                    if i.text_edit.is_none() {
                        i.text_edit = Some(CompletionTextEdit::Edit(lsp_types::TextEdit { range, new_text: i.label.clone() }));
                    }
                    i
                })
                .collect();
            Ok(CompletionResponse::Array(crate::lsp::prepare_items(items, &prefix, range, None)))
        })
    }

    fn is_completion_trigger(&self, _offset: usize, new_text: &str, _cx: &mut App) -> bool {
        new_text.chars().any(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | ':' | '"'))
    }
}

impl HoverProvider for BuiltinProvider {
    fn hover(&self, rope: &Rope, offset: usize, _window: &mut Window, cx: &mut App) -> Task<Result<Option<Hover>>> {
        if let Some(task) = crate::asset_preview::hover(rope, offset, cx) {
            return task;
        }
        let text = rope.to_string();
        let res = hover_at(&text, offset).map(|(name, e)| Hover {
            contents: HoverContents::Markup(MarkupContent {
                kind: MarkupKind::Markdown,
                value: format!(
                    "```luau\n{}\n```{}{}",
                    display(&name, &e),
                    if e.deprecated { "\n\n**Deprecated.**" } else { "" },
                    if e.doc.is_empty() { String::new() } else { format!("\n\n{}", e.doc) }
                ),
            }),
            range: None,
        });
        Task::ready(Ok(res))
    }
}

pub fn provider(uri: String, indent_unit: String, hits: Arc<std::sync::Mutex<Vec<(String, usize)>>>) -> Rc<BuiltinProvider> {
    Rc::new(BuiltinProvider { uri, indent_unit, snippet_hits: hits })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(text: &str) -> Vec<String> {
        complete(text, text.len()).0.into_iter().map(|i| i.label).collect()
    }

    #[::core::prelude::v1::test]
    fn contexts() {
        assert!(labels("math.").contains(&"floor".to_string()));
        assert!(labels("local x = Vector3.").contains(&"new".to_string()));
        assert!(labels("game:GetService(\"").contains(&"Players".to_string()));
        assert!(labels("Instance.new(\"").contains(&"Part".to_string()));
        assert!(labels("Enum.").contains(&"KeyCode".to_string()));
        assert!(labels("x = Enum.KeyCode.").contains(&"Space".to_string()));
        let p = labels("local Players = game:GetService(\"Players\")\nPlayers:");
        assert!(p.contains(&"GetPlayers".to_string()) && p.contains(&"FindFirstChild".to_string()) && !p.contains(&"Name".to_string()));
        let p = labels("local Players = game:GetService(\"Players\")\nPlayers.");
        assert!(p.contains(&"PlayerAdded".to_string()) && p.contains(&"Name".to_string()));
        assert!(labels("game.").contains(&"ReplicatedStorage".to_string()));
        let w = labels("local function spawnBoss() end\nspa");
        assert!(w.contains(&"spawnBoss".to_string()) && w.contains(&"print".to_string()) && w.contains(&"local".to_string()));
        assert!(labels("-- math.").is_empty());
        let (n, e) = hover_at("local n = math.floor(2.5)", 16).unwrap();
        assert_eq!(n, "floor");
        assert!(display(&n, &e).starts_with("function math.floor("));
    }

    #[::core::prelude::v1::test]
    fn applies_a_dump() {
        let dump = serde_json::json!({
            "Classes": [
                { "Name": "Instance", "Superclass": "<<<ROOT>>>", "Members": [
                    { "MemberType": "Function", "Name": "Remove", "Parameters": [], "ReturnType": { "Category": "Primitive", "Name": "void" }, "Tags": ["Deprecated"] } ] },
                { "Name": "MarketplaceService", "Superclass": "Instance", "Tags": ["Service"], "Members": [
                    { "MemberType": "Function", "Name": "PromptPurchase", "Parameters": [{ "Name": "player", "Type": { "Category": "Class", "Name": "Player" } }, { "Name": "assetId", "Type": { "Category": "Primitive", "Name": "int64" } }], "ReturnType": { "Category": "Primitive", "Name": "void" } },
                    { "MemberType": "Event", "Name": "PromptPurchaseFinished", "Parameters": [], "Security": "None" },
                    { "MemberType": "Function", "Name": "Secret", "Parameters": [], "Security": "RobloxScriptSecurity" } ] } ],
            "Enums": [ { "Name": "StepFrequency", "Items": [ { "Name": "Hz60", "Value": 1 }, { "Name": "Hz30", "Value": 0 } ] } ]
        });
        let mut a = (*api()).clone();
        a.apply(&dump, &Value::Null, Some("v1".into())).unwrap();
        assert_eq!(a.enums["StepFrequency"], ["Hz30", "Hz60"]);
        assert!(a.service_names().contains(&"MarketplaceService".to_string()));
        let m = a.members_of("MarketplaceService");
        let pp = &m.iter().find(|(k, _)| k == "PromptPurchase").unwrap().1;
        assert_eq!(pp.sig, "(player: Player, assetId: number)");
        assert!(!m.iter().any(|(k, _)| k == "Secret"));
        assert!(m.iter().find(|(k, _)| k == "Remove").unwrap().1.deprecated);
    }
}
