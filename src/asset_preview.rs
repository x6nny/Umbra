//! Hover previews for Roblox asset ids (`rbxassetid://123`, `roblox.com/asset/?id=123`,
//! `rbxthumb://type=Asset&id=123…`): the thumbnail, name, type and creator, from Roblox's public
//! thumbnails and economy APIs. Results are kept for the session.

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};

use gpui_kit::component::input::{Rope, RopeExt as _};
use gpui_kit::{App, AppContext as _, Task};
use lsp_types::{Hover, HoverContents, MarkupContent, MarkupKind};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AssetInfo {
    pub name: String,
    pub kind: String,
    pub creator: String,
    pub image_url: Option<String>,
}

static CACHE: LazyLock<Mutex<HashMap<u64, Option<AssetInfo>>>> = LazyLock::new(Default::default);

/// UMBRA_ROBLOX_API points the requests at a mirror (or a local mock for testing).
fn api(sub: &str) -> String {
    match std::env::var("UMBRA_ROBLOX_API") {
        Ok(base) => format!("{}/{sub}", base.trim_end_matches('/')),
        Err(_) => format!("https://{sub}.roblox.com"),
    }
}

/// The asset id in an asset URL around byte `col` of `line`.
pub fn asset_at(line: &str, col: usize) -> Option<u64> {
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)rbxassetid://(\d+)|roblox\.com/asset/?\?id=(\d+)|rbxthumb://[^\s]*?\bid=(\d+)[^\s]*").unwrap()
    });
    RE.captures_iter(line).find_map(|c| {
        let m = c.get(0)?;
        if col < m.start() || col > m.end() {
            return None;
        }
        (1..=3).find_map(|i| c.get(i)).and_then(|n| n.as_str().parse().ok())
    })
}

/// Roblox's asset type ids.
pub fn type_name(id: u64) -> &'static str {
    match id {
        1 => "Image",
        2 => "T-Shirt",
        3 => "Audio",
        4 => "Mesh",
        5 => "Script",
        8 => "Hat",
        9 => "Place",
        10 => "Model",
        11 => "Shirt",
        12 => "Pants",
        13 => "Decal",
        17 => "Head",
        18 => "Face",
        19 => "Gear",
        21 => "Badge",
        24 => "Animation",
        34 => "Game Pass",
        38 => "Plugin",
        40 => "Mesh Part",
        41 => "Hair",
        42 => "Face Accessory",
        43 => "Neck Accessory",
        44 => "Shoulder Accessory",
        45 => "Front Accessory",
        46 => "Back Accessory",
        47 => "Waist Accessory",
        61 => "Emote",
        62 => "Video",
        63 => "Texture Pack",
        73 => "Font Family",
        76 => "Eyebrow",
        77 => "Eyelash",
        79 => "Dynamic Head",
        _ => "Asset",
    }
}

/// Looks an asset up (blocking). None when Roblox doesn't know it.
pub fn fetch(id: u64) -> Option<AssetInfo> {
    if let Some(hit) = CACHE.lock().unwrap().get(&id) {
        return hit.clone();
    }
    let details = crate::tools::http_get(&format!("{}/v2/assets/{id}/details", api("economy")), &[("Accept", "application/json")])
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
    let thumb = crate::tools::http_get(
        &format!("{}/v1/assets?assetIds={id}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false", api("thumbnails")),
        &[("Accept", "application/json")],
    )
    .ok()
    .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
    let mut info = parse(details.as_ref(), thumb.as_ref());
    // The picture itself, embedded in the hover (it can't fetch web images on its own).
    if let Some(i) = info.as_mut() {
        i.image_url = i
            .image_url
            .take()
            .and_then(|url| crate::tools::http_get(&url, &[]).ok())
            .filter(|b| b.starts_with(b"\x89PNG"))
            .map(|png| format!("data:image/png;base64,{}", base64(&png)));
    }
    // Failed lookups aren't kept: the network may be back next time.
    if info.is_some() {
        CACHE.lock().unwrap().insert(id, info.clone());
    }
    info
}

pub fn parse(details: Option<&serde_json::Value>, thumb: Option<&serde_json::Value>) -> Option<AssetInfo> {
    let image_url = thumb
        .and_then(|t| t["data"].as_array()?.first().cloned())
        .filter(|d| d["state"].as_str() == Some("Completed"))
        .and_then(|d| d["imageUrl"].as_str().map(str::to_string))
        .filter(|u| !u.is_empty());
    let d = details.filter(|d| d["Name"].is_string());
    if d.is_none() && image_url.is_none() {
        return None;
    }
    Some(AssetInfo {
        name: d.and_then(|d| d["Name"].as_str()).unwrap_or("").to_string(),
        kind: d.and_then(|d| d["AssetTypeId"].as_u64()).map(type_name).unwrap_or("Asset").to_string(),
        creator: d.and_then(|d| d["Creator"]["Name"].as_str()).unwrap_or("").to_string(),
        image_url,
    })
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(T[(n >> (18 - 6 * i)) as usize & 63] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub fn markdown(id: u64, info: Option<&AssetInfo>) -> String {
    let link = format!("[Open on Roblox](https://create.roblox.com/store/asset/{id})");
    let Some(i) = info else {
        return format!(
            "**Roblox asset {id}**\n\nCouldn't load this asset's details (it may be private or deleted, or you're offline).\n\n{link}"
        );
    };
    let mut s = String::new();
    if let Some(url) = &i.image_url {
        s.push_str(&format!("![{}]({url})\n\n", i.kind));
    }
    s.push_str(&format!("**{}**\n\n", if i.name.is_empty() { format!("Asset {id}") } else { i.name.replace('*', "\\*") }));
    let mut meta = vec![i.kind.clone()];
    if !i.creator.is_empty() {
        meta.push(format!("by {}", i.creator));
    }
    meta.push(format!("`{id}`"));
    s.push_str(&meta.join(" · "));
    s.push_str(&format!("\n\n{link}"));
    s
}

/// A hover for the asset id under the cursor, if there is one.
pub fn hover(rope: &Rope, offset: usize, cx: &mut App) -> Option<Task<anyhow::Result<Option<Hover>>>> {
    let pos = rope.offset_to_position(offset);
    let line_start = rope.line_start_offset(pos.line as usize);
    let line_end = rope.line_end_offset(pos.line as usize);
    let line = rope.slice(line_start..line_end).to_string();
    let id = asset_at(&line, offset - line_start)?;
    Some(cx.background_spawn(async move {
        let info = fetch(id);
        Ok(Some(Hover {
            contents: HoverContents::Markup(MarkupContent { kind: MarkupKind::Markdown, value: markdown(id, info.as_ref()) }),
            range: None,
        }))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn ids() {
        let l = r#"Image = "rbxassetid://1234567","#;
        assert_eq!(asset_at(l, 12), Some(1234567));
        assert_eq!(asset_at(l, 2), None);
        assert_eq!(asset_at(r#"x = "http://www.roblox.com/asset/?id=987""#, 20), Some(987));
        assert_eq!(asset_at(r#""rbxthumb://type=Asset&id=55&w=150&h=150""#, 10), Some(55));
    }

    #[::core::prelude::v1::test]
    fn parsing() {
        let d = serde_json::json!({"Name": "Sword Icon", "AssetTypeId": 13, "Creator": {"Name": "Roblox"}});
        let t =
            serde_json::json!({"data": [{"targetId": 1, "state": "Completed", "imageUrl": "https://tr.rbxcdn.com/x/150/150/Image/Png"}]});
        let i = parse(Some(&d), Some(&t)).unwrap();
        assert_eq!(
            i,
            AssetInfo {
                name: "Sword Icon".into(),
                kind: "Decal".into(),
                creator: "Roblox".into(),
                image_url: Some("https://tr.rbxcdn.com/x/150/150/Image/Png".into())
            }
        );
        let md = markdown(1, Some(&i));
        assert!(md.starts_with("![Decal](https://tr.rbxcdn.com/x/150/150/Image/Png)"));
        assert!(md.contains("**Sword Icon**") && md.contains("Decal · by Roblox · `1`"));
        // Audio: no thumbnail.
        let blocked = serde_json::json!({"data": [{"state": "Blocked", "imageUrl": ""}]});
        let a = parse(Some(&serde_json::json!({"Name": "Theme", "AssetTypeId": 3, "Creator": {"Name": "A"}})), Some(&blocked)).unwrap();
        assert_eq!((a.kind.as_str(), a.image_url), ("Audio", None));
        assert!(parse(None, None).is_none());
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
