//! Rojo project file helpers, ported from the Electron app's rojo.js and wally.js:
//! Umbra's project formatting, its starting layout, and mapping package folders.

use std::path::Path;

use anyhow::{Context as _, Result, bail};
use serde_json::{Map, Value, json};

use crate::sourcemap::parse_jsonc;

/// Writes a project file the way Umbra does: instances get a blank line between them, short
/// arrays of plain values stay on one line.
pub fn format_project(proj: &Value, ind: &str, eol: &str) -> String {
    fn ser(v: &Value, depth: usize, is_instance: bool, ind: &str, eol: &str) -> String {
        let pad = ind.repeat(depth + 1);
        let end = ind.repeat(depth);
        match v {
            Value::Array(a) if !a.is_empty() && a.len() <= 12 && a.iter().all(|x| !x.is_object() && !x.is_array()) => {
                format!("[{}]", a.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", "))
            }
            Value::Array(a) if a.is_empty() => "[]".into(),
            Value::Array(a) => {
                let items: Vec<String> = a.iter().map(|x| format!("{pad}{}", ser(x, depth + 1, false, ind, eol))).collect();
                format!("[{eol}{}{eol}{end}]", items.join(&format!(",{eol}")))
            }
            Value::Object(o) if o.is_empty() => "{}".into(),
            Value::Object(o) => {
                let items: Vec<String> = o
                    .iter()
                    .enumerate()
                    .map(|(i, (k, c))| {
                        let child_instance = if is_instance { !k.starts_with('$') } else { depth == 0 && k == "tree" };
                        let blank = is_instance && i > 0 && !k.starts_with('$') && c.is_object();
                        format!(
                            "{}{pad}{}: {}",
                            if blank { eol } else { "" },
                            Value::String(k.clone()),
                            ser(c, depth + 1, child_instance, ind, eol)
                        )
                    })
                    .collect();
                format!("{{{eol}{}{eol}{end}}}", items.join(&format!(",{eol}")))
            }
            other => other.to_string(),
        }
    }
    ser(proj, 0, false, ind, eol) + eol
}

/// The indentation and line ending a file already uses.
pub fn style_of(text: &str) -> (String, &'static str) {
    let ind = text
        .lines()
        .skip(1)
        .find_map(|l| {
            let t = l.trim_start_matches([' ', '\t']);
            (t.starts_with('"') && t.len() < l.len()).then(|| l[..l.len() - t.len()].to_string())
        })
        .unwrap_or_else(|| "  ".into());
    (ind, if text.contains("\r\n") { "\r\n" } else { "\n" })
}

/// Umbra's starting layout: shared and client code both live in ReplicatedStorage. The client
/// folder is a Script with RunContext = Client, and `"emitLegacyScripts": false` makes Rojo create
/// `init.client.luau` as that Script. Packages is added once there's a Packages folder.
pub fn apply_umbra_layout(proj: &Value, has_packages: bool) -> Value {
    let mut proj = proj.clone();
    let tree = proj.get("tree").and_then(Value::as_object).cloned().unwrap_or_else(|| {
        let mut m = Map::new();
        m.insert("$className".into(), json!("DataModel"));
        m
    });
    let old = tree.get("ReplicatedStorage").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut rs = Map::new();
    for (k, v) in &old {
        if k.starts_with('$') {
            rs.insert(k.clone(), v.clone());
        }
    }
    rs.insert("Shared".into(), json!({ "$path": "src/shared", "$ignoreUnknownInstances": true }));
    if has_packages {
        rs.insert("Packages".into(), json!({ "$path": "Packages", "$ignoreUnknownInstances": true }));
    }
    rs.insert(
        "Client".into(),
        json!({ "$path": "src/client", "$ignoreUnknownInstances": true, "$properties": { "RunContext": { "Enum": 2 } } }),
    );
    for (k, v) in &old {
        if !rs.contains_key(k) {
            rs.insert(k.clone(), v.clone());
        }
    }
    // The client folder moved out of StarterPlayerScripts.
    let mut tree = tree;
    if let Some(Value::Object(sp)) = tree.get_mut("StarterPlayer") {
        let mut drop_sps = false;
        if let Some(Value::Object(sps)) = sp.get_mut("StarterPlayerScripts") {
            let is_client = sps
                .get("Client")
                .and_then(|c| c.get("$path"))
                .and_then(Value::as_str)
                .is_some_and(|p| p.trim_end_matches('/') == "src/client");
            if is_client {
                sps.remove("Client");
                drop_sps = sps.keys().all(|k| k.starts_with('$') && k != "$path");
            }
        }
        if drop_sps {
            sp.remove("StarterPlayerScripts");
        }
    }
    let sp_empty =
        tree.get("StarterPlayer").and_then(Value::as_object).is_some_and(|sp| sp.keys().all(|k| k.starts_with('$') && k != "$path"));
    if sp_empty {
        tree.remove("StarterPlayer");
    }
    let mut t = Map::new();
    for (k, v) in &tree {
        if k.starts_with('$') {
            t.insert(k.clone(), v.clone());
        }
    }
    if !tree.contains_key("ReplicatedStorage") {
        t.insert("ReplicatedStorage".into(), Value::Object(rs.clone()));
    }
    for (k, v) in &tree {
        if !k.starts_with('$') {
            t.insert(k.clone(), if k == "ReplicatedStorage" { Value::Object(rs.clone()) } else { v.clone() });
        }
    }
    let obj = proj.as_object_mut().expect("project is an object");
    let mut out = Map::new();
    if !obj.contains_key("tree") {
        obj.insert("tree".into(), Value::Null);
    }
    for (k, v) in obj.iter() {
        if k == "tree" {
            if !obj.contains_key("emitLegacyScripts") {
                out.insert("emitLegacyScripts".into(), json!(false));
            }
            out.insert("tree".into(), Value::Object(t.clone()));
        } else if k == "emitLegacyScripts" {
            out.insert(k.clone(), json!(false));
        } else {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

/// Rewrites `default.project.json` in `root` with Umbra's layout (after `rojo init`).
pub fn umbra_layout_file(root: &Path) -> Result<()> {
    let file = root.join("default.project.json");
    let text = std::fs::read_to_string(&file).context("default.project.json")?;
    let proj = parse_jsonc(&text)?;
    let out = apply_umbra_layout(&proj, root.join("Packages").is_dir());
    let (ind, eol) = style_of(&text);
    std::fs::write(&file, format_project(&out, &ind, eol))?;
    Ok(())
}

const PACKAGE_FOLDERS: &[(&str, &[&str])] = &[
    ("Packages", &["ReplicatedStorage", "Packages"]),
    ("ServerPackages", &["ServerScriptService", "ServerPackages"]),
    ("DevPackages", &["ReplicatedStorage", "DevPackages"]),
    // pesde
    ("roblox_packages", &["ReplicatedStorage", "Packages"]),
    ("roblox_server_packages", &["ServerScriptService", "ServerPackages"]),
];

/// After `wally install`: adds Packages / ServerPackages / DevPackages to the project if
/// nothing syncs them yet (Packages goes right after Shared). Returns what was added.
pub fn map_packages(root: &Path) -> Result<Vec<String>> {
    let Some(name) = crate::lsp::project_file(root) else { return Ok(vec![]) };
    let file = root.join(&name);
    let text = std::fs::read_to_string(&file)?;
    let mut proj = parse_jsonc(&text).context("the project file is not valid JSON")?;
    let Some(tree) = proj.get_mut("tree").and_then(Value::as_object_mut) else { return Ok(vec![]) };
    if tree.contains_key("$path") || tree.get("$className").and_then(Value::as_str).is_some_and(|c| c != "DataModel") {
        return Ok(vec![]);
    }
    fn synced(v: &Value, out: &mut Vec<String>, depth: usize) {
        if depth > 20 {
            return;
        }
        if let Some(o) = v.as_object() {
            if let Some(p) = o.get("$path").and_then(Value::as_str) {
                out.push(p.replace('\\', "/").trim_start_matches("./").trim_end_matches('/').to_string());
            }
            for (k, c) in o {
                if !k.starts_with('$') {
                    synced(c, out, depth + 1);
                }
            }
        }
    }
    let mut already = Vec::new();
    synced(&Value::Object(tree.clone()), &mut already, 0);
    let mut added = Vec::new();
    for (dir, path) in PACKAGE_FOLDERS {
        if !root.join(dir).is_dir() || already.iter().any(|p| p == dir) {
            continue;
        }
        let entry = json!({ "$path": dir, "$ignoreUnknownInstances": true });
        if !place(tree, path, 0, entry) {
            continue;
        }
        added.push(path.join("."));
    }
    if added.is_empty() {
        return Ok(added);
    }
    let (ind, eol) = style_of(&text);
    let mut out = format_project(&proj, &ind, eol);
    if !text.ends_with('\n') {
        out = out.trim_end_matches(['\r', '\n']).to_string();
    }
    std::fs::write(&file, out)?;
    Ok(added)
}

/// Puts `entry` at `path` (creating services/folders on the way); next to Shared when there is one.
fn place(node: &mut Map<String, Value>, path: &[&str], depth: usize, entry: Value) -> bool {
    let seg = path[0];
    if path.len() > 1 {
        let child = node.entry(seg.to_string()).or_insert_with(|| json!({ "$className": if depth == 0 { seg } else { "Folder" } }));
        return match child.as_object_mut() {
            Some(o) => place(o, &path[1..], depth + 1, entry),
            None => false,
        };
    }
    if node.contains_key(seg) {
        return false;
    }
    if node.contains_key("Shared") {
        let old = std::mem::take(node);
        for (k, v) in old {
            let shared = k == "Shared";
            node.insert(k, v);
            if shared {
                node.insert(seg.into(), entry.clone());
            }
        }
    } else {
        node.insert(seg.into(), entry);
    }
    true
}

// ---------------------------------------------------------------------------------------------
// wally.toml

pub fn alias_for(name: &str) -> String {
    let a: String = name
        .split(['-', '_'])
        .filter(|p| !p.is_empty())
        .map(|p| {
            let mut c = p.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect();
    if a.is_empty() { name.to_string() } else { a }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WallyDep {
    pub alias: String,
    pub id: String,
    pub spec: String,
    pub section: String,
}

/// Dependencies listed in wally.toml.
pub fn wally_deps(text: &str) -> Vec<WallyDep> {
    let mut out = Vec::new();
    let mut section = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') && t.ends_with(']') {
            section = t[1..t.len() - 1].trim().to_string();
            continue;
        }
        if !section.ends_with("dependencies") {
            continue;
        }
        let Some((alias, rest)) = t.split_once('=') else { continue };
        let alias = alias.trim();
        let val = rest.trim().trim_matches('"');
        if let Some((id, spec)) = val.split_once('@') {
            if !alias.is_empty() && alias.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
                out.push(WallyDep { alias: alias.into(), id: id.to_lowercase(), spec: spec.into(), section: section.clone() });
            }
        }
    }
    out
}

fn line_mentions(line: &str, id: &str) -> bool {
    let l = line.to_lowercase();
    l.split_once('=').is_some_and(|(_, v)| v.trim().trim_start_matches('"').starts_with(&format!("{id}@")))
}

/// Adds or updates `id@version` in wally.toml (creating it if needed). Returns "added"/"updated".
pub fn wally_add(root: &Path, id: &str, version: &str, realm: Option<&str>, dev: bool) -> Result<&'static str> {
    let file = root.join("wally.toml");
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(_) => {
            let proj: String = root
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
                .collect();
            let proj = proj.trim_matches('-');
            format!(
                "[package]\nname = \"me/{}\"\nversion = \"0.1.0\"\nregistry = \"https://github.com/UpliftGames/wally-index\"\nrealm = \"shared\"\n\n[dependencies]\n",
                if proj.is_empty() { "project" } else { proj }
            )
        }
    };
    let id = id.to_lowercase();
    let section = if dev {
        "dev-dependencies"
    } else if realm == Some("server") {
        "server-dependencies"
    } else {
        "dependencies"
    };
    let name = id.split_once('/').map(|(_, n)| n).unwrap_or(&id);
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let action;
    if let Some(i) = lines.iter().position(|l| line_mentions(l, &id)) {
        let alias = lines[i].split('=').next().unwrap_or("").trim().to_string();
        lines[i] = format!("{alias} = \"{id}@{version}\"");
        action = "updated";
    } else {
        let mut alias = alias_for(name);
        let taken: Vec<String> = lines.iter().filter_map(|l| l.split_once('=').map(|(a, _)| a.trim().to_string())).collect();
        if taken.contains(&alias) {
            alias = alias_for(id.split('/').next().unwrap_or("")) + &alias;
        }
        let header = format!("[{section}]");
        let h = match lines.iter().position(|l| l.trim() == header) {
            Some(h) => h,
            None => {
                while lines.last().is_some_and(|l| l.trim().is_empty()) {
                    lines.pop();
                }
                lines.push(String::new());
                lines.push(header);
                lines.len() - 1
            }
        };
        let mut end = h + 1;
        while end < lines.len() && !lines[end].trim_start().starts_with('[') {
            end += 1;
        }
        let mut at = end;
        while at > h + 1 && lines[at - 1].trim().is_empty() {
            at -= 1;
        }
        lines.insert(at, format!("{alias} = \"{id}@{version}\""));
        action = "added";
    }
    let mut out = lines.join(eol);
    out.push_str(eol);
    std::fs::write(&file, out)?;
    Ok(action)
}

pub fn wally_remove(root: &Path, id: &str) -> Result<()> {
    let file = root.join("wally.toml");
    let text = std::fs::read_to_string(&file)?;
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let id = id.to_lowercase();
    let mut lines: Vec<&str> = text.lines().collect();
    let Some(i) = lines.iter().position(|l| line_mentions(l, &id)) else { bail!("{id} isn't in wally.toml") };
    lines.remove(i);
    let mut out = lines.join(eol);
    out.push_str(eol);
    std::fs::write(&file, out)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout() {
        let init = parse_jsonc(
            r#"{ "name": "x", "tree": { "$className": "DataModel",
              "ReplicatedStorage": { "Shared": { "$path": "src/shared" } },
              "ServerScriptService": { "Server": { "$path": "src/server" } },
              "StarterPlayer": { "StarterPlayerScripts": { "Client": { "$path": "src/client" } } } } }"#,
        )
        .unwrap();
        let out = apply_umbra_layout(&init, false);
        assert_eq!(out["emitLegacyScripts"], json!(false));
        let rs: Vec<&String> = out["tree"]["ReplicatedStorage"].as_object().unwrap().keys().collect();
        assert_eq!(rs, ["Shared", "Client"]);
        assert!(out["tree"].get("StarterPlayer").is_none());
        let keys: Vec<&String> = out.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["name", "emitLegacyScripts", "tree"]);
        let text = format_project(&out, "  ", "\n");
        assert!(text.contains("\"RunContext\": {\n"));
        assert!(text.contains("\n\n    \"ServerScriptService\""));
    }

    #[test]
    fn packages_after_shared() {
        let d = std::env::temp_dir().join(format!("umbra-proj-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("Packages")).unwrap();
        std::fs::write(
            d.join("default.project.json"),
            "{\n  \"name\": \"x\",\n  \"tree\": {\n    \"$className\": \"DataModel\",\n    \"ReplicatedStorage\": {\n      \"Shared\": { \"$path\": \"src/shared\" },\n      \"Client\": { \"$path\": \"src/client\" }\n    }\n  }\n}\n",
        )
        .unwrap();
        assert_eq!(map_packages(&d).unwrap(), ["ReplicatedStorage.Packages"]);
        let v = parse_jsonc(&std::fs::read_to_string(d.join("default.project.json")).unwrap()).unwrap();
        let rs: Vec<&String> = v["tree"]["ReplicatedStorage"].as_object().unwrap().keys().collect();
        assert_eq!(rs, ["Shared", "Packages", "Client"]);
        assert!(map_packages(&d).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn wally_toml() {
        let d = std::env::temp_dir().join(format!("umbra-wally-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(wally_add(&d, "sleitnick/signal", "2.0.1", Some("shared"), false).unwrap(), "added");
        assert_eq!(wally_add(&d, "evaera/promise", "4.0.0", None, false).unwrap(), "added");
        assert_eq!(wally_add(&d, "sleitnick/signal", "2.0.3", None, false).unwrap(), "updated");
        assert_eq!(wally_add(&d, "x/data-store", "1.0.0", Some("server"), false).unwrap(), "added");
        let text = std::fs::read_to_string(d.join("wally.toml")).unwrap();
        let deps = wally_deps(&text);
        assert_eq!(deps.len(), 3);
        assert_eq!(deps[0].alias, "Signal");
        assert_eq!(deps[0].spec, "2.0.3");
        assert_eq!(deps[2].alias, "DataStore");
        assert_eq!(deps[2].section, "server-dependencies");
        wally_remove(&d, "evaera/promise").unwrap();
        assert_eq!(wally_deps(&std::fs::read_to_string(d.join("wally.toml")).unwrap()).len(), 2);
        let _ = std::fs::remove_dir_all(&d);
    }
}
