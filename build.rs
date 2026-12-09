// Puts the app icon and version info into umbra.exe on Windows.
fn main() {
    println!("cargo:rerun-if-changed=assets/umbra.rc");
    println!("cargo:rerun-if-changed=assets/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let v = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.0.0".into());
        let nums: Vec<&str> = v.split(['-', '+']).next().unwrap_or("0.0.0").split('.').collect();
        let comma = format!("{},{},{},0", nums.first().unwrap_or(&"0"), nums.get(1).unwrap_or(&"0"), nums.get(2).unwrap_or(&"0"));
        // `assets` as an include folder, so rc.exe finds icon.ico wherever it resolves paths from.
        let assets = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default()).join("assets");
        let _ = embed_resource::compile(
            "assets/umbra.rc",
            embed_resource::ParamsMacrosAndIncludeDirs([format!("UMBRA_VER={comma}"), format!("UMBRA_VER_STR=\"{v}\"")], [assets]),
        );
    }
}
