//! Roblox API docs for luau-lsp's hovers and completions, kept by Umbra instead of luau-lsp.
//!
//! luau-lsp holds its whole `--docs` file in memory (about 45 MB). Umbra doesn't pass it:
//! it keeps only the doc text and "Learn More" links (a few MB), and adds them to luau-lsp's
//! answers. Class inheritance comes from the Roblox definitions file
//! (`declare class Part extends BasePart`), so `part.Anchored` finds BasePart's docs.

use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, LazyLock, RwLock},
};

use serde_json::Value;

#[derive(Default)]
pub struct Docs {
    /// Doc key (`@roblox/globaltype/Players.GetPlayers`) → (text, Learn More link).
    map: HashMap<Box<str>, (Box<str>, Option<Box<str>>)>,
    /// Class → superclass.
    supers: HashMap<Box<str>, Box<str>>,
}

static DOCS: LazyLock<RwLock<Option<Arc<Docs>>>> = LazyLock::new(|| RwLock::new(None));

pub fn get() -> Option<Arc<Docs>> {
    DOCS.read().unwrap().clone()
}

/// Turns the docs' HTML bits into Markdown.
pub fn html_to_md(s: &str) -> String {
    static TAG: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"</?[A-Za-z][^>]*>").unwrap());
    let s = s
        .replace("<code>", "`")
        .replace("</code>", "`")
        .replace("<strong>", "**")
        .replace("</strong>", "**")
        .replace("<b>", "**")
        .replace("</b>", "**")
        .replace("<em>", "*")
        .replace("</em>", "*")
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<li>", "\n- ");
    TAG.replace_all(&s, "").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

/// Loads the docs (a luau-lsp `--docs` JSON file) and the class tree (a definitions file).
/// Blocking; call from a background thread.
pub fn load(docs_file: &Path, definitions: &Path) {
    let mut d = Docs::default();
    if let Ok(bytes) = std::fs::read(docs_file) {
        if let Ok(Value::Object(all)) = serde_json::from_slice::<Value>(&bytes) {
            d.map.reserve(all.len() / 2);
            for (k, v) in all {
                // Parameter / return entries aren't shown separately.
                if k.contains("/param/") || k.contains("/return/") {
                    continue;
                }
                let text = v["documentation"].as_str().unwrap_or("").trim();
                if text.is_empty() {
                    continue;
                }
                let link = v["learn_more_link"].as_str().filter(|l| !l.is_empty()).map(Into::into);
                d.map.insert(k.into_boxed_str(), (html_to_md(text).into_boxed_str(), link));
            }
        }
    }
    if let Ok(text) = std::fs::read_to_string(definitions) {
        static RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^declare class (\w+) extends (\w+)").unwrap());
        for c in RE.captures_iter(&text) {
            d.supers.insert(c[1].into(), c[2].into());
        }
    }
    d.map.shrink_to_fit();
    *DOCS.write().unwrap() = Some(Arc::new(d));
}

impl Docs {
    fn entry(&self, key: &str) -> Option<String> {
        let (text, link) = self.map.get(key)?;
        Some(match link {
            Some(l) => format!("{text}\n\n[Learn More]({l})"),
            None => text.to_string(),
        })
    }

    /// `Class.member` / `Class:method`, walking up the class tree; also libraries (`math.floor`),
    /// datatype constructors (`Vector3.new`) and enum items (`KeyCode.Space`).
    pub fn member(&self, class: &str, name: &str) -> Option<String> {
        let class = class.trim_start_matches("Enum.");
        let mut cur = Some(class);
        let mut depth = 0;
        while let Some(c) = cur {
            for prefix in ["@roblox/globaltype/", "@roblox/global/", "@luau/global/", "@roblox/enum/"] {
                if let Some(d) = self.entry(&format!("{prefix}{c}.{name}")) {
                    return Some(d);
                }
            }
            cur = self.supers.get(c).map(|s| &**s);
            depth += 1;
            if depth > 32 {
                break;
            }
        }
        None
    }

    /// A global function or library (`print`, `math`), or a class / datatype (`Players`).
    pub fn global(&self, name: &str) -> Option<String> {
        ["@luau/global/", "@roblox/global/", "@roblox/globaltype/"].iter().find_map(|p| self.entry(&format!("{p}{name}")))
    }
}

/// The first line of the code block in a luau-lsp hover.
fn signature(hover_md: &str) -> Option<&str> {
    let rest = hover_md.split("```luau\n").nth(1)?;
    rest.lines().next()
}

/// A bare type name from hover text: `local t: Part` → Part, `Players` → Players.
pub fn type_name(hover_md: &str) -> Option<String> {
    let sig = signature(hover_md)?.trim();
    let ty = match sig.strip_prefix("local ") {
        Some(rest) => rest.split_once(':').map(|(_, t)| t.trim())?,
        None => sig,
    };
    let ty = ty.trim_end_matches('?').trim_start_matches('(').trim_end_matches(')');
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^(Enum\.)?[A-Za-z_]\w*$").unwrap());
    ID.is_match(ty).then(|| ty.to_string())
}

/// What a hover is about, from luau-lsp's signature line: (class or library, member) or a
/// global name. None when only the receiver's type can tell (property hovers).
pub enum Subject {
    Member(String, String),
    Global(String),
    Type(String),
}

pub fn subject(hover_md: &str) -> Option<Subject> {
    let sig = signature(hover_md)?.trim();
    static FUNC: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^function ([A-Za-z_]\w*)(?:([.:])([A-Za-z_]\w*))?\s*[(<]").unwrap());
    if let Some(c) = FUNC.captures(sig) {
        return Some(match c.get(3) {
            Some(m) => Subject::Member(c[1].to_string(), m.as_str().to_string()),
            None => Subject::Global(c[1].to_string()),
        });
    }
    if sig.starts_with("local ") {
        return type_name(hover_md).map(Subject::Type);
    }
    None
}

/// Adds docs to a hover's Markdown (unless it already has some).
pub fn with_docs(hover_md: &str, doc: &str) -> String {
    if hover_md.contains("\n----------\n") {
        return hover_md.to_string();
    }
    format!("{}\n----------\n{doc}", hover_md.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn lookups() {
        let dir = std::env::temp_dir().join(format!("umbra-docs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("docs.json"),
            r#"{ "@roblox/globaltype/BasePart.Anchored": { "documentation": "Whether a <code>part</code> is <strong>immovable</strong>.", "learn_more_link": "https://x/a" },
                 "@roblox/globaltype/ServiceProvider.GetService": { "documentation": "Returns the service." },
                 "@luau/global/math.floor": { "documentation": "Rounds down." },
                 "@luau/global/print": { "documentation": "Prints." },
                 "@roblox/enum/KeyCode.Space": { "documentation": "The space key." },
                 "@roblox/globaltype/Players": { "documentation": "Players service." },
                 "@luau/global/math.floor/param/0": { "documentation": "x" } }"#,
        )
        .unwrap();
        std::fs::write(
            dir.join("defs.d.luau"),
            "declare class Part extends BasePart\nend\ndeclare class BasePart extends PVInstance\nend\ndeclare class DataModel extends ServiceProvider\nend\n",
        )
        .unwrap();
        load(&dir.join("docs.json"), &dir.join("defs.d.luau"));
        let d = get().unwrap();
        assert_eq!(d.member("Part", "Anchored").unwrap(), "Whether a `part` is **immovable**.\n\n[Learn More](https://x/a)");
        assert_eq!(d.member("DataModel", "GetService").unwrap(), "Returns the service.");
        assert_eq!(d.member("math", "floor").unwrap(), "Rounds down.");
        assert_eq!(d.member("Enum.KeyCode", "Space").unwrap(), "The space key.");
        assert_eq!(d.global("print").unwrap(), "Prints.");
        assert!(d.map.keys().all(|k| !k.contains("/param/")));
        let h = "```luau\nfunction DataModel:GetService(className: string): Instance\n```";
        assert!(matches!(subject(h), Some(Subject::Member(c, m)) if c == "DataModel" && m == "GetService"));
        assert!(matches!(subject("```luau\nfunction print<T...>(...: T...): ()\n```"), Some(Subject::Global(n)) if n == "print"));
        assert!(matches!(subject("```luau\nlocal Players: Players\n```"), Some(Subject::Type(t)) if t == "Players"));
        assert!(subject("```luau\nboolean\n```").is_none());
        assert_eq!(type_name("```luau\nlocal t: Part\n```").as_deref(), Some("Part"));
        assert_eq!(type_name("```luau\nEnum.KeyCode\n```").as_deref(), Some("Enum.KeyCode"));
        assert_eq!(type_name("```luau\n{Player}\n```"), None);
        assert_eq!(with_docs(h, "Doc"), format!("{h}\n----------\nDoc"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
