//! pesde support, ported from the Electron app's wally.js: the registry (search, package
//! details, READMEs), pesde.toml dependencies (read / add / remove, creating the file for a
//! Roblox + Rojo project the way `pesde init` does), and pesde's package-name rules.

use std::path::Path;

use anyhow::{Result, bail};
use serde_json::Value;

pub const INDEX: &str = "https://github.com/pesde-pkg/index";

fn api() -> String {
    std::env::var("UMBRA_PESDE_API").unwrap_or_else(|_| "https://registry.pesde.daimond113.com/v1".into())
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Names

/// A scope or name: `min`–32 characters of a-z, 0-9 and _, not only digits, no _ at either end.
pub fn part_error(part: &str, what: &str, min: usize) -> Option<String> {
    if part.len() < min || part.len() > 32 {
        return Some(format!("the {what} must be {min}-32 characters long"));
    }
    if !part.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Some(format!("the {what} can only use lowercase letters, digits and _"));
    }
    if part.chars().all(|c| c.is_ascii_digit()) {
        return Some(format!("the {what} can't be only digits"));
    }
    if part.starts_with('_') || part.ends_with('_') {
        return Some(format!("the {what} can't start or end with _"));
    }
    None
}

/// Why `scope/name` isn't a valid pesde package name, if it isn't.
pub fn name_error(full: &str) -> Option<String> {
    let Some((scope, name)) = full.split_once('/') else { return Some("it must look like scope/name".into()) };
    part_error(scope, "scope", 3).or_else(|| part_error(name, "name", 1))
}

/// Turns any text into a valid name part (lowercase, _ for separators).
pub fn sanitize(s: &str, min: usize) -> String {
    let mut out: String = s.to_lowercase().chars().map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { '_' }).collect();
    while out.contains("__") {
        out = out.replace("__", "_");
    }
    let mut out = out.trim_matches('_').chars().take(32).collect::<String>().trim_end_matches('_').to_string();
    if out.chars().all(|c| c.is_ascii_digit()) && !out.is_empty() {
        out = format!("p{out}");
    }
    while out.len() < min {
        out.push('x');
    }
    out
}

/// A valid replacement for an invalid project name (`local/<folder>` by default).
pub fn fixed_name(current: &str, folder: &str) -> String {
    let (scope, name) = current.split_once('/').unwrap_or(("", current));
    let scope = if scope.is_empty() { "local".to_string() } else { sanitize(scope, 3) };
    let name = if name.is_empty() { sanitize(folder, 1) } else { sanitize(name, 1) };
    format!("{scope}/{name}")
}

// ---------------------------------------------------------------------------------------------
// pesde.toml

#[derive(Clone, Debug, PartialEq)]
pub struct PesdeDep {
    pub alias: String,
    pub id: String,
    pub spec: String,
    pub target: String,
    pub section: String,
}

fn field(v: &str, key: &str) -> Option<String> {
    let re = regex::Regex::new(&format!(r#"\b{key}\s*=\s*"([^"]*)""#)).ok()?;
    re.captures(v).map(|c| c[1].to_string())
}

/// Dependencies in pesde.toml (registry ones: `alias = { name = "a/b", version = "^1" }`).
pub fn deps(text: &str) -> Vec<PesdeDep> {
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
        let alias = alias.trim().trim_matches('"');
        let Some(id) = field(rest, "name").or_else(|| field(rest, "wally")) else { continue };
        out.push(PesdeDep {
            alias: alias.to_string(),
            id: id.to_lowercase(),
            spec: field(rest, "version").unwrap_or_default(),
            target: field(rest, "target").unwrap_or_default(),
            section: section.clone(),
        });
    }
    out
}

fn project_name(root: &Path) -> String {
    format!("local/{}", sanitize(&root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "project".into()), 1))
}

/// What `pesde init` writes for a Roblox project that uses Rojo (pesde/scripts_rojo).
pub fn template(root: &Path) -> String {
    format!(
        r#"name = "{}"
version = "0.1.0"
private = true

[target]
environment = "roblox"

[scripts]
roblox_sync_config_generator = ".pesde/scripts/roblox_sync_config_generator.luau"
sourcemap_generator = ".pesde/scripts/sourcemap_generator.luau"

[indices]
default = "{INDEX}"

[engines]
pesde = "^0.7.0"
lune = "^0.10.2"

[dev_dependencies]
scripts = {{ name = "pesde/scripts_rojo", version = "^0.2.0", target = "lune" }}
rojo = {{ name = "pesde/rojo", version = "^7.5.1", target = "lune" }}

[dependencies]
"#,
        project_name(root)
    )
}

/// Adds or updates a dependency (creating pesde.toml if needed). Returns "added"/"updated".
pub fn add(root: &Path, id: &str, version: &str, target: &str, dev: bool) -> Result<&'static str> {
    let file = root.join("pesde.toml");
    let text = std::fs::read_to_string(&file).unwrap_or_else(|_| template(root));
    let id = id.to_lowercase();
    let spec = if version.starts_with(['^', '~', '=', '<', '>']) { version.to_string() } else { format!("^{version}") };
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let target_part = if target.is_empty() { String::new() } else { format!(", target = \"{target}\"") };
    let mention = |l: &str| field(l, "name").is_some_and(|n| n.to_lowercase() == id);
    let action;
    if let Some(i) = lines.iter().position(|l| mention(l)) {
        let alias = lines[i].split('=').next().unwrap_or("").trim().to_string();
        lines[i] = format!("{alias} = {{ name = \"{id}\", version = \"{spec}\"{target_part} }}");
        action = "updated";
    } else {
        let name = id.split_once('/').map(|(_, n)| n).unwrap_or(&id);
        let mut alias = name.to_string();
        let taken: Vec<String> = lines.iter().filter_map(|l| l.split_once('=').map(|(a, _)| a.trim().to_string())).collect();
        if taken.contains(&alias) {
            alias = format!("{}_{alias}", id.split('/').next().unwrap_or("dep"));
        }
        let header = if dev { "[dev_dependencies]" } else { "[dependencies]" };
        let h = match lines.iter().position(|l| l.trim() == header) {
            Some(h) => h,
            None => {
                while lines.last().is_some_and(|l| l.trim().is_empty()) {
                    lines.pop();
                }
                lines.push(String::new());
                lines.push(header.to_string());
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
        lines.insert(at, format!("{alias} = {{ name = \"{id}\", version = \"{spec}\"{target_part} }}"));
        action = "added";
    }
    let mut out = lines.join(eol);
    out.push_str(eol);
    std::fs::write(&file, out)?;
    Ok(action)
}

pub fn remove(root: &Path, id: &str) -> Result<()> {
    let file = root.join("pesde.toml");
    let text = std::fs::read_to_string(&file)?;
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let id = id.to_lowercase();
    let mut lines: Vec<&str> = text.lines().collect();
    let Some(i) = lines.iter().position(|l| field(l, "name").is_some_and(|n| n.to_lowercase() == id)) else {
        bail!("{id} isn't in pesde.toml")
    };
    lines.remove(i);
    let mut out = lines.join(eol);
    out.push_str(eol);
    std::fs::write(&file, out)?;
    Ok(())
}

/// The project name in pesde.toml if pesde would refuse it: (current, why, suggested fix).
pub fn bad_project_name(root: &Path) -> Option<(String, String, String)> {
    let text = std::fs::read_to_string(root.join("pesde.toml")).ok()?;
    let line = text.lines().take_while(|l| !l.trim_start().starts_with('[')).find(|l| l.trim_start().starts_with("name"))?;
    let name = field(line, "name")?;
    let why = name_error(&name)?;
    let folder = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    Some((name.clone(), why, fixed_name(&name, &folder)))
}

pub fn set_project_name(root: &Path, name: &str) -> Result<()> {
    let file = root.join("pesde.toml");
    let text = std::fs::read_to_string(&file)?;
    let re = regex::Regex::new(r#"(?m)^(name\s*=\s*)"[^"]*""#)?;
    std::fs::write(&file, re.replacen(&text, 1, format!("${{1}}\"{name}\"")).to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Registry

pub fn search(query: &str) -> Result<Vec<crate::workspace::PkgSummary>, String> {
    let url = format!("{}/search?query={}", api(), enc(query));
    let bytes = crate::tools::http_get(&url, &[]).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(v["data"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|p| crate::workspace::PkgSummary {
                    id: format!("pesde:{}", p["name"].as_str().unwrap_or("").to_lowercase()),
                    description: p["description"].as_str().unwrap_or("").to_string(),
                    latest: p["version"].as_str().unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default())
}

/// Every (version, target) of a package, newest first. `realm` holds the target.
pub fn parse_package(v: &Value) -> Vec<crate::workspace::PkgVersion> {
    let mut out = Vec::new();
    for (version, ver) in v["versions"].as_object().into_iter().flatten() {
        for (target, t) in ver["targets"].as_object().into_iter().flatten() {
            let mut deps = Vec::new();
            for (alias, d) in t["dependencies"].as_object().into_iter().flatten() {
                let (info, kind) = match d {
                    Value::Array(a) => {
                        (a.first().cloned().unwrap_or(Value::Null), a.get(1).and_then(Value::as_str).unwrap_or("standard").to_string())
                    }
                    other => (other.clone(), "standard".to_string()),
                };
                let id = info["name"].as_str().or(info["wally"].as_str()).unwrap_or("").to_lowercase();
                let group: &'static str = match kind.as_str() {
                    "dev" => "Dev",
                    "peer" => "Peer",
                    _ => "",
                };
                let prefix = if info["wally"].is_string() { "" } else { "pesde:" };
                deps.push((group, alias.clone(), format!("{prefix}{id}"), info["version"].as_str().unwrap_or("").to_string()));
            }
            out.push(crate::workspace::PkgVersion {
                version: version.clone(),
                realm: target.clone(),
                description: ver["description"].as_str().or(t["description"].as_str()).unwrap_or("").to_string(),
                license: t["license"].as_str().unwrap_or("").to_string(),
                authors: t["authors"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                    .unwrap_or_default(),
                homepage: None,
                repository: t["repository"].as_str().map(str::to_string),
                deps,
            });
        }
    }
    // Newest first; Roblox targets before others for the same version.
    out.sort_by(|a, b| {
        crate::workspace::cmp_pkg_version(&b.version, &a.version)
            .then_with(|| (!a.realm.starts_with("roblox")).cmp(&!b.realm.starts_with("roblox")))
    });
    out
}

pub fn metadata(id: &str) -> Result<Vec<crate::workspace::PkgVersion>, String> {
    let url = format!("{}/packages/{}", api(), enc(id));
    let bytes = crate::tools::http_get(&url, &[]).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let list = parse_package(&v);
    if list.is_empty() {
        return Err("package not found".into());
    }
    Ok(list)
}

pub fn readme(id: &str, version: &str, target: &str) -> Result<Option<String>, String> {
    let url = format!("{}/packages/{}/{}/{}/readme", api(), enc(id), enc(version), enc(if target.is_empty() { "roblox" } else { target }));
    match crate::tools::http_get(&url, &[]) {
        Ok(b) => Ok(Some(String::from_utf8_lossy(&b).to_string())),
        Err(e) if e.to_string().contains("404") => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn names() {
        assert_eq!(name_error("pesde/hello_world"), None);
        assert!(name_error("ab/x").unwrap().contains("scope"));
        assert!(name_error("mee/Bad-Name").unwrap().contains("lowercase"));
        assert!(name_error("mee/_x").unwrap().contains("start or end"));
        assert!(name_error("noslash").is_some());
        assert_eq!(fixed_name("My Game", "Brainrot Rush"), "local/my_game");
        assert_eq!(fixed_name("ab/Cool-Lib", "x"), "abx/cool_lib");
        assert_eq!(name_error(&fixed_name("", "123")), None);
    }

    #[::core::prelude::v1::test]
    fn toml_deps() {
        let d = std::env::temp_dir().join(format!("umbra-pesde-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(add(&d, "jiwonz/pathfs", "0.4.1", "luau", false).unwrap(), "added");
        assert_eq!(add(&d, "sleitnick/signal", "^2.0.0", "roblox", false).unwrap(), "added");
        assert_eq!(add(&d, "jiwonz/pathfs", "0.5.0", "luau", false).unwrap(), "updated");
        let text = std::fs::read_to_string(d.join("pesde.toml")).unwrap();
        assert!(text.starts_with(&format!("name = \"local/{}\"", sanitize(&d.file_name().unwrap().to_string_lossy(), 1))));
        let list = deps(&text);
        let mine: Vec<_> = list.iter().filter(|x| x.section == "dependencies").collect();
        assert_eq!(mine.len(), 2);
        assert_eq!((mine[0].alias.as_str(), mine[0].spec.as_str(), mine[0].target.as_str()), ("pathfs", "^0.5.0", "luau"));
        assert!(list.iter().any(|x| x.id == "pesde/scripts_rojo" && x.section == "dev_dependencies"));
        remove(&d, "jiwonz/pathfs").unwrap();
        assert!(deps(&std::fs::read_to_string(d.join("pesde.toml")).unwrap()).iter().all(|x| x.id != "jiwonz/pathfs"));
        set_project_name(&d, "BAD NAME").unwrap();
        let (cur, _, fix) = bad_project_name(&d).unwrap();
        assert_eq!((cur.as_str(), fix.as_str()), ("BAD NAME", "local/bad_name"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[::core::prelude::v1::test]
    fn registry_json() {
        let v: Value = serde_json::from_str(
            r#"{ "name": "a/b", "versions": {
                "1.0.0": { "description": "d1", "targets": { "roblox": { "published_at": "2024-01-01T00:00:00Z", "license": "MIT",
                    "dependencies": { "sig": [{ "name": "x/sig", "version": "^1.0.0", "target": "roblox" }, "standard"],
                                      "t": [{ "name": "x/tst", "version": "^2" }, "dev"] } } } },
                "1.2.0-rc.1": { "targets": { "luau": {} } },
                "1.1.0": { "targets": { "luau": {}, "roblox": {} } } } }"#,
        )
        .unwrap();
        let p = parse_package(&v);
        assert_eq!(
            p.iter().map(|x| (x.version.as_str(), x.realm.as_str())).collect::<Vec<_>>(),
            [("1.2.0-rc.1", "luau"), ("1.1.0", "roblox"), ("1.1.0", "luau"), ("1.0.0", "roblox")]
        );
        let last = &p[3];
        assert_eq!(last.license, "MIT");
        assert!(last.deps.iter().any(|d| d.0 == "Dev" && d.2 == "pesde:x/tst"));
    }
}
