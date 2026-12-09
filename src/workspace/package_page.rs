//! The Package page: New Package (a Wally and/or pesde package ready to publish) and Publish
//! (checks, version bump, sign in with GitHub, dry run, publish). Logic is in crate::package.

use std::{collections::HashSet, path::PathBuf};

use gpui_kit::assets::IconName as Lucide;
use gpui_kit::component::{
    ActiveTheme, Disableable as _, Icon, Selectable as _, Sizable, WindowExt,
    button::{Button, ButtonVariants as _},
    checkbox::Checkbox,
    h_flex,
    input::{Input, InputEvent, InputState},
    menu::{DropdownMenu as _, PopupMenu, PopupMenuItem},
    notification::Notification,
    v_flex,
};
use gpui_kit::{prelude::FluentBuilder as _, *};

use super::{Page, Workspace};
use crate::{
    package::{self, Form, Level, Report},
    tools,
};

const FIELDS: &[(&str, &str, &str)] = &[
    ("scope", "Scope", "your-github-name"),
    ("name", "Package name", "my-package"),
    ("description", "Description", "What does it do?"),
    ("version", "Version", "0.1.0"),
    ("authors", "Authors", "Your Name <you@example.com>"),
    ("repository", "Repository", "https://github.com/you/my-package"),
];

pub struct PkgPage {
    pub publish_tab: bool,
    form: Form,
    inputs: Vec<(&'static str, Entity<InputState>)>,
    touched: HashSet<&'static str>,
    repo_edited: bool,
    preview: String,
    report: Option<(Option<Report>, Option<Report>)>,
    checking: bool,
    running: Option<String>,
    output: Vec<SharedString>,
    out_scroll: ScrollHandle,
    login: (Option<String>, Option<String>),
    _subs: Vec<Subscription>,
}

/// Runs a tool, streaming its output lines; returns (exit code, all output).
async fn run_streaming(program: PathBuf, args: Vec<String>, cwd: PathBuf, this: WeakEntity<Workspace>, cx: &mut AsyncApp) -> (i32, String) {
    let (tx, rx) = smol::channel::unbounded::<Option<String>>();
    std::thread::spawn(move || {
        use std::io::{BufRead, Read};
        let child = tools::command(&program)
            .args(&args)
            .current_dir(&cwd)
            .env("NO_COLOR", "1")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(e) => {
                let _ = tx.send_blocking(Some(e.to_string()));
                let _ = tx.send_blocking(None);
                return;
            }
        };
        let mut handles = Vec::new();
        for out in [
            child.stdout.take().map(|o| Box::new(o) as Box<dyn Read + Send>),
            child.stderr.take().map(|o| Box::new(o) as Box<dyn Read + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let tx = tx.clone();
            handles.push(std::thread::spawn(move || {
                for l in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                    let _ = tx.send_blocking(Some(l));
                }
            }));
        }
        for h in handles {
            let _ = h.join();
        }
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
        let _ = tx.send_blocking(Some(format!("\u{0}exit {code}")));
        let _ = tx.send_blocking(None);
    });
    let mut all = String::new();
    let mut code = -1;
    while let Ok(Some(line)) = rx.recv().await {
        if let Some(c) = line.strip_prefix("\u{0}exit ") {
            code = c.parse().unwrap_or(-1);
            continue;
        }
        static ANSI: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").unwrap());
        let line = ANSI.replace_all(&line, "").to_string();
        all.push_str(&line);
        all.push('\n');
        let _ = this.update(cx, |this, cx| {
            if let Some(p) = this.pkg_page.as_mut() {
                let (code, url) = package::login_hint(&line);
                if code.is_some() {
                    p.login.0 = code;
                }
                if url.is_some() {
                    p.login.1 = url;
                }
                p.output.push(line.into());
                p.out_scroll.scroll_to_bottom();
            }
            cx.notify();
        });
    }
    (code, all)
}

impl Workspace {
    pub(super) fn open_package_page(&mut self, publish: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.pkg_page.is_none() {
            let mut inputs = Vec::new();
            let mut subs = Vec::new();
            let form = Form::default();
            for (key, _, ph) in FIELDS {
                let initial = match *key {
                    "version" => form.version.clone(),
                    _ => String::new(),
                };
                let st = cx.new(|cx| InputState::new(window, cx).placeholder(*ph).default_value(initial));
                let k: &'static str = key;
                subs.push(cx.subscribe_in(&st, window, move |this: &mut Self, state, ev: &InputEvent, window, cx| match ev {
                    InputEvent::Change => {
                        let v = state.read(cx).value().trim().to_string();
                        this.pkg_field_changed(k, v, window, cx);
                    }
                    InputEvent::Blur => {
                        if let Some(p) = this.pkg_page.as_mut() {
                            p.touched.insert(k);
                        }
                        cx.notify();
                    }
                    _ => {}
                }));
                inputs.push((k, st));
            }
            self.pkg_page = Some(PkgPage {
                publish_tab: publish,
                form,
                inputs,
                touched: HashSet::new(),
                repo_edited: false,
                preview: "wally.toml".into(),
                report: None,
                checking: false,
                running: None,
                output: Vec::new(),
                out_scroll: ScrollHandle::new(),
                login: (None, None),
                _subs: subs,
            });
        }
        if let Some(p) = self.pkg_page.as_mut() {
            p.publish_tab = publish && self.root.is_some();
        }
        self.open_page("Package".into(), Page::PackageAuthor, window, cx);
        if publish {
            self.pkg_inspect(cx);
        }
    }

    fn pkg_field_changed(&mut self, k: &'static str, v: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(p) = self.pkg_page.as_mut() else { return };
        match k {
            "scope" => p.form.scope = v,
            "name" => p.form.name = v,
            "description" => p.form.description = v,
            "version" => p.form.version = v,
            "authors" => p.form.authors = v,
            "repository" => {
                p.form.repository = v;
                p.repo_edited = true;
            }
            _ => {}
        }
        // Suggest the GitHub repository until the user types their own.
        if (k == "scope" || k == "name") && !p.repo_edited {
            let repo = if !p.form.scope.is_empty() && !p.form.name.is_empty() {
                format!("https://github.com/{}/{}", p.form.scope, package::to_wally(&p.form.name))
            } else {
                String::new()
            };
            p.form.repository = repo.clone();
            if let Some((_, st)) = p.inputs.iter().find(|(x, _)| *x == "repository") {
                let st = st.clone();
                st.update(cx, |s, cx| s.set_value(repo, window, cx));
                if let Some(p) = self.pkg_page.as_mut() {
                    p.repo_edited = false;
                }
            }
        }
        cx.notify();
    }

    fn pkg_choose_parent(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx =
            cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some("Create Here".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(p) = paths.into_iter().next() else { return };
            let _ = this.update(cx, |this, cx| {
                if let Some(pp) = this.pkg_page.as_mut() {
                    pp.form.parent = Some(p);
                    pp.form.new_folder = true;
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn pkg_create(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(p) = self.pkg_page.as_mut() else { return };
        let d = p.form.derived();
        if !d.errors.is_empty() {
            p.touched.extend(["scope", "name", "version", "parent", "repository"]);
            window.push_notification(Notification::warning("Fix the highlighted fields first."), cx);
            cx.notify();
            return;
        }
        let form = p.form.clone();
        let year = chrono_year();
        let files = form.files(year);
        let dest = if form.new_folder {
            let parent = form.parent.clone().unwrap();
            let dest = parent.join(&d.folder);
            if dest.exists() {
                window.push_notification(Notification::error(format!("A folder named \"{}\" already exists there.", d.folder)), cx);
                return;
            }
            dest
        } else {
            match self.root.clone() {
                Some(r) => r,
                None => {
                    window.push_notification("Open a folder first.", cx);
                    return;
                }
            }
        };
        let clash: Vec<String> =
            if form.new_folder { vec![] } else { files.iter().filter(|(n, _)| dest.join(n).exists()).map(|(n, _)| n.clone()).collect() };
        let write = move |this: &mut Self, window: &mut Window, cx: &mut Context<Self>| {
            let res: std::io::Result<()> = (|| {
                for (rel, text) in &files {
                    let path = dest.join(rel);
                    if let Some(parent) = path.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::write(&path, text)?;
                }
                Ok(())
            })();
            if let Err(e) = res {
                window.push_notification(Notification::error(format!("Couldn't create the package: {e}")), cx);
                return;
            }
            let mut note = String::new();
            if form.git
                && super::git::git(&dest, &["rev-parse", "--is-inside-work-tree"]).is_err()
                && super::git::git(&dest, &["init"]).is_ok()
            {
                note = " Initialized a git repository.".into();
            }
            if form.new_folder {
                this.open_folder(dest.clone(), window, cx);
            } else {
                let paths: Vec<PathBuf> = files.iter().map(|(n, _)| dest.join(n)).collect();
                this.reload_changed(&paths, window, cx);
                this.refresh_tree(cx);
            }
            this.open_path(dest.join("src/init.luau"), false, window, cx);
            window.push_notification(Notification::success(format!("Created {}.{note}", d.folder)), cx);
            this.open_package_page(true, window, cx);
            if d.pesde && form.install {
                this.pkg_run("pesde", vec!["install".into()], "pesde install (creates pesde.lock, needed to publish)", cx);
            }
        };
        if clash.is_empty() {
            write(self, window, cx);
        } else {
            let view = cx.entity().downgrade();
            let write = std::rc::Rc::new(write);
            window.open_alert_dialog(cx, move |dialog, _, _| {
                let (view, write) = (view.clone(), write.clone());
                dialog
                    .title("Replace files?")
                    .description(format!("These files already exist in this folder and will be replaced: {}", clash.join(", ")))
                    .confirm()
                    .ok_text("Replace")
                    .ok_variant(gpui_kit::component::button::ButtonVariant::Danger)
                    .on_ok(move |_, window, cx| {
                        let w = write.clone();
                        let _ = view.update(cx, |this, cx| w(this, window, cx));
                        true
                    })
            });
        }
    }

    pub(super) fn pkg_inspect(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let Some(p) = self.pkg_page.as_mut() else { return };
        p.checking = true;
        cx.spawn(async move |this, cx| {
            let res = smol::unblock(move || {
                let (mut w, mut p) = package::inspect(&root);
                let (pw, pp) = package::published_versions(w.as_ref().map(|r| r.name.as_str()), p.as_ref().map(|r| r.name.as_str()));
                if let Some(r) = w.as_mut() {
                    package::add_published(r, pw);
                }
                if let Some(r) = p.as_mut() {
                    package::add_published(r, pp);
                }
                (w, p)
            })
            .await;
            let _ = this.update(cx, |this, cx| {
                if let Some(p) = this.pkg_page.as_mut() {
                    p.report = Some(res);
                    p.checking = false;
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn pkg_bump(&mut self, kind: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        match package::bump(&root, kind) {
            Ok((v, files)) => {
                let paths: Vec<PathBuf> = files.iter().map(|f| root.join(f)).collect();
                self.reload_changed(&paths, window, cx);
                window.push_notification(Notification::success(format!("Version is now {v} ({}).", files.join(", "))), cx);
                self.pkg_inspect(cx);
            }
            Err(e) => window.push_notification(Notification::warning(e), cx),
        }
    }

    /// Runs wally / pesde in the open folder (installing the tool first if needed).
    fn pkg_run(&mut self, tool: &'static str, args: Vec<String>, label: &str, cx: &mut Context<Self>) {
        self.pkg_run_then(tool, args, label, cx, |_, _, _, _| {});
    }

    fn pkg_run_then(
        &mut self,
        tool: &'static str,
        args: Vec<String>,
        label: &str,
        cx: &mut Context<Self>,
        then: impl FnOnce(&mut Self, i32, String, &mut Context<Self>) + 'static,
    ) {
        let Some(root) = self.root.clone() else { return };
        let Some(p) = self.pkg_page.as_mut() else { return };
        if p.running.is_some() {
            return;
        }
        p.running = Some(label.to_string());
        p.login = (None, None);
        p.output.push(format!("> {tool} {}", args.join(" ")).into());
        let known = if tool == "pesde" { self.rojo.pesde.clone() } else { self.rojo.wally.clone() };
        cx.spawn(async move |this, cx| {
            let r2 = root.clone();
            let exe = match known {
                Some(t) => Some(t.path),
                None => {
                    let _ = this.update(cx, |this, cx| {
                        if let Some(p) = this.pkg_page.as_mut() {
                            p.output.push(format!("[umbra] looking for {tool} (downloading it if needed)…").into());
                        }
                        cx.notify();
                    });
                    smol::unblock(move || tools::find(tool, Some(&r2)).or_else(|| tools::install(tool).ok()).map(|t| t.path)).await
                }
            };
            let (code, out) = match exe {
                Some(exe) => run_streaming(exe, args, root, this.clone(), cx).await,
                None => (-1, format!("Couldn't find or install {tool}.")),
            };
            let _ = this.update(cx, |this, cx| {
                if let Some(p) = this.pkg_page.as_mut() {
                    p.running = None;
                    p.login = (None, None);
                    if code == -1 && !out.is_empty() && !out.contains('\n') {
                        p.output.push(out.clone().into());
                    }
                }
                then(this, code, out, cx);
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn pkg_publish(&mut self, tool: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(p) = self.pkg_page.as_ref() else { return };
        let report = p.report.as_ref().and_then(|(w, pe)| if tool == "pesde" { pe.clone() } else { w.clone() });
        let Some(r) = report else {
            window.push_notification(
                Notification::warning(format!("This folder has no {}.", if tool == "pesde" { "pesde.toml" } else { "wally.toml" })),
                cx,
            );
            return;
        };
        if !r.ok() {
            window.push_notification(Notification::warning("Fix the problems marked ✗ first."), cx);
            return;
        }
        // Publish what's on screen.
        let dirty: Vec<usize> = (0..self.docs.len()).filter(|&i| self.docs[i].dirty && self.docs[i].path.is_some()).collect();
        for i in dirty {
            let _ = self.write_doc(i, cx);
        }
        let view = cx.entity().downgrade();
        let title = if tool == "pesde" { "pesde" } else { "Wally" };
        window.open_alert_dialog(cx, move |dialog, _, _| {
            let view = view.clone();
            dialog
                .title(format!("Publish to {title}?"))
                .description(format!("Publish {}@{}? Published versions can't be deleted or replaced.", r.name, r.version))
                .confirm()
                .ok_text("Publish")
                .on_ok(move |_, _, cx| {
                    let _ = view.update(cx, |this, cx| this.pkg_publish_now(tool, true, cx));
                    true
                })
        });
    }

    fn pkg_publish_now(&mut self, tool: &'static str, may_login: bool, cx: &mut Context<Self>) {
        let after = move |this: &mut Self, code: i32, out: String, cx: &mut Context<Self>| {
            let name = this
                .pkg_page
                .as_ref()
                .and_then(|p| p.report.as_ref())
                .and_then(|(w, pe)| if tool == "pesde" { pe.clone() } else { w.clone() });
            if code == 0 {
                if let Some(r) = name {
                    let url = if tool == "pesde" {
                        format!("https://pesde.dev/packages/{}", r.name)
                    } else {
                        format!("https://wally.run/package/{}", r.name)
                    };
                    this.pending_notice = Some(Notification::success(format!("Published {}@{}. View it at {url}", r.name, r.version)));
                }
                this.pkg_inspect(cx);
            } else if may_login && package::needs_login(&out) {
                // Sign in with GitHub, then try again.
                this.pkg_login_then_publish(tool, cx);
            } else if code != -1 {
                this.pending_notice = Some(Notification::error("Publishing failed. See the output below."));
            }
        };
        if tool == "pesde" {
            self.pkg_run_then("pesde", vec!["install".into()], "pesde install", cx, move |this, code, out, cx| {
                if code != 0 {
                    after(this, code, out, cx);
                    return;
                }
                this.pkg_run_then("pesde", vec!["publish".into(), "-y".into()], "Publishing to pesde", cx, after);
            });
        } else {
            self.pkg_run_then("wally", vec!["publish".into()], "Publishing to Wally", cx, after);
        }
    }

    fn pkg_login_then_publish(&mut self, tool: &'static str, cx: &mut Context<Self>) {
        let args: Vec<String> = if tool == "pesde" { vec!["auth".into(), "login".into()] } else { vec!["login".into()] };
        self.pkg_run_then(tool, args, "Sign in with GitHub", cx, move |this, code, _, cx| {
            if code == 0 {
                this.pkg_publish_now(tool, false, cx);
            }
        });
    }

    fn pkg_login(&mut self, tool: &'static str, cx: &mut Context<Self>) {
        let args: Vec<String> = if tool == "pesde" { vec!["auth".into(), "login".into()] } else { vec!["login".into()] };
        let name = if tool == "pesde" { "pesde" } else { "Wally" };
        self.pkg_run_then(tool, args, &format!("{name} login"), cx, move |this, code, _, _| {
            if code == 0 {
                this.pending_notice = Some(Notification::success(format!("Signed in to {name}.")));
            }
        });
    }

    fn pkg_check(&mut self, tool: &'static str, cx: &mut Context<Self>) {
        if tool == "pesde" {
            self.pkg_run_then("pesde", vec!["install".into()], "pesde install", cx, |this, code, _, cx| {
                if code == 0 {
                    this.pkg_run("pesde", vec!["publish".into(), "--dry-run".into(), "-y".into()], "pesde publish --dry-run", cx);
                }
            });
        } else {
            self.pkg_run("wally", vec!["package".into(), "--list".into()], "wally package --list", cx);
        }
    }

    // ----- rendering -----------------------------------------------------------------------

    pub(super) fn render_package_author(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let Some(p) = self.pkg_page.as_ref() else { return div().into_any_element() };
        let has_root = self.root.is_some();
        let header = h_flex()
            .h(px(48.))
            .flex_none()
            .px_4()
            .gap_3()
            .border_b_1()
            .border_color(theme.border)
            .child(Icon::new(Lucide::PackagePlus).size(px(20.)).text_color(theme.green))
            .child(div().text_lg().font_weight(FontWeight::SEMIBOLD).child("Package"))
            .child(
                h_flex()
                    .gap_0p5()
                    .p_0p5()
                    .rounded(theme.radius)
                    .bg(theme.secondary)
                    .child(Button::new("pk-tab-new").ghost().small().label("New Package").selected(!p.publish_tab).on_click(cx.listener(
                        |this, _, _, cx| {
                            if let Some(p) = this.pkg_page.as_mut() {
                                p.publish_tab = false;
                            }
                            cx.notify();
                        },
                    )))
                    .child(
                        Button::new("pk-tab-pub").ghost().small().label("Publish").selected(p.publish_tab).disabled(!has_root).on_click(
                            cx.listener(|this, _, _, cx| {
                                if let Some(p) = this.pkg_page.as_mut() {
                                    p.publish_tab = true;
                                }
                                this.pkg_inspect(cx);
                            }),
                        ),
                    ),
            );
        let body = if p.publish_tab && has_root { self.render_pkg_publish(p, cx) } else { self.render_pkg_new(p, cx) };
        v_flex().size_full().bg(theme.background).child(header).child(div().flex_1().min_h_0().child(body)).into_any_element()
    }

    fn render_pkg_new(&self, p: &PkgPage, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let d = p.form.derived();
        let f = &p.form;
        let input = |key: &str| p.inputs.iter().find(|(k, _)| *k == key).map(|(_, s)| s.clone()).unwrap();
        let field = |key: &'static str, label: &str, help: &str| {
            let err = p.touched.contains(key).then(|| d.errors.get(key).cloned()).flatten();
            v_flex()
                .gap_1()
                .flex_1()
                .min_w_0()
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(theme.muted_foreground).child(label.to_string()))
                .child(Input::new(&input(key)).small())
                .when(err.is_some() || !help.is_empty(), |el| {
                    el.child(
                        div()
                            .text_xs()
                            .text_color(if err.is_some() { theme.red } else { theme.muted_foreground })
                            .child(err.unwrap_or_else(|| help.to_string())),
                    )
                })
        };
        let seg = |id: &'static str, label: &'static str, on: bool, f: fn(&mut Form)| {
            Button::new(id).ghost().small().label(label).selected(on).on_click(cx.listener(move |this, _, _, cx| {
                if let Some(p) = this.pkg_page.as_mut() {
                    f(&mut p.form);
                }
                cx.notify();
            }))
        };
        let label = |t: &str| div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(theme.muted_foreground).child(t.to_string());
        let view = cx.entity().downgrade();
        let lic = f.license.clone();
        let mut ids = h_flex().gap_3().text_xs().text_color(theme.muted_foreground);
        if d.wally {
            ids = ids.child(format!("Wally: {}", d.wally_id));
        }
        if d.pesde {
            ids = ids.child(format!("pesde: {}", d.pesde_id));
        }
        let parent_text = f.parent.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "(choose)".into());
        let form = v_flex()
            .gap_3()
            .w(px(460.))
            .flex_none()
            .child(
                v_flex().gap_1().child(label("Publish to")).child(
                    h_flex()
                        .gap_0p5()
                        .child(seg("pk-r-both", "Wally + pesde", f.registries == "both", |f| f.registries = "both".into()))
                        .child(seg("pk-r-wally", "Wally", f.registries == "wally", |f| f.registries = "wally".into()))
                        .child(seg("pk-r-pesde", "pesde", f.registries == "pesde", |f| f.registries = "pesde".into())),
                ),
            )
            .child(
                h_flex()
                    .gap_3()
                    .items_start()
                    .child(field("scope", "Scope", "Usually your GitHub username. The first account to publish a scope owns it."))
                    .child(field("name", "Package name", "")),
            )
            .child(ids)
            .child(field("description", "Description", ""))
            .child(
                h_flex()
                    .gap_3()
                    .items_start()
                    .child(field("version", "Version", ""))
                    .child(v_flex().gap_1().child(label("License")).child(
                        Button::new("pk-license").outline().small().label(lic.clone()).dropdown_menu(move |menu: PopupMenu, _, _| {
                            let mut m = menu;
                            for l in package::license_names() {
                                let v = view.clone();
                                m = m.item(PopupMenuItem::new(l).checked(l == lic).on_click(move |_, _, cx| {
                                    let _ = v.update(cx, |this, cx| {
                                        if let Some(p) = this.pkg_page.as_mut() {
                                            p.form.license = l.to_string();
                                        }
                                        cx.notify();
                                    });
                                }));
                            }
                            m
                        }),
                    ))
                    .child(
                        v_flex().gap_1().child(label("Runs on")).child(
                            h_flex()
                                .gap_0p5()
                                .child(seg("pk-shared", "Client + server", f.realm == "shared", |f| f.realm = "shared".into()))
                                .child(seg("pk-server", "Server", f.realm == "server", |f| f.realm = "server".into())),
                        ),
                    ),
            )
            .child(field("authors", "Authors", "Separate several with commas."))
            .child(field("repository", "Repository", "Optional, but shown on the registry pages."))
            .child(
                v_flex()
                    .gap_1()
                    .child(label("Location"))
                    .child(
                        h_flex()
                            .gap_2()
                            .text_sm()
                            .child(Checkbox::new("pk-loc-new").checked(f.new_folder).on_click(cx.listener(|this, _, _, cx| {
                                if let Some(p) = this.pkg_page.as_mut() {
                                    p.form.new_folder = true;
                                }
                                cx.notify();
                            })))
                            .child(
                                div()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .text_ellipsis()
                                    .whitespace_nowrap()
                                    .child(format!("New folder {} in {parent_text}", d.folder)),
                            )
                            .child(
                                Button::new("pk-browse")
                                    .outline()
                                    .xsmall()
                                    .label("Browse…")
                                    .on_click(cx.listener(|this, _, window, cx| this.pkg_choose_parent(window, cx))),
                            ),
                    )
                    .when(p.touched.contains("parent") && d.errors.contains_key("parent"), |el| {
                        el.child(div().text_xs().text_color(theme.red).child(d.errors["parent"].clone()))
                    })
                    .child(
                        h_flex()
                            .gap_2()
                            .text_sm()
                            .child(Checkbox::new("pk-loc-here").checked(!f.new_folder).disabled(self.root.is_none()).on_click(cx.listener(
                                |this, _, _, cx| {
                                    if let Some(p) = this.pkg_page.as_mut() {
                                        p.form.new_folder = false;
                                    }
                                    cx.notify();
                                },
                            )))
                            .child(match &self.root {
                                Some(r) => {
                                    format!("This folder ({})", r.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())
                                }
                                None => "This folder (open one first)".into(),
                            }),
                    ),
            )
            .child(Checkbox::new("pk-git").label("Initialize a git repository").checked(f.git).on_click(cx.listener(
                |this, v: &bool, _, cx| {
                    if let Some(p) = this.pkg_page.as_mut() {
                        p.form.git = *v;
                    }
                    cx.notify();
                },
            )))
            .when(d.pesde, |el| {
                el.child(
                    Checkbox::new("pk-install")
                        .label("Run pesde install afterwards (pesde needs pesde.lock to publish)")
                        .checked(f.install)
                        .on_click(cx.listener(|this, v: &bool, _, cx| {
                            if let Some(p) = this.pkg_page.as_mut() {
                                p.form.install = *v;
                            }
                            cx.notify();
                        })),
                )
            })
            .child(
                h_flex().child(
                    Button::new("pk-create")
                        .primary()
                        .label("Create Package")
                        .icon(Lucide::PackagePlus)
                        .on_click(cx.listener(|this, _, window, cx| this.pkg_create(window, cx))),
                ),
            );
        // Preview of the files.
        let files = f.files(chrono_year());
        let sel = if files.iter().any(|(n, _)| *n == p.preview) {
            p.preview.clone()
        } else if d.wally {
            "wally.toml".into()
        } else {
            "pesde.toml".into()
        };
        let text = files.iter().find(|(n, _)| *n == sel).map(|(_, t)| t.clone()).unwrap_or_default();
        let mut list =
            v_flex().gap_0p5().w(px(200.)).flex_none().child(div().text_xs().text_color(theme.muted_foreground).pb_1().child(format!(
                "Files to create in {}/",
                if f.new_folder {
                    d.folder.clone()
                } else {
                    self.root.as_ref().and_then(|r| r.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
                }
            )));
        for (i, (n, _)) in files.iter().enumerate() {
            let on = *n == sel;
            let name = n.clone();
            list = list.child(
                h_flex()
                    .id(("pk-file", i))
                    .gap_1p5()
                    .px_2()
                    .py_0p5()
                    .rounded(theme.radius)
                    .text_sm()
                    .cursor_pointer()
                    .when(on, |el| el.bg(theme.list_active))
                    .hover(|s| s.bg(theme.list_hover))
                    .child(Icon::new(super::file_icon(n.rsplit('/').next().unwrap_or(n))).xsmall().text_color(theme.muted_foreground))
                    .child(n.clone())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(p) = this.pkg_page.as_mut() {
                            p.preview = name.clone();
                        }
                        cx.notify();
                    })),
            );
        }
        let preview = h_flex().flex_1().min_w_0().items_start().gap_3().child(list).child(
            div()
                .id("pk-preview")
                .flex_1()
                .min_w_0()
                .max_h(px(620.))
                .overflow_y_scroll()
                .p_3()
                .rounded(theme.radius)
                .border_1()
                .border_color(theme.border)
                .bg(theme.secondary)
                .font_family(theme.mono_font_family.clone())
                .text_xs()
                .children(
                    text.lines()
                        .map(|l| div().whitespace_nowrap().child(if l.is_empty() { " ".to_string() } else { l.replace('\t', "    ") }))
                        .collect::<Vec<_>>(),
                ),
        );
        div()
            .id("pk-new")
            .size_full()
            .overflow_y_scroll()
            .child(h_flex().items_start().gap_6().p_6().child(form).child(preview))
            .into_any_element()
    }

    fn render_pkg_publish(&self, p: &PkgPage, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme().clone();
        let running = p.running.is_some();
        let card =
            |tool: &'static str, r: Option<&Report>| {
                let title = if tool == "pesde" { "pesde" } else { "Wally" };
                let mut c = v_flex().gap_2().p_4().flex_1().min_w_0().rounded(theme.radius_lg).border_1().border_color(theme.border);
                match r {
                    None => {
                        c = c.child(div().font_weight(FontWeight::SEMIBOLD).child(title)).child(
                            div().text_sm().text_color(theme.muted_foreground).child(format!(
                                "No {} in this folder. Create a package on the New Package tab.",
                                if tool == "pesde" { "pesde.toml" } else { "wally.toml" }
                            )),
                        );
                    }
                    Some(r) => {
                        c =
                            c.child(h_flex().gap_2().child(div().font_weight(FontWeight::SEMIBOLD).child(title)).child(
                                div().font_family(theme.mono_font_family.clone()).text_sm().child(format!("{}@{}", r.name, r.version)),
                            ));
                        for (i, ch) in r.checks.iter().enumerate() {
                            let (mark, color) = match ch.level {
                                Level::Ok => ("✓", theme.green),
                                Level::Warn => ("!", theme.yellow),
                                Level::Error => ("✗", theme.red),
                            };
                            c = c.child(
                                h_flex()
                                    .id((SharedString::from(format!("pk-chk-{tool}")), i))
                                    .gap_2()
                                    .text_sm()
                                    .items_start()
                                    .child(div().w(px(12.)).flex_none().text_color(color).child(mark))
                                    .child(div().flex_1().min_w_0().child(ch.text.clone())),
                            );
                        }
                        c = c.child(
                            h_flex()
                                .pt_1()
                                .gap_2()
                                .flex_wrap()
                                .child(
                                    Button::new(SharedString::from(format!("pk-pub-{tool}")))
                                        .primary()
                                        .small()
                                        .label(format!("Publish to {title}"))
                                        .disabled(running || !r.ok())
                                        .on_click(cx.listener(move |this, _, window, cx| this.pkg_publish(tool, window, cx))),
                                )
                                .child(
                                    Button::new(SharedString::from(format!("pk-check-{tool}")))
                                        .outline()
                                        .small()
                                        .label(if tool == "pesde" { "Dry Run" } else { "List Files" })
                                        .disabled(running)
                                        .on_click(cx.listener(move |this, _, _, cx| this.pkg_check(tool, cx))),
                                )
                                .child(
                                    Button::new(SharedString::from(format!("pk-login-{tool}")))
                                        .outline()
                                        .small()
                                        .label("Sign In…")
                                        .disabled(running)
                                        .on_click(cx.listener(move |this, _, _, cx| this.pkg_login(tool, cx))),
                                ),
                        );
                    }
                }
                c
            };
        let (w, pe) = match &p.report {
            Some((w, pe)) => (w.as_ref(), pe.as_ref()),
            None => (None, None),
        };
        let any = w.is_some() || pe.is_some();
        let mut body = v_flex().gap_4().p_6().max_w(px(1100.));
        body = body.child(
            h_flex()
                .gap_2()
                .text_sm()
                .child(div().child("Bump the version:"))
                .child(
                    Button::new("pk-b-patch")
                        .outline()
                        .small()
                        .label("Patch")
                        .disabled(!any || running)
                        .on_click(cx.listener(|this, _, w, cx| this.pkg_bump("patch", w, cx))),
                )
                .child(
                    Button::new("pk-b-minor")
                        .outline()
                        .small()
                        .label("Minor")
                        .disabled(!any || running)
                        .on_click(cx.listener(|this, _, w, cx| this.pkg_bump("minor", w, cx))),
                )
                .child(
                    Button::new("pk-b-major")
                        .outline()
                        .small()
                        .label("Major")
                        .disabled(!any || running)
                        .on_click(cx.listener(|this, _, w, cx| this.pkg_bump("major", w, cx))),
                )
                .child(div().flex_1())
                .child(
                    Button::new("pk-recheck")
                        .ghost()
                        .small()
                        .icon(Lucide::RefreshCw)
                        .label(if p.checking { "Checking…" } else { "Check Again" })
                        .disabled(p.checking)
                        .on_click(cx.listener(|this, _, _, cx| this.pkg_inspect(cx))),
                ),
        );
        if p.report.is_none() {
            body = body.child(div().text_sm().text_color(theme.muted_foreground).child("Checking the package…"));
        } else {
            body = body.child(h_flex().gap_4().items_start().child(card("wally", w)).child(card("pesde", pe)));
        }
        if let Some(label) = &p.running {
            body = body.child(div().text_sm().text_color(theme.muted_foreground).child(format!("Running: {label}…")));
        }
        if running && (p.login.0.is_some() || p.login.1.is_some()) {
            let code = p.login.0.clone();
            let url = p.login.1.clone().unwrap_or_else(|| "https://github.com/login/device".into());
            body = body.child(
                v_flex()
                    .gap_2()
                    .p_4()
                    .rounded(theme.radius_lg)
                    .border_1()
                    .border_color(theme.primary)
                    .child(div().font_weight(FontWeight::SEMIBOLD).child("Sign in with GitHub: enter this code on the GitHub page"))
                    .child(div().text_2xl().font_family(theme.mono_font_family.clone()).child(code.clone().unwrap_or_else(|| "…".into())))
                    .child(
                        h_flex()
                            .gap_2()
                            .child(Button::new("pk-copy-code").outline().small().label("Copy Code").on_click(move |_, _, cx| {
                                if let Some(c) = &code {
                                    cx.write_to_clipboard(ClipboardItem::new_string(c.clone()));
                                }
                            }))
                            .child(
                                Button::new("pk-open-gh")
                                    .primary()
                                    .small()
                                    .label("Open GitHub")
                                    .on_click(move |_, _, cx| cx.open_url(&url)),
                            ),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(theme.muted_foreground)
                            .child("This finishes by itself once you approve it in the browser."),
                    ),
            );
        }
        if !p.output.is_empty() {
            body = body.child(
                div()
                    .id("pk-out")
                    .track_scroll(&p.out_scroll)
                    .h(px(260.))
                    .overflow_y_scroll()
                    .p_3()
                    .rounded(theme.radius)
                    .border_1()
                    .border_color(theme.border)
                    .bg(theme.secondary)
                    .font_family(theme.mono_font_family.clone())
                    .text_xs()
                    .children(p.output.iter().map(|l| div().child(l.clone())).collect::<Vec<_>>()),
            );
        }
        div().id("pk-publish").size_full().overflow_y_scroll().child(body).into_any_element()
    }
}

/// This year (for LICENSE files).
fn chrono_year() -> i32 {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    // Days since 1970 → civil year (Howard Hinnant's algorithm).
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }) as i32
}

#[cfg(test)]
mod tests {
    #[::core::prelude::v1::test]
    fn year() {
        assert!(super::chrono_year() >= 2025);
    }
}
