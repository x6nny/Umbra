# Umbra 
<p align="center"><img src="https://github.com/x6nny/Umbra/blob/main/assets/Umbra%20Icon.png" alt="" width="300"></p>
<p align="center"><img src="https://github.com/x6nny/Umbra/blob/main/docs/screenshot.png" alt="" width="1048"></p>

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

**`Build Installer.bat`** builds `umbra.exe` and copies it to `dist\Umbra-GPUI-Setup-x.y.z.exe`.
Umbra is its own installer: started with "Setup" in its file name it opens Umbra's setup window
instead of the editor. Pick where to install it (no admin rights needed) and which of these you
want: Start menu and desktop shortcuts, **Open with Umbra** in Explorer, opening `.luau` / `.lua`
files with Umbra, and adding Umbra to PATH (`umbra .` in a terminal). Running it again over an
install updates it and keeps your choices.

The uninstaller is `umbra.exe --uninstall`, which is what Windows' **Installed apps** runs. It
removes everything the installer added and, if you tick it, your settings and downloaded tools.
It replaces the earlier Inno Setup installer: an Inno install updates in place, and its entry in
Installed apps becomes this one.

Installed copies update themselves: Umbra checks the GitHub releases of the update repository
(Settings → Updates; `x6nny/Umbra` by default) on start and every 6 hours. To ship an update,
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
  Go to Symbol (`Ctrl+Shift+O`), Reopen Closed Editor.
- **Custom keyboard shortcuts** (Help: Keyboard Shortcuts, `Ctrl+K Ctrl+S`): every command with its
  shortcut. Click the pencil and press new keys (a second key within a moment makes a two-key
  shortcut), remove one, or reset it; shortcuts used twice are flagged. Commands without a shortcut
  can get one. Changes are saved in `keybindings.json` in Umbra's data folder, which you can also
  edit by hand (it applies when you save it).
- **Selene and StyLua** (Settings → Linting & Formatting, both off by default): Selene's warnings
  in the editor and Problems as you type (with the project's `selene.toml`, or Roblox's standard
  library), and StyLua formatting on save and with Format Document (with the project's
  `stylua.toml`). Umbra uses your Rokit / Aftman / Foreman / PATH copy, or downloads them.
- **Outline** at the bottom of the Explorer and **breadcrumbs** above the editor (Luau, roblox-ts
  and Markdown headings).
- **Color3 swatches** next to `Color3.fromRGB/new/fromHex(...)`; **Pick Color** (`Ctrl+Shift+C`)
  edits the one under the cursor (or inserts one) live and keeps its form. Escape or Cancel puts
  the original back.
- Tabs can be dragged to reorder and closed with a middle click.
- **Split view:** see up to 4 scripts side by side. `Ctrl+\` (or **Split Right** on a tab's
  right-click menu) moves the current tab to a new split; drag a tab to the right side of an editor
  to split there, or onto another split to move it. Each split has its own tabs; click into one to
  work in it, or use `Ctrl+K Ctrl+Left / Right`. A split closes with its last tab, and splits come
  back when Umbra reopens.
- **Tabs in their own window:** drag a tab outside the Umbra window (or **Move to New Window** on
  its right-click menu) and it opens in a window there, with IntelliSense, diagnostics, Git markers,
  `Ctrl+S` and the editing shortcuts. **Back to main window** or closing that window puts the tab
  back. Moving a tab between windows keeps unsaved changes and the cursor, but starts a fresh undo
  history.

**IntelliSense**

- **luau-lsp:** completions, hover docs, live diagnostics, go to definition, **Find All
  References** (`Shift+F12`), **Rename Symbol** (`F2`, across files) and **parameter hints**.
  - **Auto import** of services and modules, and Umbra's **snippets** (`fori`, `module`,
    `datastore`, `leaderstats`, `tween`, `raycast`…).
  - Uses your Rokit, Aftman, Foreman or PATH luau-lsp, or downloads it; loads the current Roblox
    definitions and the Luau flags Roblox runs with.
  - **Lean by default:** luau-lsp runs with the new type solver and without its 7 MB docs file,
    which it would hold in memory. Umbra adds the Roblox docs to hovers and completions itself.
    luau-lsp uses about 60 MB this way (about 160 MB the old way). The old solver is still a
    switch in Settings, at about 110 MB.
  - Rojo projects and Wally/pesde packages resolve through `rojo sourcemap --watch`, or Umbra's
    own Rojo-compatible sourcemap generator when Rojo is missing.
- **Built-in Roblox API IntelliSense** when luau-lsp is off or not running yet: completions and
  hover for globals, libraries, datatypes, services (`local X = game:GetService("X")` then `X:`),
  Instance members, `Enum.X.Y`, and class names inside `GetService("…")` / `Instance.new("…")`.
  Deprecated members are struck through. **Roblox: Update API Data** downloads the full API dump
  and docs Roblox Studio exports (cached, so it works offline). Umbra's own syntax check marks
  errors. (The Electron app's own type engine isn't ported: luau-lsp does type checking.)
- **Asset previews:** hover `rbxassetid://…` (or a `roblox.com/asset/?id=` or `rbxthumb://` URL)
  to see the asset's thumbnail, name, type and creator, with a link to it on Roblox.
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
- **Updates for your dependencies:** under In This Project, each package with a newer version
  shows it (highlighted when it's a new major version that may change how it works). Click it to
  update that one, or **Update All**; the refresh button checks again. Versions come from the same
  local package lists as the Package Explorer.
- **Package Explorer** (the search-box icon in the Packages panel, the View menu, or the command
  palette): every package on Wally and pesde in one list (about 7,000). Search names,
  descriptions and authors; show both registries or one; sort by recently updated, newest
  packages, name or most versions; star packages and show **Favorites only**. Click a package to
  open its page. The lists update every minute while the explorer is open, or with **Refresh**.
  They come from the registries' own indexes (Git repositories on GitHub): Umbra downloads a copy
  once (about 20 MB, kept in its data folder) and then fetches only new publishes. Needs Git.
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

**Terminal**

- **Integrated terminal** in the bottom panel (`` Ctrl+` ``): PowerShell 7, Windows PowerShell,
  Command Prompt, Git Bash or WSL (whichever you have), started in the project folder. Pick the
  default shell and font size in Settings, or start another from the **⌄** menu.
- Several terminals at once (`` Ctrl+Shift+` ``), shown as tabs in the panel header; `exit` closes
  one. Full colors, 10,000 lines of scrollback, mouse wheel, and full-screen programs.
- **Copy and paste:** select with the mouse (double-click for a word, triple-click for a line).
  `Ctrl+C` copies when text is selected and stops the running command otherwise; `Ctrl+V` or
  right-click pastes (right-click copies when there is a selection).
- **Ctrl+click a file path** in the output (`src/Main.server.luau:12:5`) to open it at that line.
- Keys the shell uses (`Ctrl+W`, `Ctrl+B`, `Ctrl+N`, `Ctrl+K`…) go to the shell while the terminal
  has focus; `Ctrl+P`, `Ctrl+Shift+P`, `Ctrl+S` and the panel shortcuts still work.
- Tools Umbra downloaded (Rojo, Wally, luau-lsp…) are on the terminal's PATH. VS Code themes'
  `terminal.ansi*` colors are imported.

**And**

- Explorer with Roblox-aware icons, New File/Folder, Rename, Delete (to the Recycle Bin), Reveal
  and Copy Path; files with errors turn red.
- **Search across files** (`Ctrl+Shift+F`) with replace; **Problems** (`Ctrl+Shift+M`), **Output**,
  **References** and **Terminal** in the bottom panel (`Ctrl+J`).
- **Markdown preview** (`Ctrl+Shift+V`) with clickable task-list checkboxes; choose how Markdown
  files open in Settings.
- **Go to File** (`Ctrl+P`) and the **Command Palette** (`Ctrl+Shift+P`).
- **Settings** (`Ctrl+,`): appearance (theme, font sizes, editor font, ligatures, breadcrumbs),
  editor, terminal, Git, Luau IntelliSense, Rojo and packages, AI (MCP), updates.
- **Crash reports:** if Umbra crashes, the details are saved (in `crashes` in its data folder) and
  the next start tells you, with a button to open the report.
- A **loading screen** while Umbra opens your project and starts luau-lsp, fading into the editor
  when it's ready (Settings → Appearance to turn it off).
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
| `Ctrl+\` / `Ctrl+K Ctrl+Left` / `Right` | Split editor right / focus the split to the left / right |
| `` Ctrl+` `` / `` Ctrl+Shift+` `` | Toggle terminal / new terminal |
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
| `src/workspace/package_explorer.rs` | The Package Explorer page: search, filters, sorting, favorites |
| `src/package_index.rs` | Every Wally and pesde package, read from local copies of the registries' indexes |
| `src/workspace/package_page.rs` | New Package and Publish |
| `src/workspace/rojo_extra.rs` | Sync back with backups and undo, builds, sourcemap, rbxtsc |
| `src/workspace/colors.rs` | Color3 swatches and Pick Color |
| `src/workspace/theme_editor.rs` | Theme Editor and the glass look |
| `src/workspace/mcp_tools.rs` | The MCP tools and their settings |
| `src/workspace/updates.rs` | Update checks and the update window |
| `src/workspace/bottom.rs` | Problems, Output and References |
| `src/workspace/groups.rs` | Split view (editor groups) and tabs dragged out into their own windows |
| `src/workspace/terminal_panel.rs` | The Terminal tab: terminal list, new / kill, shell menu |
| `src/lsp.rs` | luau-lsp and TypeScript language server client and the editor's providers |
| `src/lsp_docs.rs` | Roblox API docs for luau-lsp's hovers and completions |
| `src/terminal.rs` | The terminal: shell in a pseudo console (alacritty_terminal), drawing, keys, mouse, links |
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
| `src/setup/` | The installer and uninstaller (umbra.exe in setup mode) |
| `src/workspace/splash.rs` | The loading screen while Umbra opens |
| `src/workspace/linting.rs` | Selene and StyLua |
| `src/workspace/keybindings.rs`, `src/keymap.rs` | The Keyboard Shortcuts page; custom shortcuts (keybindings.json) |
| `src/asset_preview.rs` | Hover previews for Roblox asset ids |
| `src/crash.rs` | Crash reports |

`cargo test` runs the unit tests (sourcemap generator, JSON-with-comments parser, completion
filtering, auto import, snippets, search, Git status and diffs, gutter markers, Explorer status,
Wally/pesde metadata and manifests, package templates and checks, syncback parsing, backups and
undo, the Luau analyzer and formatter, TypeScript symbols, Color3 parsing, the theme conversion
(checked against the Electron app's output for all 16 themes), VS Code theme import, the Roblox
API, the MCP server over HTTP, update parsing and SHA-256).

## Credits

The Luau highlighting rules are adapted from
[tree-sitter-luau](https://github.com/tree-sitter-grammars/tree-sitter-luau) (MIT). GPUI Kit is
Apache-2.0, and its Lucide icons are ISC. The terminal emulator is
[alacritty_terminal](https://github.com/alacritty/alacritty) (Apache-2.0).
