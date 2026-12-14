//! Every package on Wally and pesde, read from the registries' own indexes.
//!
//! Both registries keep their index in a Git repository (one file per package, with every
//! version's manifest). Umbra keeps a copy of each (about 20 MB in all, downloaded once) and
//! updates it with `git fetch`, which only downloads what was published since. Search APIs can't
//! do this: Wally's returns at most 100 results.
//!
//! Publish dates: pesde writes `published_at` into the index; Wally doesn't, but each publish is
//! a commit named `Publish scope/name@version`, so the commit dates are the publish dates.

use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Registry {
    Wally,
    Pesde,
}

impl Registry {
    pub const ALL: [Registry; 2] = [Registry::Wally, Registry::Pesde];

    pub fn label(self) -> &'static str {
        match self {
            Registry::Wally => "Wally",
            Registry::Pesde => "pesde",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Registry::Wally => "wally",
            Registry::Pesde => "pesde",
        }
    }

    /// The index repository. UMBRA_WALLY_INDEX / UMBRA_PESDE_INDEX point elsewhere (a mirror,
    /// or a local copy for testing).
    pub fn index_url(self) -> String {
        let (var, default) = match self {
            Registry::Wally => ("UMBRA_WALLY_INDEX", "https://github.com/UpliftGames/wally-index"),
            Registry::Pesde => ("UMBRA_PESDE_INDEX", crate::pesde::INDEX),
        };
        std::env::var(var).unwrap_or_else(|_| default.into())
    }

    /// Where Umbra keeps its copy of the index.
    pub fn dir(self) -> PathBuf {
        crate::settings::data_dir().join("package-index").join(format!("{}.git", self.key()))
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct IndexPackage {
    /// `scope/name`
    pub id: String,
    pub description: String,
    /// The newest version (not a pre-release, unless there is nothing else; not yanked).
    pub latest: String,
    pub versions: usize,
    pub authors: Vec<String>,
    pub license: String,
    /// Wally: the realm (shared, server, dev). pesde: the targets (roblox, luau, lune…).
    pub kinds: Vec<String>,
    pub repository: Option<String>,
    /// Unix seconds; 0 when unknown.
    pub updated: i64,
    pub created: i64,
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = crate::tools::command("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "The Package Explorer needs Git. Get it from git-scm.com.".to_string()
            } else {
                e.to_string()
            }
        })?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = err.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("hint:")).collect::<Vec<_>>().join("\n");
        Err(if msg.is_empty() { format!("git {} failed", args.first().unwrap_or(&"")) } else { msg })
    }
}

/// Downloads the index the first time, then fetches what's new. True when it changed.
/// Blocking; run it in the background.
pub fn sync(reg: Registry) -> Result<bool, String> {
    let dir = reg.dir();
    let url = reg.index_url();
    let parent = dir.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if !dir.join("HEAD").is_file() {
        // Into a temporary folder first, so a cancelled download isn't mistaken for a copy.
        let tmp = parent.join(format!("{}.part", reg.key()));
        let _ = std::fs::remove_dir_all(&tmp);
        git(parent, &["clone", "--bare", "--quiet", "--no-tags", &url, &tmp.to_string_lossy()])?;
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&tmp, &dir).map_err(|e| e.to_string())?;
        return Ok(true);
    }
    let before = head(&dir);
    // The branch HEAD names (main on both), forced: an index can be rewritten.
    git(&dir, &["fetch", "--quiet", "--no-tags", "--prune", &url, "+refs/heads/*:refs/heads/*"])?;
    Ok(head(&dir) != before)
}

fn head(dir: &Path) -> Option<String> {
    git(dir, &["rev-parse", "HEAD"]).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string())
}

/// Reads every package from Umbra's copy of an index. None when there is no copy yet.
pub fn load(reg: Registry) -> Result<Option<Vec<IndexPackage>>, String> {
    let dir = reg.dir();
    if !dir.join("HEAD").is_file() {
        return Ok(None);
    }
    let tar = git(&dir, &["archive", "--format=tar", "HEAD"])?;
    let dates = match reg {
        Registry::Wally => publish_dates(&git(&dir, &["log", "--format=%ct%x09%s", "HEAD"]).unwrap_or_default()),
        Registry::Pesde => HashMap::new(),
    };
    let mut pkgs = Vec::new();
    for (path, data) in tar_files(&tar) {
        let mut parts = path.split('/');
        let (Some(scope), Some(name), None) = (parts.next(), parts.next(), parts.next()) else { continue };
        if scope.starts_with('.') || name.contains('.') {
            continue;
        }
        let id = format!("{scope}/{name}");
        let text = String::from_utf8_lossy(data);
        let pkg = match reg {
            Registry::Wally => parse_wally(&id, &text, dates.get(&id).copied()),
            Registry::Pesde => parse_pesde(&id, &text),
        };
        if let Some(p) = pkg {
            pkgs.push(p);
        }
    }
    pkgs.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Some(pkgs))
}

/// The files in a tar archive (as made by `git archive`): (path, contents).
pub fn tar_files(tar: &[u8]) -> Vec<(String, &[u8])> {
    let mut out = Vec::new();
    let mut pos = 0;
    let mut long_name: Option<String> = None;
    while pos + 512 <= tar.len() {
        let h = &tar[pos..pos + 512];
        if h.iter().all(|&b| b == 0) {
            break;
        }
        let field = |a: usize, b: usize| {
            let f = &h[a..b];
            let end = f.iter().position(|&c| c == 0).unwrap_or(f.len());
            String::from_utf8_lossy(&f[..end]).to_string()
        };
        let size = usize::from_str_radix(field(124, 136).trim(), 8).unwrap_or(0);
        let kind = h[156];
        let mut name = field(0, 100);
        let prefix = field(345, 500);
        if !prefix.is_empty() {
            name = format!("{prefix}/{name}");
        }
        let start = pos + 512;
        let end = (start + size).min(tar.len());
        let data = &tar[start..end];
        match kind {
            // A pax header: may carry a long path.
            b'x' => {
                for rec in String::from_utf8_lossy(data).lines() {
                    if let Some((_, kv)) = rec.split_once(' ') {
                        if let Some(p) = kv.strip_prefix("path=") {
                            long_name = Some(p.to_string());
                        }
                    }
                }
            }
            b'0' | 0 => out.push((long_name.take().unwrap_or(name), data)),
            _ => long_name = None,
        }
        pos = start + size.div_ceil(512) * 512;
    }
    out
}

/// Wally's publish dates from `git log --format=%ct%x09%s`: id → (newest, oldest).
pub fn publish_dates(log: &[u8]) -> HashMap<String, (i64, i64)> {
    let mut dates: HashMap<String, (i64, i64)> = HashMap::new();
    for line in String::from_utf8_lossy(log).lines() {
        let Some((time, subject)) = line.split_once('\t') else { continue };
        let Ok(time) = time.parse::<i64>() else { continue };
        let Some(rest) = subject.strip_prefix("Publish ") else { continue };
        let id = rest.split('@').next().unwrap_or("").trim().to_lowercase();
        if id.is_empty() {
            continue;
        }
        // The log is newest first.
        let e = dates.entry(id).or_insert((time, time));
        e.0 = e.0.max(time);
        e.1 = e.1.min(time);
    }
    dates
}

fn is_pre(v: &str) -> bool {
    v.contains('-')
}

/// The newest of some versions, preferring releases.
fn newest<'a>(versions: impl Iterator<Item = &'a str> + Clone) -> Option<&'a str> {
    let release = versions.clone().filter(|v| !is_pre(v)).max_by(|a, b| crate::workspace::cmp_pkg_version(a, b));
    release.or_else(|| versions.max_by(|a, b| crate::workspace::cmp_pkg_version(a, b)))
}

/// A Wally index file: one JSON manifest per line, one line per version.
pub fn parse_wally(id: &str, text: &str, dates: Option<(i64, i64)>) -> Option<IndexPackage> {
    let manifests: Vec<serde_json::Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let version = |m: &serde_json::Value| m["package"]["version"].as_str().unwrap_or("").to_string();
    let versions: Vec<String> = manifests.iter().map(version).filter(|v| !v.is_empty()).collect();
    let latest = newest(versions.iter().map(String::as_str))?.to_string();
    let m = manifests.iter().find(|m| version(m) == latest)?;
    let p = &m["package"];
    let s = |k: &str| p[k].as_str().unwrap_or("").trim().to_string();
    let (updated, created) = dates.unwrap_or((0, 0));
    Some(IndexPackage {
        id: id.to_string(),
        description: s("description"),
        latest,
        versions: versions.iter().collect::<BTreeSet<_>>().len(),
        authors: p["authors"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        license: s("license"),
        kinds: [s("realm")].into_iter().filter(|r| !r.is_empty()).collect(),
        repository: p["repository"].as_str().or(p["homepage"].as_str()).filter(|r| !r.is_empty()).map(str::to_string),
        updated,
        created,
    })
}

/// A pesde index file: TOML with a table per `"version target"`.
pub fn parse_pesde(id: &str, text: &str) -> Option<IndexPackage> {
    let table: toml::Table = text.parse().ok()?;
    struct Entry<'a> {
        version: &'a str,
        target: String,
        v: &'a toml::Table,
        published: i64,
    }
    let mut entries = Vec::new();
    for (key, value) in &table {
        let Some(v) = value.as_table() else { continue };
        let Some((version, target)) = key.split_once(' ') else { continue };
        if v.get("yanked").and_then(|y| y.as_bool()) == Some(true) {
            continue;
        }
        let target = v.get("target").and_then(|t| t.get("environment")).and_then(|e| e.as_str()).unwrap_or(target).to_string();
        let published = v.get("published_at").and_then(|p| p.as_str()).map(parse_rfc3339).unwrap_or(0);
        entries.push(Entry { version, target, v, published });
    }
    let latest = newest(entries.iter().map(|e| e.version))?.to_string();
    let e = entries.iter().find(|e| e.version == latest)?;
    let s = |k: &str| e.v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let kinds: BTreeSet<String> = entries.iter().filter(|x| x.version == latest).map(|x| x.target.clone()).collect();
    Some(IndexPackage {
        id: id.to_string(),
        description: s("description"),
        latest: latest.clone(),
        versions: entries.iter().map(|e| e.version).collect::<BTreeSet<_>>().len(),
        authors: e
            .v
            .get("authors")
            .and_then(|a| a.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        license: s("license"),
        kinds: kinds.into_iter().collect(),
        repository: Some(s("repository")).filter(|r| !r.is_empty()),
        updated: entries.iter().map(|e| e.published).max().unwrap_or(0),
        created: entries.iter().map(|e| e.published).filter(|&p| p > 0).min().unwrap_or(0),
    })
}

/// `2025-01-04T02:33:42.406Z` → Unix seconds (UTC); 0 if it doesn't parse.
pub fn parse_rfc3339(s: &str) -> i64 {
    let num = |a: usize, b: usize| s.get(a..b).and_then(|x| x.parse::<i64>().ok());
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(sec)) =
        (num(0, 4), num(5, 7), num(8, 10), num(11, 13), num(14, 16), num(17, 19))
    else {
        return 0;
    };
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut t = days * 86400 + h * 3600 + mi * 60 + sec;
    // An offset (+02:00) after the seconds and any fraction.
    let rest = &s[19.min(s.len())..];
    let rest = rest.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    if let (Some(sign), Some(oh), Some(om)) =
        (rest.chars().next(), rest.get(1..3).and_then(|x| x.parse::<i64>().ok()), rest.get(4..6).and_then(|x| x.parse::<i64>().ok()))
    {
        let off = oh * 3600 + om * 60;
        match sign {
            '+' => t -= off,
            '-' => t += off,
            _ => {}
        }
    }
    t
}

/// A newer version for a dependency, if there is one: (new spec, breaking). `spec` is what the
/// manifest says (`2.0.1`, `^2.0.1`, `~1.2`, `=1.0.0`); the new spec keeps its operator.
/// Breaking: outside what `^` allows (another major version, or another minor before 1.0).
pub fn update_for(spec: &str, latest: &str) -> Option<(String, bool)> {
    let spec = spec.trim();
    let op: String = spec.chars().take_while(|c| "^~=<>".contains(*c)).collect();
    // Ranges ("<2", ">=1, <2") aren't rewritten.
    if op.contains('<') || op.contains('>') || spec.contains(',') || spec.contains(' ') {
        return None;
    }
    let base = spec[op.len()..].trim();
    if base.is_empty() || latest.is_empty() {
        return None;
    }
    let cmp = crate::workspace::cmp_pkg_version;
    if cmp(latest, base) != std::cmp::Ordering::Greater {
        return None;
    }
    let num =
        |v: &str, i: usize| v.split(['-', '+']).next().unwrap_or("").split('.').nth(i).and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    let breaking = if num(base, 0) > 0 {
        num(latest, 0) != num(base, 0)
    } else if num(base, 1) > 0 {
        num(latest, 0) != 0 || num(latest, 1) != num(base, 1)
    } else {
        num(latest, 0) != 0 || num(latest, 1) != 0 || num(latest, 2) != num(base, 2)
    };
    Some((format!("{op}{latest}"), breaking))
}

/// "just now", "5 min ago"," "3 h ago", "2 days ago", "4 months ago", "2 years ago".
pub fn ago(t: i64, now: i64) -> String {
    if t <= 0 {
        return String::new();
    }
    let s = (now - t).max(0);
    let plural = |n: i64, unit: &str| format!("{n} {unit}{} ago", if n == 1 { "" } else { "s" });
    match s {
        0..60 => "just now".into(),
        60..3600 => format!("{} min ago", s / 60),
        3600..86400 => format!("{} h ago", s / 3600),
        86400..2_592_000 => plural(s / 86400, "day"),
        2_592_000..31_536_000 => plural(s / 2_592_000, "month"),
        _ => plural(s / 31_536_000, "year"),
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn wally_file() {
        let text = r#"{"package":{"name":"sleitnick/log","version":"0.1.0","realm":"shared","description":"Old","license":"MIT","authors":["A"]}}
{"package":{"name":"sleitnick/log","version":"0.2.0-rc.1","realm":"shared","description":"Pre","license":"MIT","authors":["A"]}}
{"package":{"name":"sleitnick/log","version":"0.1.10","realm":"server","description":"Log class","license":"MIT","authors":["Stephen Leitnick"],"repository":"https://x"}}"#;
        let p = parse_wally("sleitnick/log", text, Some((200, 100))).unwrap();
        assert_eq!(p.latest, "0.1.10");
        assert_eq!(p.versions, 3);
        assert_eq!(p.description, "Log class");
        assert_eq!(p.kinds, vec!["server"]);
        assert_eq!(p.authors, vec!["Stephen Leitnick"]);
        assert_eq!(p.repository.as_deref(), Some("https://x"));
        assert_eq!((p.updated, p.created), (200, 100));
        assert!(parse_wally("a/b", "not json", None).is_none());
    }

    #[::core::prelude::v1::test]
    fn pesde_file() {
        let text = r#"
["0.3.5 roblox"]
published_at = "2025-01-04T02:33:42.406347874Z"
description = "Ragdolls"
license = "MIT"
authors = ["LeoStormer"]

["0.3.5 roblox".target]
environment = "roblox"

["0.3.6 roblox"]
published_at = "2025-01-05T00:00:00Z"
description = "Ragdolls 2"
authors = ["LeoStormer"]
repository = "https://github.com/x"

["0.3.6 roblox".target]
environment = "roblox"

["0.3.6 lune"]
published_at = "2025-01-05T00:00:01Z"
description = "Ragdolls 2"

["0.3.6 lune".target]
environment = "lune"

["0.4.0 roblox"]
published_at = "2025-02-01T00:00:00Z"
yanked = true
"#;
        let p = parse_pesde("leo/ragdoll", text).unwrap();
        assert_eq!(p.latest, "0.3.6");
        assert_eq!(p.versions, 2);
        assert_eq!(p.description, "Ragdolls 2");
        assert_eq!(p.kinds, vec!["lune", "roblox"]);
        assert_eq!(p.created, parse_rfc3339("2025-01-04T02:33:42Z"));
        assert_eq!(p.updated, parse_rfc3339("2025-01-05T00:00:01Z"));
        assert!(parse_pesde("1axen/scope", "owners = [1]").is_none());
    }

    #[::core::prelude::v1::test]
    fn dates() {
        assert_eq!(parse_rfc3339("1970-01-01T00:00:00Z"), 0);
        assert_eq!(parse_rfc3339("2025-01-04T02:33:42.406347874Z"), 1735958022);
        assert_eq!(parse_rfc3339("2021-08-02T16:08:13-04:00"), parse_rfc3339("2021-08-02T20:08:13Z"));
        let log = b"300\tPublish a/b@1.1.0\n200\tPublish c/d@0.1.0\n100\tPublish A/B@1.0.0\n50\tAdd configuration\n";
        let d = publish_dates(log);
        assert_eq!(d["a/b"], (300, 100));
        assert_eq!(d["c/d"], (200, 200));
        assert_eq!(ago(0, 100), "");
        assert_eq!(ago(100, 130), "just now");
        assert_eq!(ago(0 + 1, 1 + 7200), "2 h ago");
        assert_eq!(ago(1, 1 + 86400), "1 day ago");
    }

    #[::core::prelude::v1::test]
    fn updates() {
        assert_eq!(update_for("2.0.1", "2.1.0"), Some(("2.1.0".into(), false)));
        assert_eq!(update_for("^2.0.1", "3.0.0"), Some(("^3.0.0".into(), true)));
        assert_eq!(update_for("~1.2", "1.3.0"), Some(("~1.3.0".into(), false)));
        assert_eq!(update_for("0.3.5", "0.4.0"), Some(("0.4.0".into(), true)));
        assert_eq!(update_for("0.3.5", "0.3.9"), Some(("0.3.9".into(), false)));
        assert_eq!(update_for("2.1.0", "2.1.0"), None);
        assert_eq!(update_for("3.0.0", "2.9.0"), None);
        assert_eq!(update_for(">=1, <2", "3.0.0"), None);
    }

    #[::core::prelude::v1::test]
    fn tar() {
        // A tar with one file, as `tar` writes it.
        let mut t = vec![0u8; 512];
        t[..9].copy_from_slice(b"scope/pkg");
        t[124..135].copy_from_slice(b"00000000005");
        t[156] = b'0';
        t.extend_from_slice(b"hello");
        t.resize(1024, 0);
        t.extend_from_slice(&[0; 1024]);
        let files = tar_files(&t);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].0, "scope/pkg");
        assert_eq!(files[0].1, b"hello");
    }

    /// Reads real index copies if present (UMBRA_TEST_INDEX=folder with wally.git and pesde.git).
    #[::core::prelude::v1::test]
    fn real_indexes() {
        let Ok(dir) = std::env::var("UMBRA_TEST_INDEX") else { return };
        for (name, reg) in [("wally.git", Registry::Wally), ("pesde.git", Registry::Pesde)] {
            let d = Path::new(&dir).join(name);
            let tar = git(&d, &["archive", "--format=tar", "HEAD"]).unwrap();
            let files = tar_files(&tar);
            let dates = publish_dates(&git(&d, &["log", "--format=%ct%x09%s", "HEAD"]).unwrap());
            let mut n = 0;
            for (path, data) in &files {
                let parts: Vec<&str> = path.split('/').collect();
                if parts.len() != 2 || parts[1].contains('.') {
                    continue;
                }
                let id = path.to_string();
                let text = String::from_utf8_lossy(data);
                let p = match reg {
                    Registry::Wally => parse_wally(&id, &text, dates.get(&id).copied()),
                    Registry::Pesde => parse_pesde(&id, &text),
                };
                if p.is_some() {
                    n += 1;
                }
            }
            eprintln!("{name}: {} files, {n} packages, {} dated", files.len(), dates.len());
            assert!(n > 500);
        }
    }
}
