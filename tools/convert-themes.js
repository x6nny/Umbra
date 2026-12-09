// Converts Umbra's Electron theme presets (src/js/themes.js) into GPUI Kit theme JSON.
global.window = global;
global.CE = { on() {}, emit() {} };
require(process.argv[2]);
const out = { name: 'Umbra', author: 'Umbra', themes: [] };
const a = (hex, alpha) => hex.slice(0, 7) + alpha;   // #RRGGBB + AA
for (const t of CE.PRESET_THEMES) {
  const u = t.ui, s = t.syntax, fs = t.fontStyle || {};
  const dark = t.type !== 'light';
  const syn = (c, k) => Object.assign({ color: c }, fs[k] === 'italic' ? { font_style: 'italic' } : {}, fs[k] === 'bold' ? { font_weight: 700 } : {});
  out.themes.push({
    name: t.name,
    mode: dark ? 'dark' : 'light',
    // Umbra-only colors GPUI has no slot for (read by the app, ignored by GPUI).
    umbra: { 'status_bar.foreground': u.statusBarFg || u.editorFg, 'title_bar.foreground': u.titleBarFg || u.sideBarFg || u.editorFg },
    colors: {
      'background': u.editor, 'foreground': u.editorFg, 'border': u.border, 'window.border': u.border,
      'accent.background': u.listHover, 'accent.foreground': u.editorFg,
      'muted.background': u.widget, 'muted.foreground': u.tabInactiveFg || u.statusBarFg,
      'popover.background': u.widget, 'popover.foreground': u.widgetFg || u.editorFg,
      'primary.background': u.accent, 'primary.foreground': dark ? u.activityBar : '#FFFFFF',
      'primary.hover.background': a(u.accent, 'E6'), 'primary.active.background': a(u.accent, 'CC'),
      'secondary.background': u.widget, 'secondary.foreground': u.editorFg, 'secondary.hover.background': u.listHover, 'secondary.active.background': u.listActive,
      'input.border': u.border, 'ring': a(u.accent, '99'), 'caret': u.cursor || u.accent,
      'selection.background': a(u.selection, 'AA'),
      'list.background': u.sideBar, 'list.hover.background': u.listHover, 'list.active.background': u.listActive, 'list.active.border': a(u.accent, '00'), 'list.even.background': u.sideBar,
      'scrollbar.background': a(u.editor, '00'), 'scrollbar.thumb.background': a(u.scrollbar || u.lineNumber, '99'), 'scrollbar.thumb.hover.background': a(u.scrollbar || u.lineNumber, 'DD'),
      'sidebar.background': u.sideBar, 'sidebar.foreground': u.sideBarFg || u.editorFg, 'sidebar.border': u.border,
      'sidebar.accent.background': u.listHover, 'sidebar.accent.foreground': u.sideBarFg || u.editorFg,
      'sidebar.primary.background': u.accent, 'sidebar.primary.foreground': dark ? u.activityBar : '#FFFFFF',
      'tab_bar.background': u.tabBar, 'tab.background': u.tabInactive, 'tab.foreground': u.tabInactiveFg,
      'tab.active.background': u.tabActive, 'tab.active.foreground': u.tabActiveFg,
      'title_bar.background': u.titleBar, 'title_bar.border': u.border,
      'status_bar.background': u.statusBar, 'status_bar.border': u.border,
      'switch.background': u.border, 'progress.bar.background': u.accent, 'link': u.accent,
      'base.red': dark ? '#F85149' : '#CF222E', 'base.green': dark ? '#3FB950' : '#1A7F37', 'base.yellow': dark ? '#D29922' : '#9A6700',
      'base.blue': dark ? '#4493F8' : '#0969DA', 'base.magenta': dark ? '#AB7DF8' : '#8250DF', 'base.cyan': dark ? '#39C5CF' : '#1B7C83'
    },
    highlight: {
      'editor.foreground': u.editorFg, 'editor.background': u.editor,
      'editor.active_line.background': u.lineHighlight, 'editor.line_number': u.lineNumber, 'editor.active_line_number': u.lineNumberActive || u.editorFg,
      'editor.invisible': a(u.lineNumber, '66'),
      'error': dark ? '#F85149' : '#CF222E', 'warning': dark ? '#D29922' : '#9A6700', 'info': dark ? '#4493F8' : '#0969DA', 'hint': a(u.editorFg, '99'), 'success': dark ? '#3FB950' : '#1A7F37',
      'modified': dark ? '#D29922' : '#9A6700', 'created': dark ? '#3FB950' : '#1A7F37', 'deleted': dark ? '#F85149' : '#CF222E',
      syntax: {
        comment: syn(s.comment, 'comment'), 'comment.doc': syn(s.comment, 'comment'),
        keyword: syn(s.keyword, 'keyword'), string: syn(s.string, 'string'), 'string.escape': syn(s.constant), 'string.special': syn(s.string),
        number: syn(s.number), boolean: syn(s.constant), constant: syn(s.constant),
        function: syn(s.function, 'function'), constructor: syn(s.type), type: syn(s.type, 'type'),
        property: syn(s.property), attribute: syn(s.property), 'variable.special': syn(s.builtin), tag: syn(s.keyword),
        title: syn(s.function), link_text: syn(s.string), link_uri: syn(s.type), 'text.literal': syn(s.string), embedded: syn(u.editorFg)
      }
    }
  });
}
process.stdout.write(JSON.stringify(out, null, 2));
console.error(out.themes.length + ' themes: ' + out.themes.map(t => t.name).join(', '));
