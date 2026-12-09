## What's new

This update brings Luau's **new type solver** and the official **luau-lsp** language server to Umbra, adds **two-way sync** with Roblox Studio, and keeps the Roblox API complete and current on its own. It also fixes two problems with updating.

### Highlights

- **New type solver:** turn on **Settings → Languages → Luau: Use the New Type Solver** to check your code with Luau's new solver, the one Roblox Studio is moving to. The status bar shows *luau-lsp · New Solver* while it's on, and **Luau: Toggle New Type Solver** switches it from the command palette.
- **luau-lsp engine:** set **Luau: Language Engine** to *luau-lsp* to use the official Luau language server. You get real type errors, completions, hover, parameter hints and go to definition into other files. Umbra downloads it for you, or uses your own copy from Rokit, Aftman, Foreman or PATH.
- **Rojo-aware:** with luau-lsp on, Umbra keeps a `sourcemap.json` up to date from your Rojo project, so `game.ReplicatedStorage.Shared.X`, `script.Parent` and Wally packages resolve to your files. If Rojo can't make the sourcemap, Umbra builds it itself.
- **Package IntelliSense kept:** wherever luau-lsp has no answer, Umbra's built-in engine fills in, so packages like Scribe keep their completions on the old type solver too.
- **Matches Roblox:** luau-lsp runs with the current Roblox type definitions and docs, and with the Luau flags Roblox itself uses. All of these are refreshed daily.
- **Always fallback-safe:** if luau-lsp can't start or stops, Umbra switches back to the built-in engine and restarts luau-lsp automatically.

### Two-way sync with Studio

- **Studio → files:** the Rojo panel has a new **Two-way sync** card. **Sync Back Now** uses Rojo's `syncback` to bring new scripts, parts, models and properties from a place file saved in Studio into your project. It can also run automatically every time Studio saves the place, while Rojo is serving. This needs Rojo 7.7 or newer.
- **Safe to try:** Umbra shows what will change before it removes anything, backs up every file it touches, and **Undo Last Sync Back** restores them.
- **Live script edits:** with **Two-Way Sync** turned on in the Rojo plugin's settings, script edits made in Studio show up in Umbra as you make them.
- **Files changed outside Umbra:** open tabs now reload when a file changes on disk, whether from Studio, Rojo, Script Sync, git or another program. If you have unsaved changes, Umbra asks which version to keep.

### Markdown preview

- **Preview Markdown files:** `Ctrl+Shift+V` opens a preview tab, and `Ctrl+K V` opens a live preview next to the editor that scrolls with it.
- **Full GitHub look:** tables, code blocks in your theme's colors, alerts, footnotes, emoji, images and `<details>`.
- **Interactive:** click task checkboxes to tick them off in the file, follow links to other files and headings, copy code with one click, and double-click to jump to the source line.

### Complete Roblox API

- **Everything from the Roblox docs:** Umbra downloads Roblox's full API dump and docs, so every class, property, method, event, callback and enum is there, including newer ones like `Enum.StepFrequency` and `RunService:BindToSimulation`.
- **Stays current:** it checks for a new Roblox version every few hours and keeps a copy for offline use. **Roblox: Update API Data** refreshes it now, and Settings → Languages → Roblox API shows the version.
- **Better docs:** enum hovers show their description and values, and deprecated members are crossed out in completions.

### Loading screen

- Umbra now opens with a loading screen in its gray-and-black look. It shows what it's doing (loading the editor, opening your project) and fades into the editor when everything is ready, so you no longer see the window build itself piece by piece.

### Fixes

- The update window now scales to long release notes and scrolls them inside the window.
- After an update, Umbra now checks that the new version actually installed. If a release has an installer from an older build, it warns you instead of claiming the update worked.

### Install

If Umbra is already installed, it offers this update by itself; use *Help → Check for Updates…* to check now. Otherwise, download the **Umbra-Setup** installer below and run it.
