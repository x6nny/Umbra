//! App assets: GPUI Kit's default component icons plus every Lucide icon Umbra uses
//! (the list is every `Lucide::Name` in the source).

use std::borrow::Cow;

use gpui_kit::{AssetSource, Result, SharedString};

gpui_kit::assets::icon_assets!(
    ExtraIcons,
    [
        ArrowUp,
        ArrowUpDown,
        AtSign,
        Bold,
        BookOpenText,
        Boxes,
        Braces,
        CaseSensitive,
        Check,
        ChevronDown,
        ChevronRight,
        ChevronsDownUp,
        CircleStop,
        CircleX,
        CloudDownload,
        CloudUpload,
        Columns2,
        Copy,
        Dot,
        Download,
        Ellipsis,
        ExternalLink,
        EyeOff,
        File,
        FileCode,
        FileDiff,
        FilePlus,
        Files,
        Folder,
        FolderOpen,
        FolderPlus,
        GitBranch,
        GitCommitHorizontal,
        GitMerge,
        Import,
        Info,
        Italic,
        Keyboard,
        ListCollapse,
        Minus,
        Monitor,
        Moon,
        Package,
        PackageCheck,
        PackagePlus,
        PackageSearch,
        Paintbrush,
        Palette,
        PanelLeft,
        Pencil,
        Play,
        Plus,
        Radio,
        RefreshCw,
        Regex,
        ReplaceAll,
        Search,
        Server,
        Settings,
        Shapes,
        Share,
        SquareFunction,
        Star,
        Trash,
        TriangleAlert,
        Undo2,
        Variable,
        WholeWord,
        X,
    ]
);

pub struct AppAssets;

/// Umbra's own SVGs (Git change markers in the gutter).
pub const GUTTER_BAR: &str = "umbra/gutter-bar.svg";
pub const GUTTER_DELETED: &str = "umbra/gutter-deleted.svg";

impl AssetSource for AppAssets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        match path {
            GUTTER_BAR => return Ok(Some(Cow::Borrowed(include_bytes!("../assets/umbra/gutter-bar.svg")))),
            GUTTER_DELETED => return Ok(Some(Cow::Borrowed(include_bytes!("../assets/umbra/gutter-deleted.svg")))),
            _ => {}
        }
        if let Some(bytes) = ExtraIcons.load(path)? {
            return Ok(Some(bytes));
        }
        gpui_kit::assets::Assets.load(path)
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        let mut paths = gpui_kit::assets::Assets.list(path)?;
        paths.extend(ExtraIcons.list(path)?);
        paths.sort();
        paths.dedup();
        Ok(paths)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every `Lucide::Name` used in the source must be in the list above.
    #[test]
    fn every_used_icon_is_listed() {
        fn walk(dir: &std::path::Path, out: &mut String) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push_str(&std::fs::read_to_string(&p).unwrap());
                }
            }
        }
        let mut src = String::new();
        walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut src);
        let listed = include_str!("assets.rs");
        let list = &listed[listed.find("ExtraIcons,").unwrap()..listed.find("];").unwrap()];
        for part in src.split("Lucide::").skip(1) {
            let name: String = part.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            if name.is_empty() || name.contains("Name") {
                continue;
            }
            assert!(list.contains(&format!(" {name},")), "add {name} to the icon list in assets.rs");
        }
    }

    #[test]
    fn extra_icons_load() {
        use gpui_kit::assets::IconName as L;
        for name in [L::Variable, L::SquareFunction, L::GitBranch, L::Columns2, L::EyeOff, L::GitMerge] {
            let path = name.path();
            assert!(AppAssets.load(&path).unwrap().is_some(), "{path}");
        }
    }
}
