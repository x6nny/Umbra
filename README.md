<p align="center">
  <img src="build/icon.png" width="112" alt="Umbra icon">
</p>

<h1 align="center">Umbra</h1>

<p align="center">
  <b>A VS Code–style code editor made for Roblox development.</b><br>
  Luau and roblox-ts IntelliSense · Rojo · Wally &amp; pesde · Git · AI tools over MCP · themes
</p>

<p align="center">
  <a href="Umbra%20Preview.mp4"><img src="docs/preview.webp" width="880" alt="Umbra in action: typed IntelliSense, the Color3 picker, the Markdown preview and themes"></a>
  <br>
  <a href="https://youtu.be/UNzuTi4evkU"><b>▶ Watch the full preview</b></a> (56 seconds)
</p>

---

Umbra is a desktop code editor for Windows built for writing Roblox games outside of Roblox Studio. It runs on **Monaco**, the same editor engine as VS Code, so editing, shortcuts and multi-cursor work the way you'd expect. On top of that it adds Roblox-specific tooling:

- **Luau IntelliSense** that understands your types and your Rojo project, so `require` paths and `game:GetService` calls are followed across files.
- **Rojo**, **Wally** and **pesde** built in. You don't need a terminal to sync to Studio, install packages or publish your own.
- **Git** source control with diffs, branches and change markers.
- An **MCP server** so AI apps like Claude can read and edit your project and check errors.
- A full **theme editor**, 16 preset themes and a frosted-glass look.

> Umbra was called **Code Editor** before. See [Coming from Code Editor](#coming-from-code-editor) if you used it under that name.

## Contents

- [Getting started](#getting-started)
- [A quick tour](#a-quick-tour)
- [Features](#features)
  - [Editor](#editor)
  - [Markdown preview](#markdown-preview)
  - [Luau](#luau)
  - [luau-lsp and the new type solver](#luau-lsp-and-the-new-type-solver)
  - [Requiring modules and auto import](#requiring-modules-and-auto-import)
  - [roblox-ts](#roblox-ts)
  - [Rojo](#rojo)
  - [Packages: Wally and pesde](#packages-wally-and-pesde)
  - [Making and publishing your own packages](#making-and-publishing-your-own-packages)
  - [Git / Source Control](#git--source-control)
  - [AI apps (MCP)](#ai-apps-mcp)
  - [Themes and appearance](#themes-and-appearance)
  - [Updates](#updates)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Settings](#settings)
- [Building the installer](#building-the-installer)
- [Publishing an update](#publishing-an-update)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Coming from Code Editor](#coming-from-code-editor)
- [Built with](#built-with)

---

## Getting started

There are three ways to run Umbra.

| | How | Needs |
| --- | --- | --- |
| **Installed app** (recommended) | Run `Umbra-Setup-<version>.exe` (see [Building the installer](#building-the-installer)) | Windows 10 or 11. No admin rights. |
| **From this folder** | Double-click **`Start Umbra.bat`** | [Node.js LTS](https://nodejs.org). The first run downloads the app (1–2 minutes); after that it starts instantly and works offline. |
| **In the browser** | Double-click **`Open in Browser.bat`** (opens Chrome or Edge) | Internet the first time, to load Monaco. Rojo, Git, package installs and MCP need the desktop app. |

**Optional tools** that Umbra uses when they're available:

- [Git](https://git-scm.com/downloads) for Source Control and for faster package indexes.
- Rojo, Wally and pesde. Umbra finds them through Rokit, Aftman, Foreman or your PATH, and can download any of them with one click.
- Node.js and `npm install` in a roblox-ts project, for the real `@rbxts` typings.

## A quick tour

1. **Open a project:** *File → Open Folder* (`Ctrl+K Ctrl+O`), or right-click a folder in Explorer and pick **Open with Umbra**.
2. **Pick a theme:** `Ctrl+K Ctrl+T`, then use the arrow keys to preview. **Umbra** matches the app icon and installer.
3. **Connect to Studio:** open the **Rojo** panel (sync icon in the left bar), click **Start**, then in Roblox Studio choose *Plugins → Rojo → Connect*.
4. **Add packages:** open the **Packages** panel (box icon), search Wally or pesde, click **Add**, then **Run install**.
5. **Commit:** open **Source Control** (`Ctrl+Shift+G`), write a message, press `Ctrl+Enter`.

Everything is also in the Command Palette (`Ctrl+Shift+P`).

---

## Features

### Editor

- **Explorer** with Roblox-aware file icons (Script, LocalScript and ModuleScript from Rojo file names). Create, rename (`F2`) and delete files; in the desktop app, deletes go to the Recycle Bin.
- **Tabs** with unsaved-change dots, drag to reorder, middle-click to close, reopen closed tabs, and your open tabs restored next time.
- **Quick Open** (`Ctrl+P`), **Command Palette** (`Ctrl+Shift+P`), **Go to Line** (`Ctrl+G`) and **Go to Symbol** (`Ctrl+Shift+O`).
- **Search and replace across files** (`Ctrl+Shift+F`), with match case, whole word and regex.
- **Outline view**, **Problems panel** (`Ctrl+Shift+M`), breadcrumbs, minimap, sticky scroll, bracket-pair colors, multi-cursor and code folding.
- **Settings page** (`Ctrl+,`) with auto save, format on save, fonts, ligatures, tab size and more.

### Markdown preview

- **Preview tab** (`Ctrl+Shift+V`) or **preview to the side** (`Ctrl+K V`, or the button at the top right of a `.md` file). The side preview updates as you type and scrolls with the editor. Drag its edge to resize.
- **GitHub-flavored Markdown:** headings, tables, task lists, code blocks colored with your editor theme, GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`…), footnotes, emoji shortcodes (`:rocket:`), front matter, images from your project, and safe HTML such as `<details>` and `<kbd>`.
- **Interactive:**
  - Clicking a task checkbox writes `[x]` or `[ ]` back into the file and saves it, unless the file already had other unsaved changes.
  - Links work: web links open in your browser, links to other `.md` files open their preview, links to files open them (`file.luau#L10` jumps to the line), and `#heading` links scroll.
  - Code blocks have a **Copy** button, and `<details>` sections expand.
  - Double-click any part of the preview to jump to that line in the editor.
- **Safe:** scripts, event handlers, iframes and `javascript:` links in a file are removed before anything is shown, so it's fine to preview a package's README.
- **Settings → Files → Markdown: Open .md Files With:** choose to open Markdown files in the editor only, with the preview side by side, or with a preview tab.

### Luau

- **Full syntax highlighting:** type annotations, `::` casts, string interpolation (`` `{x}` ``), compound assignment, and long strings and comments.
- **Type-aware IntelliSense.** Umbra reads type annotations, `type` aliases, table types and `::` casts. It also infers types from:
  - `GetService` and `Instance.new`
  - `WaitForChild` and `FindFirstChild`
  - constructors, table literals and loops
  - `setmetatable` classes, including `self`
- **Generics and type functions:** generic aliases (`type Box<T> = { value: T }`) and generic functions get their type parameters filled in from the call. Luau **type functions** (`type function Name(T) … end`) are run by a built-in interpreter, so packages that build their types with them, such as Scribe, get real completions (`DataService.Server[player].Currency.Money.Increment(`).
- **Roblox API completions** for:
  - globals and libraries (`math`, `string`, `table`, `task`…)
  - datatypes (`Vector3`, `CFrame`, `Color3`…)
  - services and their members, and every `Enum`
  - `GetService("…")` names and `Instance.new("…")` class names
- **Always up to date with Roblox:** Umbra downloads Roblox's full API dump and the official docs, so every class, property, method, event and enum is there (`Enum.StepFrequency`, `RunService:BindToSimulation`…). It checks for a new Roblox version every few hours and keeps a copy, so it works offline. Deprecated members are crossed out. Settings → Languages → Roblox API shows the version, and **Roblox: Update API Data** refreshes it.
- **Hover docs and parameter hints**, go to definition (`F12`), peek (`Alt+F12`), find references (`Shift+F12`) and rename symbol.
- **Live error checks** for missing or extra `end`, unclosed brackets and unfinished strings.
- **Format Document** (`Shift+Alt+F`) re-indents your code.
- **Color swatches** on `Color3.fromRGB`, `Color3.new` and `Color3.fromHex` (also in roblox-ts). Click one to open Umbra's color picker. The code updates live in the same form, Escape cancels, and a single undo reverts it.
- **Snippets:** `class`, `module`, `datastore`, `leaderstats`, `remote`, `tween`, `raycast`, `debounce`, `playeradded` and more.

### luau-lsp and the new type solver

The desktop app can run [luau-lsp](https://github.com/JohnnyMorganz/luau-lsp), the official Luau language server used by the VS Code Luau extension, in place of the built-in engine. It does full type checking, so you get real type errors such as *Type 'number' could not be converted into 'string'*, plus completions, hover, parameter hints and go to definition into other files.

- **Turn it on:** in Settings → Languages, set **Luau: Language Engine** to *luau-lsp*. Umbra downloads luau-lsp the first time. If it's already on your PATH or installed with Rokit, Aftman or Foreman, Umbra uses that copy.
- **New type solver:** turn on **Luau: Use the New Type Solver** to check your code with Luau's new solver, the one Roblox Studio is moving to. This switches the engine to luau-lsp for you. The status bar shows *luau-lsp · New Solver* while it's on. You can also run **Luau: Toggle New Type Solver** from the command palette.
- **Matches Roblox:** Umbra loads the current Roblox type definitions and API docs, and the Luau flags Roblox itself runs with. These are refreshed daily.
- **Rojo projects and packages:** when the folder has a `*.project.json`, Umbra keeps a `sourcemap.json` up to date, so `game.ReplicatedStorage.Shared.X`, `script.Parent` and Wally packages (`ReplicatedStorage.Packages.X`) resolve to your files. It uses `rojo sourcemap --watch`. If Rojo is missing or can't read the project (for example a trailing comma with Rojo older than 7.6.1), Umbra builds the sourcemap itself with Rojo's rules. Settings → Languages → luau-lsp shows which one is in use. Add `sourcemap.json` to `.gitignore`.
- **Several projects in one folder:** luau-lsp follows the project of the file you're editing.
- **Never worse than built-in:** when luau-lsp has no completions, or can only say `any`, Umbra's built-in engine answers instead. Packages that build their types with type functions, such as Scribe's typed data tree, need the new type solver in luau-lsp. Until you turn it on, the built-in engine provides those completions.
- **Status:** Settings → Languages → luau-lsp shows the version, the solver in use and the Rojo project, with **Restart** and **Log** buttons. **Luau: Restart Language Server** and **Luau: Show Language Server Log** are in the command palette.
- **Fallback:** if luau-lsp can't start or stops, Umbra switches back to the built-in engine, so completions keep working. It restarts luau-lsp automatically after a crash.

The browser version always uses the built-in engine.

### Requiring modules and auto import

Umbra follows your **Rojo project** (`default.project.json`, including nested project files), so it knows where every script ends up in the game.

- **Cross-file IntelliSense:** `require(ReplicatedStorage.Packages.Knit)`, `require(script.Parent.Util)` and `require("./Util")` give completions, hover and signature help from the module's own code. Exported types work too, such as `Module.Type`.
- **Instance path completion:** typing `ReplicatedStorage.Packages.` lists Knit, Promise and so on. This also works through `:WaitForChild`, `:FindFirstChild`, `.Parent` and `FindFirstAncestor`.
- **Auto import:** type `;` and part of a name.
  - `;rep` imports `ReplicatedStorage`, and `;knit` imports `Knit`.
  - The `local X = game:GetService("…")` or `local X = require(…)` line is added at the top of the file. Services come first, then requires, each in alphabetical order. Any service the require path needs is added as well.
  - Anything already imported just inserts its variable name.
- **Auto import settings** (Settings → Luau: Auto Import):
  - the prefix, or no prefix at all
  - variable name case: PascalCase, camelCase, snake_case or UPPER_CASE
  - direct paths or `:WaitForChild`. *Auto* uses WaitForChild in client scripts.
  - quote style, and whether to include modules
- **Context aware:** client scripts aren't offered ServerScriptService or ServerStorage modules. Modules under StarterPlayerScripts or StarterGui are required relative to `script`.

### roblox-ts

- Full **TypeScript IntelliSense** and type checking.
- Built-in Roblox typings for loose `.ts` files.
- Open a roblox-ts project after `npm install` and the real `node_modules/@rbxts` types load automatically, including cross-file imports.

### Rojo

*Desktop app.*

- **Rojo panel:** start and stop `rojo serve` with live output, then connect from Studio.
- Install the Studio plugin, build `.rbxl` / `.rbxlx` files, generate `sourcemap.json` and create new Rojo projects.
- **New projects** put both `Shared` (`src/shared`) and `Client` (`src/client`) in ReplicatedStorage, and `Server` (`src/server`) in ServerScriptService. `Client` runs as a Script with `RunContext` set to Client, and the project sets `"emitLegacyScripts": false` so Rojo creates `init.client.luau` as that Script. `Packages` is added after `wally install`, between Shared and Client:

  ```json
  "ReplicatedStorage": {
    "Shared": { "$path": "src/shared", "$ignoreUnknownInstances": true },
    "Packages": { "$path": "Packages", "$ignoreUnknownInstances": true },
    "Client": { "$path": "src/client", "$ignoreUnknownInstances": true, "$properties": { "RunContext": { "Enum": 2 } } }
  }
  ```
- Finds Rojo through Rokit, Aftman, Foreman or PATH, or installs it with one click.
- In **roblox-ts projects** it runs `rbxtsc -w` alongside Rojo.
- **Auto-start** when a project opens is optional (Settings → Rojo).

#### Two-way sync (Studio → files)

Rojo normally syncs one way, from your files into Studio. The Rojo panel's **Two-way sync** card covers the other direction:

- **Script edits, live:** in Studio, open the Rojo plugin's settings and turn on **Two-Way Sync**. Edits you make to scripts in Studio are written to your files, and Umbra reloads the open tabs as they change. This is Rojo's experimental feature, and it only covers changes to existing scripts.
- **Everything, when you save in Studio:** choose the place file you save from Studio (**File → Save to File**), then click **Sync Back Now**. Rojo's `syncback` writes new scripts, parts, models and properties from the place into your project. Turn on **Sync back every time Studio saves this file** to do it automatically on each save while Rojo is serving. This needs Rojo 7.7 or newer.
- **Safe to try:** Umbra shows what will be written and removed before the first sync back, and every time files would be deleted. It backs up every file it touches first (the last 5 backups are kept in `%APPDATA%\Umbra\syncback-backups`), and **Undo Last Sync Back** puts them back.

Automatic sync back only runs while Rojo is serving. That way Studio already has the edits you made in Umbra. Otherwise, a save from Studio could overwrite them with an older copy.

#### Files changed outside Umbra

In the desktop app, Umbra watches the open folder. When a file changes on disk (from Studio, Rojo, Roblox's own Script Sync, git or another program), the Explorer and IntelliSense update. Open tabs reload in place, and `Ctrl+Z` brings back the previous text. If you have unsaved changes to that file, Umbra asks whether to load the disk version or keep yours.

### Packages: Wally and pesde

The **Packages** panel (box icon) has a **Wally / pesde** switch. Each registry keeps its own search, favorites and filters.

- **Browse every package** in the official index, with search, sorting by Relevance, Newest, Oldest or Name, **★ Favorites**, and an **In Project** filter.
- **Package details:** versions with publish dates, dependencies, license, authors and the README. pesde packages also show their targets (`roblox`, `roblox_server`, `lune`, `luau`).
- **Add to project:**
  - Wally: writes to `wally.toml`. Server packages go under `[server-dependencies]`.
  - pesde: writes `alias = { name = "scope/name", version = "^x.y.z" }` to `pesde.toml`.
  - Either file is created if it's missing. pesde's is set up the same way `pesde init` does for Roblox + Rojo.
- **Run install:** finds or downloads Wally or pesde. Then it maps the package folders in `default.project.json` so Rojo syncs them:
  - Wally: `Packages` → ReplicatedStorage, `ServerPackages` → ServerScriptService, `DevPackages` → ReplicatedStorage.
  - pesde: `roblox_packages` → ReplicatedStorage.Packages and `roblox_server_packages` → ServerScriptService.Packages, or wherever `[place]` says in `pesde.toml`.
- **Invalid package names:** if `pesde.toml` has a name pesde won't accept, Umbra offers to fix it before installing.
- **IntelliSense for installed packages:** Umbra follows Wally's `_Index` link files and pesde's `.pesde` link files, so completions come from the real package code.

### Making and publishing your own packages

Open the Packages panel and click **New Package…**, or run *Package: New Wally / pesde Package…* from the Command Palette.

- **Create a package for Wally, pesde, or both.** Umbra writes:
  - `src/init.luau`
  - a README with install instructions
  - a LICENSE (MIT, Apache-2.0, MPL-2.0, ISC or Unlicense)
  - `.gitignore` and a `dev.project.json` for testing in Studio
  - a git repository
  - the manifests: `wally.toml` with a matching `default.project.json`, and/or `pesde.toml` with includes, `[target]` and build files
- **Names are checked** against each registry's rules: Wally allows `-` and pesde allows `_`. When you pick both registries, names are converted between them.
- **Preview** every file before it's created.
- **Publish tab:**
  - checks each manifest, and whether the version is already published
  - bumps the version (patch, minor or major) in both files
  - signs you in with GitHub, showing the one-time code
  - runs `wally publish` / `pesde publish`
  - **List Files** and **Dry Run** show what would be uploaded

### Git / Source Control

*Desktop app. Needs [git](https://git-scm.com/downloads).*

- **Source Control view** (`Ctrl+Shift+G`) with a change-count badge, split into Merge Changes, Staged Changes and Changes. Stage, unstage, discard or open any file or whole section.
- **Commit** with `Ctrl+Enter`. When nothing is staged, Umbra can stage everything and commit. It asks for your name and email the first time if git doesn't have them.
- **Push, Pull, Sync, Fetch and Publish Branch.** The status bar shows the branch and ↓/↑ counts; click the branch to switch.
- **Branches:** check out, create, delete and merge (with conflict handling and Abort Merge). There's also stash and pop, amend, and undo last commit.
- **Diffs:** side-by-side or inline, in a tab. The commit history shows each commit's files and changes.
- **Change markers** next to line numbers, and colored Explorer entries with M / U / D letters. Ignored files are dimmed.
- **Initialize Repository** (adds a Roblox-friendly `.gitignore`) and **Clone Repository**.

### AI apps (MCP)

*Desktop app.*

Umbra runs a local **MCP server** so AI apps such as Claude Code, Claude Desktop and Cursor can work in your project. They can:

- read, edit and search files
- see errors and Luau types
- open files in Umbra
- control Rojo
- check git status, diffs and history, and commit

Settings → AI (MCP) has copy-paste setup for each app. The server only listens on your own computer and needs a token. Files the AI deletes go to the Recycle Bin.

### Themes and appearance

- **16 preset themes:**
  - **Umbra**
  - Dark Modern, Light Modern
  - Roblox Studio Dark, Roblox Studio Light
  - Monokai, Dracula, One Dark Pro, GitHub Dark, Tokyo Night
  - Catppuccin Mocha, Nord, Solarized Dark, Gruvbox Dark, Night Owl, Synthwave '84
- **Theme Editor:**
  - change every workbench and syntax color, with bold and italic, and preview live
  - Umbra's own **color picker**, styled by your theme: a saturation/brightness square, hue and transparency sliders, HEX / RGB / HSL fields, theme and recent colors, and an eyedropper that picks any color on screen
  - quick accent and background tints
  - duplicate, export and import themes as JSON
  - import VS Code color themes too
- **Glass look:** frosted, translucent panels over a wallpaper.
  - separate panel and editor transparency, and adjustable blur
  - a theme-tinted gradient, or your own background image (animated GIFs work), with fill, fit, center, tile or stretch, plus dimming and blur
  - on Windows 11, an optional acrylic mode that blurs your actual desktop

### Updates

*Installed app.*

- Umbra checks the [GitHub releases](https://github.com/x6nny/Umbra/releases) when it starts and every few hours. When there's a newer version, a small card and a status bar button show up.
- The update window shows the release notes. **Download & Install** downloads the new installer with a progress bar and checks it against GitHub's checksum. **Restart & Update** then closes Umbra, installs the update and opens Umbra again. Your settings, themes and open folders are kept, and you're asked about unsaved files first.
- **Skip This Version** hides that release until a newer one comes out. *Help → Check for Updates…* checks right away.
- Settings → Updates turns automatic checks on or off, and shows your version and when Umbra last checked.
- Copies run from this folder (`Start Umbra.bat`) can check for updates, but they get new code from GitHub rather than installing it.

---

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Command Palette | `Ctrl+Shift+P` |
| Go to File | `Ctrl+P` |
| Open Folder | `Ctrl+K Ctrl+O` |
| Save / Save All | `Ctrl+S` / `Ctrl+Alt+S` |
| New File / Close Editor | `Alt+N` / `Alt+W` (`Ctrl+N` / `Ctrl+W` also work in the desktop app) |
| Reopen Closed Editor | `Ctrl+Shift+T` |
| Next / Previous Editor | `Ctrl+PageDown` / `Ctrl+PageUp` |
| Go to Line / Symbol | `Ctrl+G` / `Ctrl+Shift+O` |
| Go to Definition / Peek / References | `F12` / `Alt+F12` / `Shift+F12` |
| Rename Symbol | `F2` |
| Format Document | `Shift+Alt+F` |
| Toggle Comment / Block Comment | `Ctrl+/` / `Shift+Alt+A` |
| Move Line / Copy Line Down | `Alt+Up/Down` / `Shift+Alt+Down` |
| Add Cursor Above / Below | `Ctrl+Alt+Up/Down` |
| Select Next / All Occurrences | `Ctrl+D` / `Ctrl+Shift+L` |
| Fold All / Unfold All | `Ctrl+K Ctrl+0` / `Ctrl+K Ctrl+J` |
| Word Wrap | `Alt+Z` |
| Markdown Preview / Preview to the Side | `Ctrl+Shift+V` / `Ctrl+K V` |
| Zoom In / Out / Reset | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Explorer / Search / Source Control | `Ctrl+Shift+E` / `Ctrl+Shift+F` / `Ctrl+Shift+G` |
| Toggle Side Bar / Problems | `Ctrl+B` / `Ctrl+Shift+M` |
| Settings / Color Theme | `Ctrl+,` / `Ctrl+K Ctrl+T` |
| All shortcuts | `Ctrl+K Ctrl+S` |

## Settings

Open Settings with `Ctrl+,`. The sections are **Editor**, **Files**, **Languages**, **Git**, **Luau: Auto Import**, **Rojo**, **AI (MCP)** and **Appearance**.

In the desktop app, settings, themes, window state, the MCP token and downloaded tools are kept in `%APPDATA%\Umbra`. Installing a new version or reinstalling keeps them.

---

## Building the installer

Double-click **`Build Installer.bat`**. It does the following:

1. Installs the build tools. This takes a few minutes the first time.
2. Packs the app into **`dist\win-unpacked\Umbra.exe`** with electron-builder.
3. Builds the custom installer **`dist\Umbra-Setup-<version>.exe`** with `build/make-installer.js`. That script zips the app and compiles `build/installer/Setup.cs` + `Setup.xaml` with the C# compiler that ships with Windows, so you don't need Visual Studio or any SDK.
4. Opens the `dist` folder.

**The installer:**

- Uses a dark window that matches the Umbra icon.
- Installs for your user only, to `%LOCALAPPDATA%\Programs\Umbra`, without admin rights. You can choose another folder.
- Can add a desktop shortcut, a Start menu entry and **Open with Umbra** in the right-click menu.
- Recognizes an existing install and offers **Update** or **Reinstall**, keeping your settings.
- When Umbra starts it for an update (`/update`), it installs right away with your earlier choices and opens Umbra again when it's done.
- Uninstalls from Windows *Apps* or `Uninstall Umbra.exe`, optionally deleting your settings too.

If the custom installer can't be compiled, `Build Installer.bat` makes a standard NSIS installer instead.

**New versions:** change `"version"` in `package.json` and run `Build Installer.bat` again. Installing over an older version upgrades it.

**npm scripts:**

| Script | What it does |
| --- | --- |
| `npm start` | Runs Umbra from source |
| `npm run pack` | Packs `dist\win-unpacked` |
| `npm run installer` | Builds the custom installer from the packed app |
| `npm run dist` | `pack` + `installer` |
| `npm run dist:nsis` | Standard NSIS installer from the packed app |

## Publishing an update

Installed copies update themselves from the newest release on GitHub that has an `Umbra-Setup-<version>.exe` attached.

1. Push your changes to GitHub.
2. Run **Publish Release.bat**. It:
   - compares `"version"` in `package.json` with the newest release on GitHub, and offers to raise it (patch, minor or major) when it isn't higher, because installed copies only update to a higher version
   - rebuilds the installer when the current build isn't that version, so the release tag and the installer always match
   - creates the release `v<version>` with `Umbra-Setup-<version>.exe` attached, using the [GitHub CLI](https://cli.github.com). It signs you in the first time. Without the GitHub CLI, it opens GitHub's "new release" page and shows the installer for you to drag in.

A release's tag and its installer must have the same version. A release tagged `v1.0.1` that carries `Umbra-Setup-1.0.0.exe` would install 1.0.0 again. Umbra spots this, doesn't offer it as an update, and explains why.

The release notes are written by GitHub from your commits. To write your own, put them in `release-notes.md` before publishing; they appear in Umbra's update window. The repository the app checks is set in `package.json` under `"umbra": { "updateRepo": "x6nny/Umbra" }`.

## Project structure

```
Start Umbra.bat          run the desktop app from this folder
Open in Browser.bat      run the browser version
Build Installer.bat      build Umbra.exe and the setup program
Publish Release.bat      publish the built installer as a GitHub release (for updates)
index.html               the app page
package.json             app info, scripts and electron-builder config

src/
  css/app.css            all styles
  js/app.js              workbench: tabs, explorer, palette, search, settings
  js/fs.js               file access (desktop, File System Access API, read-only)
  js/luau-core.js        Luau lexer, error checks, symbols and formatter
  js/luau.js             Luau support in Monaco: highlighting, completions, hover
  js/luau-types.js       Luau type inference
  js/luau-typefn.js      runs Luau type functions (interpreter + `types` library)
  js/luau-modules.js     cross-file module resolution through Rojo projects
  js/luau-imports.js     auto import of services and modules
  js/roblox-api.js       Roblox API data for completions and hover
  js/roblox-dump.js      downloads the latest Roblox API dump and docs
  js/luau-lsp.js         luau-lsp client (Language Server Protocol)
  js/disksync.js         reloads files changed outside Umbra
  js/markdown.js         Markdown preview (renderer, sanitizer, side and tab views)
  js/rbxts.js            roblox-ts typings and project loading
  js/rojo.js             Rojo panel
  js/wally.js            Packages panel (Wally and pesde)
  js/publish.js          New Package / Publish page
  js/git.js              Source Control
  js/updater.js          update window, notifications and Settings → Updates
  js/mcp.js              tools the MCP server calls into
  js/themes.js           preset themes and theme engine
  js/theme-editor.js     Theme Editor
  js/colorpicker.js      color picker, and the Color3 swatches in code
  icon.png               window icon

electron/
  main.js                desktop app: window, file access, app:// protocol
  preload.js             bridge between the page and the desktop app
  rojo.js                runs and installs Rojo, Wally, pesde and luau-lsp
  luau-lsp.js            runs luau-lsp, its type definitions and the Rojo sourcemap
  syncback-backup.js     backups for Rojo sync back (Undo Last Sync Back)
  git.js                 runs git
  updater.js             checks GitHub releases, downloads and starts updates
  mcp-server.js          MCP server (HTTP)
  mcp-bridge.js          MCP over stdio, for Claude Desktop
  mcp-tools.js           MCP tool definitions

build/
  icon.ico, icon.png     app icon
  installer/Setup.xaml   setup window design
  installer/Setup.cs     setup and uninstall program
  make-installer.js      builds the setup program
  after-pack.js          sets Umbra.exe's icon and version info
  installer.nsh          extra steps for the fallback NSIS installer
```

## Troubleshooting

**"Start Umbra.bat" opens the browser version instead.**
Node.js isn't installed. Install [Node.js LTS](https://nodejs.org) and run it again.

**Brave won't save files.**
Folder access is off by default in Brave. Turn on `brave://flags/#file-system-access-api`, or use the desktop app, Chrome or Edge. Without it, folders open read-only and saving downloads the file.

**Shortcuts like `Ctrl+N` or `Ctrl+W` don't work in the browser.**
The browser reserves them. Use `Alt+N`, `Alt+W` and `Ctrl+PageDown` instead. They work normally in the desktop app.

**Source Control says git isn't installed.**
Install [git](https://git-scm.com/downloads), make sure it's on your PATH, and restart Umbra.

**The installer build stops with a "symbolic link" error.**
Run `Build Installer.bat` once as administrator.

**luau-lsp shows an error in the status bar.**
Click it to see the log. The first start needs internet to download luau-lsp and the Roblox definitions. After that, cached copies are used. If instance paths like `game.ReplicatedStorage.X` aren't understood, check that Rojo is installed (Rojo panel), because the sourcemap comes from Rojo.

**Sync back says it needs Rojo 7.7.**
Umbra uses the Rojo it finds first: Rokit, Aftman or Foreman, then PATH, then its own copy. If yours comes from a toolchain file, raise the Rojo version in `rokit.toml` (or `aftman.toml` / `foreman.toml`) and install it again. Then reinstall the Studio plugin from the Rojo panel so it matches.

**Some Roblox class or enum is missing.**
Run **Roblox: Update API Data** from the command palette. It needs internet once, and then the data is kept for offline use.

**An AI app can't reach Umbra.**
Umbra has to be running with the MCP server turned on (Settings → AI (MCP)). If you reinstalled to a different folder, copy the setup command again.

## Coming from Code Editor

Umbra used to be called **Code Editor**.

- **Settings carry over:** the first time Umbra starts, it moves your settings, themes and downloaded tools from `%APPDATA%\Code Editor` to `%APPDATA%\Umbra`.
- **The old install is replaced:** the Umbra installer finds an existing Code Editor install and removes its program files, shortcuts and right-click entries.
- **MCP:** if you connected an AI app before, copy the setup again from Settings → AI (MCP), because the server is now called `umbra`.
- **Old launcher:** `Start CodeEditor.bat` was replaced by `Start Umbra.bat`, so you can delete the old file.

## Built with

- [Monaco Editor](https://microsoft.github.io/monaco-editor/), the editor engine behind VS Code
- [luau-lsp](https://github.com/JohnnyMorganz/luau-lsp) (optional engine), and Roblox API data from the [Roblox Client Tracker](https://github.com/MaximumADHD/Roblox-Client-Tracker)
- [Electron](https://www.electronjs.org/) for the desktop app
- [electron-builder](https://www.electron.build/) for packaging
- Works with [Rojo](https://rojo.space/), [Wally](https://wally.run/), [pesde](https://pesde.dev/) and [roblox-ts](https://roblox-ts.com/)
