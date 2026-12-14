//! The Package Explorer: every Wally and pesde package, with search, sorting, a registry filter
//! and favorites. The lists come from the registries' indexes (`package_index`), checked for new
//! publishes every minute while the page is open, or with Refresh.

use std::{collections::HashMap, sync::Arc, time::Duration};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Selectable as _, Sizable, StyledExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::{Input, InputEvent, InputState},
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{Page, Workspace};
use crate::package_index::{self, IndexPackage, Registry};

/// How often the lists are checked for new publishes while the explorer is open.
pub const REFRESH_EVERY: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    Updated,
    Newest,
    Name,
    Versions,
}

impl Sort {
    const ALL: [Sort; 4] = [Sort::Updated, Sort::Newest, Sort::Name, Sort::Versions];

    fn label(self) -> &'static str {
        match self {
            Sort::Updated => "Recently updated",
            Sort::Newest => "Newest packages",
            Sort::Name => "Name (A–Z)",
            Sort::Versions => "Most versions",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Status {
    /// First download of the index.
    Downloading,
    Checking,
    Ready,
    Error(String),
}

pub struct ExplorerState {
    pub query: Entity<InputState>,
    /// None: both registries.
    registry: Option<Registry>,
    sort: Sort,
    favorites_only: bool,
    packages: HashMap<Registry, Arc<Vec<IndexPackage>>>,
    /// Lowercase `id description authors` per package, for search.
    haystacks: HashMap<Registry, Arc<Vec<String>>>,
    status: HashMap<Registry, Status>,
    /// When the lists were last checked (Unix seconds).
    checked: Option<i64>,
    /// The packages shown, filtered and sorted.
    shown: Vec<(Registry, usize)>,
    refreshing: bool,
    /// Reading the local copies of the indexes (for the update check), without fetching.
    loading_local: bool,
    scroll: UniformListScrollHandle,
    _refresh: Option<Task<()>>,
    _timer: Option<Task<()>>,
    _query_sub: Option<Subscription>,
}

impl ExplorerState {
    pub fn new(window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search packages, descriptions and authors"));
        Self {
            query,
            registry: None,
            sort: Sort::Updated,
            favorites_only: false,
            packages: HashMap::new(),
            haystacks: HashMap::new(),
            status: HashMap::new(),
            checked: None,
            shown: Vec::new(),
            refreshing: false,
            loading_local: false,
            scroll: UniformListScrollHandle::new(),
            _refresh: None,
            _timer: None,
            _query_sub: None,
        }
    }
}

fn fav_key(reg: Registry, id: &str) -> String {
    format!("{}:{id}", reg.key())
}

/// The id the package page uses (pesde packages carry a `pesde:` prefix).
fn page_id(reg: Registry, id: &str) -> String {
    match reg {
        Registry::Wally => id.to_string(),
        Registry::Pesde => format!("pesde:{id}"),
    }
}

impl Workspace {
    pub(super) fn on_open_package_explorer(
        &mut self,
        _: &crate::actions::OpenPackageExplorer,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_package_explorer(window, cx);
    }

    pub(super) fn open_package_explorer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.open_page("Package Explorer".into(), Page::PackageExplorer, window, cx);
        if self.explorer._query_sub.is_none() {
            let q = self.explorer.query.clone();
            self.explorer._query_sub = Some(cx.subscribe_in(&q, window, |this, _, e: &InputEvent, _, cx| {
                if matches!(e, InputEvent::Change) {
                    this.explorer_filter(cx);
                }
            }));
        }
        if self.explorer._timer.is_none() {
            self.explorer_refresh(cx);
            // Check again every minute while the explorer is open.
            self.explorer._timer = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(REFRESH_EVERY).await;
                    let open = this
                        .update(cx, |this, cx| {
                            let open = this.docs.iter().any(|d| matches!(d.page, Some(Page::PackageExplorer)));
                            if open {
                                this.explorer_refresh(cx);
                            } else {
                                this.explorer._timer = None;
                            }
                            open
                        })
                        .unwrap_or(false);
                    if !open {
                        break;
                    }
                }
            }));
        }
    }

    /// Reads the local copies (if any) at once, then fetches what's new from both registries.
    pub(super) fn explorer_refresh(&mut self, cx: &mut Context<Self>) {
        if self.explorer.refreshing {
            return;
        }
        self.explorer.refreshing = true;
        for reg in Registry::ALL {
            let s = if self.explorer.packages.contains_key(&reg) || reg.dir().join("HEAD").is_file() {
                Status::Checking
            } else {
                Status::Downloading
            };
            self.explorer.status.insert(reg, s);
        }
        cx.notify();
        let jobs = Registry::ALL.map(|reg| {
            let have = self.explorer.packages.contains_key(&reg);
            cx.background_spawn(async move {
                // What's on disk first, so the list shows even when offline.
                let first = if have { None } else { package_index::load(reg).ok().flatten() };
                let synced = package_index::sync(reg);
                let fresh = match &synced {
                    Ok(true) => Some(package_index::load(reg)),
                    _ => None,
                };
                (reg, first, synced, fresh)
            })
        });
        self.explorer._refresh = Some(cx.spawn(async move |this, cx| {
            for job in jobs {
                let (reg, first, synced, fresh) = job.await;
                let _ = this.update(cx, |this, cx| {
                    if let Some(p) = first {
                        this.explorer_set(reg, p);
                    }
                    let status = match (synced, fresh) {
                        (Err(e), _) | (Ok(_), Some(Err(e))) => Status::Error(e),
                        (Ok(_), Some(Ok(Some(p)))) => {
                            this.explorer_set(reg, p);
                            Status::Ready
                        }
                        _ => Status::Ready,
                    };
                    this.explorer.status.insert(reg, status);
                    this.explorer_filter(cx);
                });
            }
            let _ = this.update(cx, |this, cx| {
                this.explorer.refreshing = false;
                if this.explorer.status.values().any(|s| *s == Status::Ready) {
                    this.explorer.checked = Some(package_index::now());
                }
                cx.notify();
            });
        }));
    }

    /// Reads the indexes Umbra already has on disk (no download), for the update check.
    pub(super) fn load_package_index(&mut self, cx: &mut Context<Self>) {
        let e = &self.explorer;
        if e.loading_local || e.refreshing || !e.packages.is_empty() || !Registry::ALL.iter().any(|r| r.dir().join("HEAD").is_file()) {
            return;
        }
        self.explorer.loading_local = true;
        let job = cx.background_spawn(async move { Registry::ALL.map(|r| (r, package_index::load(r).ok().flatten())) });
        cx.spawn(async move |this, cx| {
            let loaded = job.await;
            let _ = this.update(cx, |this, cx| {
                for (reg, pkgs) in loaded {
                    if let Some(p) = pkgs {
                        if !this.explorer.packages.contains_key(&reg) {
                            this.explorer_set(reg, p);
                        }
                    }
                }
                this.explorer.loading_local = false;
                this.explorer_filter(cx);
            });
        })
        .detach();
    }

    /// Whether the package lists are loaded (from disk or a refresh).
    pub(super) fn package_index_ready(&self) -> bool {
        !self.explorer.packages.is_empty()
    }

    pub(super) fn package_index_busy(&self) -> bool {
        self.explorer.loading_local || self.explorer.refreshing
    }

    /// The newest version of a dependency (`scope/name`, or `pesde:scope/name`) in the indexes.
    pub(super) fn latest_version(&self, dep_id: &str) -> Option<String> {
        let (reg, id) = match dep_id.strip_prefix("pesde:") {
            Some(id) => (Registry::Pesde, id),
            None => (Registry::Wally, dep_id),
        };
        let pkgs = self.explorer.packages.get(&reg)?;
        let i = pkgs.binary_search_by(|p| p.id.as_str().cmp(id)).ok()?;
        Some(pkgs[i].latest.clone())
    }

    fn explorer_set(&mut self, reg: Registry, pkgs: Vec<IndexPackage>) {
        let hay = pkgs
            .iter()
            .map(|p| format!("{} {} {} {}", p.id, p.description, p.authors.join(" "), p.kinds.join(" ")).to_lowercase())
            .collect();
        self.explorer.packages.insert(reg, Arc::new(pkgs));
        self.explorer.haystacks.insert(reg, Arc::new(hay));
    }

    /// Recomputes the list shown from the search, filters and sort.
    pub(super) fn explorer_filter(&mut self, cx: &mut Context<Self>) {
        let e = &self.explorer;
        let query = e.query.read(cx).value().to_lowercase();
        let terms: Vec<&str> = query.split_whitespace().collect();
        let favs = &self.settings.favorite_packages;
        let mut shown: Vec<(Registry, usize, bool)> = Vec::new();
        for reg in Registry::ALL {
            if e.registry.is_some_and(|r| r != reg) {
                continue;
            }
            let (Some(pkgs), Some(hay)) = (e.packages.get(&reg), e.haystacks.get(&reg)) else { continue };
            for (i, p) in pkgs.iter().enumerate() {
                if e.favorites_only && !favs.contains(&fav_key(reg, &p.id)) {
                    continue;
                }
                if !terms.iter().all(|t| hay[i].contains(t)) {
                    continue;
                }
                // Searching: packages whose name matches come before description matches.
                let name_hit = !terms.is_empty() && terms.iter().all(|t| p.id.to_lowercase().contains(t));
                shown.push((reg, i, name_hit));
            }
        }
        let get = |reg: Registry, i: usize| &e.packages[&reg][i];
        shown.sort_by(|a, b| {
            let (pa, pb) = (get(a.0, a.1), get(b.0, b.1));
            b.2.cmp(&a.2).then_with(|| {
                match e.sort {
                    Sort::Updated => pb.updated.cmp(&pa.updated),
                    Sort::Newest => pb.created.cmp(&pa.created),
                    Sort::Versions => pb.versions.cmp(&pa.versions),
                    Sort::Name => std::cmp::Ordering::Equal,
                }
                .then_with(|| name_of(&pa.id).cmp(&name_of(&pb.id)))
                .then_with(|| pa.id.cmp(&pb.id))
            })
        });
        self.explorer.shown = shown.into_iter().map(|(r, i, _)| (r, i)).collect();
        self.explorer.scroll.scroll_to_item(0, ScrollStrategy::Top);
        cx.notify();
    }

    fn toggle_favorite(&mut self, reg: Registry, id: &str, cx: &mut Context<Self>) {
        let key = fav_key(reg, id);
        let favs = &mut self.settings.favorite_packages;
        if let Some(i) = favs.iter().position(|f| *f == key) {
            favs.remove(i);
        } else {
            favs.push(key);
        }
        self.settings.save();
        if self.explorer.favorites_only {
            self.explorer_filter(cx);
        }
        cx.notify();
    }

    pub(super) fn render_package_explorer(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let e = &self.explorer;
        let count = |reg: Registry| e.packages.get(&reg).map(|p| p.len()).unwrap_or(0);
        let (nw, np) = (count(Registry::Wally), count(Registry::Pesde));
        let fmt = |n: usize| {
            let s = n.to_string();
            let mut out = String::new();
            for (i, c) in s.chars().enumerate() {
                if i > 0 && (s.len() - i) % 3 == 0 {
                    out.push(',');
                }
                out.push(c);
            }
            out
        };
        let downloading = e.status.values().any(|s| *s == Status::Downloading);
        let errors: Vec<String> = Registry::ALL
            .iter()
            .filter_map(|r| match e.status.get(r) {
                Some(Status::Error(msg)) => Some(format!("{}: {}", r.label(), msg.lines().next().unwrap_or(""))),
                _ => None,
            })
            .collect();
        let status_text = if downloading {
            "Downloading the package lists (about 20 MB, first time only)…".to_string()
        } else if e.refreshing {
            "Checking for new packages…".to_string()
        } else if let Some(t) = e.checked {
            let ago = package_index::ago(t, package_index::now());
            format!("Checked {ago} · every minute")
        } else {
            String::new()
        };

        let reg_btn = |id: &'static str, label: &'static str, reg: Option<Registry>, cx: &mut Context<Self>| {
            Button::new(id).ghost().xsmall().label(label).selected(e.registry == reg).on_click(cx.listener(move |this, _, _, cx| {
                this.explorer.registry = reg;
                this.explorer_filter(cx);
            }))
        };
        let sort = e.sort;
        let view = cx.entity().downgrade();
        let toolbar = h_flex()
            .gap_2()
            .items_center()
            .child(div().flex_1().child(Input::new(&e.query).small().prefix(Icon::new(Lucide::Search).xsmall()).cleanable(true)))
            .child(
                h_flex()
                    .gap_0p5()
                    .child(reg_btn("pe-all", "All", None, cx))
                    .child(reg_btn("pe-wally", "Wally", Some(Registry::Wally), cx))
                    .child(reg_btn("pe-pesde", "pesde", Some(Registry::Pesde), cx)),
            )
            .child(
                Button::new("pe-favs")
                    .ghost()
                    .xsmall()
                    .icon(Icon::new(Lucide::Star).when(e.favorites_only, |i| i.text_color(theme.yellow)))
                    .label("Favorites only")
                    .selected(e.favorites_only)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.explorer.favorites_only = !this.explorer.favorites_only;
                        this.explorer_filter(cx);
                    })),
            )
            .child(Button::new("pe-sort").outline().xsmall().icon(Lucide::ArrowUpDown).label(sort.label()).dropdown_menu(
                move |menu: PopupMenu, _, _| {
                    let mut m = menu;
                    for s in Sort::ALL {
                        let v = view.clone();
                        m = m.item(PopupMenuItem::new(s.label()).checked(s == sort).on_click(move |_, _, cx| {
                            let _ = v.update(cx, |this, cx| {
                                this.explorer.sort = s;
                                this.explorer_filter(cx);
                            });
                        }));
                    }
                    m
                },
            ));

        let total = e.shown.len();
        let summary = if nw + np == 0 {
            String::new()
        } else if e.favorites_only && self.settings.favorite_packages.is_empty() {
            "No favorites yet: click the star next to a package to add it.".to_string()
        } else {
            format!("{} package{}", fmt(total), if total == 1 { "" } else { "s" })
        };

        let list: AnyElement = if total > 0 {
            uniform_list(
                "pe-list",
                total,
                cx.processor(|this, range: std::ops::Range<usize>, _, cx| range.map(|i| this.explorer_row(i, cx)).collect::<Vec<_>>()),
            )
            .track_scroll(&e.scroll)
            .flex_1()
            .w_full()
            .into_any_element()
        } else {
            let msg = if downloading || (nw + np == 0 && e.refreshing) {
                "Getting every package from Wally and pesde…"
            } else if nw + np == 0 {
                "No package lists yet. Check your connection and press Refresh."
            } else if e.favorites_only {
                "No favorites match."
            } else {
                "No packages match your search."
            };
            div().flex_1().p_6().text_sm().text_color(theme.muted_foreground).child(msg).into_any_element()
        };

        v_flex()
            .size_full()
            .bg(theme.background)
            .child(
                v_flex()
                    .gap_3()
                    .px_6()
                    .pt_5()
                    .pb_3()
                    .border_b_1()
                    .border_color(theme.border)
                    .child(
                        h_flex()
                            .gap_3()
                            .items_center()
                            .child(Icon::new(Lucide::PackageSearch).text_color(theme.muted_foreground))
                            .child(div().text_lg().font_semibold().child("Package Explorer"))
                            .when(nw + np > 0, |el| {
                                el.child(div().text_sm().text_color(theme.muted_foreground).child(format!(
                                    "{} Wally · {} pesde",
                                    fmt(nw),
                                    fmt(np)
                                )))
                            })
                            .child(div().flex_1())
                            .child(div().text_xs().text_color(theme.muted_foreground).child(status_text))
                            .child(
                                Button::new("pe-refresh")
                                    .ghost()
                                    .small()
                                    .icon(Lucide::RefreshCw)
                                    .label("Refresh")
                                    .loading(e.refreshing)
                                    .disabled(e.refreshing)
                                    .on_click(cx.listener(|this, _, _, cx| this.explorer_refresh(cx))),
                            ),
                    )
                    .children(errors.into_iter().map(|msg| div().text_xs().text_color(theme.red).child(msg)))
                    .child(toolbar)
                    .child(div().text_xs().text_color(theme.muted_foreground).child(summary)),
            )
            .child(v_flex().flex_1().min_h_0().w_full().child(list))
            .into_any_element()
    }

    fn explorer_row(&self, i: usize, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let Some(&(reg, ix)) = self.explorer.shown.get(i) else { return div().into_any_element() };
        let p = &self.explorer.packages[&reg][ix];
        let (scope, name) = p.id.split_once('/').unwrap_or(("", &p.id));
        let fav = self.settings.favorite_packages.contains(&fav_key(reg, &p.id));
        let id = p.id.clone();
        let open_id = page_id(reg, &p.id);
        let updated = package_index::ago(p.updated, package_index::now());
        let badge =
            |text: String, color: Hsla| div().px_1p5().rounded(px(4.)).text_xs().text_color(color).bg(color.opacity(0.12)).child(text);
        let reg_color = match reg {
            Registry::Wally => theme.blue,
            Registry::Pesde => theme.magenta,
        };
        h_flex()
            .id(("pe-row", i))
            .w_full()
            .h(px(58.))
            .px_4()
            .gap_3()
            .items_center()
            .border_b_1()
            .border_color(theme.border.opacity(0.5))
            .cursor_pointer()
            .hover(|s| s.bg(theme.list_hover))
            .on_click(cx.listener(move |this, _, window, cx| this.wally_open(open_id.clone(), window, cx)))
            .child(
                Button::new(("pe-fav", i))
                    .ghost()
                    .xsmall()
                    .icon(Icon::new(Lucide::Star).text_color(if fav { theme.yellow } else { theme.muted_foreground.opacity(0.6) }))
                    .tooltip(if fav { "Remove from favorites" } else { "Add to favorites" })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.toggle_favorite(reg, &id, cx);
                    })),
            )
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap_0p5()
                    .child(
                        h_flex()
                            .gap_2()
                            .items_center()
                            .min_w_0()
                            .child(badge(reg.label().into(), reg_color))
                            .child(
                                h_flex()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .child(div().text_color(theme.muted_foreground).child(format!("{scope}/")))
                                    .child(div().font_semibold().child(name.to_string())),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .font_family(theme.mono_font_family.clone())
                                    .text_color(theme.muted_foreground)
                                    .child(p.latest.clone()),
                            )
                            .children(p.kinds.iter().map(|k| badge(k.clone(), theme.muted_foreground))),
                    )
                    .child(
                        div()
                            .text_sm()
                            .text_color(theme.muted_foreground)
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(if p.description.is_empty() { "No description".to_string() } else { p.description.clone() }),
                    ),
            )
            .child(
                v_flex()
                    .items_end()
                    .gap_0p5()
                    .flex_none()
                    .text_xs()
                    .text_color(theme.muted_foreground)
                    .child(updated)
                    .child(format!("{} version{}", p.versions, if p.versions == 1 { "" } else { "s" }))
                    .when(!p.authors.is_empty(), |el| {
                        // "Name <email>" shows as the name.
                        let a = p.authors.first().map(|a| a.split('<').next().unwrap_or(a).trim().to_string()).unwrap_or_default();
                        let a = if a.chars().count() > 28 { format!("{}…", a.chars().take(27).collect::<String>()) } else { a };
                        el.child(a)
                    }),
            )
            .into_any_element()
    }
}

/// The part after the scope, for sorting by name.
fn name_of(id: &str) -> String {
    id.split_once('/').map(|(_, n)| n).unwrap_or(id).to_lowercase()
}
