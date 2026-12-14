//! Package browser for Wally and pesde, ported from the Electron app's wally.js: search
//! wally.run or the pesde registry, package pages with versions, dependencies and the README,
//! add/update/remove in wally.toml or pesde.toml. pesde package ids carry a `pesde:` prefix.

use std::{
    collections::{HashMap, HashSet},
    io::Read,
    time::Duration,
};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Selectable as _, Sizable, WindowExt,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::{Input, InputEvent, InputState},
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    notification::Notification,
    text::TextView,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};
use serde_json::Value;

use super::{Page, Workspace};
use crate::{
    pesde,
    project::{self, WallyDep},
};

const WALLY_VERSION: &str = "0.3.2";
/// wally.run's "Popular Packages".
const POPULAR: &[&str] =
    &["sleitnick/knit", "evaera/promise", "sleitnick/signal", "howmanysmall/janitor", "evaera/cmdr", "roblox/roact", "roblox/testez"];

fn api() -> String {
    // UMBRA_WALLY_API points the browser at another registry (or a local mirror for testing).
    std::env::var("UMBRA_WALLY_API").unwrap_or_else(|_| "https://api.wally.run".into())
}

#[derive(Clone, Debug)]
pub struct Summary {
    pub id: String,
    pub description: String,
    pub latest: String,
}

#[derive(Clone, Debug, Default)]
pub struct Version {
    pub version: String,
    pub realm: String,
    pub description: String,
    pub license: String,
    pub authors: Vec<String>,
    pub homepage: Option<String>,
    pub repository: Option<String>,
    /// (group, alias, package id, version spec)
    pub deps: Vec<(&'static str, String, String, String)>,
}

pub struct WallyState {
    pub query: Entity<InputState>,
    pub results: Option<Vec<Summary>>,
    pub searching: bool,
    pub error: Option<String>,
    pub meta: HashMap<String, Result<Vec<Version>, String>>,
    pub readme: HashMap<String, Result<Option<String>, String>>,
    pub loading: HashSet<String>,
    pub deps: Vec<WallyDep>,
    generation: usize,
    task: Option<Task<()>>,
}

impl WallyState {
    pub fn new(window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search Wally packages"));
        Self {
            query,
            results: None,
            searching: false,
            error: None,
            meta: HashMap::new(),
            readme: HashMap::new(),
            loading: HashSet::new(),
            deps: Vec::new(),
            generation: 0,
            task: None,
        }
    }
}

fn parse_version(v: &str) -> (u64, u64, u64, bool) {
    let (core, pre) = v.split_once('-').map(|(c, _)| (c, true)).unwrap_or((v, false));
    let mut it = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0), pre)
}

pub fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    let (x, y) = (parse_version(a), parse_version(b));
    (x.0, x.1, x.2, !x.3).cmp(&(y.0, y.1, y.2, !y.3))
}

pub fn search(query: &str) -> Result<Vec<Summary>, String> {
    let url = format!("{}/v1/package-search?query={}", api(), urlencode(query));
    let bytes = crate::tools::http_get(&url, &[]).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(v.as_array()
        .map(|a| {
            a.iter()
                .map(|p| Summary {
                    id: format!("{}/{}", p["scope"].as_str().unwrap_or(""), p["name"].as_str().unwrap_or("")).to_lowercase(),
                    description: p["description"].as_str().unwrap_or("").to_string(),
                    latest: p["versions"].as_array().and_then(|v| v.first()).and_then(|v| v.as_str()).unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn parse_metadata(v: &Value) -> Vec<Version> {
    let mut out: Vec<Version> = v["versions"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|e| {
                    let p = &e["package"];
                    let s = |k: &str| p[k].as_str().unwrap_or("").to_string();
                    let mut deps = Vec::new();
                    for (group, key) in [("", "dependencies"), ("Server", "server-dependencies"), ("Dev", "dev-dependencies")] {
                        if let Some(o) = e[key].as_object() {
                            for (alias, spec) in o {
                                let spec = spec.as_str().unwrap_or("");
                                let (id, ver) = spec.split_once('@').unwrap_or((spec, ""));
                                deps.push((group, alias.clone(), id.to_lowercase(), ver.to_string()));
                            }
                        }
                    }
                    Version {
                        version: s("version"),
                        realm: s("realm"),
                        description: s("description"),
                        license: s("license"),
                        authors: p["authors"]
                            .as_array()
                            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                            .unwrap_or_default(),
                        homepage: p["homepage"].as_str().map(str::to_string),
                        repository: p["repository"].as_str().map(str::to_string),
                        deps,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| cmp_version(&b.version, &a.version));
    out
}

pub fn metadata(id: &str) -> Result<Vec<Version>, String> {
    let url = format!("{}/v1/package-metadata/{id}", api());
    let bytes = crate::tools::http_get(&url, &[]).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(parse_metadata(&v))
}

/// The README inside a package's zip.
pub fn readme(id: &str, version: &str) -> Result<Option<String>, String> {
    let url = format!("{}/v1/package-contents/{id}/{version}", api());
    let bytes = crate::tools::http_get(&url, &[("Wally-Version", WALLY_VERSION)]).map_err(|e| e.to_string())?;
    Ok(zip_read_text(&bytes, |n| {
        let l = n.to_ascii_lowercase();
        let base = l.rsplit('/').next().unwrap_or(&l);
        matches!(base, "readme" | "readme.md" | "readme.markdown" | "readme.txt")
    }))
}

/// Reads one text file from a zip (stored or deflated), preferring the shallowest match.
pub fn zip_read_text(buf: &[u8], test: impl Fn(&str) -> bool) -> Option<String> {
    let u16_at = |i: usize| buf.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize);
    let u32_at = |i: usize| buf.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    let lo = buf.len().saturating_sub(65_557);
    let eocd = (lo..buf.len().saturating_sub(21)).rev().find(|&i| u32_at(i) == Some(0x0605_4b50))?;
    let count = u16_at(eocd + 10)?;
    let mut off = u32_at(eocd + 16)?;
    let mut entries = Vec::new();
    for _ in 0..count {
        if u32_at(off)? != 0x0201_4b50 {
            break;
        }
        let method = u16_at(off + 10)?;
        let csize = u32_at(off + 20)?;
        let (nl, el, cl) = (u16_at(off + 28)?, u16_at(off + 30)?, u16_at(off + 32)?);
        let local = u32_at(off + 42)?;
        let name = String::from_utf8_lossy(buf.get(off + 46..off + 46 + nl)?).to_string();
        entries.push((name, method, csize, local));
        off += 46 + nl + el + cl;
    }
    let (_, method, csize, local) = entries.into_iter().filter(|e| test(&e.0)).min_by_key(|e| (e.0.matches('/').count(), e.0.len()))?;
    let start = local + 30 + u16_at(local + 26)? + u16_at(local + 28)?;
    let data = buf.get(start..start + csize)?;
    match method {
        0 => Some(String::from_utf8_lossy(data).to_string()),
        8 => {
            let mut s = String::new();
            flate2::read::DeflateDecoder::new(data).read_to_string(&mut s).ok()?;
            Some(s)
        }
        _ => None,
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

impl Workspace {
    pub(super) fn wally_subscriptions(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<Subscription> {
        let q = self.wally.query.clone();
        vec![cx.subscribe_in(&q, window, |this: &mut Self, _, ev: &InputEvent, _window, cx| match ev {
            InputEvent::Change => this.wally_search(Duration::from_millis(300), cx),
            InputEvent::PressEnter { .. } => this.wally_search(Duration::ZERO, cx),
            _ => {}
        })]
    }

    pub(super) fn wally_read_deps(&mut self) {
        let Some(root) = self.root.clone() else {
            self.wally.deps.clear();
            return;
        };
        let mut deps = std::fs::read_to_string(root.join("wally.toml")).map(|t| project::wally_deps(&t)).unwrap_or_default();
        if let Ok(t) = std::fs::read_to_string(root.join("pesde.toml")) {
            deps.extend(pesde::deps(&t).into_iter().filter(|d| d.section != "dev_dependencies" || !d.id.starts_with("pesde/")).map(|d| {
                WallyDep {
                    alias: d.alias,
                    id: format!("pesde:{}", d.id),
                    spec: d.spec,
                    section: if d.target.is_empty() { d.section } else { format!("{} · {}", d.section, d.target) },
                }
            }));
        }
        self.wally.deps = deps;
    }

    fn pesde_source(&self) -> bool {
        self.settings.pkg_source == "pesde"
    }

    fn set_pkg_source(&mut self, pesde: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.pkg_source = if pesde { "pesde" } else { "wally" }.into();
        let ph = if pesde { "Search pesde packages" } else { "Search Wally packages" };
        self.wally.query.update(cx, |q, cx| q.set_placeholder(ph, window, cx));
        self.settings.save();
        self.wally.results = None;
        self.wally_search(Duration::ZERO, cx);
        cx.notify();
    }

    fn wally_search(&mut self, delay: Duration, cx: &mut Context<Self>) {
        let q = self.wally.query.read(cx).value().trim().to_string();
        let use_pesde = self.pesde_source();
        self.wally.generation += 1;
        let generation = self.wally.generation;
        if q.len() < 2 {
            self.wally.results = None;
            self.wally.error = None;
            self.wally.searching = false;
            self.wally.task = None;
            cx.notify();
            return;
        }
        self.wally.task = Some(cx.spawn(async move |this, cx| {
            smol::Timer::after(delay).await;
            let _ = this.update(cx, |this, cx| {
                this.wally.searching = true;
                cx.notify();
            });
            let res = smol::unblock(move || if use_pesde { pesde::search(&q) } else { search(&q) }).await;
            let _ = this.update(cx, |this, cx| {
                if this.wally.generation != generation {
                    return;
                }
                this.wally.searching = false;
                match res {
                    Ok(r) => {
                        this.wally.results = Some(r);
                        this.wally.error = None;
                    }
                    Err(e) => {
                        this.wally.error =
                            Some(format!("Couldn't reach {}: {e}", if use_pesde { "the pesde registry" } else { "wally.run" }))
                    }
                }
                cx.notify();
            });
        }));
    }

    /// Opens a package page, loading its metadata and README.
    pub(super) fn wally_open(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        self.open_page(id.trim_start_matches("pesde:").to_string(), Page::Package(id.clone()), window, cx);
        self.wally_load(id, cx);
    }

    fn wally_load(&mut self, id: String, cx: &mut Context<Self>) {
        if matches!(self.wally.meta.get(&id), Some(Ok(_))) || !self.wally.loading.insert(id.clone()) {
            return;
        }
        cx.spawn(async move |this, cx| {
            let key = id.clone();
            let meta = smol::unblock(move || match key.strip_prefix("pesde:") {
                Some(p) => pesde::metadata(p),
                None => metadata(&key),
            })
            .await;
            let latest_v = meta.as_ref().ok().and_then(|v| v.iter().find(|x| !parse_version(&x.version).3).or(v.first())).cloned();
            let latest = latest_v.as_ref().map(|v| v.version.clone());
            let target = latest_v.map(|v| v.realm).unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.wally.loading.remove(&id);
                this.wally.meta.insert(id.clone(), meta);
                cx.notify();
            });
            if let Some(ver) = latest {
                let (k, v) = (id.clone(), ver.clone());
                let text = smol::unblock(move || match k.strip_prefix("pesde:") {
                    Some(p) => pesde::readme(p, &v, &target),
                    None => readme(&k, &v),
                })
                .await;
                let _ = this.update(cx, |this, cx| {
                    this.wally.readme.insert(format!("{id}@{ver}"), text);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn wally_add(&mut self, id: &str, version: &str, realm: &str, dev: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else {
            window.push_notification("Open your project folder first.", cx);
            return;
        };
        let (file, tool) = if id.starts_with("pesde:") { ("pesde.toml", "pesde Install") } else { ("wally.toml", "Wally Install") };
        let res = match id.strip_prefix("pesde:") {
            Some(p) => pesde::add(&root, p, version, realm, dev),
            None => project::wally_add(&root, id, version, Some(realm), dev),
        };
        let shown = id.trim_start_matches("pesde:");
        match res {
            Ok(action) => {
                self.wally_read_deps();
                self.reload_changed(&[root.join(file)], window, cx);
                self.refresh_tree(cx);
                let msg = format!("{} {shown}@{version} in {file}.", if action == "added" { "Added" } else { "Updated" });
                window.push_notification(Notification::success(format!("{msg} Run {tool} to download it.")), cx);
            }
            Err(e) => window.push_notification(Notification::error(format!("Couldn't update {file}: {e}")), cx),
        }
        cx.notify();
    }

    fn wally_remove(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let file = if id.starts_with("pesde:") { "pesde.toml" } else { "wally.toml" };
        let res = match id.strip_prefix("pesde:") {
            Some(p) => pesde::remove(&root, p),
            None => project::wally_remove(&root, id),
        };
        match res {
            Ok(()) => {
                self.wally_read_deps();
                self.reload_changed(&[root.join(file)], window, cx);
                window.push_notification(format!("Removed {} from {file}.", id.trim_start_matches("pesde:")), cx);
            }
            Err(e) => window.push_notification(Notification::error(e.to_string()), cx),
        }
        cx.notify();
    }

    /// A newer version for a dependency of this project: (new spec, breaking).
    fn dep_update(&self, d: &WallyDep) -> Option<(String, bool)> {
        crate::package_index::update_for(&d.spec, &self.latest_version(&d.id)?)
    }

    /// Updates dependencies to their newest versions in wally.toml / pesde.toml.
    fn update_deps(&mut self, deps: Vec<(WallyDep, String)>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let (mut done, mut failed, mut files, mut tools) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for (d, spec) in deps {
            let res = match d.id.strip_prefix("pesde:") {
                Some(id) => {
                    // The section reads "dependencies · roblox" (section · target).
                    let (sec, target) = d.section.split_once(" · ").unwrap_or((d.section.as_str(), "roblox"));
                    files.push(root.join("pesde.toml"));
                    tools.push("pesde Install");
                    pesde::add(&root, id, &spec, target, sec.starts_with("dev")).map(|_| ())
                }
                None => {
                    let (realm, dev) = match d.section.as_str() {
                        "server-dependencies" => ("server", false),
                        "dev-dependencies" => ("shared", true),
                        _ => ("shared", false),
                    };
                    files.push(root.join("wally.toml"));
                    tools.push("Wally Install");
                    project::wally_add(&root, &d.id, &spec, Some(realm), dev).map(|_| ())
                }
            };
            let name = d.id.trim_start_matches("pesde:").to_string();
            match res {
                Ok(()) => done.push(format!("{name}@{}", spec.trim_start_matches(['^', '~', '=']))),
                Err(e) => failed.push(format!("{name}: {e}")),
            }
        }
        files.dedup();
        tools.dedup();
        self.wally_read_deps();
        self.reload_changed(&files, window, cx);
        if !done.is_empty() {
            let msg = if done.len() == 1 { format!("Updated {}.", done[0]) } else { format!("Updated {} packages.", done.len()) };
            window.push_notification(Notification::success(format!("{msg} Run {} to download.", tools.join(" and "))), cx);
        }
        if !failed.is_empty() {
            window.push_notification(Notification::error(format!("Couldn't update {}", failed.join("; "))), cx);
        }
        cx.notify();
    }

    fn package_row(&self, key: (&'static str, usize), id: &str, detail: String, sub: String, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme().clone();
        let id_s = id.to_string();
        let installed = self.wally.deps.iter().any(|d| d.id == id);
        v_flex()
            .id(key)
            .px_3()
            .py_1p5()
            .gap_0p5()
            .cursor_pointer()
            .hover(|s| s.bg(theme.list_hover))
            .child(
                h_flex()
                    .gap_1p5()
                    .text_sm()
                    .child(Icon::new(if installed { Lucide::PackageCheck } else { Lucide::Package }).xsmall().text_color(if installed {
                        theme.green
                    } else {
                        theme.muted_foreground
                    }))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .overflow_hidden()
                            .text_ellipsis()
                            .whitespace_nowrap()
                            .font_weight(FontWeight::MEDIUM)
                            .child(id.trim_start_matches("pesde:").to_string()),
                    )
                    .child(div().text_xs().text_color(theme.muted_foreground).child(detail)),
            )
            .when(!sub.is_empty(), |el| {
                el.child(
                    div().text_xs().text_color(theme.muted_foreground).overflow_hidden().text_ellipsis().whitespace_nowrap().child(sub),
                )
            })
            .on_click(cx.listener(move |this, _, window, cx| this.wally_open(id_s.clone(), window, cx)))
    }

    pub(super) fn render_packages(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let w = &self.wally;
        let use_pesde = self.pesde_source();
        let manifest = if use_pesde { "pesde.toml" } else { "wally.toml" };
        let has_toml = self.root.as_ref().is_some_and(|r| r.join(manifest).exists());
        let mut list = v_flex().pb_4();
        if let Some(results) = &w.results {
            list = list.child(Self::panel_header("Results", cx));
            if results.is_empty() {
                list = list.child(div().px_3().text_sm().text_color(theme.muted_foreground).child("No packages found."));
            }
            for (i, p) in results.iter().enumerate() {
                list = list.child(self.package_row(("wl-res", i), &p.id, p.latest.clone(), p.description.clone(), cx));
            }
        } else {
            if self.root.is_some() {
                let mine: Vec<&WallyDep> = w.deps.iter().filter(|d| d.id.starts_with("pesde:") == use_pesde).collect();
                let outdated: Vec<(WallyDep, String)> =
                    mine.iter().filter_map(|d| self.dep_update(d).map(|(spec, _)| ((*d).clone(), spec))).collect();
                let busy = self.package_index_busy();
                let ready = self.package_index_ready();
                list = list.child(
                    Self::panel_header("In This Project", cx).child(
                        h_flex()
                            .gap_0p5()
                            .when(!outdated.is_empty(), |el| {
                                let n = outdated.len();
                                el.child(
                                    Button::new("wl-upd-all")
                                        .ghost()
                                        .xsmall()
                                        .icon(Lucide::ArrowUp)
                                        .label(format!("Update All ({n})"))
                                        .on_click(cx.listener(move |this, _, window, cx| this.update_deps(outdated.clone(), window, cx))),
                                )
                            })
                            .when(!mine.is_empty(), |el| {
                                el.child(
                                    Button::new("wl-check")
                                        .ghost()
                                        .xsmall()
                                        .icon(Lucide::RefreshCw)
                                        .loading(busy)
                                        .tooltip(if ready {
                                            "Check for newer versions"
                                        } else {
                                            "Check for newer versions (downloads the package lists once, about 20 MB)"
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| this.explorer_refresh(cx))),
                                )
                            }),
                    ),
                );
                if mine.is_empty() {
                    list = list.child(div().px_3().pb_2().text_xs().text_color(theme.muted_foreground).child(if has_toml {
                        format!("{manifest} has no dependencies yet.")
                    } else {
                        format!("No {manifest} yet. Adding a package creates one.")
                    }));
                }
                for (i, d) in mine.into_iter().enumerate() {
                    let group = match d.section.as_str() {
                        "server-dependencies" => " · server",
                        "dev-dependencies" => " · dev",
                        _ => "",
                    };
                    let row = self.package_row(("wl-dep", i), &d.id, d.spec.clone(), format!("{}{group}", d.alias), cx);
                    match self.dep_update(d) {
                        Some((spec, breaking)) => {
                            let shown = spec.trim_start_matches(['^', '~', '=']).to_string();
                            let dep = d.clone();
                            list = list.child(
                                h_flex().pr_2().child(div().flex_1().min_w_0().child(row)).child(
                                    Button::new(("wl-upd", i))
                                        .xsmall()
                                        .when(breaking, |b| b.warning())
                                        .when(!breaking, |b| b.outline())
                                        .icon(Lucide::ArrowUp)
                                        .label(shown.clone())
                                        .tooltip(if breaking {
                                            format!("Update to {shown}: a new major version, which may change how it works")
                                        } else {
                                            format!("Update to {shown}")
                                        })
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            this.update_deps(vec![(dep.clone(), spec.clone())], window, cx)
                                        })),
                                ),
                            );
                        }
                        None => list = list.child(row),
                    }
                }
            }
            if use_pesde {
                list =
                    list.child(div().px_3().pt_2().text_xs().text_color(theme.muted_foreground).child(
                        "Search the pesde registry above. Packages are added to pesde.toml with their target (roblox, luau, lune).",
                    ));
            } else {
                list = list.child(Self::panel_header("Popular", cx));
                for (i, id) in POPULAR.iter().enumerate() {
                    list = list.child(self.package_row(("wl-pop", i), id, String::new(), String::new(), cx));
                }
            }
        }
        v_flex()
            .size_full()
            .child(
                Self::panel_header("Packages", cx).child(
                    h_flex()
                        .gap_0p5()
                        .child(
                            Button::new("wl-src-wally")
                                .ghost()
                                .xsmall()
                                .label("Wally")
                                .selected(!use_pesde)
                                .on_click(cx.listener(|this, _, window, cx| this.set_pkg_source(false, window, cx))),
                        )
                        .child(
                            Button::new("wl-src-pesde")
                                .ghost()
                                .xsmall()
                                .label("pesde")
                                .selected(use_pesde)
                                .on_click(cx.listener(|this, _, window, cx| this.set_pkg_source(true, window, cx))),
                        )
                        .child(
                            Button::new("wl-explorer")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::PackageSearch)
                                .tooltip("Package Explorer: every Wally and pesde package")
                                .on_click(cx.listener(|this, _, window, cx| this.open_package_explorer(window, cx))),
                        )
                        .child(
                            Button::new("wl-install")
                                .ghost()
                                .xsmall()
                                .icon(Lucide::CloudDownload)
                                .tooltip(if use_pesde { "pesde Install" } else { "Wally Install" })
                                .disabled(!has_toml)
                                .on_click(move |_, window, cx| {
                                    if use_pesde {
                                        window.dispatch_action(Box::new(crate::actions::PesdeInstall), cx)
                                    } else {
                                        window.dispatch_action(Box::new(crate::actions::WallyInstall), cx)
                                    }
                                }),
                        ),
                ),
            )
            .child(div().px_2().pb_1().child(Input::new(&w.query).small().prefix(Icon::new(Lucide::Search).xsmall())))
            .when(w.searching, |el| el.child(div().px_3().text_xs().text_color(theme.muted_foreground).child("Searching…")))
            .when_some(w.error.clone(), |el, e| el.child(div().px_3().text_xs().text_color(theme.red).child(e)))
            .child(div().id("wl-scroll").flex_1().min_h_0().overflow_y_scroll().child(list))
            .into_any_element()
    }

    pub(super) fn render_package_page(&self, id: &str, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let is_pesde = id.starts_with("pesde:");
        let bare = id.trim_start_matches("pesde:").to_string();
        let site = if is_pesde { format!("https://pesde.dev/packages/{bare}") } else { format!("https://wally.run/package/{id}") };
        let manifest = if is_pesde { "pesde.toml" } else { "wally.toml" };
        let header = |desc: String| {
            v_flex()
                .gap_1()
                .child(
                    h_flex()
                        .gap_2()
                        .child(Icon::new(Lucide::Package).size(px(28.)))
                        .child(div().text_xl().font_weight(FontWeight::SEMIBOLD).child(bare.clone()))
                        .when(is_pesde, |el| el.child(div().text_xs().px_1p5().rounded(theme.radius).bg(theme.secondary).child("pesde"))),
                )
                .when(!desc.is_empty(), |el| el.child(div().text_color(theme.muted_foreground).child(desc)))
        };
        let body = match self.wally.meta.get(id) {
            None => {
                v_flex().gap_4().child(header(String::new())).child(div().text_sm().text_color(theme.muted_foreground).child("Loading…"))
            }
            Some(Err(e)) => v_flex()
                .gap_4()
                .child(header(String::new()))
                .child(div().text_sm().text_color(theme.red).child(format!("Couldn't load this package: {e}")))
                .child({
                    let id = id.to_string();
                    Button::new("wl-retry").outline().small().label("Try Again").on_click(cx.listener(move |this, _, _, cx| {
                        this.wally.meta.remove(&id);
                        this.wally_load(id.clone(), cx);
                    }))
                }),
            Some(Ok(versions)) if versions.is_empty() => v_flex().child(header(String::new())).child("This package has no versions."),
            Some(Ok(versions)) => {
                let latest = versions.iter().find(|v| !parse_version(&v.version).3).unwrap_or(&versions[0]).clone();
                let installed = self.wally.deps.iter().find(|d| d.id == id).cloned();
                let realm = if latest.realm.is_empty() {
                    if is_pesde { "roblox".to_string() } else { "shared".to_string() }
                } else {
                    latest.realm.clone()
                };
                let id_s = id.to_string();
                let all_versions: Vec<String> = versions.iter().map(|v| v.version.clone()).collect();
                let view = cx.entity().downgrade();
                let field = |label: &str, value: String| {
                    h_flex()
                        .gap_2()
                        .text_sm()
                        .child(div().w(px(90.)).text_color(theme.muted_foreground).child(label.to_string()))
                        .child(div().child(value))
                };
                let mut actions = h_flex().gap_2();
                {
                    let (id1, v1, r1) = (id_s.clone(), latest.version.clone(), realm.clone());
                    let up_to_date = installed.as_ref().is_some_and(|d| d.spec.trim_start_matches(['^', '=', '~']) == latest.version);
                    actions = actions.child(
                        Button::new("wl-add")
                            .primary()
                            .small()
                            .icon(Lucide::PackagePlus)
                            .label(match &installed {
                                None => format!("Add {}", latest.version),
                                Some(_) if up_to_date => "Up to date".into(),
                                Some(_) => format!("Update to {}", latest.version),
                            })
                            .disabled(up_to_date)
                            .on_click(cx.listener(move |this, _, window, cx| this.wally_add(&id1, &v1, &r1, false, window, cx))),
                    );
                    let r2 = realm.clone();
                    actions = actions.child(Button::new("wl-versions").outline().small().label("Version…").dropdown_menu(
                        move |menu: PopupMenu, _, _| {
                            let mut m = menu.scrollable(true).max_h(px(320.));
                            for ver in &all_versions {
                                let (v, id, ver, r) = (view.clone(), id_s.clone(), ver.clone(), r2.clone());
                                m = m.item(PopupMenuItem::new(ver.clone()).on_click(move |_, window, cx| {
                                    let _ = v.update(cx, |this, cx| this.wally_add(&id, &ver, &r, false, window, cx));
                                }));
                            }
                            m
                        },
                    ));
                    if installed.is_none() {
                        let (id3, v3, r3) = (id.to_string(), latest.version.clone(), realm.clone());
                        actions = actions.child(
                            Button::new("wl-add-dev")
                                .ghost()
                                .small()
                                .label("Add as Dev")
                                .on_click(cx.listener(move |this, _, window, cx| this.wally_add(&id3, &v3, &r3, true, window, cx))),
                        );
                    } else {
                        let id4 = id.to_string();
                        actions = actions.child(
                            Button::new("wl-remove")
                                .ghost()
                                .small()
                                .label("Remove")
                                .on_click(cx.listener(move |this, _, window, cx| this.wally_remove(&id4, window, cx))),
                        );
                    }
                }
                let readme_key = format!("{id}@{}", latest.version);
                let readme = match self.wally.readme.get(&readme_key) {
                    None => div().text_sm().text_color(theme.muted_foreground).child("Loading README…").into_any_element(),
                    Some(Err(e)) => div()
                        .text_sm()
                        .text_color(theme.muted_foreground)
                        .child(format!("Couldn't load the README: {e}"))
                        .into_any_element(),
                    Some(Ok(None)) => {
                        div().text_sm().text_color(theme.muted_foreground).child("This package has no README.").into_any_element()
                    }
                    Some(Ok(Some(text))) => TextView::markdown(SharedString::from(format!("wl-readme-{readme_key}")), text.clone())
                        .selectable(true)
                        .on_link_click(|href, _, _, cx| {
                            if href.starts_with("http") {
                                cx.open_url(href);
                            }
                        })
                        .into_any_element(),
                };
                let mut deps = v_flex().gap_0p5();
                if latest.deps.is_empty() {
                    deps = deps.child(div().text_sm().text_color(theme.muted_foreground).child("None"));
                }
                for (i, (group, alias, dep, spec)) in latest.deps.iter().enumerate() {
                    let d = dep.clone();
                    deps = deps.child(
                        h_flex()
                            .id(("wl-dep-link", i))
                            .gap_2()
                            .text_sm()
                            .child(div().font_family(theme.mono_font_family.clone()).child(alias.clone()))
                            .child(div().text_color(theme.link).cursor_pointer().child(dep.trim_start_matches("pesde:").to_string()))
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(theme.muted_foreground)
                                    .child(format!("{spec}{}", if group.is_empty() { String::new() } else { format!(" · {group}") })),
                            )
                            .on_click(cx.listener(move |this, _, window, cx| this.wally_open(d.clone(), window, cx))),
                    );
                }
                let mut links = h_flex().gap_3().text_sm();
                for (label, url) in [
                    (if is_pesde { "pesde.dev" } else { "wally.run" }, Some(site.clone())),
                    ("Repository", latest.repository.clone()),
                    ("Homepage", latest.homepage.clone()),
                ] {
                    if let Some(url) = url.filter(|u| !u.is_empty()) {
                        links = links.child(
                            h_flex()
                                .id(SharedString::from(format!("wl-link-{label}")))
                                .gap_1()
                                .text_color(theme.link)
                                .cursor_pointer()
                                .child(Icon::new(Lucide::ExternalLink).xsmall())
                                .child(label)
                                .on_click(move |_, _, cx| cx.open_url(&url)),
                        );
                    }
                }
                v_flex()
                    .gap_4()
                    .child(header(latest.description.clone()))
                    .child(actions)
                    .when_some(installed, |el, d| {
                        el.child(div().text_sm().text_color(theme.muted_foreground).child(if d.id.starts_with("pesde:") {
                            format!("In {manifest} as {} (version {}, {})", d.alias, d.spec, d.section)
                        } else {
                            format!("In {manifest} as {} = \"{}@{}\" ({})", d.alias, d.id, d.spec, d.section)
                        }))
                    })
                    .child(
                        v_flex()
                            .gap_1()
                            .child(field("Latest", latest.version.clone()))
                            .child(field(if is_pesde { "Target" } else { "Realm" }, realm))
                            .when(!latest.license.is_empty(), |el| el.child(field("License", latest.license.clone())))
                            .when(!latest.authors.is_empty(), |el| el.child(field("Authors", latest.authors.join(", "))))
                            .child(field("Versions", format!("{}", versions.len()))),
                    )
                    .child(links)
                    .child(v_flex().gap_1().child(div().font_weight(FontWeight::SEMIBOLD).child("Dependencies")).child(deps))
                    .child(div().h(px(1.)).bg(theme.border))
                    .child(readme)
            }
        };
        div()
            .id(SharedString::from(format!("wl-page-{id}")))
            .size_full()
            .overflow_y_scroll()
            .bg(theme.background)
            .child(div().max_w(px(900.)).mx_auto().px_8().py_6().child(body))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn versions() {
        let v = serde_json::json!({ "versions": [
            { "package": { "version": "1.0.0", "realm": "shared" } },
            { "package": { "version": "1.2.0-rc.1", "realm": "shared" } },
            { "package": { "version": "1.1.0", "realm": "shared", "license": "MIT", "authors": ["a"] },
              "dependencies": { "Promise": "evaera/promise@^4.0.0" }, "server-dependencies": {} },
        ]});
        let m = parse_metadata(&v);
        assert_eq!(m.iter().map(|x| x.version.as_str()).collect::<Vec<_>>(), ["1.2.0-rc.1", "1.1.0", "1.0.0"]);
        assert_eq!(m[1].deps, vec![("", "Promise".to_string(), "evaera/promise".to_string(), "^4.0.0".to_string())]);
        assert!(cmp_version("1.2.0", "1.2.0-rc.1").is_gt());
    }

    #[::core::prelude::v1::test]
    fn zip_readme() {
        // A zip with a deflated README.md, built by Python's zipfile.
        let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/readme.zip"));
        let Ok(bytes) = bytes else { return };
        let text = zip_read_text(&bytes, |n| n.to_lowercase().ends_with("readme.md")).unwrap();
        assert!(text.starts_with("# Signal"));
    }
}
