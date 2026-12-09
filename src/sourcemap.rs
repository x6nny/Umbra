//! Rojo-compatible `sourcemap.json` generator, ported from Umbra's `electron/sourcemap.js`.
//!
//! luau-lsp maps instance paths (`game.ReplicatedStorage.Packages.Scribe`) to files through
//! `sourcemap.json`. Rojo normally writes it (`rojo sourcemap`); when Rojo is missing or fails,
//! Umbra builds the same file itself from the project using Rojo's default sync rules.

use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context as _, Result, anyhow};
use serde_json::{Map, Value, json};

/// Parses JSON with comments and trailing commas (what Rojo accepts).
pub fn parse_jsonc(text: &str) -> Result<Value> {
    let s = text.trim_start_matches('\u{feff}');
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let (mut i, mut in_str) = (0, false);
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if c == '\\' {
                if let Some(n) = chars.get(i + 1) {
                    out.push(*n);
                }
                i += 2;
                continue;
            }
            if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        out.push(c);
        i += 1;
    }
    // Drop trailing commas outside strings.
    let chars: Vec<char> = out.chars().collect();
    let mut clean = String::with_capacity(out.len());
    let mut in_str = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            clean.push(c);
            if c == '\\' {
                if let Some(n) = chars.get(i + 1) {
                    clean.push(*n);
                }
                i += 2;
                continue;
            }
            if c == '"' {
                in_str = false;
            }
        } else if c == '"' {
            in_str = true;
            clean.push(c);
        } else if c == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if !matches!(chars.get(j), Some('}') | Some(']')) {
                clean.push(c);
            }
        } else {
            clean.push(c);
        }
        i += 1;
    }
    Ok(serde_json::from_str(&clean)?)
}

const SERVICES: &[&str] = &[
    "Workspace",
    "Players",
    "Lighting",
    "ReplicatedFirst",
    "ReplicatedStorage",
    "ServerScriptService",
    "ServerStorage",
    "StarterGui",
    "StarterPack",
    "StarterPlayer",
    "Teams",
    "SoundService",
    "Chat",
    "TextChatService",
    "LocalizationService",
    "TestService",
    "MaterialService",
    "VoiceChatService",
    "HttpService",
    "RunService",
    "CollectionService",
    "TweenService",
    "UserInputService",
];
const SKIP: &[&str] = &[".git", "node_modules", ".DS_Store", "Thumbs.db", "desktop.ini"];
const SCRIPT_KINDS: &[&str] = &["server", "client", "local", "legacy", "plugin"];

/// Splits `Name.server.luau` into (`Name`, Some("server")); None if not a script.
fn split_script(base: &str) -> Option<(String, Option<String>)> {
    let lower = base.to_ascii_lowercase();
    let stem_len = if lower.ends_with(".luau") {
        base.len() - 5
    } else if lower.ends_with(".lua") {
        base.len() - 4
    } else {
        return None;
    };
    let stem = &base[..stem_len];
    if let Some(dot) = stem.rfind('.') {
        let kind = stem[dot + 1..].to_ascii_lowercase();
        if SCRIPT_KINDS.contains(&kind.as_str()) {
            return Some((stem[..dot].to_string(), Some(kind)));
        }
    }
    Some((stem.to_string(), None))
}

fn strip_suffix_ci<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    let n = suffix.len();
    if s.len() >= n && s.is_char_boundary(s.len() - n) && s[s.len() - n..].eq_ignore_ascii_case(suffix) {
        Some(&s[..s.len() - n])
    } else {
        None
    }
}

struct Gen {
    root: PathBuf,
    budget: i64,
    legacy: bool,
}

impl Gen {
    fn rel(&self, p: &Path) -> String {
        p.strip_prefix(&self.root).unwrap_or(p).to_string_lossy().replace('\\', "/")
    }

    fn script_class(&self, kind: Option<&str>) -> &'static str {
        match kind.unwrap_or("") {
            "server" | "legacy" | "plugin" => "Script",
            // "emitLegacyScripts": false → *.client.luau is a Script with RunContext = Client
            "client" => {
                if self.legacy {
                    "LocalScript"
                } else {
                    "Script"
                }
            }
            "local" => "LocalScript",
            _ => "ModuleScript",
        }
    }

    fn model_class(&self, file: &Path) -> String {
        let name = file.to_string_lossy().to_ascii_lowercase();
        if name.ends_with(".model.json") || name.ends_with(".model.jsonc") {
            if let Ok(j) = fs::read_to_string(file).map_err(anyhow::Error::from).and_then(|t| parse_jsonc(&t)) {
                if let Some(c) = j.get("className").or_else(|| j.get("ClassName")).and_then(|v| v.as_str()) {
                    return c.to_string();
                }
            }
            return "Folder".into();
        }
        if name.ends_with(".rbxmx") {
            if let Ok(bytes) = fs::read(file) {
                let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_string();
                if let Some(i) = head.find("<Item class=\"") {
                    let rest = &head[i + 13..];
                    if let Some(e) = rest.find('"') {
                        return rest[..e].to_string();
                    }
                }
            }
        }
        "Instance".into()
    }

    fn inst(name: &str, class: &str) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("name".into(), json!(name));
        m.insert("className".into(), json!(class));
        m
    }

    fn from_path(&mut self, abs: &Path, name: Option<&str>) -> Option<Map<String, Value>> {
        self.budget -= 1;
        if self.budget < 0 {
            return None;
        }
        let meta = fs::metadata(abs).ok()?;
        if meta.is_dir() {
            let name =
                name.map(str::to_string).unwrap_or_else(|| abs.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default());
            for f in ["default.project.json", "default.project.jsonc"] {
                let p = abs.join(f);
                if p.exists() {
                    if let Ok(Some(node)) = self.from_project(&p, Some(&name)) {
                        return Some(node);
                    }
                }
            }
            let mut names: Vec<String> =
                fs::read_dir(abs).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default();
            names.sort();
            let mut inst = Self::inst(&name, "Folder");
            let init = names.iter().find(|n| split_script(n).is_some_and(|(stem, _)| stem.eq_ignore_ascii_case("init")));
            if let Some(init) = init {
                let (_, kind) = split_script(init).unwrap();
                inst.insert("className".into(), json!(self.script_class(kind.as_deref())));
                inst.insert("filePaths".into(), json!([self.rel(&abs.join(init))]));
            } else if let Some(meta) = names.iter().find(|n| {
                let l = n.to_ascii_lowercase();
                l == "init.meta.json" || l == "init.meta.jsonc"
            }) {
                if let Ok(j) = fs::read_to_string(abs.join(meta)).map_err(anyhow::Error::from).and_then(|t| parse_jsonc(&t)) {
                    if let Some(c) = j.get("className").and_then(|v| v.as_str()) {
                        inst.insert("className".into(), json!(c));
                    }
                }
            }
            let init = init.cloned();
            let mut children = Vec::new();
            for n in &names {
                let l = n.to_ascii_lowercase();
                if SKIP.contains(&n.as_str())
                    || Some(n) == init.as_ref()
                    || l.ends_with(".meta.json")
                    || l.ends_with(".meta.jsonc")
                    || l == "default.project.json"
                    || l == "default.project.jsonc"
                {
                    continue;
                }
                if let Some(child) = self.from_path(&abs.join(n), None) {
                    children.push(Value::Object(child));
                }
            }
            if !children.is_empty() {
                inst.insert("children".into(), Value::Array(children));
            }
            return Some(inst);
        }
        let base = abs.file_name()?.to_string_lossy().to_string();
        let rel = self.rel(abs);
        let with = |n: &str, class: String| {
            let mut m = Self::inst(name.unwrap_or(n), &class);
            m.insert("filePaths".into(), json!([rel.clone()]));
            Some(m)
        };
        if let Some((stem, kind)) = split_script(&base) {
            return with(&stem, self.script_class(kind.as_deref()).to_string());
        }
        for suf in [".model.json", ".model.jsonc"] {
            if let Some(stem) = strip_suffix_ci(&base, suf) {
                return with(stem, self.model_class(abs));
            }
        }
        for suf in [".project.json", ".project.jsonc"] {
            if let Some(stem) = strip_suffix_ci(&base, suf) {
                let n = name.unwrap_or(stem).to_string();
                return self.from_project(abs, Some(&n)).ok().flatten();
            }
        }
        for (suf, class) in [(".json", "ModuleScript"), (".jsonc", "ModuleScript"), (".txt", "StringValue"), (".csv", "LocalizationTable")]
        {
            if let Some(stem) = strip_suffix_ci(&base, suf) {
                return with(stem, class.to_string());
            }
        }
        for suf in [".rbxmx", ".rbxm"] {
            if let Some(stem) = strip_suffix_ci(&base, suf) {
                return with(stem, self.model_class(abs));
            }
        }
        None
    }

    fn from_node(&mut self, node: &Value, name: &str, dir: &Path, parent_class: Option<&str>) -> Option<Map<String, Value>> {
        let obj = node.as_object()?;
        let mut inst: Option<Map<String, Value>> = None;
        let path_val = obj.get("$path");
        let (p, optional) = match path_val {
            Some(Value::String(s)) => (Some(s.clone()), false),
            Some(Value::Object(o)) => (o.get("optional").and_then(|v| v.as_str()).map(str::to_string), true),
            _ => (None, false),
        };
        if let Some(p) = p {
            inst = self.from_path(&dir.join(p), Some(name));
            if inst.is_none() && optional {
                return None;
            }
        }
        let mut inst = match inst {
            Some(mut i) => {
                if let Some(c) = obj.get("$className").and_then(|v| v.as_str()) {
                    i.insert("className".into(), json!(c));
                }
                i
            }
            None => {
                let cls = obj.get("$className").and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| {
                    if SERVICES.contains(&name)
                        || (parent_class == Some("StarterPlayer") && matches!(name, "StarterPlayerScripts" | "StarterCharacterScripts"))
                    {
                        name.to_string()
                    } else {
                        "Folder".to_string()
                    }
                });
                Self::inst(name, &cls)
            }
        };
        let class = inst.get("className").and_then(|v| v.as_str()).unwrap_or("Folder").to_string();
        let kids: Vec<&String> = obj.keys().filter(|k| !k.starts_with('$')).collect();
        if !kids.is_empty() {
            let mut children = match inst.remove("children") {
                Some(Value::Array(a)) => a,
                _ => Vec::new(),
            };
            for k in kids {
                let Some(c) = self.from_node(&obj[k], k, dir, Some(&class)) else {
                    continue;
                };
                if let Some(i) = children.iter().position(|x| x.get("name").and_then(|v| v.as_str()) == Some(k)) {
                    children[i] = Value::Object(c);
                } else {
                    children.push(Value::Object(c));
                }
            }
            inst.insert("children".into(), Value::Array(children));
        }
        Some(inst)
    }

    fn from_project(&mut self, file: &Path, name: Option<&str>) -> Result<Option<Map<String, Value>>> {
        let text = fs::read_to_string(file).with_context(|| self.rel(file))?;
        let j = parse_jsonc(&text).with_context(|| self.rel(file))?;
        let Some(tree) = j.get("tree") else {
            return Ok(None);
        };
        let dir = file.parent().unwrap_or(Path::new(".")).to_path_buf();
        let default_name = j
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default());
        let name = name.map(str::to_string).unwrap_or(default_name);
        let Some(mut inst) = self.from_node(tree, &name, &dir, None) else {
            return Ok(None);
        };
        let mut paths = vec![json!(self.rel(file))];
        if let Some(Value::Array(a)) = inst.remove("filePaths") {
            paths.extend(a);
        }
        inst.insert("filePaths".into(), Value::Array(paths));
        Ok(Some(inst))
    }
}

/// Builds the sourcemap for `project_rel` (relative to `root`).
pub fn generate(root: &Path, project_rel: &str) -> Result<Value> {
    let file = root.join(project_rel);
    let text = fs::read_to_string(&file).with_context(|| format!("can't read {project_rel}"))?;
    let j = parse_jsonc(&text).with_context(|| format!("{project_rel} is not valid JSON"))?;
    let legacy = j.get("emitLegacyScripts").and_then(|v| v.as_bool()) != Some(false);
    let mut g = Gen { root: root.to_path_buf(), budget: 200_000, legacy };
    let top = g.from_project(&file, None)?.ok_or_else(|| anyhow!("The project file has no \"tree\"."))?;
    Ok(Value::Object(top))
}

/// Number of instances, for the status line.
pub fn count_instances(node: &Value) -> usize {
    1 + node.get("children").and_then(|c| c.as_array()).map(|a| a.iter().map(count_instances).sum()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jsonc() {
        let v = parse_jsonc("{\n // c\n \"a\": [1, 2,], /* x */ \"b\": \"//no\",\n}").unwrap();
        assert_eq!(v["a"], json!([1, 2]));
        assert_eq!(v["b"], json!("//no"));
    }

    #[test]
    fn project() {
        let d = std::env::temp_dir().join(format!("umbra-sm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("src/shared")).unwrap();
        fs::create_dir_all(d.join("src/client")).unwrap();
        fs::create_dir_all(d.join("Packages/_Index/x")).unwrap();
        fs::write(d.join("src/shared/Util.luau"), "return {}").unwrap();
        fs::write(d.join("src/client/init.client.luau"), "").unwrap();
        fs::write(d.join("Packages/Scribe.lua"), "return require(script.Parent._Index.x)").unwrap();
        fs::write(
            d.join("default.project.json"),
            r#"{ "name": "p", "emitLegacyScripts": false, "tree": { "$className": "DataModel",
              "ReplicatedStorage": { "Shared": { "$path": "src/shared" }, "Packages": { "$path": "Packages" },
              "Client": { "$path": "src/client" }, }, } }"#,
        )
        .unwrap();
        let sm = generate(&d, "default.project.json").unwrap();
        let rs = &sm["children"][0];
        assert_eq!(rs["className"], "ReplicatedStorage");
        assert_eq!(rs["children"][0]["children"][0]["name"], "Util");
        assert_eq!(rs["children"][1]["children"][0]["name"], "Scribe");
        assert_eq!(rs["children"][2]["className"], "Script");
        assert!(count_instances(&sm) >= 6);
        let _ = fs::remove_dir_all(&d);
    }
}
