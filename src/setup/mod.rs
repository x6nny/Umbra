//! Umbra's own installer and uninstaller (Windows).
//!
//! The setup file is umbra.exe itself under another name (`Umbra-GPUI-Setup-x.y.z.exe`): started
//! with "setup" in its name it shows the installer, and installs by copying itself. The installed
//! umbra.exe started with `--uninstall` is the uninstaller (Windows' "Installed apps" runs that).
//!
//! It takes over from the old Inno Setup installer: same folder, same entry in Installed apps,
//! and it understands the options Umbra's updater passes (`/SILENT /update /DIR=…`).
//!
//! Registry changes go through `reg import` and shortcuts / PATH through one PowerShell script,
//! so this compiles and its text can be tested everywhere.

pub mod ui;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The key Inno Setup used, so this installer's entry replaces it in Installed apps.
pub const APP_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C2B1E4F-9A1D-4C7B-8E2A-5B1D0F7A9C31}_is1";
pub const PROG_ID: &str = "Umbra.SourceFile";
pub const FILE_TYPES: [&str; 2] = [".luau", ".lua"];
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// What the installer writes next to umbra.exe: the version and the options chosen.
pub const MARKER: &str = "install.json";

#[derive(Clone, Debug, PartialEq)]
pub enum Mode {
    /// The installer. `update`: started by Umbra's updater (no questions, start Umbra after).
    Install {
        dir: Option<PathBuf>,
        update: bool,
        silent: bool,
    },
    Uninstall {
        quiet: bool,
    },
}

/// Which mode the program was started in, if not the editor.
pub fn mode() -> Option<Mode> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let exe_name = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase())).unwrap_or_default();
    mode_from(&args, &exe_name)
}

pub fn mode_from(args: &[String], exe_name: &str) -> Option<Mode> {
    let has = |flag: &str| args.iter().any(|a| a.eq_ignore_ascii_case(flag));
    if has("--uninstall") {
        return Some(Mode::Uninstall { quiet: has("--quiet") || has("/silent") || has("/verysilent") });
    }
    let update = has("/update") || has("--update");
    let silent = has("/silent") || has("/verysilent") || has("--silent");
    let dir = args.iter().find_map(|a| {
        let lower = a.to_lowercase();
        (lower.starts_with("/dir=") || lower.starts_with("--dir=")).then(|| PathBuf::from(a.split_once('=').unwrap().1.trim_matches('"')))
    });
    if update || silent || has("--setup") || exe_name.contains("setup") {
        return Some(Mode::Install { dir, update, silent });
    }
    None
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Options {
    pub start_menu: bool,
    pub desktop: bool,
    /// "Open with Umbra" on folders and files in Explorer.
    pub open_with: bool,
    /// Open .luau / .lua files with Umbra.
    pub file_types: bool,
    /// Add Umbra's folder to the user PATH (`umbra .` in a terminal).
    pub path: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self { start_menu: true, desktop: true, open_with: true, file_types: true, path: true }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Marker {
    pub version: String,
    pub options: Options,
}

pub fn default_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).or_else(dirs::data_local_dir).unwrap_or_else(std::env::temp_dir);
    base.join("Programs").join("Umbra GPUI")
}

/// An existing install in `dir`: its version (unknown for the old installer) and options.
pub fn existing(dir: &Path) -> Option<Marker> {
    if let Ok(text) = std::fs::read_to_string(dir.join(MARKER)) {
        return serde_json::from_str(&text).ok();
    }
    // Installed by the old Inno Setup installer: keep what it set up.
    if dir.join("umbra.exe").is_file() && dir.join("unins000.exe").is_file() {
        let desktop = desktop_dir().is_some_and(|d| d.join("Umbra.lnk").exists());
        let open_with = reg_exists(r"HKCU\Software\Classes\Directory\shell\Umbra");
        return Some(Marker {
            version: String::new(),
            options: Options { start_menu: true, desktop, open_with, file_types: false, path: false },
        });
    }
    None
}

fn reg_exists(key: &str) -> bool {
    cfg!(windows) && crate::tools::command("reg").args(["query", key]).output().is_ok_and(|o| o.status.success())
}

fn desktop_dir() -> Option<PathBuf> {
    dirs::desktop_dir()
}

fn same_path(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    canon(a) == canon(b)
}

/// One step of an install, for the progress screen.
pub const INSTALL_STEPS: [&str; 5] = ["Copying Umbra", "Creating shortcuts", "Registering with Windows", "Updating PATH", "Finishing up"];

/// Runs install step `i` into `dir`. Blocking.
pub fn install_step(i: usize, dir: &Path, opts: &Options) -> Result<(), String> {
    match i {
        0 => copy_self(dir),
        1 => run_powershell(&shell_script(dir, opts, false)),
        2 => reg_import(&install_reg(dir, opts, &unclaimed_types())),
        3 => run_powershell(&path_script(dir, opts.path)),
        _ => {
            remove_inno_leftovers(dir);
            let marker = Marker { version: VERSION.into(), options: opts.clone() };
            std::fs::write(dir.join(MARKER), serde_json::to_string_pretty(&marker).unwrap_or_default()).map_err(|e| e.to_string())
        }
    }
}

/// Copies the running program to `dir\umbra.exe`. A running Umbra keeps working: its file is
/// renamed out of the way (Windows allows that) and removed the next time Umbra starts.
fn copy_self(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let target = dir.join("umbra.exe");
    if same_path(&me, &target) {
        return Ok(());
    }
    let tmp = dir.join("umbra.exe.new");
    std::fs::copy(&me, &tmp).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            format!("Umbra can't write to {}. Pick another folder, or run the installer as administrator.", dir.display())
        } else {
            format!("Couldn't copy Umbra: {e}")
        }
    })?;
    if target.exists() && std::fs::remove_file(&target).is_err() {
        let old = dir.join(format!("umbra.exe.{}.old", std::process::id()));
        std::fs::rename(&target, &old)
            .map_err(|e| format!("Umbra is in use and couldn't be replaced ({e}). Close Umbra and try again."))?;
    }
    std::fs::rename(&tmp, &target).map_err(|e| format!("Couldn't put Umbra in place: {e}"))?;
    Ok(())
}

/// Removes `umbra.exe.*.old` files left by an install over a running Umbra.
pub fn clean_old_copies() {
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) else { return };
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("umbra.exe.") && name.ends_with(".old") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

fn remove_inno_leftovers(dir: &Path) {
    for f in ["unins000.exe", "unins000.dat", "unins000.msg"] {
        let _ = std::fs::remove_file(dir.join(f));
    }
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Creates or removes the Start menu and desktop shortcuts.
pub fn shell_script(dir: &Path, opts: &Options, uninstall: bool) -> String {
    let exe = dir.join("umbra.exe");
    let mut s = String::from("$ErrorActionPreference = 'Stop'\n$sh = New-Object -ComObject WScript.Shell\n");
    s.push_str("$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'Umbra.lnk'\n");
    s.push_str("$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Umbra.lnk'\n");
    let make = |var: &str| {
        format!(
            "$l = $sh.CreateShortcut({var}); $l.TargetPath = {exe}; $l.WorkingDirectory = {dir}; $l.IconLocation = {exe} + ',0'; $l.Description = 'Umbra'; $l.Save()\n",
            exe = ps_quote(&exe.to_string_lossy()),
            dir = ps_quote(&dir.to_string_lossy()),
        )
    };
    let remove = |var: &str| format!("if (Test-Path {var}) {{ Remove-Item {var} -Force }}\n");
    s.push_str(&if opts.start_menu && !uninstall { make("$start") } else { remove("$start") });
    s.push_str(&if opts.desktop && !uninstall { make("$desk") } else { remove("$desk") });
    s
}

/// Adds or removes Umbra's folder in the user PATH, and tells running programs (new terminals
/// see it; open ones keep their old PATH).
pub fn path_script(dir: &Path, add: bool) -> String {
    format!(
        r#"$ErrorActionPreference = 'Stop'
$dir = {dir}
$key = Get-Item 'HKCU:\Environment'
$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$parts = @($old -split ';' | Where-Object {{ $_ -and ($_.TrimEnd('\') -ne $dir.TrimEnd('\')) }})
if ({add}) {{ $parts += $dir }}
$new = $parts -join ';'
if ($new -ne $old) {{
  Set-ItemProperty -Path 'HKCU:\Environment' -Name 'Path' -Value $new -Type ExpandString
  # Setting any user variable broadcasts the change to running programs.
  [Environment]::SetEnvironmentVariable('UMBRA_SETUP_REFRESH', '1', 'User')
  [Environment]::SetEnvironmentVariable('UMBRA_SETUP_REFRESH', $null, 'User')
}}
"#,
        dir = ps_quote(&dir.to_string_lossy()),
        add = if add { "$true" } else { "$false" },
    )
}

fn run_powershell(script: &str) -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    let out = crate::tools::command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .output()
        .map_err(|e| format!("Couldn't run PowerShell: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("PowerShell failed").trim().to_string())
    }
}

/// A `.reg` file string value: backslashes and quotes escaped.
fn reg_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

const HKCU: &str = "HKEY_CURRENT_USER";

/// The file types whose default program is Umbra's already, so an uninstall can give them back.
fn unclaimed_types() -> Vec<&'static str> {
    FILE_TYPES.iter().copied().filter(|ext| !reg_default_is_set(ext)).collect()
}

/// Whether a file type already has a default program (that isn't Umbra).
fn reg_default_is_set(ext: &str) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let out = crate::tools::command("reg").args(["query", &format!(r"HKCU\Software\Classes\{ext}"), "/ve"]).output();
    out.is_ok_and(|o| {
        let t = String::from_utf8_lossy(&o.stdout);
        o.status.success() && t.contains("REG_SZ") && !t.contains(PROG_ID) && !t.trim_end().ends_with("(value not set)")
    })
}

/// The registry changes of an install: Installed apps entry, "Open with Umbra", file types.
/// `claim_default`: the file types with no default program yet, which Umbra becomes.
pub fn install_reg(dir: &Path, opts: &Options, claim_default: &[&str]) -> String {
    let exe = dir.join("umbra.exe").to_string_lossy().to_string();
    let size_kb = std::fs::metadata(dir.join("umbra.exe")).map(|m| m.len() / 1024).unwrap_or(0) as u32;
    let mut r = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
    let key = |r: &mut String, k: &str| r.push_str(&format!("[{HKCU}\\{k}]\r\n"));
    let del = |r: &mut String, k: &str| r.push_str(&format!("[-{HKCU}\\{k}]\r\n\r\n"));
    let sz = |r: &mut String, name: Option<&str>, v: &str| {
        let n = name.map(reg_str).unwrap_or_else(|| "@".into());
        r.push_str(&format!("{n}={}\r\n", reg_str(v)));
    };
    let dword = |r: &mut String, name: &str, v: u32| r.push_str(&format!("{}=dword:{v:08x}\r\n", reg_str(name)));

    // Installed apps.
    key(&mut r, APP_KEY);
    sz(&mut r, Some("DisplayName"), "Umbra");
    sz(&mut r, Some("DisplayVersion"), VERSION);
    sz(&mut r, Some("Publisher"), "Umbra");
    sz(&mut r, Some("DisplayIcon"), &format!("{exe},0"));
    sz(&mut r, Some("InstallLocation"), &dir.to_string_lossy());
    sz(&mut r, Some("UninstallString"), &format!("\"{exe}\" --uninstall"));
    sz(&mut r, Some("QuietUninstallString"), &format!("\"{exe}\" --uninstall --quiet"));
    sz(&mut r, Some("URLInfoAbout"), "https://github.com/x6nny/UmbraRust");
    // Inno Setup's own values would point at its removed uninstaller.
    r.push_str("\"Inno Setup: App Path\"=-\r\n\"Inno Setup: Setup Version\"=-\r\n");
    dword(&mut r, "NoModify", 1);
    dword(&mut r, "NoRepair", 1);
    dword(&mut r, "EstimatedSize", size_kb);
    r.push_str("\r\n");

    // "Open with Umbra" on folders, folder backgrounds and files.
    for (k, arg) in [
        (r"Software\Classes\Directory\shell\Umbra", "%V"),
        (r"Software\Classes\Directory\Background\shell\Umbra", "%V"),
        (r"Software\Classes\*\shell\Umbra", "%1"),
    ] {
        if opts.open_with {
            key(&mut r, k);
            sz(&mut r, None, "Open with Umbra");
            sz(&mut r, Some("Icon"), &exe);
            r.push_str("\r\n");
            key(&mut r, &format!("{k}\\command"));
            sz(&mut r, None, &format!("\"{exe}\" \"{arg}\""));
            r.push_str("\r\n");
        } else {
            del(&mut r, k);
        }
    }

    // .luau / .lua files.
    let prog = format!(r"Software\Classes\{PROG_ID}");
    let app = r"Software\Classes\Applications\umbra.exe";
    if opts.file_types {
        key(&mut r, &prog);
        sz(&mut r, None, "Luau Script");
        r.push_str("\r\n");
        key(&mut r, &format!(r"{prog}\DefaultIcon"));
        sz(&mut r, None, &format!("{exe},0"));
        r.push_str("\r\n");
        key(&mut r, &format!(r"{prog}\shell\open\command"));
        sz(&mut r, None, &format!("\"{exe}\" \"%1\""));
        r.push_str("\r\n");
        key(&mut r, &format!(r"{app}\shell\open\command"));
        sz(&mut r, None, &format!("\"{exe}\" \"%1\""));
        r.push_str("\r\n");
        key(&mut r, &format!(r"{app}\SupportedTypes"));
        for ext in FILE_TYPES {
            sz(&mut r, Some(ext), "");
        }
        r.push_str("\r\n");
        for ext in FILE_TYPES {
            key(&mut r, &format!(r"Software\Classes\{ext}\OpenWithProgids"));
            r.push_str(&format!("{}=hex(0):\r\n\r\n", reg_str(PROG_ID)));
            if claim_default.contains(&ext) {
                key(&mut r, &format!(r"Software\Classes\{ext}"));
                sz(&mut r, None, PROG_ID);
                r.push_str("\r\n");
            }
        }
    } else {
        r.push_str(&remove_file_types_reg());
    }
    r
}

fn remove_file_types_reg() -> String {
    let mut r = String::new();
    r.push_str(&format!("[-{HKCU}\\Software\\Classes\\{PROG_ID}]\r\n\r\n"));
    r.push_str(&format!("[-{HKCU}\\Software\\Classes\\Applications\\umbra.exe]\r\n\r\n"));
    for ext in FILE_TYPES {
        r.push_str(&format!("[{HKCU}\\Software\\Classes\\{ext}\\OpenWithProgids]\r\n{}=-\r\n\r\n", reg_str(PROG_ID)));
    }
    r
}

/// Everything an uninstall removes from the registry.
pub fn uninstall_reg() -> String {
    let mut r = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
    for k in [
        APP_KEY,
        r"Software\Classes\Directory\shell\Umbra",
        r"Software\Classes\Directory\Background\shell\Umbra",
        r"Software\Classes\*\shell\Umbra",
    ] {
        r.push_str(&format!("[-{HKCU}\\{k}]\r\n\r\n"));
    }
    r.push_str(&remove_file_types_reg());
    r
}

fn reg_import(text: &str) -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    let file = std::env::temp_dir().join(format!("umbra-setup-{}.reg", std::process::id()));
    // .reg files are UTF-16 with a byte order mark.
    let mut bytes = vec![0xFF, 0xFE];
    for u in text.encode_utf16() {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    let out = crate::tools::command("reg").arg("import").arg(&file).output().map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&file);
    let out = out?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("Couldn't update the registry: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

pub const UNINSTALL_STEPS: [&str; 4] = ["Removing shortcuts", "Unregistering from Windows", "Updating PATH", "Removing files"];

/// Runs uninstall step `i` for the install in `dir`. Blocking.
pub fn uninstall_step(i: usize, dir: &Path, remove_data: bool) -> Result<(), String> {
    let none = Options { start_menu: false, desktop: false, open_with: false, file_types: false, path: false };
    match i {
        0 => run_powershell(&shell_script(dir, &none, true)),
        1 => {
            // A file type Umbra was the default program for goes back to having none.
            let mut text = uninstall_reg();
            for ext in FILE_TYPES {
                if reg_default_is(ext, PROG_ID) {
                    text.push_str(&format!("[{HKCU}\\Software\\Classes\\{ext}]\r\n@=-\r\n\r\n"));
                }
            }
            reg_import(&text)
        }
        2 => run_powershell(&path_script(dir, false)),
        _ => {
            if remove_data {
                let _ = std::fs::remove_dir_all(crate::settings::data_dir());
            }
            let _ = std::fs::remove_file(dir.join(MARKER));
            Ok(())
        }
    }
}

fn reg_default_is(ext: &str, value: &str) -> bool {
    cfg!(windows)
        && crate::tools::command("reg")
            .args(["query", &format!(r"HKCU\Software\Classes\{ext}"), "/ve"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(value))
}

/// Deletes the install folder once this program has exited (a running program can't delete its
/// own file).
pub fn remove_folder_after_exit(dir: &Path) {
    if !cfg!(windows) {
        return;
    }
    let dir = dir.to_string_lossy().to_string();
    let script = format!("ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{dir}\"");
    let _ = crate::tools::command("cmd.exe").args(["/c", &script]).current_dir(std::env::temp_dir()).spawn();
}

/// Starts the installed Umbra.
pub fn launch(dir: &Path) {
    let _ = std::process::Command::new(dir.join("umbra.exe")).current_dir(dir).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[::core::prelude::v1::test]
    fn modes() {
        assert_eq!(mode_from(&args(&[]), "umbra.exe"), None);
        assert_eq!(mode_from(&args(&["C:\\proj"]), "umbra.exe"), None);
        assert_eq!(mode_from(&args(&[]), "umbra-gpui-setup-0.2.0.exe"), Some(Mode::Install { dir: None, update: false, silent: false }));
        // What Umbra's updater passes (also to the old Inno installer).
        assert_eq!(
            mode_from(&args(&["/SILENT", "/SUPPRESSMSGBOXES", "/update", "/DIR=C:\\Users\\a\\Umbra GPUI"]), "umbra-gpui-setup-0.2.0.exe"),
            Some(Mode::Install { dir: Some(PathBuf::from("C:\\Users\\a\\Umbra GPUI")), update: true, silent: true })
        );
        assert_eq!(mode_from(&args(&["--uninstall"]), "umbra.exe"), Some(Mode::Uninstall { quiet: false }));
        assert_eq!(mode_from(&args(&["--uninstall", "--quiet"]), "umbra.exe"), Some(Mode::Uninstall { quiet: true }));
    }

    #[::core::prelude::v1::test]
    fn registry_text() {
        let dir = Path::new(r"C:\Users\a b\AppData\Local\Programs\Umbra GPUI");
        // As written in a .reg file (backslashes doubled), with this platform's separator.
        let exe = dir.join("umbra.exe").to_string_lossy().replace('\\', "\\\\");
        let r = install_reg(dir, &Options::default(), &[".luau"]);
        assert!(r.starts_with("Windows Registry Editor Version 5.00"));
        assert!(r.contains(&format!(r#""UninstallString"="\"{exe}\" --uninstall""#)));
        assert!(r.contains(&format!(r#"@="\"{exe}\" \"%V\"""#)));
        assert!(r.contains("[HKEY_CURRENT_USER\\Software\\Classes\\.luau]\r\n@=\"Umbra.SourceFile\""));
        assert!(!r.contains("[HKEY_CURRENT_USER\\Software\\Classes\\.lua]\r\n@="));
        assert!(r.contains("\"Umbra.SourceFile\"=hex(0):"));
        let off = install_reg(dir, &Options { open_with: false, file_types: false, ..Options::default() }, &[]);
        assert!(off.contains("[-HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\Umbra]"));
        assert!(off.contains("[-HKEY_CURRENT_USER\\Software\\Classes\\Umbra.SourceFile]"));
        let u = uninstall_reg();
        assert!(u.contains(&format!("[-HKEY_CURRENT_USER\\{APP_KEY}]")));
    }

    #[::core::prelude::v1::test]
    fn scripts() {
        let dir = Path::new(r"C:\it's\Umbra");
        let exe = dir.join("umbra.exe").to_string_lossy().replace('\'', "''");
        let s = shell_script(dir, &Options { desktop: false, ..Options::default() }, false);
        assert!(s.contains(&format!("$l.TargetPath = '{exe}'")));
        assert!(s.contains("if (Test-Path $desk) { Remove-Item $desk -Force }"));
        let p = path_script(dir, true);
        assert!(p.contains(r"$dir = 'C:\it''s\Umbra'") && p.contains("if ($true)"));
    }
}
