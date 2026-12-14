//! Finds (or downloads) the command-line tools Umbra drives: rojo, luau-lsp, wally.
//! Search order matches the Electron app: Rokit / Aftman / Foreman shims, PATH, then
//! Umbra's own copies (this app's data folder, then the Electron Umbra's, read-only).

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use anyhow::{Result, anyhow, bail};

use crate::settings::{data_dir, electron_data_dir};

pub const IS_WIN: bool = cfg!(windows);

pub fn exe_name(tool: &str) -> String {
    if IS_WIN { format!("{tool}.exe") } else { tool.to_string() }
}

/// A `Command` that never flashes a console window on Windows.
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c.env("NO_COLOR", "1");
    c
}

/// Stops a process and everything it started. Rokit/Aftman/Foreman shims start the real
/// tool as a child, so killing only the shim would leave `rojo serve` running on Windows.
pub fn kill_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        let _ =
            command("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Clone, Debug)]
pub struct Tool {
    pub path: PathBuf,
    pub source: &'static str,
    pub version: String,
}

fn repo(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "rojo" => "rojo-rbx/rojo",
        "wally" => "UpliftGames/wally",
        "pesde" => "pesde-pkg/pesde",
        "luau-lsp" => "JohnnyMorganz/luau-lsp",
        "selene" => "Kampfkarren/selene",
        "stylua" => "JohnnyMorganz/StyLua",
        _ => return None,
    })
}

fn candidates(tool: &str) -> Vec<(PathBuf, &'static str)> {
    let exe = exe_name(tool);
    let home = dirs::home_dir().unwrap_or_default();
    let mut list = vec![
        (home.join(".rokit").join("bin").join(&exe), "Rokit"),
        (home.join(".aftman").join("bin").join(&exe), "Aftman"),
        (home.join(".foreman").join("bin").join(&exe), "Foreman"),
    ];
    if tool == "pesde" {
        list.push((home.join(".pesde").join("bin").join(&exe), "pesde"));
    }
    if let Ok(out) = command(if IS_WIN { "where" } else { "which" }).arg(tool).output() {
        if out.status.success() {
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                let l = line.trim();
                if !l.is_empty() {
                    list.push((PathBuf::from(l), "PATH"));
                }
            }
        }
    }
    list.push((data_dir().join(tool).join(&exe), "Umbra"));
    list.push((electron_data_dir().join(tool).join(&exe), "Umbra"));
    list
}

pub fn version_of(path: &Path, cwd: Option<&Path>) -> Option<String> {
    let mut c = command(path);
    c.arg("--version").stdin(Stdio::null());
    if let Some(d) = cwd {
        c.current_dir(d);
    }
    let out = c.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    // First "x.y.z…" token.
    for word in text.split_whitespace() {
        let w = word.trim_start_matches('v');
        let mut parts = w.split('.');
        if parts.clone().count() >= 3 && parts.next().is_some_and(|p| p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty()) {
            return Some(w.to_string());
        }
    }
    Some(text.trim().to_string())
}

/// The first working copy of `tool`, run from `cwd` so toolchain shims see the project's manifest.
pub fn find(tool: &str, cwd: Option<&Path>) -> Option<Tool> {
    for (path, source) in candidates(tool) {
        if !path.exists() {
            continue;
        }
        if let Some(version) = version_of(&path, cwd) {
            return Some(Tool { path, source, version });
        }
    }
    None
}

fn curl() -> Command {
    // curl.exe ships with Windows 10 1803+ and every Linux/macOS desktop.
    let mut c = command("curl");
    c.args(["-fsSL", "-A", "umbra"]);
    c
}

/// A command for an npm-installed script (`npm`, `npx`); Windows needs the `.cmd` shim.
pub fn node_tool(name: &str) -> Command {
    command(if IS_WIN { format!("{name}.cmd") } else { name.to_string() })
}

/// Finds Node.js on PATH.
pub fn find_node() -> Option<PathBuf> {
    let out = command(if IS_WIN { "where" } else { "which" }).arg("node").output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    s.lines().map(str::trim).find(|l| !l.is_empty()).map(PathBuf::from)
}

/// (node, typescript-language-server's cli.mjs): the project's copy, Umbra's copy, or a fresh
/// `npm install` into Umbra's data folder. Blocking.
pub fn typescript_server(root: &Path, progress: impl Fn(&str)) -> Result<(PathBuf, PathBuf)> {
    let node = find_node().ok_or_else(|| anyhow!("Node.js isn't installed. Get it from nodejs.org to use roblox-ts IntelliSense."))?;
    let rel = Path::new("node_modules").join("typescript-language-server").join("lib").join("cli.mjs");
    let ours = data_dir().join("tsls");
    for base in [root.to_path_buf(), ours.clone()] {
        let cli = base.join(&rel);
        if cli.exists() {
            return Ok((node, cli));
        }
    }
    progress("Installing the TypeScript language server (npm)…");
    fs::create_dir_all(&ours)?;
    let out = node_tool("npm")
        .args(["install", "--no-audit", "--no-fund", "--prefix"])
        .arg(&ours)
        .args(["typescript", "typescript-language-server"])
        .stdin(Stdio::null())
        .output()?;
    if !out.status.success() {
        bail!("npm install failed: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or(""));
    }
    let cli = ours.join(&rel);
    if !cli.exists() {
        bail!("typescript-language-server was not installed");
    }
    Ok((node, cli))
}

/// Is `root` a roblox-ts project?
pub fn is_roblox_ts(root: &Path) -> bool {
    root.join("node_modules").join("@rbxts").is_dir()
        || fs::read_to_string(root.join("package.json")).is_ok_and(|t| t.contains("\"roblox-ts\"") || t.contains("@rbxts/"))
}

/// GETs `url` and returns the body.
pub fn http_get(url: &str, headers: &[(&str, &str)]) -> Result<Vec<u8>> {
    let mut c = curl();
    c.arg("--max-time").arg("30");
    for (k, v) in headers {
        c.arg("-H").arg(format!("{k}: {v}"));
    }
    let out = c.arg(url).output()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        bail!("{}", if err.is_empty() { "request failed".to_string() } else { err.trim_start_matches("curl: ").to_string() });
    }
    Ok(out.stdout)
}

/// Downloads `url` to `dest`.
pub fn download(url: &str, dest: &Path) -> Result<()> {
    if let Some(p) = dest.parent() {
        fs::create_dir_all(p)?;
    }
    let tmp = dest.with_extension("part");
    let out = curl().arg("-o").arg(&tmp).arg(url).output()?;
    if !out.status.success() {
        let _ = fs::remove_file(&tmp);
        bail!("download failed: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    fs::rename(&tmp, dest)?;
    Ok(())
}

/// (download URL, file name, tag) of the latest release's zip for this computer.
fn latest_asset(repo: &str) -> Result<(String, String, String)> {
    let out = curl()
        .args(["-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .output()?;
    if !out.status.success() {
        bail!("couldn't reach GitHub: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let rel: serde_json::Value = serde_json::from_slice(&out.stdout)?;
    let plat: &[&str] = if IS_WIN {
        &["windows", "win64", "win32", "-win"]
    } else if cfg!(target_os = "macos") {
        &["mac", "macos", "darwin"]
    } else {
        &["linux"]
    };
    let arch: &[&str] = if cfg!(target_arch = "aarch64") { &["aarch64", "arm64"] } else { &["x86_64", "x64", "amd64"] };
    let assets = rel["assets"].as_array().cloned().unwrap_or_default();
    let matches = |a: &serde_json::Value, need_arch: bool| {
        let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        // selene-light leaves out Roblox support.
        n.ends_with(".zip")
            && !n.contains("light")
            && plat.iter().any(|p| n.contains(p))
            && (!need_arch || arch.iter().any(|p| n.contains(p)))
    };
    let asset = assets
        .iter()
        .find(|a| matches(a, true))
        .or_else(|| assets.iter().find(|a| matches(a, false)))
        .ok_or_else(|| anyhow!("no download for this computer in {repo}'s latest release"))?;
    Ok((
        asset["browser_download_url"].as_str().unwrap_or_default().to_string(),
        asset["name"].as_str().unwrap_or("download.zip").to_string(),
        rel["tag_name"].as_str().unwrap_or("").to_string(),
    ))
}

/// Downloads the latest release of `tool` from GitHub into Umbra GPUI's data folder.
pub fn install(tool: &str) -> Result<Tool> {
    let repo = repo(tool).ok_or_else(|| anyhow!("unknown tool {tool}"))?;
    let (url, name, tag) = match latest_asset(repo) {
        Ok(found) => found,
        // luau-lsp's asset names carry no version, so it downloads even when the GitHub
        // API is unreachable or rate-limited.
        Err(e) if tool == "luau-lsp" => {
            let name = if IS_WIN {
                "luau-lsp-win64.zip"
            } else if cfg!(target_os = "macos") {
                "luau-lsp-macos.zip"
            } else if cfg!(target_arch = "aarch64") {
                "luau-lsp-linux-arm64.zip"
            } else {
                "luau-lsp-linux-x86_64.zip"
            };
            let _ = e;
            (format!("https://github.com/{repo}/releases/latest/download/{name}"), name.to_string(), String::new())
        }
        Err(e) => return Err(e),
    };
    let dir = data_dir().join(tool);
    fs::create_dir_all(&dir)?;
    let zip = dir.join(&name);
    download(&url, &zip)?;
    let mut ok = command("tar").arg("-xf").arg(&zip).arg("-C").arg(&dir).status().map(|s| s.success()).unwrap_or(false);
    if !ok && !IS_WIN {
        ok = command("unzip").arg("-o").arg(&zip).arg("-d").arg(&dir).status().map(|s| s.success()).unwrap_or(false);
    }
    if !ok && IS_WIN {
        let script = format!(
            "Expand-Archive -Force -LiteralPath '{}' -DestinationPath '{}'",
            zip.display().to_string().replace('\'', "''"),
            dir.display().to_string().replace('\'', "''")
        );
        ok = command("powershell").args(["-NoProfile", "-Command", &script]).status().map(|s| s.success()).unwrap_or(false);
    }
    let _ = fs::remove_file(&zip);
    if !ok {
        bail!("couldn't extract the {tool} download");
    }
    let exe = dir.join(exe_name(tool));
    if !exe.exists() {
        for e in fs::read_dir(&dir)?.flatten() {
            let inner = e.path().join(exe_name(tool));
            if inner.exists() {
                fs::copy(&inner, &exe)?;
                break;
            }
        }
    }
    if !exe.exists() {
        bail!("{} was not in the download", exe_name(tool));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755))?;
    }
    let version = version_of(&exe, None).unwrap_or(tag);
    Ok(Tool { path: exe, source: "Umbra", version })
}

/// Returns a cached download (trying each mirror in turn) if it's younger than `max_age`, otherwise downloads it again
/// (falling back to any older copy, or the Electron Umbra's cache, when offline).
pub fn cached(urls: &[&str], name: &str, max_age: std::time::Duration) -> Result<PathBuf> {
    let path = data_dir().join("luau-lsp").join(name);
    let fresh = fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < max_age);
    if fresh {
        return Ok(path);
    }
    let mut result = Err(anyhow!("no download source"));
    for url in urls {
        result = download(url, &path);
        if result.is_ok() {
            break;
        }
    }
    match result {
        Ok(()) => Ok(path),
        Err(e) => {
            if path.exists() {
                return Ok(path);
            }
            let theirs = electron_data_dir().join("luau-lsp").join(name);
            if theirs.exists() { Ok(theirs) } else { Err(e) }
        }
    }
}
