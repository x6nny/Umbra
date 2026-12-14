//! Updates from GitHub Releases, ported from the Electron app's updater.js.
//!
//! The newest release of the update repository (Settings → Updates, default x6nny/UmbraRust)
//! is compared with this build's version. If it's newer, its Umbra-GPUI-Setup-x.y.z.exe is
//! downloaded to the temp folder (checked against GitHub's sha256 digest when the release has
//! one) and run with /SILENT /update, which updates the installed copy in place and starts
//! Umbra again (see installer/umbra.iss).

use std::path::{Path, PathBuf};

use anyhow::{Result, anyhow, bail};
use serde_json::Value;

pub const DEFAULT_REPO: &str = "x6nny/UmbraRust";

pub fn current() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

fn parts(v: &str) -> Option<([u64; 3], Option<String>)> {
    let re = regex::Regex::new(r"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?").ok()?;
    let c = re.captures(v.trim())?;
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
    Some(([n(1), n(2), n(3)], c.get(4).map(|m| m.as_str().to_string())))
}

/// > 0 when `a` is newer than `b`.
pub fn compare(a: &str, b: &str) -> i32 {
    let (Some((x, xp)), Some((y, yp))) = (parts(a), parts(b)) else { return 0 };
    for i in 0..3 {
        if x[i] != y[i] {
            return if x[i] > y[i] { 1 } else { -1 };
        }
    }
    match (xp, yp) {
        (Some(_), None) => -1,
        (None, Some(_)) => 1,
        (Some(p), Some(q)) => p.cmp(&q) as i32,
        _ => 0,
    }
}

/// The version in an installer's name: Umbra-GPUI-Setup-1.2.3.exe → 1.2.3.
pub fn asset_version(name: &str) -> Option<String> {
    let re = regex::Regex::new(r"(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)").ok()?;
    re.captures(name.trim_end_matches(".exe")).map(|c| c[1].to_string())
}

#[derive(Clone, Debug)]
pub struct Asset {
    pub name: String,
    pub size: u64,
    pub url: String,
    pub digest: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Release {
    pub version: String,
    pub name: String,
    pub notes: String,
    pub url: String,
    pub asset: Option<Asset>,
}

/// Picks the release's installer and the version it really installs.
pub fn parse_release(rel: &Value) -> Release {
    let tag = rel["tag_name"].as_str().or(rel["name"].as_str()).unwrap_or("").trim_start_matches(['v', 'V']).to_string();
    let assets: Vec<Asset> = rel["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            let name = a["name"].as_str()?.to_string();
            name.to_lowercase().ends_with(".exe").then(|| Asset {
                name,
                size: a["size"].as_u64().unwrap_or(0),
                url: a["browser_download_url"].as_str().unwrap_or("").to_string(),
                digest: a["digest"].as_str().map(str::to_string),
            })
        })
        .collect();
    let a = assets
        .iter()
        .find(|a| asset_version(&a.name).is_some_and(|v| compare(&v, &tag) == 0) && a.name.to_lowercase().contains("setup"))
        .or_else(|| assets.iter().find(|a| a.name.to_lowercase().contains("setup")))
        .or(assets.first())
        .cloned();
    // The installer decides which version gets installed: trust the file's version if it's older.
    let file_v = a.as_ref().and_then(|a| asset_version(&a.name));
    let version = match file_v {
        Some(f) if compare(&f, &tag) < 0 => f,
        _ => tag.clone(),
    };
    Release {
        version: version.clone(),
        name: rel["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| format!("Umbra {version}")),
        notes: rel["body"].as_str().unwrap_or("").to_string(),
        url: rel["html_url"].as_str().unwrap_or("").to_string(),
        asset: a,
    }
}

/// The latest release (None when the repository has no releases). Blocking.
pub fn check(repo: &str) -> Result<Option<Release>> {
    if !regex::Regex::new(r"^[\w.-]+/[\w.-]+$").unwrap().is_match(repo) {
        bail!("The update repository must look like owner/name.");
    }
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    match crate::tools::http_get(&url, &[("Accept", "application/vnd.github+json"), ("User-Agent", "Umbra-Updater")]) {
        Ok(b) => Ok(Some(parse_release(&serde_json::from_slice(&b)?))),
        Err(e) if e.to_string().contains("404") => Ok(None),
        Err(e) if e.to_string().contains("403") || e.to_string().contains("429") => {
            bail!("GitHub is limiting requests right now. Try again in a little while.")
        }
        Err(e) => Err(e),
    }
}

/// Whether this copy was installed by the Umbra installer (so it can update itself).
pub fn installed() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
        .is_some_and(|d| d.join(crate::setup::MARKER).exists() || d.join("unins000.exe").exists())
}

/// Downloads the release's installer to the temp folder and checks its sha256. Blocking.
pub fn download(repo: &str, rel: &Release) -> Result<PathBuf> {
    let a = rel.asset.as_ref().ok_or_else(|| anyhow!("This release has no installer attached."))?;
    // Only ever download this repository's release files.
    if !a.url.starts_with(&format!("https://github.com/{repo}/releases/download/")) {
        bail!("Unexpected download address: {}", a.url);
    }
    let dir = std::env::temp_dir().join("Umbra-GPUI-Update");
    std::fs::create_dir_all(&dir)?;
    let safe: String = a.name.chars().map(|c| if c.is_ascii_alphanumeric() || "._- ".contains(c) { c } else { '_' }).collect();
    let file = dir.join(&safe);
    let want = a.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).map(str::to_lowercase);
    let ok = |p: &Path| -> bool {
        let Ok(bytes) = std::fs::read(p) else { return false };
        (a.size == 0 || bytes.len() as u64 == a.size) && want.as_ref().is_none_or(|w| sha256_hex(&bytes) == *w)
    };
    if file.exists() && ok(&file) {
        return Ok(file);
    }
    let part = dir.join(format!("{safe}.part"));
    crate::tools::download(&a.url, &part)?;
    let bytes = std::fs::read(&part)?;
    let _ = std::fs::remove_file(&part);
    if a.size != 0 && bytes.len() as u64 != a.size {
        bail!("The download was incomplete. Try again.");
    }
    if let Some(w) = &want {
        if sha256_hex(&bytes) != *w {
            bail!("The downloaded installer didn't match GitHub's checksum, so it wasn't used. Try again.");
        }
    }
    std::fs::write(&file, bytes)?;
    Ok(file)
}

/// Starts the installer (it updates this copy and starts Umbra again); the caller quits.
pub fn install(file: &Path) -> Result<()> {
    if !cfg!(windows) {
        bail!("Installing updates is only supported on Windows.");
    }
    let dir = std::env::current_exe()?.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut c = std::process::Command::new(file);
    if installed() {
        c.arg("/SILENT").arg("/SUPPRESSMSGBOXES").arg("/update").arg(format!("/DIR={}", dir.display()));
    }
    c.spawn()?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// SHA-256 (FIPS 180-4), for checking downloads without another dependency.

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn versions_and_hash() {
        assert!(compare("1.2.0", "1.1.9") > 0);
        assert!(compare("v1.2.0", "1.2.0") == 0);
        assert!(compare("1.2.0-beta", "1.2.0") < 0);
        assert_eq!(asset_version("Umbra-GPUI-Setup-0.3.1.exe").as_deref(), Some("0.3.1"));
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let long = vec![b'a'; 1000];
        assert_eq!(sha256_hex(&long), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
        let rel: Value = serde_json::from_str(
            r#"{ "tag_name": "v0.3.0", "name": "", "body": "notes", "html_url": "https://github.com/x6nny/UmbraRust/releases/tag/v0.3.0",
                 "assets": [ { "name": "Umbra-GPUI-Setup-0.2.0.exe", "size": 10, "browser_download_url": "https://github.com/x6nny/UmbraRust/releases/download/v0.3.0/Umbra-GPUI-Setup-0.2.0.exe" },
                             { "name": "source.zip", "size": 5, "browser_download_url": "x" } ] }"#,
        )
        .unwrap();
        let r = parse_release(&rel);
        // The attached installer is 0.2.0, so that's what it would install.
        assert_eq!(r.version, "0.2.0");
        assert_eq!(r.asset.unwrap().name, "Umbra-GPUI-Setup-0.2.0.exe");
    }
}
