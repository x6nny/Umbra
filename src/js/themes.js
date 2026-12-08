/*
 * Theme model, preset themes, and theme application (CSS variables + Monaco theme).
 */
(function () {
  'use strict';
  const CE = window.CE = window.CE || {};

  // ---------- color helpers ----------
  function parseHex(h) {
    h = String(h || '').trim().replace('#', '');
    if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  const hx = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
  function toHex(c, withAlpha) {
    let s = '#' + hx(c.r) + hx(c.g) + hx(c.b);
    if (withAlpha && c.a < 1) s += hx(c.a * 255);
    return s.toUpperCase();
  }
  /** mix(a, b, t): t of a, (1-t) of b */
  function mix(a, b, t) {
    const A = parseHex(a), B = parseHex(b);
    if (!A || !B) return a || b;
    return toHex({ r: A.r * t + B.r * (1 - t), g: A.g * t + B.g * (1 - t), b: A.b * t + B.b * (1 - t), a: 1 });
  }
  function alpha(c, a) {
    const C = parseHex(c);
    if (!C) return c;
    return toHex({ r: C.r, g: C.g, b: C.b, a }, true);
  }
  function luminance(c) {
    const C = parseHex(c);
    if (!C) return 0;
    return (0.299 * C.r + 0.587 * C.g + 0.114 * C.b) / 255;
  }
  function normalizeHex(c) { const p = parseHex(c); return p ? toHex(p, true) : null; }
  CE.color = { parseHex, toHex, mix, alpha, luminance, normalizeHex };

  // ---------- schema ----------
  CE.THEME_UI_KEYS = [
    ['Workbench', [
      ['titleBar', 'Title bar'], ['titleBarFg', 'Title bar text'],
      ['activityBar', 'Activity bar'], ['activityBarFg', 'Activity bar icons'], ['activityBarInactiveFg', 'Activity bar inactive icons'],
      ['sideBar', 'Side bar'], ['sideBarFg', 'Side bar text'], ['sideBarHeader', 'Side bar header'],
      ['listHover', 'List hover'], ['listActive', 'List selection'],
      ['tabBar', 'Tab bar'], ['tabActive', 'Active tab'], ['tabActiveFg', 'Active tab text'], ['tabInactive', 'Inactive tab'], ['tabInactiveFg', 'Inactive tab text'],
      ['statusBar', 'Status bar'], ['statusBarFg', 'Status bar text'],
      ['widget', 'Popups & menus'], ['widgetFg', 'Popups & menus text'], ['input', 'Input fields'],
      ['accent', 'Accent / focus'], ['border', 'Borders'], ['scrollbar', 'Scrollbar']
    ]],
    ['Editor', [
      ['editor', 'Background'], ['editorFg', 'Default text'], ['lineHighlight', 'Current line'], ['selection', 'Selection'],
      ['lineNumber', 'Line numbers'], ['lineNumberActive', 'Active line number'], ['cursor', 'Cursor'], ['indentGuide', 'Indent guides']
    ]]
  ];
  CE.THEME_SYNTAX_KEYS = [
    ['comment', 'Comments', '-- comment'], ['keyword', 'Keywords', 'local function'], ['control', 'Control flow', 'if then end return'],
    ['string', 'Strings', '"text"'], ['number', 'Numbers', '42'], ['constant', 'Constants', 'true nil'],
    ['function', 'Functions', 'print()'], ['type', 'Types', ': number'], ['builtin', 'Built-ins', 'game workspace Vector3'],
    ['property', 'Properties', '.Parent'], ['variable', 'Variables', 'player'], ['operator', 'Operators', '= + ..']
  ];

  /** Fill in any keys a theme doesn't define, derived from the ones it does. */
  function complete(t) {
    const u = Object.assign({}, t.ui);
    const dark = t.type !== 'light';
    u.editor = u.editor || (dark ? '#1E1E1E' : '#FFFFFF');
    u.editorFg = u.editorFg || (dark ? '#D4D4D4' : '#333333');
    u.sideBar = u.sideBar || mix(u.editorFg, u.editor, dark ? 0.03 : 0.04);
    u.sideBarFg = u.sideBarFg || u.editorFg;
    u.accent = u.accent || '#0078D4';
    u.activityBar = u.activityBar || u.sideBar;
    u.activityBarFg = u.activityBarFg || u.sideBarFg;
    u.activityBarInactiveFg = u.activityBarInactiveFg || mix(u.activityBarFg, u.activityBar, 0.5);
    u.titleBar = u.titleBar || u.activityBar;
    u.titleBarFg = u.titleBarFg || u.sideBarFg;
    u.sideBarHeader = u.sideBarHeader || u.sideBar;
    u.listHover = u.listHover || mix(u.sideBarFg, u.sideBar, 0.08);
    u.listActive = u.listActive || mix(u.accent, u.sideBar, 0.3);
    u.tabBar = u.tabBar || u.sideBar;
    u.tabActive = u.tabActive || u.editor;
    u.tabActiveFg = u.tabActiveFg || u.editorFg;
    u.tabInactive = u.tabInactive || u.tabBar;
    u.tabInactiveFg = u.tabInactiveFg || mix(u.editorFg, u.tabInactive, 0.55);
    u.statusBar = u.statusBar || u.accent;
    u.statusBarFg = u.statusBarFg || (luminance(u.statusBar) > 0.6 ? '#1F1F1F' : '#FFFFFF');
    u.widget = u.widget || mix(u.editorFg, u.sideBar, dark ? 0.04 : 0.02);
    u.widgetFg = u.widgetFg || u.sideBarFg;
    u.input = u.input || mix(u.editorFg, u.editor, dark ? 0.07 : 0.05);
    u.border = u.border || mix(u.editorFg, u.editor, dark ? 0.12 : 0.14);
    u.scrollbar = u.scrollbar || mix(u.editorFg, u.editor, 0.25);
    u.lineHighlight = u.lineHighlight || mix(u.editorFg, u.editor, dark ? 0.05 : 0.04);
    u.selection = u.selection || alpha(u.accent, 0.35);
    u.lineNumber = u.lineNumber || mix(u.editorFg, u.editor, 0.4);
    u.lineNumberActive = u.lineNumberActive || u.editorFg;
    u.cursor = u.cursor || u.editorFg;
    u.indentGuide = u.indentGuide || mix(u.editorFg, u.editor, 0.12);

    const s = Object.assign({}, t.syntax);
    s.comment = s.comment || mix(u.editorFg, u.editor, 0.5);
    s.keyword = s.keyword || u.accent;
    s.control = s.control || s.keyword;
    s.string = s.string || '#CE9178';
    s.number = s.number || '#B5CEA8';
    s.constant = s.constant || s.number;
    s.function = s.function || u.editorFg;
    s.type = s.type || s.builtin || u.editorFg;
    s.builtin = s.builtin || s.type;
    s.property = s.property || u.editorFg;
    s.variable = s.variable || u.editorFg;
    s.operator = s.operator || u.editorFg;
    return { id: t.id, name: t.name, type: dark ? 'dark' : 'light', preset: !!t.preset, ui: u, syntax: s, styles: Object.assign({}, t.styles || {}) };
  }
  CE.completeTheme = complete;

  const P = (id, name, type, ui, syntax, styles) => complete({ id, name, type, ui, syntax, styles, preset: true });

  CE.PRESET_THEMES = [
    // matches the installer: charcoal and near-black with light-gray accents
    P('umbra', 'Umbra', 'dark',
      { editor: '#141415', editorFg: '#D4D4D7', sideBar: '#111112', sideBarFg: '#C4C4C8', sideBarHeader: '#111112',
        activityBar: '#0F0F10', activityBarFg: '#EDEDED', activityBarInactiveFg: '#6E6E72', titleBar: '#0F0F10', titleBarFg: '#9A9A9D',
        accent: '#EDEDED', statusBar: '#0F0F10', statusBarFg: '#8C8C8F',
        tabBar: '#0F0F10', tabActive: '#141415', tabActiveFg: '#EDEDED', tabInactive: '#0F0F10', tabInactiveFg: '#76767A',
        widget: '#1A1A1B', widgetFg: '#D9D9DB', input: '#1A1A1B', border: '#262628', scrollbar: '#3A3A3E',
        listHover: '#1E1E20', listActive: '#2A2A2C', lineHighlight: '#1B1B1D', selection: '#3A3A40',
        lineNumber: '#4A4A4E', lineNumberActive: '#D4D4D7', cursor: '#EDEDED', indentGuide: '#232325' },
      { comment: '#6A6A6F', keyword: '#F2F2F3', control: '#F2F2F3', string: '#A9B79F', number: '#CDB892', constant: '#CDB892',
        function: '#E4E4E7', type: '#A7B3C3', builtin: '#A7B3C3', property: '#B2B2B8', variable: '#D4D4D7', operator: '#8C8C91' },
      { comment: 'italic', keyword: 'bold', control: 'bold' }),
    P('dark-modern', 'Dark Modern', 'dark',
      { editor: '#1F1F1F', editorFg: '#CCCCCC', sideBar: '#181818', activityBar: '#181818', activityBarFg: '#D7D7D7', activityBarInactiveFg: '#868686', titleBar: '#181818', accent: '#0078D4',
        tabBar: '#181818', tabActive: '#1F1F1F', tabInactive: '#181818', tabInactiveFg: '#9D9D9D', statusBar: '#181818', statusBarFg: '#CCCCCC', border: '#2B2B2B', widget: '#202020',
        selection: '#264F78', lineNumber: '#6E7681', listActive: '#04395E', listHover: '#2A2D2E', input: '#313131', lineHighlight: '#282828' },
      { comment: '#6A9955', keyword: '#569CD6', control: '#C586C0', string: '#CE9178', number: '#B5CEA8', constant: '#569CD6', function: '#DCDCAA', type: '#4EC9B0', builtin: '#4FC1FF', property: '#9CDCFE', variable: '#9CDCFE', operator: '#D4D4D4' }),
    P('light-modern', 'Light Modern', 'light',
      { editor: '#FFFFFF', editorFg: '#3B3B3B', sideBar: '#F8F8F8', activityBar: '#F8F8F8', activityBarFg: '#1F1F1F', activityBarInactiveFg: '#868686', titleBar: '#F8F8F8', accent: '#005FB8',
        tabBar: '#F8F8F8', tabInactive: '#F8F8F8', statusBar: '#F8F8F8', statusBarFg: '#3B3B3B', border: '#E5E5E5', selection: '#ADD6FF', lineNumber: '#6E7681', listActive: '#E4E6F1', lineHighlight: '#F5F5F5', widget: '#F8F8F8', input: '#FFFFFF' },
      { comment: '#008000', keyword: '#0000FF', control: '#AF00DB', string: '#A31515', number: '#098658', constant: '#0000FF', function: '#795E26', type: '#267F99', builtin: '#0070C1', property: '#001080', variable: '#001080', operator: '#000000' }),
    P('roblox-dark', 'Roblox Studio Dark', 'dark',
      { editor: '#252525', editorFg: '#CCCCCC', sideBar: '#2E2E2E', activityBar: '#2E2E2E', titleBar: '#2E2E2E', accent: '#00A2FF', statusBar: '#007ACC', statusBarFg: '#FFFFFF',
        tabBar: '#2E2E2E', tabActive: '#252525', tabInactive: '#353535', selection: '#0B5AAF', lineHighlight: '#2D3240', lineNumber: '#858585', border: '#1A1A1A', listActive: '#0B5AAF', listHover: '#3A3A3A' },
      { comment: '#666666', keyword: '#F86D7C', control: '#F86D7C', string: '#ADF195', number: '#FFC600', constant: '#FFC600', function: '#FDFBAC', type: '#84D6F7', builtin: '#84D6F7', property: '#61A1F1', variable: '#CCCCCC', operator: '#CCCCCC' }),
    P('roblox-light', 'Roblox Studio Light', 'light',
      { editor: '#FFFFFF', editorFg: '#000000', sideBar: '#F2F2F2', activityBar: '#E8E8E8', titleBar: '#E8E8E8', accent: '#00A2FF', statusBar: '#00A2FF', statusBarFg: '#FFFFFF',
        tabBar: '#E8E8E8', tabInactive: '#E0E0E0', selection: '#B4D7FF', lineHighlight: '#F0F6FF', border: '#D0D0D0', listActive: '#CCE8FF' },
      { comment: '#007F00', keyword: '#00007F', control: '#00007F', string: '#7F007F', number: '#007F7F', constant: '#007F7F', function: '#000000', type: '#007F7F', builtin: '#00007F', property: '#000000', variable: '#000000', operator: '#7F7F00' },
      { keyword: 'bold', control: 'bold' }),
    P('monokai', 'Monokai', 'dark',
      { editor: '#272822', editorFg: '#F8F8F2', sideBar: '#1E1F1C', activityBar: '#272822', titleBar: '#1E1F1C', accent: '#A6E22E', statusBar: '#414339', statusBarFg: '#F8F8F2',
        tabBar: '#1E1F1C', tabInactive: '#34352F', selection: '#49483E', lineHighlight: '#3E3D32', lineNumber: '#90908A', listActive: '#75715E', listHover: '#3E3D32', border: '#1E1F1C' },
      { comment: '#88846F', keyword: '#66D9EF', control: '#F92672', string: '#E6DB74', number: '#AE81FF', constant: '#AE81FF', function: '#A6E22E', type: '#66D9EF', builtin: '#66D9EF', property: '#F8F8F2', variable: '#F8F8F2', operator: '#F92672' },
      { type: 'italic', keyword: 'italic' }),
    P('dracula', 'Dracula', 'dark',
      { editor: '#282A36', editorFg: '#F8F8F2', sideBar: '#21222C', activityBar: '#343746', titleBar: '#21222C', accent: '#BD93F9', statusBar: '#191A21', statusBarFg: '#F8F8F2',
        tabBar: '#191A21', tabInactive: '#21222C', selection: '#44475A', lineHighlight: '#44475A75', lineNumber: '#6272A4', listActive: '#44475A', border: '#191A21' },
      { comment: '#6272A4', keyword: '#FF79C6', control: '#FF79C6', string: '#F1FA8C', number: '#BD93F9', constant: '#BD93F9', function: '#50FA7B', type: '#8BE9FD', builtin: '#8BE9FD', property: '#F8F8F2', variable: '#F8F8F2', operator: '#FF79C6' },
      { type: 'italic' }),
    P('one-dark', 'One Dark Pro', 'dark',
      { editor: '#282C34', editorFg: '#ABB2BF', sideBar: '#21252B', activityBar: '#282C34', titleBar: '#21252B', accent: '#4D78CC', statusBar: '#21252B', statusBarFg: '#9DA5B4',
        tabBar: '#21252B', tabInactive: '#21252B', selection: '#3E4451', lineHighlight: '#2C313C', lineNumber: '#495162', listActive: '#2C313A', border: '#181A1F' },
      { comment: '#7F848E', keyword: '#C678DD', control: '#C678DD', string: '#98C379', number: '#D19A66', constant: '#D19A66', function: '#61AFEF', type: '#E5C07B', builtin: '#56B6C2', property: '#E06C75', variable: '#E06C75', operator: '#56B6C2' },
      { comment: 'italic' }),
    P('github-dark', 'GitHub Dark', 'dark',
      { editor: '#0D1117', editorFg: '#E6EDF3', sideBar: '#010409', activityBar: '#0D1117', titleBar: '#010409', accent: '#1F6FEB', statusBar: '#0D1117', statusBarFg: '#7D8590',
        tabBar: '#010409', tabInactive: '#010409', selection: '#264F78', lineHighlight: '#6E76811A', lineNumber: '#6E7681', border: '#30363D', listActive: '#6E768166' },
      { comment: '#8B949E', keyword: '#FF7B72', control: '#FF7B72', string: '#A5D6FF', number: '#79C0FF', constant: '#79C0FF', function: '#D2A8FF', type: '#FFA657', builtin: '#79C0FF', property: '#79C0FF', variable: '#E6EDF3', operator: '#FF7B72' }),
    P('tokyo-night', 'Tokyo Night', 'dark',
      { editor: '#1A1B26', editorFg: '#A9B1D6', sideBar: '#16161E', activityBar: '#16161E', titleBar: '#16161E', accent: '#7AA2F7', statusBar: '#16161E', statusBarFg: '#787C99',
        tabBar: '#16161E', tabInactive: '#16161E', selection: '#33467C', lineHighlight: '#1E202E', lineNumber: '#363B54', border: '#101014', listActive: '#202330' },
      { comment: '#565F89', keyword: '#BB9AF7', control: '#BB9AF7', string: '#9ECE6A', number: '#FF9E64', constant: '#FF9E64', function: '#7AA2F7', type: '#2AC3DE', builtin: '#7DCFFF', property: '#73DACA', variable: '#C0CAF5', operator: '#89DDFF' },
      { comment: 'italic' }),
    P('catppuccin-mocha', 'Catppuccin Mocha', 'dark',
      { editor: '#1E1E2E', editorFg: '#CDD6F4', sideBar: '#181825', activityBar: '#11111B', titleBar: '#11111B', accent: '#CBA6F7', statusBar: '#181825', statusBarFg: '#CDD6F4',
        tabBar: '#181825', tabInactive: '#181825', selection: '#45475A', lineHighlight: '#313244', lineNumber: '#7F849C', border: '#11111B', listActive: '#313244' },
      { comment: '#9399B2', keyword: '#CBA6F7', control: '#CBA6F7', string: '#A6E3A1', number: '#FAB387', constant: '#FAB387', function: '#89B4FA', type: '#F9E2AF', builtin: '#F38BA8', property: '#89DCEB', variable: '#CDD6F4', operator: '#89DCEB' },
      { comment: 'italic' }),
    P('nord', 'Nord', 'dark',
      { editor: '#2E3440', editorFg: '#D8DEE9', sideBar: '#2E3440', activityBar: '#2E3440', titleBar: '#2E3440', accent: '#88C0D0', statusBar: '#3B4252', statusBarFg: '#D8DEE9',
        tabBar: '#2E3440', tabActive: '#3B4252', tabInactive: '#2E3440', selection: '#434C5E', lineHighlight: '#3B4252', lineNumber: '#4C566A', border: '#3B4252', listActive: '#88C0D033' },
      { comment: '#616E88', keyword: '#81A1C1', control: '#81A1C1', string: '#A3BE8C', number: '#B48EAD', constant: '#81A1C1', function: '#88C0D0', type: '#8FBCBB', builtin: '#88C0D0', property: '#D8DEE9', variable: '#D8DEE9', operator: '#81A1C1' }),
    P('solarized-dark', 'Solarized Dark', 'dark',
      { editor: '#002B36', editorFg: '#839496', sideBar: '#00212B', activityBar: '#003847', titleBar: '#002C39', accent: '#2AA198', statusBar: '#00212B', statusBarFg: '#93A1A1',
        tabBar: '#004052', tabActive: '#002B36', tabInactive: '#004052', selection: '#274642', lineHighlight: '#073642', lineNumber: '#586E75', border: '#00212B', listActive: '#005A6F' },
      { comment: '#586E75', keyword: '#859900', control: '#859900', string: '#2AA198', number: '#D33682', constant: '#B58900', function: '#268BD2', type: '#CB4B16', builtin: '#B58900', property: '#268BD2', variable: '#839496', operator: '#859900' },
      { comment: 'italic' }),
    P('gruvbox-dark', 'Gruvbox Dark', 'dark',
      { editor: '#282828', editorFg: '#EBDBB2', sideBar: '#282828', activityBar: '#282828', titleBar: '#282828', accent: '#D79921', statusBar: '#32302F', statusBarFg: '#EBDBB2',
        tabBar: '#1D2021', tabInactive: '#1D2021', selection: '#504945', lineHighlight: '#3C3836', lineNumber: '#7C6F64', border: '#3C3836', listActive: '#3C3836' },
      { comment: '#928374', keyword: '#FB4934', control: '#FB4934', string: '#B8BB26', number: '#D3869B', constant: '#D3869B', function: '#FABD2F', type: '#FABD2F', builtin: '#FE8019', property: '#83A598', variable: '#EBDBB2', operator: '#8EC07C' },
      { comment: 'italic' }),
    P('night-owl', 'Night Owl', 'dark',
      { editor: '#011627', editorFg: '#D6DEEB', sideBar: '#011627', activityBar: '#011627', titleBar: '#011627', accent: '#7E57C2', statusBar: '#011627', statusBarFg: '#5F7E97',
        tabBar: '#010E1A', tabInactive: '#01111D', selection: '#1D3B53', lineHighlight: '#0B2942', lineNumber: '#4B6479', border: '#122D42', listActive: '#234D708C' },
      { comment: '#637777', keyword: '#C792EA', control: '#C792EA', string: '#ECC48D', number: '#F78C6C', constant: '#FF5874', function: '#82AAFF', type: '#FFCB8B', builtin: '#ADDB67', property: '#7FDBCA', variable: '#D6DEEB', operator: '#C792EA' },
      { comment: 'italic' }),
    P('synthwave', "Synthwave '84", 'dark',
      { editor: '#262335', editorFg: '#FFFFFF', sideBar: '#1E1A2B', activityBar: '#171520', titleBar: '#171520', accent: '#FF7EDB', statusBar: '#241B2F', statusBarFg: '#FFFFFF',
        tabBar: '#171520', tabInactive: '#262335', selection: '#463465', lineHighlight: '#34294F66', lineNumber: '#FFFFFF73', border: '#171520', listActive: '#463465' },
      { comment: '#848BBD', keyword: '#FEDE5D', control: '#FEDE5D', string: '#FF8B39', number: '#F97E72', constant: '#F97E72', function: '#36F9F6', type: '#FE4450', builtin: '#FE4450', property: '#FF7EDB', variable: '#FF7EDB', operator: '#FEDE5D' },
      { comment: 'italic' })
  ];

  // ---------- application ----------
  const strip = (c) => (normalizeHex(c) || '#000000').replace('#', '').slice(0, 6);

  CE.toMonacoTheme = function (t, opts) {
    const s = t.syntax, st = t.styles || {}, u = t.ui;
    const r = (token, key) => ({ token, foreground: strip(s[key]), fontStyle: st[key] || '' });
    const rules = [
      { token: '', foreground: strip(u.editorFg), background: strip(u.editor) },
      r('comment', 'comment'), r('comment.doc', 'comment'),
      r('keyword', 'keyword'), r('keyword.control', 'control'), r('keyword.flow', 'control'),
      r('string', 'string'), r('string.escape', 'constant'), r('regexp', 'string'), r('string.key.json', 'property'), r('string.value.json', 'string'),
      r('number', 'number'), r('constant', 'constant'),
      r('function', 'function'),
      r('type', 'type'), r('type.identifier', 'type'), r('class', 'type'),
      r('variable.predefined', 'builtin'), r('predefined', 'builtin'),
      r('property', 'property'), r('attribute.name', 'property'), r('attribute.value', 'string'),
      r('identifier', 'variable'), r('variable', 'variable'),
      r('operator', 'operator'), r('delimiter', 'operator'),
      r('tag', 'keyword'), r('metatag', 'keyword'), r('annotation', 'type')
    ];
    const colors = {
      'editor.background': u.editor,
      'editor.foreground': u.editorFg,
      'editor.lineHighlightBackground': u.lineHighlight,
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': u.selection,
      'editor.inactiveSelectionBackground': alpha(u.selection, 0.5),
      'editorLineNumber.foreground': u.lineNumber,
      'editorLineNumber.activeForeground': u.lineNumberActive,
      'editorCursor.foreground': u.cursor,
      'editorIndentGuide.background1': u.indentGuide,
      'editorIndentGuide.activeBackground1': mix(u.editorFg, u.editor, 0.3),
      'editorWhitespace.foreground': u.indentGuide,
      'editorGutter.background': u.editor,
      'minimap.background': u.editor,
      'editorWidget.background': u.widget,
      'editorWidget.foreground': u.widgetFg,
      'editorWidget.border': u.border,
      'editorSuggestWidget.background': u.widget,
      'editorSuggestWidget.border': u.border,
      'editorSuggestWidget.foreground': u.widgetFg,
      'editorSuggestWidget.selectedBackground': u.listActive,
      'editorSuggestWidget.highlightForeground': u.accent,
      'editorHoverWidget.background': u.widget,
      'editorHoverWidget.border': u.border,
      'input.background': u.input,
      'input.foreground': u.widgetFg,
      'input.border': u.border,
      'focusBorder': u.accent,
      'list.hoverBackground': u.listHover,
      'list.activeSelectionBackground': u.listActive,
      'list.focusBackground': u.listActive,
      'list.highlightForeground': u.accent,
      'quickInput.background': u.widget,
      'scrollbarSlider.background': alpha(u.scrollbar, 0.4),
      'scrollbarSlider.hoverBackground': alpha(u.scrollbar, 0.6),
      'scrollbarSlider.activeBackground': alpha(u.scrollbar, 0.8),
      'editorBracketMatch.background': alpha(u.accent, 0.15),
      'editorBracketMatch.border': alpha(u.accent, 0.6),
      'editor.findMatchHighlightBackground': alpha('#EA5C00', 0.33),
      'editor.wordHighlightBackground': alpha(u.editorFg, 0.08),
      'peekViewEditor.background': u.editor,
      'peekViewResult.background': u.sideBar
    };
    if (opts && opts.glass) {
      // Let the frosted panel behind the editor show through
      colors['editor.background'] = '#00000000';
      colors['editorGutter.background'] = '#00000000';
      colors['minimap.background'] = '#00000000';
      colors['editorStickyScroll.background'] = alpha(u.editor, 0.9);
      colors['editorStickyScrollHover.background'] = alpha(mix(u.editorFg, u.editor, 0.08), 0.92);
      colors['editorOverviewRuler.background'] = '#00000000';
      colors['editor.lineHighlightBackground'] = alpha(mix(u.editorFg, u.editor, 1), 0.06);
      for (const k of ['editorWidget.background', 'editorSuggestWidget.background', 'editorHoverWidget.background', 'quickInput.background']) colors[k] = alpha(u.widget, 0.8);
      colors['peekViewEditor.background'] = alpha(u.editor, 0.9);
      colors['peekViewResult.background'] = alpha(u.sideBar, 0.9);
    }
    for (const k in colors) colors[k] = normalizeHex(colors[k]) || colors[k];
    return { base: t.type === 'light' ? 'vs' : 'vs-dark', inherit: true, rules, colors };
  };

  CE.applyThemeCSS = function (t, rootEl) {
    const u = t.ui;
    const el = rootEl || document.documentElement;
    const set = (k, v) => el.style.setProperty('--' + k, v);
    for (const k in u) set(k, u[k]);
    set('accentFg', luminance(u.accent) > 0.6 ? '#111111' : '#FFFFFF');
    set('muted', mix(u.sideBarFg, u.sideBar, 0.6));
    set('shadow', t.type === 'light' ? 'rgba(0,0,0,0.16)' : 'rgba(0,0,0,0.5)');
    for (const k in t.syntax) set('syn-' + k, t.syntax[k]);
    el.dataset.themeType = t.type;
  };

  // ---------- import: VS Code theme JSON ----------
  CE.importVSCodeTheme = function (json, fallbackName) {
    const c = json.colors || {};
    const pick = (...keys) => { for (const k of keys) if (c[k]) return c[k]; return undefined; };
    const type = json.type === 'light' || json.type === 'hc-light' ? 'light' : 'dark';
    const ui = {
      editor: pick('editor.background'), editorFg: pick('editor.foreground', 'foreground'),
      titleBar: pick('titleBar.activeBackground'), titleBarFg: pick('titleBar.activeForeground'),
      activityBar: pick('activityBar.background'), activityBarFg: pick('activityBar.foreground'), activityBarInactiveFg: pick('activityBar.inactiveForeground'),
      sideBar: pick('sideBar.background'), sideBarFg: pick('sideBar.foreground', 'foreground'), sideBarHeader: pick('sideBarSectionHeader.background'),
      listHover: pick('list.hoverBackground'), listActive: pick('list.activeSelectionBackground'),
      tabBar: pick('editorGroupHeader.tabsBackground'), tabActive: pick('tab.activeBackground'), tabActiveFg: pick('tab.activeForeground'),
      tabInactive: pick('tab.inactiveBackground'), tabInactiveFg: pick('tab.inactiveForeground'),
      statusBar: pick('statusBar.background'), statusBarFg: pick('statusBar.foreground'),
      widget: pick('editorWidget.background', 'quickInput.background'), widgetFg: pick('editorWidget.foreground', 'foreground'), input: pick('input.background'),
      accent: pick('focusBorder', 'activityBarBadge.background', 'button.background', 'progressBar.background'),
      border: pick('sideBar.border', 'panel.border', 'editorGroup.border', 'contrastBorder'), scrollbar: pick('scrollbarSlider.background'),
      lineHighlight: pick('editor.lineHighlightBackground'), selection: pick('editor.selectionBackground'),
      lineNumber: pick('editorLineNumber.foreground'), lineNumberActive: pick('editorLineNumber.activeForeground'),
      cursor: pick('editorCursor.foreground'), indentGuide: pick('editorIndentGuide.background1', 'editorIndentGuide.background')
    };
    for (const k in ui) {
      if (!ui[k]) { delete ui[k]; continue; }
      const n = normalizeHex(ui[k]);
      if (!n) { delete ui[k]; continue; }
      // flatten heavy translucency for solid surfaces
      ui[k] = n;
    }
    const tokenColors = Array.isArray(json.tokenColors) ? json.tokenColors : [];
    const entries = [];
    for (const tc of tokenColors) {
      if (!tc || !tc.settings) continue;
      const scopes = Array.isArray(tc.scope) ? tc.scope : String(tc.scope || '').split(',');
      for (const sc of scopes) entries.push({ scope: sc.trim(), fg: tc.settings.foreground, style: tc.settings.fontStyle });
    }
    const find = (cands) => {
      for (const cand of cands) {
        for (const e of entries) {
          if (!e.fg) continue;
          if (e.scope === cand) return e;
        }
        for (const e of entries) {
          if (!e.fg) continue;
          if (e.scope.startsWith(cand + '.') || cand.startsWith(e.scope + '.')) return e;
        }
      }
      return null;
    };
    const MAP = {
      comment: ['comment', 'punctuation.definition.comment'],
      keyword: ['storage.type', 'keyword', 'storage'],
      control: ['keyword.control', 'keyword'],
      string: ['string', 'string.quoted'],
      number: ['constant.numeric'],
      constant: ['constant.language', 'constant'],
      function: ['entity.name.function', 'support.function', 'meta.function-call'],
      type: ['entity.name.type', 'support.type', 'entity.name.class', 'storage.type'],
      builtin: ['support.function', 'support.class', 'variable.language', 'support.variable', 'support.constant'],
      property: ['variable.other.property', 'support.variable.property', 'variable.other.object.property', 'meta.property-name', 'variable.other.member'],
      variable: ['variable', 'variable.other', 'variable.other.readwrite'],
      operator: ['keyword.operator', 'punctuation']
    };
    const syntax = {}, styles = {};
    for (const k in MAP) {
      const e = find(MAP[k]);
      if (e && normalizeHex(e.fg)) {
        syntax[k] = normalizeHex(e.fg).slice(0, 7);
        if (e.style && /italic|bold/.test(e.style)) styles[k] = e.style.replace(/underline|strikethrough/g, '').trim();
      }
    }
    return complete({ name: json.name || fallbackName || 'Imported Theme', type, ui, syntax, styles });
  };
})();
