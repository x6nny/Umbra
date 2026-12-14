//! Crash reports. If Umbra panics, the details go to a file in its data folder (a release build
//! has no console to print them to), and the next start offers to open it.

use std::path::PathBuf;

pub fn dir() -> PathBuf {
    crate::settings::data_dir().join("crashes")
}

/// Keeps this many reports.
const KEEP: usize = 10;

/// Installs the panic hook. Call first thing in `main`.
pub fn install() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = write_report(info);
        default(info);
    }));
}

fn write_report(info: &std::panic::PanicHookInfo) -> std::io::Result<PathBuf> {
    let msg = info
        .payload()
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "(no message)".into());
    let at = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_default();
    let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
    let now = crate::package_index::now();
    let report = report_text(&msg, &at, &thread, now, &std::backtrace::Backtrace::force_capture().to_string());
    let dir = dir();
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("crash-{now}.txt"));
    std::fs::write(&file, report)?;
    prune(&dir);
    Ok(file)
}

pub fn report_text(msg: &str, at: &str, thread: &str, time: i64, backtrace: &str) -> String {
    format!(
        "Umbra {version} crashed\n\
         Time: {time} (Unix seconds)\n\
         OS: {os} {arch}\n\
         Thread: {thread}\n\
         Where: {at}\n\
         Message: {msg}\n\
         \n\
         Backtrace:\n{backtrace}\n",
        version = env!("CARGO_PKG_VERSION"),
        os = std::env::consts::OS,
        arch = std::env::consts::ARCH,
    )
}

fn prune(dir: &std::path::Path) {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "txt")).collect())
        .unwrap_or_default();
    files.sort();
    while files.len() > KEEP {
        let _ = std::fs::remove_file(files.remove(0));
    }
}

/// The newest crash report not shown yet, marked as shown.
pub fn take_unseen() -> Option<(PathBuf, String)> {
    let dir = dir();
    let mut files: Vec<PathBuf> =
        std::fs::read_dir(&dir).ok()?.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "txt")).collect();
    files.sort();
    let newest = files.pop()?;
    let seen = dir.join("last-seen");
    let name = newest.file_name()?.to_string_lossy().to_string();
    if std::fs::read_to_string(&seen).is_ok_and(|s| s.trim() == name) {
        return None;
    }
    let _ = std::fs::write(&seen, &name);
    let text = std::fs::read_to_string(&newest).ok()?;
    // The one-line reason: "Message: …".
    let reason = text.lines().find_map(|l| l.strip_prefix("Message: ")).unwrap_or("unknown error").to_string();
    Some((newest, reason))
}

#[cfg(test)]
mod tests {
    #[::core::prelude::v1::test]
    fn report() {
        let r = super::report_text("index out of bounds", "src/x.rs:1:2", "main", 1700000000, "  0: foo");
        assert!(r.starts_with(&format!("Umbra {} crashed", env!("CARGO_PKG_VERSION"))));
        assert!(r.contains("Message: index out of bounds") && r.contains("Where: src/x.rs:1:2") && r.contains("  0: foo"));
    }
}
