// Exports Umbra's Electron theme presets (src/js/themes.js) as plain JSON: the simple model
// (ui / syntax / styles) the Theme Editor edits. Usage: node export-presets.js path/to/themes.js
global.window = global;
global.CE = { on() {}, emit() {} };
require(require('path').resolve(process.argv[2]));
const themes = CE.PRESET_THEMES.map(t => ({ id: t.id, name: t.name, type: t.type, ui: t.ui, syntax: t.syntax, styles: t.styles }));
process.stdout.write(JSON.stringify({ themes }, null, 1));
