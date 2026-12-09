//! Package authoring, ported from the Electron app's publish.js: make a new Wally and/or pesde
//! package that's ready to publish, then check it, bump its version, sign in and publish.
//!
//! Wally: wally.toml ([package] name / version / registry / realm…) + default.project.json.
//! pesde: pesde.toml (name, version, includes, [target] roblox + lib + build_files, Rojo
//! scripts). default.project.json must not be in pesde's `includes`.

use std::{collections::BTreeMap, path::Path, sync::LazyLock};

use serde_json::{Value, json};

use crate::pesde;

pub const WALLY_INDEX: &str = "https://github.com/UpliftGames/wally-index";
static LICENSES: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| serde_json::from_str(include_str!("licenses.json")).unwrap());

pub fn license_names() -> Vec<&'static str> {
    vec!["MIT", "ISC", "Unlicense", "Apache-2.0", "MPL-2.0"]
}

pub fn pascal(s: &str) -> String {
    let p: String = s
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_ascii_uppercase().to_string() + c.as_str()).unwrap_or_default()
        })
        .collect();
    if p.is_empty() { "Package".into() } else { p }
}

pub fn to_wally(s: &str) -> String {
    s.to_lowercase().replace('_', "-")
}

pub fn to_pesde(s: &str) -> String {
    s.to_lowercase().replace('-', "_")
}

pub fn wally_error(part: &str, what: &str) -> Option<String> {
    if part.is_empty() {
        return Some(format!("the {what} is empty"));
    }
    if part.len() > 64 {
        return Some(format!("the {what} must be 64 characters or fewer"));
    }
    if !part.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Some(format!("the {what} can only use lowercase letters, digits and -"));
    }
    None
}

fn semver_ok(v: &str) -> bool {
    static RE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$").unwrap());
    RE.is_match(v)
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().to_string() + c.as_str()).unwrap_or_default()
}

fn tq(s: &str) -> String {
    serde_json::to_string(s).unwrap()
}

/// The New Package form.
#[derive(Clone, Debug, PartialEq)]
pub struct Form {
    /// "both", "wally" or "pesde".
    pub registries: String,
    pub scope: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub license: String,
    pub authors: String,
    pub repository: String,
    /// "shared" or "server".
    pub realm: String,
    /// Create a new folder (in `parent`) rather than writing into the open folder.
    pub new_folder: bool,
    pub parent: Option<std::path::PathBuf>,
    pub git: bool,
    pub install: bool,
}

impl Default for Form {
    fn default() -> Self {
        Self {
            registries: "both".into(),
            scope: String::new(),
            name: String::new(),
            version: "0.1.0".into(),
            description: String::new(),
            license: "MIT".into(),
            authors: String::new(),
            repository: String::new(),
            realm: "shared".into(),
            new_folder: true,
            parent: None,
            git: true,
            install: true,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Derived {
    pub wally: bool,
    pub pesde: bool,
    pub wally_id: String,
    pub pesde_id: String,
    pub folder: String,
    pub module: String,
    pub errors: BTreeMap<&'static str, String>,
}

impl Form {
    pub fn derived(&self) -> Derived {
        let wally = self.registries != "pesde";
        let pesde = self.registries != "wally";
        let (ws, wn) = (to_wally(&self.scope), to_wally(&self.name));
        let (ps, pn) = (to_pesde(&self.scope), to_pesde(&self.name));
        let mut errors = BTreeMap::new();
        if self.scope.is_empty() {
            errors.insert("scope", "Required: use your GitHub username (the first person to publish a scope owns it).".to_string());
        } else if let Some(e) =
            wally.then(|| wally_error(&ws, "scope")).flatten().or_else(|| pesde.then(|| pesde::part_error(&ps, "scope", 3)).flatten())
        {
            errors.insert("scope", format!("{}{}.", cap(&e), if pesde { " (pesde)" } else { "" }));
        }
        if self.name.is_empty() {
            errors.insert("name", "Required.".to_string());
        } else if let Some(e) =
            wally.then(|| wally_error(&wn, "name")).flatten().or_else(|| pesde.then(|| pesde::part_error(&pn, "name", 1)).flatten())
        {
            errors.insert("name", format!("{}.", cap(&e)));
        }
        if !semver_ok(&self.version) {
            errors.insert("version", "Use a version like 0.1.0.".into());
        }
        if self.new_folder && self.parent.is_none() {
            errors.insert("parent", "Choose where to create the package folder.".into());
        }
        if !self.repository.is_empty() && !self.repository.starts_with("http://") && !self.repository.starts_with("https://") {
            errors.insert("repository", "Use a full URL (https://…).".into());
        }
        let folder = if wn.is_empty() { "my-package".into() } else { wn.clone() };
        Derived {
            wally,
            pesde,
            wally_id: format!("{}/{}", if ws.is_empty() { "scope" } else { &ws }, if wn.is_empty() { "name" } else { &wn }),
            pesde_id: format!("{}/{}", if ps.is_empty() { "scope" } else { &ps }, if pn.is_empty() { "name" } else { &pn }),
            folder,
            module: pascal(if self.name.is_empty() { "my package" } else { &self.name }),
            errors,
        }
    }

    pub fn authors_list(&self) -> Vec<String> {
        self.authors.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    }

    /// Every file of the new package: (relative path, text), in display order.
    pub fn files(&self, year: i32) -> Vec<(String, String)> {
        let d = self.derived();
        let authors = self.authors_list();
        let who = authors
            .first()
            .map(|a| a.split('<').next().unwrap_or(a).trim().to_string())
            .unwrap_or_else(|| if self.scope.is_empty() { "the authors".into() } else { self.scope.clone() });
        let shown = if self.name.is_empty() { "my-package" } else { &self.name };
        let m = &d.module;
        let mut out: Vec<(String, String)> = Vec::new();
        let tick = "`";
        out.push((
            "src/init.luau".into(),
            format!(
                "--!strict\n--[[\n\t{shown}{}\n]]\n\nlocal {m} = {{}}\n\n--[=[\n\tReturns a greeting. Replace this with your package's API.\n\n\t```lua\n\tprint({m}.greet(\"Builderman\")) --> Hello, Builderman!\n\t```\n]=]\nfunction {m}.greet(name: string): string\n\treturn {tick}Hello, {{name}}!{tick}\nend\n\nreturn {m}\n",
                if self.description.is_empty() { String::new() } else { format!(" — {}", self.description) }
            ),
        ));
        let mut installs = Vec::new();
        if d.wally {
            installs.push(format!(
                "### Wally\n\nAdd it to the `[dependencies]` of your `wally.toml`:\n\n```toml\n{m} = \"{}@{}\"\n```\n\nthen run `wally install`.",
                d.wally_id, self.version
            ));
        }
        if d.pesde {
            installs.push(format!("### pesde\n\n```sh\npesde add {}\npesde install\n```", d.pesde_id));
        }
        let req = if d.wally { m.clone() } else { d.pesde_id.split('/').nth(1).unwrap_or("name").to_string() };
        out.push((
            "README.md".into(),
            format!(
                "# {shown}\n\n{}\n\n## Installation\n\n{}\n\n## Usage\n\n```lua\nlocal ReplicatedStorage = game:GetService(\"ReplicatedStorage\")\nlocal {m} = require(ReplicatedStorage.Packages.{req})\n\nprint({m}.greet(\"Builderman\"))\n```\n\n## License\n\n{}\n",
                if self.description.is_empty() { "A Roblox package." } else { &self.description },
                installs.join("\n\n"),
                self.license
            ),
        ));
        if let Some(l) = LICENSES.get(&self.license) {
            out.push(("LICENSE".into(), l.replace("{year}", &year.to_string()).replace("{who}", &who)));
        }
        out.push((
            ".gitignore".into(),
            [
                "# installed packages",
                "Packages/",
                "ServerPackages/",
                "DevPackages/",
                "roblox_packages/",
                "roblox_server_packages/",
                "lune_packages/",
                "luau_packages/",
                "",
                "# Rojo / Studio",
                "sourcemap.json",
                "*.rbxl",
                "*.rbxlx",
                "*.rbxl.lock",
                "*.rbxlx.lock",
                "",
                "# OS",
                ".DS_Store",
                "Thumbs.db",
                "",
            ]
            .join("\n"),
        ));
        // A place to try the package in Studio with Rojo (not part of the published package).
        let dev = json!({ "name": format!("{}-dev", d.folder), "tree": { "$className": "DataModel", "ReplicatedStorage": { m.clone(): { "$path": "src" } } } });
        out.push(("dev.project.json".into(), format!("{}\n", crate::project::format_project(&dev, "\t", "\n"))));
        let authors_toml = authors.iter().map(|a| tq(a)).collect::<Vec<_>>().join(", ");
        if d.wally {
            let mut exclude = vec!["dev.project.json"];
            if d.pesde {
                exclude.extend([
                    "pesde.toml",
                    "pesde.lock",
                    ".pesde",
                    "roblox_packages",
                    "roblox_server_packages",
                    "lune_packages",
                    "luau_packages",
                ]);
            }
            exclude.push("node_modules");
            let mut lines = vec![
                "[package]".to_string(),
                format!("name = {}", tq(&d.wally_id)),
                format!("version = {}", tq(&self.version)),
                format!("registry = {}", tq(WALLY_INDEX)),
                format!("realm = {}", tq(&self.realm)),
            ];
            if !self.description.is_empty() {
                lines.push(format!("description = {}", tq(&self.description)));
            }
            if !self.license.is_empty() {
                lines.push(format!("license = {}", tq(&self.license)));
            }
            lines.push(format!("authors = [{authors_toml}]"));
            if !self.repository.is_empty() {
                lines.push(format!("repository = {}", tq(&self.repository)));
            }
            lines.push(format!("exclude = [{}]", exclude.iter().map(|e| tq(e)).collect::<Vec<_>>().join(", ")));
            lines.extend(["".into(), "[dependencies]".into(), "".into()]);
            out.push(("wally.toml".into(), lines.join("\n")));
            let dp = json!({ "name": to_wally(&self.name), "tree": { "$path": "src" } });
            out.push(("default.project.json".into(), format!("{}\n", crate::project::format_project(&dp, "\t", "\n"))));
        }
        if d.pesde {
            let mut lines = vec![format!("name = {}", tq(&d.pesde_id)), format!("version = {}", tq(&self.version))];
            if !self.description.is_empty() {
                lines.push(format!("description = {}", tq(&self.description)));
            }
            if !self.license.is_empty() {
                lines.push(format!("license = {}", tq(&self.license)));
            }
            lines.push(format!("authors = [{authors_toml}]"));
            if !self.repository.is_empty() {
                lines.push(format!("repository = {}", tq(&self.repository)));
            }
            lines.push(r#"includes = ["pesde.toml", "README.md", "LICENSE", "src/**/*.luau", "src/**/*.lua"]"#.into());
            lines.extend([
                String::new(),
                "[target]".into(),
                format!("environment = {}", tq(if self.realm == "server" { "roblox_server" } else { "roblox" })),
                r#"lib = "src/init.luau""#.into(),
                r#"build_files = ["src"]"#.into(),
                String::new(),
                "[indices]".into(),
                format!("default = {}", tq(pesde::INDEX)),
                String::new(),
                "[scripts]".into(),
                r#"roblox_sync_config_generator = ".pesde/scripts/roblox_sync_config_generator.luau""#.into(),
                r#"sourcemap_generator = ".pesde/scripts/sourcemap_generator.luau""#.into(),
                String::new(),
                "[engines]".into(),
                r#"pesde = "^0.7.0""#.into(),
                r#"lune = "^0.10.2""#.into(),
                String::new(),
                "[dev_dependencies]".into(),
                r#"scripts = { name = "pesde/scripts_rojo", version = "^0.2.0", target = "lune" }"#.into(),
                r#"rojo = { name = "pesde/rojo", version = "^7.5.1", target = "lune" }"#.into(),
                String::new(),
                "[dependencies]".into(),
                String::new(),
            ]);
            out.push(("pesde.toml".into(), lines.join("\n")));
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------
// Publishing checks

/// Tiny TOML reader for the keys we need: section → key → value (strings, string arrays, bools).
pub fn read_toml(text: &str) -> BTreeMap<String, BTreeMap<String, Value>> {
    let mut out: BTreeMap<String, BTreeMap<String, Value>> = BTreeMap::new();
    out.insert(String::new(), BTreeMap::new());
    let mut sec = String::new();
    static KV: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"^("?[\w.-]+"?)\s*=\s*(.+)$"#).unwrap());
    static STR: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#""((?:[^"\\]|\\.)*)""#).unwrap());
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') && !line.contains('=') {
            sec = line[1..line.len() - 1].trim().replace('"', "");
            out.entry(sec.clone()).or_default();
            continue;
        }
        let Some(c) = KV.captures(line) else { continue };
        let key = c[1].replace('"', "");
        let v = c[2].trim();
        let val = if v.starts_with('"') {
            STR.captures(v)
                .map(|m| serde_json::from_str::<String>(&format!("\"{}\"", &m[1])).unwrap_or_else(|_| m[1].to_string()))
                .map(Value::String)
                .unwrap_or(Value::Null)
        } else if v.starts_with('[') {
            Value::Array(STR.captures_iter(v).map(|m| Value::String(m[1].to_string())).collect())
        } else if v == "true" || v == "false" {
            Value::Bool(v == "true")
        } else {
            Value::String(v.to_string())
        };
        out.entry(sec.clone()).or_default().insert(key, val);
    }
    out
}

#[derive(Clone, Debug, PartialEq)]
pub enum Level {
    Ok,
    Warn,
    Error,
}

#[derive(Clone, Debug)]
pub struct Check {
    pub level: Level,
    pub text: String,
}

#[derive(Clone, Debug, Default)]
pub struct Report {
    pub name: String,
    pub version: String,
    pub checks: Vec<Check>,
}

impl Report {
    pub fn ok(&self) -> bool {
        self.checks.iter().all(|c| c.level != Level::Error)
    }
    fn add(&mut self, ok: bool, text: impl Into<String>, fail: Level) {
        self.checks.push(Check { level: if ok { Level::Ok } else { fail }, text: text.into() });
    }
}

fn s(map: &BTreeMap<String, Value>, k: &str) -> String {
    map.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn arr(map: &BTreeMap<String, Value>, k: &str) -> Vec<String> {
    map.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// Static checks for publishing, per registry: (wally, pesde).
pub fn inspect(root: &Path) -> (Option<Report>, Option<Report>) {
    let wally = std::fs::read_to_string(root.join("wally.toml")).ok().map(|text| {
        let t = read_toml(&text);
        let p = t.get("package").cloned().unwrap_or_default();
        let mut r = Report { name: s(&p, "name"), version: s(&p, "version"), checks: vec![] };
        let (scope, name) = r.name.split_once('/').unwrap_or(("", ""));
        let err = wally_error(scope, "scope").or_else(|| wally_error(name, "name"));
        r.add(
            !r.name.is_empty() && err.is_none(),
            if r.name.is_empty() {
                "wally.toml has no [package] name".to_string()
            } else {
                format!("Name {}{}", r.name, err.map(|e| format!(": {e}")).unwrap_or_default())
            },
            Level::Error,
        );
        r.add(semver_ok(&r.version), format!("Version {}", if r.version.is_empty() { "(missing)" } else { &r.version }), Level::Error);
        r.add(
            !s(&p, "registry").is_empty(),
            if s(&p, "registry").is_empty() { "registry is missing" } else { "Registry set" },
            Level::Error,
        );
        let realm = s(&p, "realm");
        r.add(
            ["shared", "server", "dev"].contains(&realm.as_str()),
            format!("Realm {}", if realm.is_empty() { "(missing)" } else { &realm }),
            Level::Error,
        );
        let private = p.get("private").and_then(Value::as_bool) == Some(true);
        r.add(!private, if private { "private = true: Wally refuses to publish private packages" } else { "Not private" }, Level::Error);
        let pj_ok = std::fs::read_to_string(root.join("default.project.json"))
            .ok()
            .and_then(|t| crate::sourcemap::parse_jsonc(&t).ok())
            .is_some_and(|j| {
                j["tree"].get("$path").is_some() || j["tree"].as_object().is_some_and(|o| o.keys().any(|k| !k.starts_with('$')))
            });
        r.add(
            pj_ok,
            if pj_ok {
                "default.project.json maps the package"
            } else {
                "default.project.json is missing or has no tree: Wally packages need one ({\"tree\": {\"$path\": \"src\"}})"
            },
            Level::Error,
        );
        let desc = s(&p, "description");
        r.add(!desc.is_empty(), if desc.is_empty() { "No description (shown on wally.run)" } else { "Description" }, Level::Warn);
        let lic = s(&p, "license");
        r.add(!lic.is_empty(), if lic.is_empty() { "No license".to_string() } else { format!("License {lic}") }, Level::Warn);
        r.add(root.join("README.md").exists(), "README.md", Level::Warn);
        r
    });
    let pesde = std::fs::read_to_string(root.join("pesde.toml")).ok().map(|text| {
        let t = read_toml(&text);
        let top = t.get("").cloned().unwrap_or_default();
        let target = t.get("target").cloned().unwrap_or_default();
        let mut r = Report { name: s(&top, "name"), version: s(&top, "version"), checks: vec![] };
        let err = if r.name.is_empty() { Some("missing".to_string()) } else { pesde::name_error(&r.name) };
        r.add(
            err.is_none(),
            if r.name.is_empty() {
                "pesde.toml has no name".to_string()
            } else {
                format!("Name {}{}", r.name, err.map(|e| format!(": {e}")).unwrap_or_default())
            },
            Level::Error,
        );
        r.add(semver_ok(&r.version), format!("Version {}", if r.version.is_empty() { "(missing)" } else { &r.version }), Level::Error);
        let private = top.get("private").and_then(Value::as_bool) == Some(true);
        r.add(!private, if private { "private = true: pesde refuses to publish private packages" } else { "Not private" }, Level::Error);
        let env = s(&target, "environment");
        r.add(!env.is_empty(), if env.is_empty() { "No [target] environment".to_string() } else { format!("Target {env}") }, Level::Error);
        let lib = s(&target, "lib");
        let lib_ok = !lib.is_empty() && root.join(&lib).exists();
        r.add(
            lib_ok,
            if lib.is_empty() {
                "No [target] lib: set lib = \"src/init.luau\"".to_string()
            } else {
                format!("Library {lib}{}", if root.join(&lib).exists() { "" } else { ": file not found" })
            },
            Level::Error,
        );
        let includes = arr(&top, "includes");
        r.add(
            !includes.is_empty(),
            if includes.is_empty() {
                "No includes: list the files to publish (e.g. \"src/**/*.luau\")".to_string()
            } else {
                format!("Includes {} pattern{}", includes.len(), if includes.len() > 1 { "s" } else { "" })
            },
            Level::Error,
        );
        if env.starts_with("roblox") {
            let bf = arr(&target, "build_files");
            r.add(
                !bf.is_empty(),
                if bf.is_empty() {
                    "No build_files: Roblox packages need e.g. build_files = [\"src\"]".to_string()
                } else {
                    format!("Build files {}", bf.join(", "))
                },
                Level::Error,
            );
            for b in &bf {
                let there = root.join(b).exists();
                let covered = includes.iter().any(|g| g == b || g.starts_with(&format!("{b}/")) || g.starts_with(&format!("{b}\\")));
                if !there || !covered {
                    r.add(
                        false,
                        if !there { format!("Build file {b} doesn't exist") } else { format!("Build file {b} isn't in includes") },
                        Level::Error,
                    );
                }
            }
        }
        let has_dp = includes.iter().any(|g| g.contains("default.project.json"));
        r.add(
            !has_dp,
            if has_dp {
                "default.project.json is in includes: pesde forbids it (dependants generate their own)"
            } else {
                "default.project.json not published"
            },
            Level::Error,
        );
        let desc = s(&top, "description");
        r.add(!desc.is_empty(), if desc.is_empty() { "No description" } else { "Description" }, Level::Warn);
        let lic = s(&top, "license");
        r.add(!lic.is_empty(), if lic.is_empty() { "No license".to_string() } else { format!("License {lic}") }, Level::Warn);
        r.add(includes.iter().any(|g| g.to_lowercase().contains("readme")), "README included", Level::Warn);
        r
    });
    (wally, pesde)
}

/// Versions already on the registries (network; None when unreachable).
pub fn published_versions(wally_name: Option<&str>, pesde_name: Option<&str>) -> (Option<Vec<String>>, Option<Vec<String>>) {
    let w = wally_name.and_then(|n| {
        let api = std::env::var("UMBRA_WALLY_API").unwrap_or_else(|_| "https://api.wally.run".into());
        let b = crate::tools::http_get(&format!("{api}/v1/package-metadata/{n}"), &[]).ok()?;
        let v: Value = serde_json::from_slice(&b).ok()?;
        Some(v["versions"].as_array()?.iter().filter_map(|x| x["package"]["version"].as_str().map(str::to_string)).collect())
    });
    let p = pesde_name.and_then(|n| {
        let list = pesde::metadata(n).ok()?;
        let mut v: Vec<String> = list.into_iter().map(|x| x.version).collect();
        v.dedup();
        Some(v)
    });
    (w, p)
}

/// Adds "already published" / "latest published" to a report.
pub fn add_published(r: &mut Report, published: Option<Vec<String>>) {
    let Some(list) = published else { return };
    if list.contains(&r.version) {
        r.add(false, format!("Version {} is already published: bump the version", r.version), Level::Error);
    } else {
        let mut l = list.clone();
        l.sort_by(|a, b| crate::workspace::cmp_pkg_version(a, b));
        r.add(true, format!("Latest published: {}", l.last().cloned().unwrap_or_else(|| "none".into())), Level::Error);
    }
}

/// Bumps the version in wally.toml ([package]) and pesde.toml (top level). Returns the new
/// version and the files changed.
pub fn bump(root: &Path, kind: &str) -> Result<(String, Vec<String>), String> {
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"(?m)^(\s*version\s*=\s*)"([^"]+)""#).unwrap());
    let mut next: Option<String> = None;
    let mut changed = Vec::new();
    for file in ["wally.toml", "pesde.toml"] {
        let Ok(text) = std::fs::read_to_string(root.join(file)) else { continue };
        let (start, end) = if file == "wally.toml" {
            (text.find("[package]").unwrap_or(0), text.len())
        } else {
            let first_section = regex::Regex::new(r"(?m)^\[").unwrap().find(&text).map(|m| m.start()).unwrap_or(text.len());
            (0, first_section)
        };
        let part = &text[start..end];
        let Some(c) = RE.captures(part) else { continue };
        let v: Vec<u64> = c[2].split(['-', '+']).next().unwrap_or("0.0.0").split('.').map(|x| x.parse().unwrap_or(0)).collect();
        let (a, b, p) = (v.first().copied().unwrap_or(0), v.get(1).copied().unwrap_or(0), v.get(2).copied().unwrap_or(0));
        let n = next
            .get_or_insert_with(|| match kind {
                "major" => format!("{}.0.0", a + 1),
                "minor" => format!("{a}.{}.0", b + 1),
                _ => format!("{a}.{b}.{}", p + 1),
            })
            .clone();
        let new_part = RE.replace(part, format!("${{1}}\"{n}\"")).to_string();
        let out = format!("{}{}{}", &text[..start], new_part, &text[end..]);
        std::fs::write(root.join(file), out).map_err(|e| e.to_string())?;
        changed.push(file.to_string());
    }
    next.map(|n| (n, changed)).ok_or_else(|| "No wally.toml or pesde.toml with a version here.".to_string())
}

/// A GitHub device-login code and page in tool output ("ABCD-1234", github.com/login/device).
pub fn login_hint(text: &str) -> (Option<String>, Option<String>) {
    static CODE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\b([A-Z0-9]{4}-[A-Z0-9]{4})\b").unwrap());
    static URL: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(https://github\.com/login/device\S*)").unwrap());
    (CODE.captures(text).map(|c| c[1].to_string()), URL.captures(text).map(|c| c[1].trim_end_matches(['.', ',']).to_string()))
}

pub fn needs_login(text: &str) -> bool {
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)use `?wally login`?|authentication is required|not logged in|unauthorized|401|no token|auth login").unwrap()
    });
    RE.is_match(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn form_and_files() {
        let mut f = Form { scope: "Blade_Dev".into(), name: "cool-lib".into(), parent: Some("/tmp".into()), ..Default::default() };
        let d = f.derived();
        assert_eq!((d.wally_id.as_str(), d.pesde_id.as_str(), d.module.as_str()), ("blade-dev/cool-lib", "blade_dev/cool_lib", "CoolLib"));
        assert!(d.errors.is_empty(), "{:?}", d.errors);
        let files = f.files(2026);
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            ["src/init.luau", "README.md", "LICENSE", ".gitignore", "dev.project.json", "wally.toml", "default.project.json", "pesde.toml"]
        );
        let get = |n: &str| files.iter().find(|(x, _)| x == n).unwrap().1.clone();
        assert!(get("LICENSE").contains("Copyright (c) 2026 Blade_Dev"));
        assert!(get("src/init.luau").contains("function CoolLib.greet(name: string): string\n\treturn `Hello, {name}!`"));
        let w = read_toml(&get("wally.toml"));
        assert_eq!(w["package"]["name"], "blade-dev/cool-lib");
        assert!(get("wally.toml").contains("\"pesde.toml\""));
        let p = read_toml(&get("pesde.toml"));
        assert_eq!(p[""]["name"], "blade_dev/cool_lib");
        assert_eq!(p["target"]["environment"], "roblox");
        f.scope = "ab".into();
        f.registries = "pesde".into();
        assert!(f.derived().errors["scope"].contains("3-32"));
        f.version = "1.0".into();
        assert!(f.derived().errors.contains_key("version"));
    }

    #[::core::prelude::v1::test]
    fn checks_and_bump() {
        let d = std::env::temp_dir().join(format!("umbra-pkg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let f = Form { scope: "blade".into(), name: "cool".into(), parent: Some(d.clone()), ..Default::default() };
        std::fs::create_dir_all(d.join("src")).unwrap();
        for (n, t) in f.files(2026) {
            std::fs::write(d.join(&n), t).unwrap();
        }
        let (w, p) = inspect(&d);
        let (w, p) = (w.unwrap(), p.unwrap());
        assert!(w.ok(), "{:?}", w.checks);
        assert!(p.ok(), "{:?}", p.checks);
        let (v, files) = bump(&d, "minor").unwrap();
        assert_eq!((v.as_str(), files.len()), ("0.2.0", 2));
        assert_eq!(inspect(&d).1.unwrap().version, "0.2.0");
        assert_eq!(bump(&d, "patch").unwrap().0, "0.2.1");
        let mut w2 = inspect(&d).0.unwrap();
        add_published(&mut w2, Some(vec!["0.2.1".into()]));
        assert!(!w2.ok());
        // pesde dev_dependencies versions are untouched
        assert!(std::fs::read_to_string(d.join("pesde.toml")).unwrap().contains("version = \"^0.2.0\", target = \"lune\""));
        let _ = std::fs::remove_dir_all(&d);
        assert_eq!(
            login_hint("enter the code: ABCD-12EF at https://github.com/login/device."),
            (Some("ABCD-12EF".into()), Some("https://github.com/login/device".into()))
        );
    }
}
