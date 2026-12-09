# Umbra (GPUI)

A rewrite of [Umbra](https://github.com/x6nny/Umbra), the code editor for Roblox, in Rust with
[GPUI](https://www.gpui.rs), the GPU-accelerated UI framework from Zed, using the
[GPUI Kit](https://gpui-kit.com) components. It is a native app with no browser engine inside,
so it starts fast and uses far less memory than the Electron version.

This is a separate project. It doesn't touch the Electron Umbra or its settings, and the two can
be installed side by side.

![Umbra GPUI](docs/screenshot.png)

## Build and run (Windows)

1. Install the **Visual Studio Build Tools** with the **Desktop development with C++** workload
   (Rust needs its linker and the Windows SDK).
2. Install **Rust** from [rustup.rs](https://rustup.rs). If you already have it, run
   `rustup update`: GPUI needs a recent stable Rust.
3. Double-click **`Build Umbra.bat`**, or run `cargo build --release` in the folder. The first
   build downloads and compiles everything, which takes 10 to 20 minutes. Later builds take
   seconds.
4. Run `target\release\umbra.exe`, or use **`Run Umbra.bat`**. You can copy `umbra.exe` anywhere:
   the themes, icons, Roblox API list and Luau grammar are built in.

### Installer and updates

**`Build Installer.bat`** builds `umbra.exe` and then `dist\Umbra-GPUI-Setup-x.y.z.exe` with
[Inno Setup 6](https://jrsoftware.org/isdl.php) (`winget install JRSoftware.InnoSetup`). The
installer needs no admin rights, adds Start menu and desktop shortcuts, and can add **Open with
Umbra** to Explorer's menus.

Installed copies update themselves: Umbra checks the GitHub releases of the update repository
(Settings → Updates; `x6nny/UmbraRust` by default) on start and every 6 hours. To ship an update,
raise `version` in `Cargo.toml`, run `Build Installer.bat`, and attach the new
`Umbra-GPUI-Setup-x.y.z.exe` to a release tagged `vx.y.z`. Umbra downloads it, checks it against
GitHub's SHA-256 digest, and restarts into the new version. You can skip a version, and copies
that weren't installed with the installer open the download page instead.

## What's in it

**Editing**

- **Luau highlighting** with the Luau tree-sitter grammar (type annotations, `export type`, `::`
  casts, string interpolation, `continue`, compound assignment), auto-indent after
  `then`/`do`/`function(...)` and outdent on `end`.
- **Editor commands:** toggle comment (`Ctrl+/`), move and copy lines, add the next match to the
  selection (`Ctrl+D`) or select all matches (`Ctrl+Shift+L`), word wrap, **Format Document**
  (`Shift+Alt+F`; Umbra's Luau re-indenter, JSON and project files), format on save, Go to Line,
  Go to Symbol (`Ctrl+Shift+O`), Reopen Closed Editor, and a Keyboard Shortcuts page.
- **Outline** at the bottom of the Explorer and **breadcrumbs** above the editor (Luau, roblox-ts
  and Markdown headings).
- **Color3 swatches** next to `Color3.fromRGB/new/fromHex(...)`; **Pick Color** (`Ctrl+Shift+C`)
  edits the one under the cursor (or inserts one) live and keeps its form. Escape or Cancel puts
  the original back.
- Tabs can be dragged to reorder and closed with a middle click.

**IntelliSense**

- **luau-lsp:** completions, hover docs, live diagnostics, go to definition, **Find All
  References** (`Shift+F12`), **Rename Symbol** (`F2`, across files) and **parameter hints**.
  - **Auto import** of services and modules, and Umbra's **snippets** (`fori`, `module`,
    `datastore`, `leaderstats`, `tween`, `raycast`…).
  - Uses your Rokit, Aftman, Foreman or PATH luau-lsp, or downloads it; loads the current Roblox
    definitions, docs and the Luau flags Roblox runs with. **New type solver** switch.
  - Rojo projects and Wally/pesde packages resolve through `rojo sourcemap --watch`, or Umbra's
    own Rojo-compatible sourcemap generator when Rojo is missing.
- **Built-in Roblox API IntelliSense** when luau-lsp is off or not running yet: completions and
  hover for globals, libraries, datatypes, services (`local X = game:GetService("X")` then `X:`),
  Instance members, `Enum.X.Y`, and class names inside `GetService("…")` / `Instance.new("…")`.
  Deprecated members are struck through. **Roblox: Update API Data** downloads the full API dump
  and docs Roblox Studio exports (cached, so it works offline). Umbra's own syntax check marks
  errors. (The Electron app's own type engine isn't ported: luau-lsp does type checking.)
- **roblox-ts:** in projects with `@rbxts` packages, Umbra runs the TypeScript language server
  (installing it with npm the first time; needs [Node.js](https://nodejs.org)) for completions,
  hover, errors and go to definition in `.ts`/`.tsx` files. The status bar shows its state.

**Source Control** (`Ctrl+Shift+G`, needs [Git](https://git-scm.com/downloads))

- Stage, unstage, discard, commit (`Ctrl+Enter`), amend, undo last commit, pull, push, sync,
  fetch, publish a branch, stash and pop.
- **Branches:** switch, create, **merge into the current branch** and **delete** (asks before
  deleting unmerged work). A banner with **Abort Merge** while a merge is in progress.
- **Clone** a repository, and **Initialize** one with a `.gitignore` made for Roblox projects
  (packages, `sourcemap.json`, roblox-ts output).
- If Git doesn't know your name and email yet, Umbra asks for them and commits.
- **Commit history:** expand a commit to see its files; click one for its diff.
- **Diffs** inline or **side by side**.
- **Change markers** next to the line numbers (added, modified, deleted lines), Explorer names
  colored by status (M, U, A…), folders marked when they hold changes, and ignored files dimmed.
- Add an untracked file to `.gitignore` from its row.

**Rojo** (`Ctrl+Shift+R`)

- New Rojo Project (Umbra's layout: `Shared` and `Client` in ReplicatedStorage, `Server` in
  ServerScriptService), start/stop `rojo serve` (`F5`), build a `.rbxlx` or `.rbxl`, generate
  `sourcemap.json`, install the Studio plugin. Installs Rojo for you when it's missing.
- **Start Rojo automatically**, and run **`rbxtsc -w`** next to it in roblox-ts projects.
- **Two-way sync:** tabs follow their files on disk, so Rojo's Two-Way Sync, `git checkout` or
  another editor's edits show up at once.
- **Sync back (Studio → files)** with `rojo syncback` (Rojo 7.7+): choose the place file Studio
  saves to, preview what changes, and Umbra backs up everything it touches first (the last 5
  backups) so you can **undo** it. Turn on automatic sync back and it runs every time Studio
  saves the place while Rojo is serving.

**Packages** (`Ctrl+Shift+X`)

- **Wally and pesde:** switch registries at the top of the panel. Search, open a package to see
  its versions, realm or target, license, authors, dependencies and README, and add, update or
  remove it in `wally.toml` or `pesde.toml` (created for a Roblox + Rojo project if needed).
- **Wally Install / pesde Install** (Umbra installs the tools if needed and fixes a pesde project
  name pesde would refuse). Packages folders (`Packages`, `ServerPackages`, `DevPackages`,
  `roblox_packages`) are added to your Rojo project if nothing syncs them yet.
- **New Package** (command palette): a Wally and/or pesde package ready to publish, with
  `src/init.luau`, README, LICENSE, `.gitignore`, a dev project for Studio, `wally.toml`,
  `default.project.json` and `pesde.toml`, with a live preview of every file.
- **Publish:** checks for each registry (name rules, version, realm/target, includes, build files,
  already-published versions), **bump** patch/minor/major, **Sign In** with GitHub (the device
  code shows in Umbra), a dry run, and **Publish**.

**Themes**

- The 16 Umbra themes (Umbra, Dark/Light Modern, Roblox Studio Dark/Light, Monokai, Dracula,
  One Dark Pro, GitHub Dark, Tokyo Night, Catppuccin Mocha, Nord, Solarized Dark, Gruvbox Dark,
  Night Owl, Synthwave '84), with their bold and italic styles.
- **Theme Editor** (Settings, or the command palette): every UI and syntax color with a live
  preview, bold and italic per syntax color, dark/light, duplicate, rename, delete, and
  **import** Umbra or **VS Code** theme JSON files and **export** yours. Editing a built-in theme
  makes a custom copy.
- **Glass look:** see-through panels over a theme gradient, your own image (with dimming), or the
  desktop itself (blurred acrylic or Mica on Windows), with separate panel and editor
  transparency.

**AI (MCP)**

- A local **MCP server** lets AI apps such as Claude Code and Claude Desktop work in the open
  project: see the project, tabs and selection; list, read, search, create, edit, rename and
  delete files (deletes go to the Recycle Bin); get problems and Luau types; open and format
  files; git status, diff, log and commit; start/stop Rojo, build, and read Rojo output. Edits to
  open files show up at once and can be undone with `Ctrl+Z`.
- It listens on `127.0.0.1` only and needs a token. **Settings → AI (MCP)** has the
  `claude mcp add …` command for Claude Code, the config for Claude Desktop (which starts
  `umbra.exe --mcp-stdio`, a small bridge to the running editor), and the URL and header for
  other apps.

**And**

- Explorer with Roblox-aware icons, New File/Folder, Rename, Delete (to the Recycle Bin), Reveal
  and Copy Path; files with errors turn red.
- **Search across files** (`Ctrl+Shift+F`) with replace; **Problems** (`Ctrl+Shift+M`), **Output**
  and **References** in the bottom panel (`Ctrl+J`).
- **Markdown preview** (`Ctrl+Shift+V`) with clickable task-list checkboxes; choose how Markdown
  files open in Settings.
- **Go to File** (`Ctrl+P`) and the **Command Palette** (`Ctrl+Shift+P`).
- **Settings** (`Ctrl+,`): appearance (theme, font sizes, editor font, ligatures, breadcrumbs),
  editor, Git, Luau IntelliSense, Rojo and packages, AI (MCP), updates.
- Reopens your last folder and tabs, asks before closing with unsaved files, and opens a folder or
  file passed on the command line.

Settings, custom themes, the MCP config and caches are kept in `%APPDATA%\Umbra GPUI`.

## Keyboard shortcuts

`Ctrl+K Ctrl+S` shows them all in Umbra. The main ones:

| Keys | Action |
| --- | --- |
| `Ctrl+P` / `Ctrl+Shift+P` | Go to file / command palette |
| `Ctrl+K Ctrl+O` | Open folder |
| `Ctrl+S` / `Ctrl+Alt+S` | Save / save all |
| `Ctrl+W` / `Ctrl+Shift+T` | Close tab / reopen closed tab |
| `Ctrl+/` | Toggle line comment |
| `Alt+Up` / `Alt+Down` / `Shift+Alt+Down` | Move line up / down, copy line down |
| `Ctrl+D` / `Ctrl+Shift+L` | Add next match / select all matches |
| `Shift+Alt+F` | Format document |
| `Ctrl+G` / `Ctrl+Shift+O` | Go to line / symbol |
| `F12` / `Shift+F12` / `F2` | Go to definition / find references / rename |
| `Ctrl+Shift+C` | Pick color |
| `Alt+Z` | Toggle word wrap |
| `Ctrl+B` / `Ctrl+J` | Toggle sidebar / bottom panel |
| `Ctrl+Shift+E` / `F` / `G` / `X` / `R` | Explorer / Search / Source Control / Packages / Rojo |
| `Ctrl+Shift+M` / `Ctrl+,` | Problems / Settings |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Font size bigger / smaller / reset |
| `Ctrl+Shift+V` | Markdown preview |
| `Ctrl+K Ctrl+T` | Color theme |
| `F5` | Start / stop Rojo |

## Project layout

| Path | What it does |
| --- | --- |
| `src/main.rs` | Start-up: the Luau grammar, key bindings, the window; `--mcp-stdio` |
| `src/workspace.rs` | The window: explorer, tabs, editor, Markdown preview, Rojo, settings, palette, status bar |
| `src/workspace/editing.rs` | Editor commands, outline, breadcrumbs, references, rename, parameter hints |
| `src/workspace/git.rs`, `gutter.rs` | Source Control, diffs, Explorer status colors; the gutter change markers |
| `src/workspace/search.rs` | Search and replace across files |
| `src/workspace/wally.rs` | Wally / pesde package browser and package pages |
| `src/workspace/package_page.rs` | New Package and Publish |
| `src/workspace/rojo_extra.rs` | Sync back with backups and undo, builds, sourcemap, rbxtsc |
| `src/workspace/colors.rs` | Color3 swatches and Pick Color |
| `src/workspace/theme_editor.rs` | Theme Editor and the glass look |
| `src/workspace/mcp_tools.rs` | The MCP tools and their settings |
| `src/workspace/updates.rs` | Update checks and the update window |
| `src/workspace/bottom.rs` | Problems, Output and References |
| `src/lsp.rs` | luau-lsp and TypeScript language server client and the editor's providers |
| `src/roblox_api.rs`, `src/roblox-api.json` | Built-in Roblox API IntelliSense |
| `src/luau_core.rs` | Luau lexer, symbols, syntax check and re-indenter |
| `src/themes.rs` | Theme model, conversion to GPUI themes, VS Code import, custom themes |
| `src/pesde.rs`, `src/package.rs` | pesde registry and `pesde.toml`; package templates, checks, version bumps |
| `src/mcp.rs`, `src/mcp-tools.json` | MCP server (HTTP + JSON-RPC) and the stdio bridge |
| `src/updater.rs` | GitHub release checks, download with SHA-256 check, install |
| `src/project.rs` | Rojo project layout and formatting, Packages mapping, `wally.toml` editing |
| `src/sourcemap.rs` | Rojo-compatible `sourcemap.json` generator |
| `src/snippets.rs` | Luau snippets |
| `src/tools.rs` | Finds or downloads rojo, wally, pesde, luau-lsp and the TypeScript server |
| `src/settings.rs`, `src/actions.rs`, `src/assets.rs` | Settings; commands and key bindings; icons |
| `themes/umbra-presets.json` | The 16 built-in themes (from the Electron app, `tools/export-presets.js`) |
| `installer/umbra.iss` | The Inno Setup installer |

`cargo test` runs the unit tests (sourcemap generator, JSON-with-comments parser, completion
filtering, auto import, snippets, search, Git status and diffs, gutter markers, Explorer status,
Wally/pesde metadata and manifests, package templates and checks, syncback parsing, backups and
undo, the Luau analyzer and formatter, TypeScript symbols, Color3 parsing, the theme conversion
(checked against the Electron app's output for all 16 themes), VS Code theme import, the Roblox
API, the MCP server over HTTP, update parsing and SHA-256).

## Credits

The Luau highlighting rules are adapted from
[tree-sitter-luau](https://github.com/tree-sitter-grammars/tree-sitter-luau) (MIT). GPUI Kit is
Apache-2.0, and its Lucide icons are ISC.
