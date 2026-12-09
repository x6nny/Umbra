/*
 * Umbra — main application (workbench, documents, explorer, search, commands).
 */
(function () {
  'use strict';
  const CE = window.CE;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMac = /Mac/.test(navigator.platform);
  const IS_NATIVE = !!window.nativeFS;
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ce.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ce.' + k, JSON.stringify(v)); } catch (e) { /* quota */ } }
  };
  CE.store = store;

  let monaco = null, editor = null, fs = null;

  // =====================================================================
  // Icons
  // =====================================================================
  const svg = (inner, vb = '0 0 16 16') => `<svg viewBox="${vb}" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
  const ICON = {
    chevron: svg('<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
    close: svg('<path class="x" d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
    folder: svg('<path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.4 1.5h5.9a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-10.9a1 1 0 0 1-1-1z" fill="#DCB67A"/>'),
    folderOpen: svg('<path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.4 1.5h5.4a1 1 0 0 1 1 1V6H4.2L2.3 12.6 1.5 12.3z" fill="#C09553"/><path d="M3.8 6.5h11l-2 7h-11z" fill="#DCB67A"/>'),
    file: svg('<path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#9DA5B4" stroke-width="1"/><path d="M5.5 7.5h5M5.5 9.5h5M5.5 11.5h3" stroke="#9DA5B4" stroke-width="1"/>'),
    search: svg('<circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
    gear: svg('<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" stroke="currentColor" stroke-linecap="round"/>'),
    palette: svg('<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor"/><circle cx="5.5" cy="7" r="1" fill="currentColor"/><circle cx="8" cy="4.8" r="1" fill="currentColor"/><circle cx="10.6" cy="7" r="1" fill="currentColor"/>'),
    error: svg('<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" stroke-width="1.3"/>'),
    warning: svg('<path d="M8 2l6.5 11.5h-13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 6.5v3.5M8 11.5v.5" stroke="currentColor" stroke-width="1.3"/>'),
    remote: svg('<path d="M2.5 5.5L6 9 2.5 12.5M13.5 3.5L10 7l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
    newFile: svg('<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5z" fill="none" stroke="currentColor"/><path d="M8 8v4M6 10h4" stroke="currentColor"/>'),
    openFolder: svg('<path d="M1.5 3.5h4l1.5 1.5h7.5v8.5h-13z" fill="none" stroke="currentColor" stroke-linejoin="round"/>'),
    history: svg('<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5" fill="none" stroke="currentColor" stroke-linecap="round"/><path d="M8 5v3.2l2 1.3" fill="none" stroke="currentColor" stroke-linecap="round"/>'),
    edit: svg('<path d="M11 2l3 3-8 8H3v-3z" fill="none" stroke="currentColor" stroke-linejoin="round"/>'),
    keyboard: svg('<rect x="1.5" y="4" width="13" height="8" rx="1.5" fill="none" stroke="currentColor"/><path d="M4 7h1M7 7h1M10 7h1M5 9.5h6" stroke="currentColor" stroke-linecap="round"/>')
  };
  const badgeIcon = (text, bg, fg = '#fff', size = 7) => svg(`<rect x="1" y="2.5" width="14" height="11" rx="2.5" fill="${bg}"/><text x="8" y="10.6" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="${size}" fill="${fg}">${text}</text>`);
  const scriptIcon = (color, letter) => svg(`<path d="M3.5 1.5h6l3 3v10h-9z" fill="${color}" fill-opacity=".18" stroke="${color}"/><text x="8" y="12" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="7" fill="${color}">${letter}</text>`);
  const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg']);
  const BINARY_EXT = new Set(['rbxl', 'rbxm', 'exe', 'dll', 'zip', '7z', 'rar', 'mp3', 'ogg', 'wav', 'mp4', 'webm', 'fbx', 'obj', 'pdf', 'ttf', 'otf', 'woff', 'woff2', 'psd', 'blend', 'mesh', 'node']);
  const extOf = (name) => { const m = /\.([^.]+)$/.exec(name.toLowerCase()); return m ? m[1] : ''; };

  function fileIcon(name, kind, open) {
    if (kind === 'directory') return open ? ICON.folderOpen : ICON.folder;
    const n = name.toLowerCase();
    if (/\.server\.luau?$/.test(n)) return scriptIcon('#4FA3FF', 'S');
    if (/\.client\.luau?$/.test(n)) return scriptIcon('#5DD47E', 'L');
    if (/\.luau?$/.test(n)) return scriptIcon('#C586C0', 'M');
    if (/\.d\.ts$/.test(n)) return badgeIcon('DTS', '#3178C6', '#fff', 5.2);
    if (/\.tsx$/.test(n)) return badgeIcon('TSX', '#3178C6', '#fff', 5.6);
    if (/\.ts$/.test(n)) return badgeIcon('TS', '#3178C6');
    if (/\.(js|mjs|cjs|jsx)$/.test(n)) return badgeIcon('JS', '#F1DD3F', '#222');
    if (n === 'package.json') return badgeIcon('npm', '#CB3837', '#fff', 5.6);
    if (/\.project\.json$/.test(n)) return badgeIcon('R', '#E13835');
    if (/\.json5?$|\.luaurc$/.test(n)) return svg('<text x="8" y="12" text-anchor="middle" font-family="Consolas,monospace" font-weight="700" font-size="10" fill="#CBCB41">{}</text>');
    if (/\.md$/.test(n)) return badgeIcon('M↓', '#519ABA', '#fff', 6.4);
    if (/\.toml$/.test(n)) return badgeIcon('T', '#9C4221');
    if (/\.(rbxmx|rbxlx|xml)$/.test(n)) return badgeIcon('XML', '#E37933', '#fff', 5.2);
    if (/\.(html?)$/.test(n)) return badgeIcon('<>', '#E44D26', '#fff', 6.4);
    if (/\.css$/.test(n)) return badgeIcon('#', '#563D7C');
    if (/\.ya?ml$/.test(n)) return badgeIcon('Y', '#CB171E');
    if (IMAGE_EXT.has(extOf(n))) return svg('<rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="#A074C4"/><circle cx="6" cy="6.5" r="1.2" fill="#A074C4"/><path d="M3 12l3.5-3.5 2.5 2.5 2-2 2.5 2.5" fill="none" stroke="#A074C4"/>');
    if (n.startsWith('.git')) return badgeIcon('git', '#F05032', '#fff', 5.6);
    return ICON.file;
  }
  CE.fileIcon = fileIcon;

  // =====================================================================
  // Small UI helpers: toast, modal, context menu
  // =====================================================================
  function toast(msg, type, ms) {
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.innerHTML = msg;
    $('#toasts').appendChild(el);
    while ($('#toasts').children.length > 4) $('#toasts').firstElementChild.remove();
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, ms || 3800);
  }
  CE.toast = toast;

  /** modal({title, message, buttons:[{label, value, primary, danger}], input:{value, placeholder, select}}) → Promise */
  function modal(opts) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'modal-back';
      const box = document.createElement('div');
      box.className = 'modal';
      box.innerHTML = `<h3>${esc(opts.title || '')}</h3>${opts.message ? `<p>${opts.message}</p>` : ''}`;
      let input = null;
      if (opts.input) {
        input = document.createElement('input');
        input.className = 'field';
        input.value = opts.input.value || '';
        input.placeholder = opts.input.placeholder || '';
        box.appendChild(input);
      }
      const actions = document.createElement('div');
      actions.className = 'actions';
      const done = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      for (const b of opts.buttons || [{ label: 'OK', value: true, primary: true }]) {
        const btn = document.createElement('button');
        btn.className = 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
        btn.textContent = b.label;
        btn.onclick = () => done(input && b.value === true ? input.value : b.value);
        actions.appendChild(btn);
      }
      box.appendChild(actions);
      back.appendChild(box);
      back.addEventListener('mousedown', (e) => { if (e.target === back) done(opts.cancelValue); });
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(opts.cancelValue); }
        else if (e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation();
          const p = (opts.buttons || []).find(b => b.primary) || { value: true };
          done(input && p.value === true ? input.value : p.value);
        }
      }
      document.addEventListener('keydown', onKey, true);
      $('#modal-root').appendChild(back);
      if (input) {
        input.focus();
        if (opts.input.select) input.setSelectionRange(opts.input.select[0], opts.input.select[1]); else input.select();
      } else actions.querySelector('.primary') && actions.querySelector('.primary').focus();
    });
  }
  CE.modal = modal;

  const ctx = {
    el: null,
    show(x, y, items, opts) {
      this.hide();
      const el = $('#contextmenu');
      el.innerHTML = '';
      for (const it of items) {
        if (it === '-') { const s = document.createElement('div'); s.className = 'cm-sep'; el.appendChild(s); continue; }
        if (!it) continue;
        const d = document.createElement('div');
        d.className = 'cm-item' + (it.disabled ? ' disabled' : '') + (it.checked ? ' checked' : '');
        d.style.position = 'relative';
        d.innerHTML = `<span>${esc(it.label)}</span>${it.key ? `<span class="kb">${esc(prettyKey(it.key))}</span>` : ''}`;
        d.addEventListener('mousedown', (e) => e.preventDefault());
        d.addEventListener('click', () => { this.hide(); setTimeout(() => it.run && it.run(), 0); });
        el.appendChild(d);
      }
      el.classList.remove('hidden');
      const r = el.getBoundingClientRect();
      el.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
      el.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
      this.onClose = opts && opts.onClose;
      this.el = el;
    },
    hide() {
      if (!this.el) return;
      this.el.classList.add('hidden');
      this.el = null;
      const cb = this.onClose; this.onClose = null;
      if (cb) cb();
    }
  };
  document.addEventListener('mousedown', (e) => { if (ctx.el && !ctx.el.contains(e.target)) ctx.hide(); }, true);
  window.addEventListener('blur', () => ctx.hide());

  // =====================================================================
  // Settings
  // =====================================================================
  const DEFAULTS = {
    fontSize: 14, fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace", fontLigatures: true,
    tabSize: 4, insertSpaces: false, detectIndentation: true, wordWrap: 'off', minimap: true, lineNumbers: 'on',
    renderWhitespace: 'selection', cursorBlinking: 'smooth', cursorStyle: 'line', smoothCaret: true, smoothScrolling: true,
    bracketColors: true, stickyScroll: true, autoSave: 'off', formatOnSave: false, newFileLanguage: 'luau',
    luauDiagnostics: true, tsTypeCheck: false,
    importEnabled: true, importPrefix: ';', importInList: false, importServiceCase: 'pascal', importModuleCase: 'keep',
    importReference: 'auto', importQuotes: 'double', importModules: true,
    gitDecorations: true, gitGutter: true, gitSmartCommit: 'ask', gitAutoFetch: false, gitConfirmSync: true, diffSideBySide: true, confirmDelete: true, theme: 'dark-modern', restoreSession: true, markdownOpen: 'editor',
    rojoAutoStart: false, rojoPort: 34872, rojoWithRbxtsc: true,
    updateCheck: true,
    luauEngine: 'builtin', luauNewSolver: false,
    glass: true, panelTransparency: 45, editorTransparency: 45, glassBlur: 28, wallpaper: 'gradient', wallpaperDim: 35, wallpaperFit: 'cover', wallpaperBlur: 0
  };
  const settings = Object.assign({}, DEFAULTS, store.get('settings', {}));
  // migrate the older single "Glass Opacity" setting
  if (settings.glassOpacity != null && store.get('settings', {}).panelTransparency == null) {
    settings.panelTransparency = settings.editorTransparency = Math.max(0, Math.min(100, 100 - settings.glassOpacity));
  }
  delete settings.glassOpacity;
  CE.settings = settings;

  const SETTINGS_SCHEMA = [
    ['Editor', [
      { key: 'fontSize', title: 'Font Size', desc: 'Font size in pixels. Ctrl + mouse wheel also zooms.', type: 'number', min: 8, max: 40 },
      { key: 'fontFamily', title: 'Font Family', desc: 'Comma-separated list of fonts.', type: 'text' },
      { key: 'fontLigatures', title: 'Font Ligatures', desc: 'Show programming ligatures (e.g. -> and ~=) when the font supports them.', type: 'bool' },
      { key: 'tabSize', title: 'Tab Size', desc: 'Number of spaces a tab is equal to.', type: 'select', options: [2, 3, 4, 8] },
      { key: 'insertSpaces', title: 'Insert Spaces', desc: 'Use spaces instead of tab characters. Roblox Studio uses tabs.', type: 'bool' },
      { key: 'detectIndentation', title: 'Detect Indentation', desc: 'Detect tab/space indentation from file contents.', type: 'bool' },
      { key: 'wordWrap', title: 'Word Wrap', desc: 'Wrap long lines to the editor width.', type: 'select', options: ['off', 'on'] },
      { key: 'minimap', title: 'Minimap', desc: 'Show the code overview on the right.', type: 'bool' },
      { key: 'lineNumbers', title: 'Line Numbers', desc: '', type: 'select', options: ['on', 'relative', 'off'] },
      { key: 'renderWhitespace', title: 'Render Whitespace', desc: 'When to draw whitespace characters.', type: 'select', options: ['none', 'boundary', 'selection', 'trailing', 'all'] },
      { key: 'cursorStyle', title: 'Cursor Style', desc: '', type: 'select', options: ['line', 'block', 'underline', 'line-thin', 'block-outline'] },
      { key: 'cursorBlinking', title: 'Cursor Blinking', desc: '', type: 'select', options: ['blink', 'smooth', 'phase', 'expand', 'solid'] },
      { key: 'smoothCaret', title: 'Smooth Caret Animation', desc: 'Animate the cursor as it moves.', type: 'bool' },
      { key: 'smoothScrolling', title: 'Smooth Scrolling', desc: '', type: 'bool' },
      { key: 'bracketColors', title: 'Bracket Pair Colorization', desc: 'Color matching brackets by nesting depth.', type: 'bool' },
      { key: 'stickyScroll', title: 'Sticky Scroll', desc: 'Keep the current function/block header visible at the top while scrolling.', type: 'bool' }
    ]],
    ['Files', [
      { key: 'autoSave', title: 'Auto Save', desc: 'Save files automatically.', type: 'select', options: ['off', 'afterDelay', 'onFocusChange'] },
      { key: 'formatOnSave', title: 'Format On Save', desc: 'Format the file (Luau re-indent / TypeScript formatter) when saving.', type: 'bool' },
      { key: 'newFileLanguage', title: 'New File Language', desc: 'Language for new untitled files.', type: 'select', options: ['luau', 'typescript', 'plaintext'] },
      { key: 'confirmDelete', title: 'Confirm Delete', desc: 'Ask before deleting files from the Explorer.', type: 'bool' },
      { key: 'restoreSession', title: 'Restore Open Files', desc: 'Reopen your folder and tabs when the editor starts.', type: 'bool' },
      { key: 'markdownOpen', title: 'Markdown: Open .md Files With', desc: 'What happens when you open a Markdown file. Ctrl+Shift+V opens a preview tab and Ctrl+K V a preview next to the editor at any time.', type: 'select', options: ['editor', 'side', 'preview'], labels: { editor: 'Editor only', side: 'Editor and preview side by side', preview: 'Editor and a preview tab' } }
    ]],
    ['Languages', [
      { key: 'luauEngine', title: 'Luau: Language Engine', desc: "Built-in is fast and works everywhere. luau-lsp is the official Luau analyzer (real type checking, Rojo-aware); Umbra downloads it for you. Desktop app only.", type: 'select', options: ['builtin', 'luau-lsp'], labels: { builtin: 'Built-in', 'luau-lsp': 'luau-lsp (official Luau analyzer)' } },
      { key: 'luauNewSolver', title: 'Luau: Use the New Type Solver', desc: "Type-check with Luau's new type solver (the one Roblox Studio is moving to) instead of the old one. Uses luau-lsp, so this switches the engine to luau-lsp.", type: 'bool' },
      { key: '__luauLsp', title: 'luau-lsp', desc: '', type: 'luauLspPanel' },
      { key: '__robloxApi', title: 'Roblox API', desc: 'Every class, member and enum from the Roblox docs, downloaded and kept up to date automatically (works offline once downloaded).', type: 'robloxApiPanel' },
      { key: 'luauDiagnostics', title: 'Luau: Syntax Checks', desc: "Underline missing 'end', extra 'end', unclosed brackets and unfinished strings.", type: 'bool' },
      { key: 'tsTypeCheck', title: 'roblox-ts: Type Checking (built-in types)', desc: 'Report type errors using the built-in Roblox typings. Projects with node_modules/@rbxts always use full type checking.', type: 'bool' }
    ]],
    ['Git', [
      { key: 'gitDecorations', title: 'Explorer Colors', desc: 'Color changed, new and ignored files in the Explorer and show their status letter (M, U, D…).', type: 'bool' },
      { key: 'gitGutter', title: 'Change Bars', desc: 'Show added / changed / deleted lines next to the line numbers.', type: 'bool' },
      { key: 'gitSmartCommit', title: 'Commit With Nothing Staged', desc: 'What Commit does when no changes are staged.', type: 'select', options: ['ask', 'always', 'never'],
        labels: { ask: 'Ask', always: 'Stage all changes and commit', never: 'Do nothing' } },
      { key: 'gitConfirmSync', title: 'Confirm Sync', desc: 'Ask before Sync pulls and pushes commits.', type: 'bool' },
      { key: 'gitAutoFetch', title: 'Auto Fetch', desc: 'Fetch from the remote every 3 minutes so the ↓ count stays current.', type: 'bool' },
      { key: 'diffSideBySide', title: 'Side-by-Side Diffs', desc: 'Show changes side by side (off: inline).', type: 'bool' }
    ]],
    ['Luau: Auto Import', [
      { key: 'importEnabled', title: 'Auto Import Services & Modules', desc: 'Suggest services and ModuleScripts; picking one adds the GetService / require line at the top of the file.', type: 'bool' },
      { key: 'importPrefix', title: 'Prefix', desc: 'Type this, then a name, to get import suggestions — e.g. ";rep" → ReplicatedStorage, ";knit" → Knit. Leave empty to need no prefix.', type: 'text' },
      { key: 'importInList', title: 'Also Suggest Without the Prefix', desc: 'Show import suggestions in the normal completion list while you type (e.g. typing "Tween" offers TweenService).', type: 'bool' },
      { key: 'importServiceCase', title: 'Service Variable Name', desc: 'How the variable for a service is named.', type: 'select', options: ['pascal', 'camel', 'snake', 'upper'],
        labels: { pascal: 'PascalCase — ReplicatedStorage', camel: 'camelCase — replicatedStorage', snake: 'snake_case — replicated_storage', upper: 'UPPER_CASE — REPLICATED_STORAGE' } },
      { key: 'importModuleCase', title: 'Module Variable Name', desc: 'How the variable for a required module is named.', type: 'select', options: ['keep', 'pascal', 'camel', 'snake', 'upper'],
        labels: { keep: 'Same as the module — TableUtil', pascal: 'PascalCase — TableUtil', camel: 'camelCase — tableUtil', snake: 'snake_case — table_util', upper: 'UPPER_CASE — TABLE_UTIL' } },
      { key: 'importReference', title: 'Module Path Style', desc: 'How the path inside require(...) is written.', type: 'select', options: ['auto', 'direct', 'waitForChild'],
        labels: { auto: 'Auto — :WaitForChild in client scripts, direct on the server', direct: 'Direct — ReplicatedStorage.Packages.Knit', waitForChild: ':WaitForChild — ReplicatedStorage:WaitForChild("Packages"):WaitForChild("Knit")' } },
      { key: 'importQuotes', title: 'Quotes', desc: 'Quote style for GetService and WaitForChild names.', type: 'select', options: ['double', 'single'], labels: { double: 'Double — "Players"', single: "Single — 'Players'" } },
      { key: 'importModules', title: 'Suggest ModuleScripts', desc: 'Include your modules and Wally packages, not just services.', type: 'bool' }
    ]],
    ['Rojo', [
      { key: 'rojoAutoStart', title: 'Start Rojo Automatically', desc: 'Run "rojo serve" when you open a folder that has a Rojo project file (desktop app).', type: 'bool' },
      { key: 'rojoPort', title: 'Rojo Port', desc: 'Port for "rojo serve". The Rojo plugin in Studio connects to this port (default 34872).', type: 'number', min: 1024, max: 65535 },
      { key: 'rojoWithRbxtsc', title: 'Run roblox-ts Compiler With Rojo', desc: 'In roblox-ts projects, also run "rbxtsc -w" so your TypeScript compiles while Rojo syncs.', type: 'bool' }
    ]],
    ['Updates', [
      { key: 'updateCheck', title: 'Check for Updates Automatically', desc: 'Look for a new Umbra release on GitHub when Umbra starts and every few hours. You always choose when to install it.', type: 'bool' },
      { key: '__updates', title: 'Version', desc: '', type: 'updatePanel' }
    ]],
    ['AI (MCP)', [
      { key: '__mcp', title: 'MCP Server', desc: '', type: 'mcpPanel' }
    ]],
    ['Appearance', [
      { key: 'theme', title: 'Color Theme', desc: 'Pick a theme, or open the Theme Editor to make your own.', type: 'theme' },
      { key: 'glass', title: 'Glass Effect', desc: 'Frosted, translucent panels floating over a wallpaper.', type: 'bool' },
      { key: 'panelTransparency', title: 'Panel Transparency', desc: 'How much of the background shows through the side bar, activity bar and status bar. 0% is solid, 100% is fully clear.', type: 'range', min: 0, max: 100, unit: '%' },
      { key: 'editorTransparency', title: 'Editor Transparency', desc: 'How much of the background shows through the code area and tabs.', type: 'range', min: 0, max: 100, unit: '%' },
      { key: 'glassBlur', title: 'Glass Blur', desc: 'How strongly the background is blurred behind the panels. Set to 0 to see your image sharply.', type: 'range', min: 0, max: 60, unit: 'px' },
      { key: 'wallpaper', title: 'Wallpaper', desc: 'What shows behind the glass.', type: 'select',
        options: IS_NATIVE ? ['gradient', 'image', 'acrylic', 'none'] : ['gradient', 'image', 'none'],
        labels: { gradient: 'Theme gradient', image: 'My image', acrylic: 'See-through desktop (Windows 11 acrylic)', none: 'Plain' } },
      { key: '__wallpaperImage', title: 'Background Image', desc: 'Your own picture behind the editor (PNG, JPG, GIF or WebP — animated GIFs work too).', type: 'wallpaperPicker' },
      { key: 'wallpaperFit', title: 'Image Fit', desc: 'How the image fills the window.', type: 'select', options: ['cover', 'contain', 'center', 'tile', 'stretch'],
        labels: { cover: 'Fill (crop to fit)', contain: 'Fit (show whole image)', center: 'Center (original size)', tile: 'Tile', stretch: 'Stretch' } },
      { key: 'wallpaperDim', title: 'Image Dimming', desc: 'Darkens the image (lightens it on light themes) so text stays readable.', type: 'range', min: 0, max: 85, unit: '%' },
      { key: 'wallpaperBlur', title: 'Image Blur', desc: 'Softens the image itself (separate from the glass blur).', type: 'range', min: 0, max: 40, unit: 'px' }
    ]]
  ];

  function saveSettings() { store.set('settings', settings); }
  function setSetting(key, value) {
    settings[key] = value;
    saveSettings();
    applySettings(key);
    CE.emit('settings', key);
  }
  CE.setSetting = setSetting;

  function editorOptions() {
    return {
      fontSize: +settings.fontSize, fontFamily: settings.fontFamily, fontLigatures: !!settings.fontLigatures,
      wordWrap: settings.wordWrap, minimap: { enabled: !!settings.minimap }, lineNumbers: settings.lineNumbers,
      renderWhitespace: settings.renderWhitespace, cursorBlinking: settings.cursorBlinking, cursorStyle: settings.cursorStyle,
      cursorSmoothCaretAnimation: settings.smoothCaret ? 'on' : 'off', smoothScrolling: !!settings.smoothScrolling,
      bracketPairColorization: { enabled: !!settings.bracketColors }, guides: { bracketPairs: settings.bracketColors ? 'active' : false, indentation: true },
      stickyScroll: { enabled: !!settings.stickyScroll }
    };
  }
  function applySettings(key) {
    if (!editor) return;
    editor.updateOptions(editorOptions());
    if (key === 'tabSize' || key === 'insertSpaces') {
      for (const d of docs.values()) if (d.model) d.model.updateOptions({ tabSize: +settings.tabSize, insertSpaces: !!settings.insertSpaces });
    }
    if (key === 'luauDiagnostics') for (const d of docs.values()) if (d.model) CE.luauValidate(d.model, settings.luauDiagnostics);
    if (key === 'tsTypeCheck' && CE.rbxtsState && CE.rbxtsState.mode === 'builtin') CE.rbxtsUseBuiltin(settings.tsTypeCheck);
    if (key === 'theme') Themes.select(settings.theme, false);
    if (GLASS_KEYS.includes(key)) applyGlass();
    if (key === 'wallpaper' && settings.wallpaper === 'image' && !wallpaperUrl) chooseWallpaper();
    updateStatus();
  }

  // =====================================================================
  // Glass mode & wallpaper
  // =====================================================================
  const GLASS_KEYS = ['glass', 'panelTransparency', 'editorTransparency', 'glassBlur', 'wallpaper', 'wallpaperDim', 'wallpaperFit', 'wallpaperBlur'];
  const FIT_CSS = { cover: 'center / cover no-repeat', contain: 'center / contain no-repeat', center: 'center / auto no-repeat', tile: 'top left / auto repeat', stretch: '0 0 / 100% 100% no-repeat' };
  let wallpaperUrl = null;
  function wallpaperMode() {
    let m = settings.wallpaper;
    if (m === 'acrylic' && !IS_NATIVE) m = 'gradient';
    if (m === 'image' && !wallpaperUrl) m = 'gradient';
    return m;
  }
  function updateWallpaper(t) {
    const el = document.getElementById('wallpaper');
    if (!el || !t) return;
    const mode = settings.glass ? wallpaperMode() : 'none';
    document.body.dataset.wallpaper = mode;
    const wb = mode === 'image' ? Math.max(0, Math.min(40, +settings.wallpaperBlur || 0)) : 0;
    el.style.filter = wb ? `blur(${wb}px)` : '';
    el.style.inset = wb ? `-${wb * 2}px` : '';
    const u = t.ui, s = t.syntax, C = CE.color;
    const dark = t.type !== 'light';
    if (mode === 'gradient') {
      const a = dark ? 0.68 : 0.45;
      el.style.background = [
        `radial-gradient(60% 65% at 8% 12%, ${C.alpha(u.accent, a)} 0%, transparent 70%)`,
        `radial-gradient(55% 60% at 82% 88%, ${C.alpha(s.keyword, a * 0.9)} 0%, transparent 70%)`,
        `radial-gradient(45% 55% at 30% 105%, ${C.alpha(s.string, a * 0.75)} 0%, transparent 70%)`,
        `radial-gradient(35% 40% at 55% 45%, ${C.alpha(s.function, a * 0.4)} 0%, transparent 70%)`,
        u.editor
      ].join(', ');
    } else if (mode === 'image') {
      const d = Math.max(0, Math.min(0.9, (+settings.wallpaperDim || 0) / 100));
      const veil = dark ? `rgba(0,0,0,${d})` : `rgba(255,255,255,${d})`;
      el.style.background = `linear-gradient(${veil}, ${veil}), url("${wallpaperUrl}") ${FIT_CSS[settings.wallpaperFit] || FIT_CSS.cover}, ${u.editor}`;
    } else {
      el.style.background = mode === 'acrylic' ? 'transparent' : u.editor;
    }
  }
  function applyGlass() {
    const on = !!settings.glass;
    document.body.classList.toggle('glass', on);
    const r = document.documentElement.style;
    const pct = (v, d) => Math.max(0, Math.min(100, Number.isFinite(+v) ? +v : d));
    r.setProperty('--glass-a', (100 - pct(settings.panelTransparency, 45)) + '%');
    r.setProperty('--glass-ae', (100 - pct(settings.editorTransparency, 45)) + '%');
    document.body.classList.toggle('glass-clear', on && pct(settings.panelTransparency, 45) >= 65);
    document.body.classList.toggle('glass-clear-editor', on && pct(settings.editorTransparency, 45) >= 65);
    r.setProperty('--glass-blur', Math.max(0, Math.min(80, +settings.glassBlur || 0)) + 'px');
    if (window.nativeApp && window.nativeApp.setMaterial) window.nativeApp.setMaterial(on && wallpaperMode() === 'acrylic' ? 'acrylic' : 'none');
    if (Themes.current) Themes.paint(Themes.current);
  }
  async function loadWallpaperImage() {
    try {
      const blob = await CE.idb.get('wallpaperImage');
      if (blob) { if (wallpaperUrl) URL.revokeObjectURL(wallpaperUrl); wallpaperUrl = URL.createObjectURL(blob); }
    } catch (e) { /* none */ }
  }
  function chooseWallpaper() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      if (f.size > 40 * 1024 * 1024) { toast('That image is too large (over 40 MB).', 'error'); return; }
      await CE.idb.set('wallpaperImage', f);
      if (wallpaperUrl) URL.revokeObjectURL(wallpaperUrl);
      wallpaperUrl = URL.createObjectURL(f);
      settings.glass = true;
      saveSettings();
      setSetting('wallpaper', 'image');
      applyGlass();
      if (activeKey === 'page:settings') renderSettings();
      toast('Background image set. Adjust it in Settings → Appearance.');
    };
    input.click();
  }
  async function removeWallpaper() {
    await CE.idb.set('wallpaperImage', null);
    if (wallpaperUrl) URL.revokeObjectURL(wallpaperUrl);
    wallpaperUrl = null;
    if (settings.wallpaper === 'image') setSetting('wallpaper', 'gradient'); else applyGlass();
    if (activeKey === 'page:settings') renderSettings();
    toast('Background image removed.');
  }
  CE.applyGlass = applyGlass;

  // =====================================================================
  // Themes
  // =====================================================================
  const Themes = {
    custom: [],
    current: null,
    counter: 0,
    load() {
      this.custom = (store.get('customThemes', []) || []).map(t => Object.assign(CE.completeTheme(t), { id: t.id, preset: false }));
    },
    saveCustom() { store.set('customThemes', this.custom.map(t => ({ id: t.id, name: t.name, type: t.type, ui: t.ui, syntax: t.syntax, styles: t.styles }))); },
    all() { return [...CE.PRESET_THEMES, ...this.custom]; },
    get(id) { return this.all().find(t => t.id === id) || null; },
    /** Apply a theme object to the workbench and Monaco without changing the saved choice. */
    paint(t) {
      CE.applyThemeCSS(t);
      if (monaco) {
        const name = 'ce-theme-' + (++this.counter);
        monaco.editor.defineTheme(name, CE.toMonacoTheme(t, { glass: !!settings.glass }));
        monaco.editor.setTheme(name);
      }
      updateWallpaper(t);
      if (window.nativeApp && window.nativeApp.setTitleBarOverlay) {
        let color = t.ui.titleBar.slice(0, 7);
        if (settings.glass) color = wallpaperMode() === 'gradient' ? t.ui.editor.slice(0, 7) : wallpaperMode() === 'none' ? t.ui.editor.slice(0, 7) : '#00000000';
        const overlay = { color, symbolColor: t.ui.titleBarFg.slice(0, 7) };
        // while the loading screen is up, the window controls keep its colors
        if (document.body.classList.contains('splashing')) CE.pendingOverlay = overlay;
        else window.nativeApp.setTitleBarOverlay(overlay);
      }
      const meta = document.querySelector('meta[name=theme-color]') || Object.assign(document.head.appendChild(document.createElement('meta')), { name: 'theme-color' });
      meta.content = t.ui.titleBar.slice(0, 7);
    },
    select(id, persist = true) {
      const t = this.get(id) || CE.PRESET_THEMES[0];
      this.current = t;
      this.paint(t);
      if (persist) { settings.theme = t.id; saveSettings(); }
      renderThemesView();
      updateStatus();
      if (activeKey === 'page:welcome' || !activeKey) renderWelcome();
      CE.emit('theme', t);
    },
    upsertCustom(t) {
      const i = this.custom.findIndex(c => c.id === t.id);
      const clean = Object.assign(CE.completeTheme(t), { id: t.id, preset: false });
      if (i >= 0) this.custom[i] = clean; else this.custom.push(clean);
      this.saveCustom();
      renderThemesView();
      return clean;
    },
    removeCustom(id) {
      this.custom = this.custom.filter(t => t.id !== id);
      this.saveCustom();
      if (settings.theme === id) this.select('dark-modern');
      renderThemesView();
    },
    newId() { return 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  };
  CE.Themes = Themes;

  // tiny event bus
  const listeners = {};
  CE.on = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); };
  CE.emit = (ev, ...a) => { for (const fn of listeners[ev] || []) { try { fn(...a); } catch (e) { console.error(e); } } };

  function swatchHTML(t) {
    const s = t.syntax, u = t.ui;
    return `<div class="theme-swatch" style="background:${u.editor}">
      <i style="left:0;top:0;bottom:0;width:8px;height:auto;border-radius:0;background:${u.activityBar}"></i>
      <i style="left:12px;top:6px;width:10px;background:${s.keyword}"></i><i style="left:24px;top:6px;width:14px;background:${s.function}"></i>
      <i style="left:12px;top:13px;width:6px;background:${s.control}"></i><i style="left:20px;top:13px;width:18px;background:${s.string}"></i>
      <i style="left:12px;top:20px;width:16px;background:${s.comment}"></i><i style="left:30px;top:20px;width:6px;background:${s.number}"></i>
    </div>`;
  }
  CE.swatchHTML = swatchHTML;

  function renderThemesView() {
    const list = $('#themes-list');
    if (!list) return;
    const cur = Themes.current ? Themes.current.id : settings.theme;
    const card = (t) => `<div class="theme-card${t.id === cur ? ' active' : ''}" data-id="${esc(t.id)}">${swatchHTML(t)}<span class="name">${esc(t.name)}</span><span class="tag">${t.type}</span></div>`;
    let html = '<div class="themes-group">Presets</div>' + CE.PRESET_THEMES.map(card).join('');
    html += '<div class="themes-group">My Themes</div>' + (Themes.custom.length ? Themes.custom.map(card).join('') : '<div class="view-empty hint" style="padding:4px 8px">No custom themes yet. Open the Theme Editor to create one.</div>');
    list.innerHTML = html;
    $$('.theme-card', list).forEach(el => {
      el.onclick = () => Themes.select(el.dataset.id);
      el.ondblclick = () => openPage('theme-editor', { themeId: el.dataset.id });
      el.oncontextmenu = (e) => {
        e.preventDefault();
        const t = Themes.get(el.dataset.id);
        ctx.show(e.clientX, e.clientY, [
          { label: 'Apply Theme', run: () => Themes.select(t.id) },
          { label: 'Edit in Theme Editor', run: () => openPage('theme-editor', { themeId: t.id }) },
          { label: 'Duplicate', run: () => { const c = Themes.upsertCustom(Object.assign({}, t, { id: Themes.newId(), name: t.name + ' Copy' })); Themes.select(c.id); } },
          { label: 'Export JSON…', run: () => exportTheme(t) },
          t.preset ? null : '-',
          t.preset ? null : { label: 'Delete Theme', run: () => deleteThemeConfirm(t) }
        ]);
      };
    });
  }

  function exportTheme(t) {
    const data = { $schema: 'umbra-theme', name: t.name, type: t.type, ui: t.ui, syntax: t.syntax, styles: t.styles };
    CE.download(t.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.theme.json', JSON.stringify(data, null, 2));
  }
  CE.exportTheme = exportTheme;
  async function deleteThemeConfirm(t) {
    const ok = await modal({ title: `Delete theme "${t.name}"?`, message: 'This removes the theme from the editor.', buttons: [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }] });
    if (ok) Themes.removeCustom(t.id);
  }
  CE.deleteThemeConfirm = deleteThemeConfirm;

  function importThemeFromText(text, fileName) {
    let json;
    try { json = JSON.parse(text.replace(/^﻿/, '').replace(/\/\/[^\n]*$/gm, '').replace(/,(\s*[}\]])/g, '$1')); }
    catch (e) { toast('That file is not valid JSON.', 'error'); return null; }
    let t;
    if (json.ui && json.syntax) t = CE.completeTheme({ name: json.name || 'Imported Theme', type: json.type, ui: json.ui, syntax: json.syntax, styles: json.styles });
    else if (json.colors || json.tokenColors) t = CE.importVSCodeTheme(json, (fileName || 'Imported').replace(/\.json$/i, ''));
    else { toast('Unrecognized theme format. Use a Umbra theme or a VS Code color theme JSON.', 'error', 6000); return null; }
    t.id = Themes.newId();
    const saved = Themes.upsertCustom(t);
    Themes.select(saved.id);
    toast(`Imported theme <b>${esc(saved.name)}</b>.`);
    return saved;
  }
  CE.importThemeFromText = importThemeFromText;
  function importTheme() {
    const input = $('#import-file');
    input.value = '';
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (f) importThemeFromText(await f.text(), f.name);
    };
    input.click();
  }

  // =====================================================================
  // Documents & tabs
  // =====================================================================
  /** doc: { key, kind: 'file'|'untitled'|'page'|'image', name, path, node, model, savedVersion, viewState, page, opts } */
  const docs = new Map();
  let tabOrder = [];
  let activeKey = null;
  let untitledCounter = 0;
  const projectModels = new Set(); // uris of TS models preloaded for project intellisense
  const closedStack = [];

  function languageFor(name) {
    const n = name.toLowerCase();
    if (/\.(luau|lua)$/.test(n)) return 'luau';
    if (/\.(ts|tsx|mts|cts)$/.test(n)) return 'typescript';
    if (/\.(js|jsx|mjs|cjs)$/.test(n)) return 'javascript';
    if (/\.(json|json5|luaurc|jsonc)$/.test(n) || n === '.luaurc' || n === '.eslintrc' || n === '.prettierrc') return 'json';
    if (/\.toml$/.test(n) || n === 'selene.toml') return 'ini';
    if (/\.(rbxmx|rbxlx)$/.test(n)) return 'xml';
    const ext = '.' + extOf(n);
    for (const l of monaco.languages.getLanguages()) {
      if (l.id === 'lua') continue;
      if ((l.extensions || []).includes(ext)) return l.id;
      if ((l.filenames || []).some(f => f.toLowerCase() === n)) return l.id;
    }
    return 'plaintext';
  }
  function languageName(id) {
    if (id === 'luau') return 'Luau';
    if (id === 'typescript') return CE.rbxtsState && CE.rbxtsState.mode === 'project' ? 'TypeScript (roblox-ts)' : 'TypeScript';
    const l = monaco.languages.getLanguages().find(x => x.id === id);
    return (l && l.aliases && l.aliases[0]) || id;
  }
  const uriForPath = (path) => monaco.Uri.file('/' + path);

  function isDirty(d) { return d.model && d.savedVersion !== d.model.getAlternativeVersionId(); }
  function anyDirty() { for (const d of docs.values()) if (isDirty(d)) return true; return false; }

  function attachModel(d) {
    const m = d.model;
    m.updateOptions({ tabSize: +settings.tabSize, insertSpaces: !!settings.insertSpaces });
    if (settings.detectIndentation) m.detectIndentation(!!settings.insertSpaces, +settings.tabSize);
    d.listener = m.onDidChangeContent(() => {
      renderTabs();
      if (m.getLanguageId() === 'luau') CE.luauScheduleValidate(m, settings.luauDiagnostics);
      if (settings.autoSave === 'afterDelay' && (d.kind === 'file')) scheduleAutoSave(d);
      scheduleSession();
      scheduleOutline();
      if (d.kind === 'untitled') scheduleSession();
    });
    if (m.getLanguageId() === 'luau') CE.luauValidate(m, settings.luauDiagnostics);
  }

  const autoSaveTimers = new Map();
  function scheduleAutoSave(d) {
    clearTimeout(autoSaveTimers.get(d.key));
    autoSaveTimers.set(d.key, setTimeout(() => { if (docs.has(d.key) && isDirty(d)) saveDoc(d, { silent: true, noFormat: true }); }, 1000));
  }

  function newUntitled(lang, text) {
    const n = ++untitledCounter;
    const language = lang || settings.newFileLanguage || 'luau';
    const ext = language === 'luau' ? '.luau' : language === 'typescript' ? '.ts' : '.txt';
    const key = 'untitled:' + n;
    const model = monaco.editor.createModel(text || '', language, monaco.Uri.parse(`untitled:///Untitled-${n}${ext}`));
    const d = { key, kind: 'untitled', name: `Untitled-${n}`, path: null, node: null, model, savedVersion: text ? -1 : model.getAlternativeVersionId() };
    docs.set(key, d);
    attachModel(d);
    tabOrder.push(key);
    activate(key);
    return d;
  }

  async function openNode(node, opts = {}) {
    if (!node || node.kind !== 'file') return null;
    const key = (node.external ? 'ext:' : 'file:') + (node.abs || node.path);
    if (docs.has(key)) {
      activate(key);
      if (opts.reveal) revealRange(opts.reveal);
      return docs.get(key);
    }
    const ext = extOf(node.name);
    if (IMAGE_EXT.has(ext)) {
      try {
        const data = await fs.readFileBytes(node);
        const url = typeof data === 'string' ? `data:${ext === 'svg' ? 'image/svg+xml' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext)};base64,${data}` : URL.createObjectURL(data);
        const d = { key, kind: 'image', name: node.name, path: node.path, node, url };
        docs.set(key, d); tabOrder.push(key); activate(key);
        return d;
      } catch (e) { toast('Could not open image: ' + esc(e.message || e), 'error'); return null; }
    }
    if (BINARY_EXT.has(ext)) {
      toast(`<b>${esc(node.name)}</b> is a binary file and can't be edited here.${ext === 'rbxl' || ext === 'rbxm' ? ' Save it as .rbxlx/.rbxmx (XML) in Studio, or use Rojo to sync scripts as files.' : ''}`, 'warn', 6000);
      return null;
    }
    let text;
    try { text = opts.text != null ? opts.text : await fs.readFile(node); }
    catch (e) { toast('Could not open file: ' + esc(e.message || e), 'error'); return null; }
    if (text.length > 20 * 1024 * 1024) { toast('File is too large to open (over 20 MB).', 'error'); return null; }
    const uri = node.external ? monaco.Uri.parse('external:///' + encodeURIComponent(node.abs || node.name) + '/' + node.name) : uriForPath(node.path);
    let model = monaco.editor.getModel(uri);
    if (model) {
      if (model.getValue() !== text) model.setValue(text);
    } else {
      model = monaco.editor.createModel(text, languageFor(node.name), uri);
    }
    const d = { key, kind: 'file', name: node.name, path: node.path, node, model, savedVersion: model.getAlternativeVersionId(), savedText: text };
    docs.set(key, d);
    attachModel(d);
    const idx = activeKey ? tabOrder.indexOf(activeKey) : -1;
    if (idx >= 0 && opts.besideActive) tabOrder.splice(idx + 1, 0, key); else tabOrder.push(key);
    activate(key, opts.focus !== false);
    if (opts.reveal) revealRange(opts.reveal);
    CE.emit('file-opened', d, opts);
    return d;
  }
  CE.openNode = openNode;

  function revealRange(r) {
    if (!editor) return;
    const range = new monaco.Range(r.line, r.col || 1, r.endLine || r.line, r.endCol || r.col || 1);
    editor.setSelection(range);
    editor.revealRangeInCenterIfOutsideViewport(range, 0);
    editor.focus();
  }

  function openPage(page, opts) {
    // opts.key opens a separate tab per key (e.g. one diff tab per file)
    const key = 'page:' + page + (opts && opts.key ? ':' + opts.key : '');
    let d = docs.get(key);
    const names = { 'settings': 'Settings', 'theme-editor': 'Theme Editor', 'shortcuts': 'Keyboard Shortcuts', 'welcome': 'Welcome' };
    if (!d) {
      d = { key, kind: 'page', page, name: (opts && opts.title) || names[page] || (CE.pages && CE.pages[page] && CE.pages[page].title) || page, opts: opts || {} };
      const idx = activeKey ? tabOrder.indexOf(activeKey) : -1;
      if (opts && opts.key && idx >= 0) { docs.set(key, d); tabOrder.splice(idx + 1, 0, key); activate(key); return; }
      docs.set(key, d);
      tabOrder.push(key);
    } else d.opts = opts || d.opts;
    activate(key);
  }
  CE.openPage = openPage;

  function saveViewState() {
    const cur = docs.get(activeKey);
    if (cur && cur.model && editor.getModel() === cur.model) cur.viewState = editor.saveViewState();
  }

  function activate(key, focus = true) {
    if (activeKey && activeKey !== key) saveViewState();
    if (settings.autoSave === 'onFocusChange' && activeKey && activeKey !== key) {
      const prev = docs.get(activeKey);
      if (prev && prev.kind === 'file' && isDirty(prev)) saveDoc(prev, { silent: true, noFormat: true });
    }
    activeKey = key;
    const d = docs.get(key);
    $$('#editor-container > .page').forEach(p => p.classList.remove('visible'));
    if (!d) {
      editor.setModel(null);
      $('#page-welcome').classList.add('visible');
      renderWelcome();
    } else if (d.model) {
      editor.setModel(d.model);
      if (d.viewState) editor.restoreViewState(d.viewState);
      if (focus) setTimeout(() => editor.focus(), 0);
    } else if (d.kind === 'image') {
      editor.setModel(null);
      const pg = $('#page-image');
      pg.innerHTML = `<div class="image-view"><img alt=""><div class="meta">${esc(d.path || d.name)}</div></div>`;
      const img = pg.querySelector('img');
      img.onload = () => { pg.querySelector('.meta').textContent = `${d.path || d.name} — ${img.naturalWidth} × ${img.naturalHeight}`; };
      img.src = d.url;
      pg.classList.add('visible');
    } else if (d.kind === 'page') {
      editor.setModel(null);
      $('#page-' + d.page).classList.add('visible');
      renderPage(d);
    }
    renderTabs();
    renderBreadcrumbs();
    updateStatus();
    Tree.revealActive();
    scheduleOutline(0);
    scheduleSession();
    document.title = (d ? d.name + ' — ' : '') + (fs && fs.root ? fs.root.name + ' — ' : '') + 'Umbra';
  }
  CE.activate = activate;

  function renderPage(d) {
    if (d.page === 'welcome') renderWelcome();
    else if (d.page === 'settings') renderSettings();
    else if (d.page === 'shortcuts') renderShortcuts();
    else if (d.page === 'theme-editor') CE.ThemeEditor.render($('#page-theme-editor'), d.opts || {});
    else if (CE.pages && CE.pages[d.page]) CE.pages[d.page].render($('#page-' + d.page), d.opts || {});
  }

  async function closeDoc(key, opts = {}) {
    const d = docs.get(key);
    if (!d) return true;
    if (!opts.force && isDirty(d)) {
      if (d.key !== activeKey) activate(key);
      const choice = await modal({
        title: `Do you want to save the changes you made to ${d.name}?`,
        message: "Your changes will be lost if you don't save them.",
        buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't Save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
        cancelValue: 'cancel'
      });
      if (choice === 'cancel') return false;
      if (choice === 'save') { const ok = await saveDoc(d); if (!ok) return false; }
    }
    if (d.kind === 'file' && d.node && !d.node.external) closedStack.push(d.node.path);
    if (d.listener) d.listener.dispose();
    if (d.model) {
      const uri = d.model.uri.toString();
      if (projectModels.has(uri)) {
        if (isDirty(d) && d.savedText != null) d.model.setValue(d.savedText);
      } else {
        d.model.dispose();
      }
    }
    if (d.kind === 'image' && d.url && d.url.startsWith('blob:')) URL.revokeObjectURL(d.url);
    if (d.page === 'theme-editor' && CE.ThemeEditor) CE.ThemeEditor.onClose();
    if (d.kind === 'page' && CE.pages && CE.pages[d.page] && CE.pages[d.page].onClose) CE.pages[d.page].onClose(d);
    docs.delete(key);
    const i = tabOrder.indexOf(key);
    tabOrder.splice(i, 1);
    if (activeKey === key) {
      activeKey = null;
      const next = tabOrder[Math.min(i, tabOrder.length - 1)];
      activate(next || null);
    } else renderTabs();
    scheduleSession();
    return true;
  }
  CE.closeDoc = closeDoc;

  async function closeMany(keys) {
    for (const k of keys) { const ok = await closeDoc(k); if (!ok) return false; }
    return true;
  }

  async function saveDoc(d, opts = {}) {
    if (!d || !d.model) return false;
    if (settings.formatOnSave && !opts.noFormat) await formatModel(d.model);
    const text = d.model.getValue();
    try {
      if (d.kind === 'untitled' || opts.saveAs || (d.node && d.node.readOnlyFile)) {
        const lang = d.model.getLanguageId();
        const suggested = d.kind === 'untitled' ? d.name + (lang === 'luau' ? '.luau' : lang === 'typescript' ? '.ts' : '.txt') : d.name;
        const node = await fs.saveAs(text, suggested);
        if (!node) {
          if (fs.readOnly) toast('Downloaded <b>' + esc(suggested) + '</b>. This browser can\'t save directly — use Chrome/Edge or the desktop app.', 'warn', 6000);
          return false;
        }
        // replace doc with a real file doc
        const oldKey = d.key;
        const viewState = editor.getModel() === d.model ? editor.saveViewState() : null;
        const idx = tabOrder.indexOf(oldKey);
        if (d.listener) d.listener.dispose();
        d.model.dispose();
        docs.delete(oldKey);
        tabOrder.splice(idx, 1);
        if (activeKey === oldKey) activeKey = null;
        Tree.invalidate(parentPath(node.path));
        Index.invalidate();
        const nd = await openNode(node, { text });
        if (nd) {
          tabOrder.splice(tabOrder.indexOf(nd.key), 1);
          tabOrder.splice(Math.max(0, idx), 0, nd.key);
          if (viewState) editor.restoreViewState(viewState);
          renderTabs();
        }
        Tree.render();
        if (!opts.silent) toast('Saved <b>' + esc(node.name) + '</b>');
        return true;
      }
      await fs.writeFile(d.node, text);
      if (fs.readOnly) {
        if (!opts.silent) toast('Downloaded <b>' + esc(d.name) + '</b> (read-only mode).', 'warn');
      }
      d.savedVersion = d.model.getAlternativeVersionId();
      d.savedText = text;
      renderTabs();
      Tree.markDirty();
      CE.emit('saved', d);
      return true;
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      toast('Could not save <b>' + esc(d.name) + '</b>: ' + esc(e.message || e), 'error', 6000);
      return false;
    }
  }

  async function saveAll() {
    for (const d of docs.values()) if (isDirty(d)) { const ok = await saveDoc(d, { silent: true }); if (!ok) return; }
  }

  async function formatModel(model) {
    if (model.getLanguageId() === 'luau') {
      const opts = model.getOptions();
      const out = CE.LuauCore.format(model.getValue(), opts.insertSpaces ? ' '.repeat(opts.tabSize) : '\t');
      if (out !== model.getValue()) {
        model.pushEditOperations(editor.getModel() === model ? editor.getSelections() : [], [{ range: model.getFullModelRange(), text: out }], () => null);
      }
      return;
    }
    if (editor.getModel() === model) {
      const a = editor.getAction('editor.action.formatDocument');
      if (a) { try { await a.run(); } catch (e) { /* no formatter */ } }
    }
  }

  // ---------- tabs rendering ----------
  function renderTabs() {
    const wrap = $('#tabs');
    const nameCount = {};
    for (const k of tabOrder) { const d = docs.get(k); if (d) nameCount[d.name] = (nameCount[d.name] || 0) + 1; }
    wrap.innerHTML = '';
    for (const k of tabOrder) {
      const d = docs.get(k);
      if (!d) continue;
      const el = document.createElement('div');
      el.className = 'tab' + (k === activeKey ? ' active' : '') + (isDirty(d) ? ' dirty' : '');
      el.draggable = true;
      el.dataset.key = k;
      el.title = d.node ? (d.node.abs || d.path) : d.name;
      let icon;
      if (d.kind === 'page' && d.opts && d.opts.icon) icon = d.opts.icon;
      else if (d.kind === 'page') icon = d.page === 'settings' ? ICON.gear : d.page === 'theme-editor' ? ICON.palette : d.page === 'shortcuts' ? ICON.keyboard : (CE.pages && CE.pages[d.page] && CE.pages[d.page].icon) || ICON.remote;
      else if (d.kind === 'untitled') icon = fileIcon(d.model.getLanguageId() === 'luau' ? 'a.luau' : d.model.getLanguageId() === 'typescript' ? 'a.ts' : 'a.txt', 'file');
      else icon = fileIcon(d.name, 'file');
      const desc = nameCount[d.name] > 1 && d.path ? parentPath(d.path).split('/').pop() : '';
      el.innerHTML = `<span class="icon">${icon}</span><span class="title">${esc(d.name)}</span>${desc ? `<span class="desc">${esc(desc)}</span>` : ''}<span class="close" title="Close">${ICON.close}<span class="dot"></span></span>`;
      el.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); closeDoc(k); } });
      el.addEventListener('click', (e) => { if (!e.target.closest('.close')) activate(k); });
      el.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); closeDoc(k); });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const idx = tabOrder.indexOf(k);
        ctx.show(e.clientX, e.clientY, [
          { label: 'Close', key: 'Ctrl+W', run: () => closeDoc(k) },
          { label: 'Close Others', run: () => closeMany(tabOrder.filter(x => x !== k)) },
          { label: 'Close to the Right', run: () => closeMany(tabOrder.slice(idx + 1)) },
          { label: 'Close Saved', run: () => closeMany(tabOrder.filter(x => !isDirty(docs.get(x)))) },
          { label: 'Close All', run: () => closeMany(tabOrder.slice()) },
          '-',
          d.node ? { label: 'Copy Path', run: () => copyText(d.node.abs || d.path) } : null,
          d.node && !d.node.external ? { label: 'Copy Relative Path', run: () => copyText(d.path) } : null,
          d.node && !d.node.external ? { label: 'Reveal in Explorer', run: () => { showView('explorer'); Tree.revealActive(true); } } : null
        ]);
      });
      el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-tab', k); el.classList.add('dragging'); });
      el.addEventListener('dragend', () => el.classList.remove('dragging'));
      el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-tab')) { e.preventDefault(); el.classList.add('drop-before'); } });
      el.addEventListener('dragleave', () => el.classList.remove('drop-before'));
      el.addEventListener('drop', (e) => {
        const from = e.dataTransfer.getData('text/x-tab');
        el.classList.remove('drop-before');
        if (!from || from === k) return;
        e.preventDefault();
        tabOrder.splice(tabOrder.indexOf(from), 1);
        tabOrder.splice(tabOrder.indexOf(k), 0, from);
        renderTabs();
        scheduleSession();
      });
      wrap.appendChild(el);
      if (k === activeKey) setTimeout(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }), 0);
    }
  }

  function renderBreadcrumbs() {
    const d = docs.get(activeKey);
    const bc = $('#breadcrumbs');
    if (!d || !d.model) { bc.innerHTML = ''; return; }
    const parts = d.path && !(d.node && d.node.external) ? [fs.root ? fs.root.name : '', ...d.path.split('/')] : [d.name];
    bc.innerHTML = parts.filter(Boolean).map((p, i, a) => `<span class="crumb">${i === a.length - 1 ? `<span class="icon" style="display:inline-block;vertical-align:-3px;width:14px;height:14px;margin-right:4px">${fileIcon(p, 'file')}</span>` : ''}${esc(p)}</span>`).join('<span class="sep">›</span>');
  }

  const parentPath = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  function copyText(t) {
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => toast('Copied to clipboard.'), () => toast('Could not copy.', 'error'));
  }

  // =====================================================================
  // Explorer tree
  // =====================================================================
  const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
  const Tree = {
    expanded: new Set(['']),
    children: new Map(),
    nodes: new Map(),
    selected: null,
    pending: null, // {mode:'create'|'rename', kind, parent, node}
    el: null,
    reset() { this.expanded = new Set(['']); this.children.clear(); this.nodes.clear(); this.selected = null; this.pending = null; },
    invalidate(path) { this.children.delete(path || ''); if (CE.LuauModules) { CE.LuauModules.dirs.delete(path || ''); CE.LuauModules.gen++; } },
    async list(dir) {
      if (!this.children.has(dir.path)) {
        let kids = [];
        try { kids = (await fs.readDir(dir)).filter(n => !HIDDEN.has(n.name)); }
        catch (e) { console.warn('readDir failed', dir.path, e); }
        for (const k of kids) this.nodes.set(k.path, k);
        this.children.set(dir.path, kids);
      }
      return this.children.get(dir.path);
    },
    async resolve(path) {
      if (!fs.root) return null;
      if (!path) return fs.root;
      if (this.nodes.has(path)) return this.nodes.get(path);
      const parts = path.split('/');
      let dir = fs.root;
      for (let i = 0; i < parts.length; i++) {
        const kids = await this.list(dir);
        const n = kids.find(k => k.name === parts[i]);
        if (!n) return null;
        if (i === parts.length - 1) return n;
        if (n.kind !== 'directory') return null;
        dir = n;
      }
      return null;
    },
    rendering: null,
    async render() {
      if (this.rendering) { this.again = true; return this.rendering; }
      this.rendering = this._render().finally(() => { this.rendering = null; if (this.again) { this.again = false; this.render(); } });
      return this.rendering;
    },
    async _render() {
      const el = $('#explorer-tree');
      const empty = $('#explorer-empty');
      if (!fs || !fs.root) {
        el.innerHTML = ''; el.style.display = 'none'; empty.style.display = '';
        $('#explorer-root-name').textContent = 'No Folder Opened';
        return;
      }
      el.style.display = ''; empty.style.display = 'none';
      $('#explorer-root-name').textContent = fs.root.name + (fs.readOnly ? ' (read-only)' : '');
      const rows = [];
      const walk = async (dir, depth) => {
        const p = this.pending;
        if (p && p.mode === 'create' && p.parent.path === dir.path) rows.push({ input: true, depth, kind: p.kind });
        const kids = await this.list(dir);
        for (const n of kids) {
          if (p && p.mode === 'rename' && p.node.path === n.path) { rows.push({ input: true, depth, kind: n.kind, node: n, value: n.name }); continue; }
          rows.push({ n, depth });
          if (n.kind === 'directory' && this.expanded.has(n.path)) await walk(n, depth + 1);
        }
      };
      await walk(fs.root, 0);
      const dirtyPaths = new Set();
      for (const d of docs.values()) if (d.path && isDirty(d)) dirtyPaths.add(d.path);
      const active = docs.get(activeKey);
      const frag = document.createDocumentFragment();
      for (const r of rows) {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.style.paddingLeft = (8 + r.depth * 12) + 'px';
        for (let g = 0; g < r.depth; g++) {
          const guide = document.createElement('span');
          guide.className = 'indent-guide';
          guide.style.left = (16 + g * 12) + 'px';
          row.appendChild(guide);
        }
        if (r.input) {
          row.insertAdjacentHTML('beforeend', `<span class="twistie"></span><span class="icon">${fileIcon(r.value || (r.kind === 'directory' ? 'x' : 'new.luau'), r.kind)}</span>`);
          const input = document.createElement('input');
          input.className = 'inline-input';
          input.spellcheck = false;
          input.value = r.value || '';
          row.appendChild(input);
          frag.appendChild(row);
          setTimeout(() => {
            input.focus();
            if (r.value) { const dot = r.kind === 'file' ? r.value.indexOf('.') : -1; input.setSelectionRange(0, dot > 0 ? dot : r.value.length); }
          }, 0);
          let finished = false;
          const finish = async (commit) => {
            if (finished) return; finished = true;
            const val = input.value.trim();
            const p = this.pending; this.pending = null;
            if (commit && val && p) await commitPending(p, val);
            else this.render();
          };
          input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          });
          input.addEventListener('blur', () => finish(true));
          continue;
        }
        const n = r.n;
        const open = n.kind === 'directory' && this.expanded.has(n.path);
        if (open) row.classList.add('expanded');
        if (this.selected === n.path) row.classList.add('selected');
        if (dirtyPaths.has(n.path)) row.classList.add('dirty');
        row.dataset.path = n.path;
        row.title = n.path;
        row.insertAdjacentHTML('beforeend', `<span class="twistie">${n.kind === 'directory' ? ICON.chevron : ''}</span><span class="icon">${fileIcon(n.name, n.kind, open)}</span><span class="label">${esc(n.name)}</span>`);
        // source control colors / letters (git.js)
        const dec = CE.decorate && CE.decorate(n.path, n.kind);
        if (dec) {
          if (dec.cls) row.classList.add(...dec.cls.split(' '));
          if (dec.badge) row.insertAdjacentHTML('beforeend', `<span class="scm-badge" title="${esc(dec.title || '')}">${esc(dec.badge)}</span>`);
        }
        if (active && active.path === n.path && !this.selected) row.classList.add('selected');
        frag.appendChild(row);
      }
      el.innerHTML = '';
      el.appendChild(frag);
    },
    async toggle(n, force) {
      const open = force != null ? force : !this.expanded.has(n.path);
      if (open) this.expanded.add(n.path); else this.expanded.delete(n.path);
      await this.render();
      scheduleSession();
    },
    collapseAll() { this.expanded = new Set(['']); this.render(); },
    async refresh() {
      const keep = new Set(this.expanded);
      this.children.clear();
      this.nodes.clear();
      this.expanded = keep;
      if (CE.LuauModules) CE.LuauModules.reset();
      Index.invalidate();
      await this.render();
    },
    markDirty: debounce(function () { Tree.render(); }, 100),
    async revealActive(force) {
      const d = docs.get(activeKey);
      if (!d || !d.path || !fs || !fs.root || (d.node && d.node.external)) return;
      const parts = d.path.split('/');
      let changed = false;
      for (let i = 1; i < parts.length; i++) {
        const p = parts.slice(0, i).join('/');
        if (!this.expanded.has(p)) { this.expanded.add(p); changed = true; }
      }
      this.selected = d.path;
      await this.render();
      const row = $(`#explorer-tree .tree-row[data-path="${CSS.escape(d.path)}"]`);
      if (row && (changed || force)) row.scrollIntoView({ block: 'nearest' });
      else if (row) row.scrollIntoView({ block: 'nearest' });
    },
    targetDir() {
      const sel = this.selected && this.nodes.get(this.selected);
      if (!sel) return fs.root;
      if (sel.kind === 'directory') return sel;
      return this.nodes.get(parentPath(sel.path)) || fs.root;
    }
  };
  CE.Tree = Tree;

  function validName(name) {
    if (/[\\:*?"<>|]/.test(name) || name === '.' || name === '..') return false;
    return true;
  }

  async function commitPending(p, val) {
    try {
      if (!validName(val.replace(/\//g, ''))) throw new Error('That name contains characters that are not allowed.');
      if (p.mode === 'create') {
        // support "folder/sub/file.luau"
        const segs = val.split('/').filter(Boolean);
        let dir = p.parent;
        for (let i = 0; i < segs.length - 1; i++) {
          const kids = await Tree.list(dir);
          let next = kids.find(k => k.name === segs[i] && k.kind === 'directory');
          if (!next) { next = await fs.createDir(dir, segs[i]); Tree.invalidate(dir.path); }
          Tree.expanded.add(next.path);
          dir = next;
        }
        const last = segs[segs.length - 1];
        const node = p.kind === 'directory' ? await fs.createDir(dir, last) : await fs.createFile(dir, last);
        Tree.invalidate(dir.path);
        Tree.expanded.add(dir.path);
        Tree.nodes.set(node.path, node);
        Tree.selected = node.path;
        Index.invalidate();
        await Tree.render();
        if (node.kind === 'file') {
          await openNode(node);
          const d = docs.get('file:' + (node.abs || node.path));
          if (d && d.model.getValueLength() === 0) insertTemplate(d);
        } else Tree.toggle(node, true);
      } else if (p.mode === 'rename') {
        if (val === p.node.name) { Tree.render(); return; }
        const parent = Tree.nodes.get(parentPath(p.node.path)) || fs.root;
        const node = await fs.rename(p.node, parent, val);
        await onPathRenamed(p.node, node);
        Tree.invalidate(parent.path);
        if (p.node.kind === 'directory') {
          for (const k of Array.from(Tree.children.keys())) if (k === p.node.path || k.startsWith(p.node.path + '/')) Tree.children.delete(k);
          for (const k of Array.from(Tree.nodes.keys())) if (k.startsWith(p.node.path + '/')) Tree.nodes.delete(k);
        }
        Tree.nodes.delete(p.node.path);
        Tree.nodes.set(node.path, node);
        Tree.selected = node.path;
        Index.invalidate();
        await Tree.render();
      }
    } catch (e) {
      toast(esc(e.message || String(e)), 'error', 5000);
      Tree.render();
    }
  }

  function insertTemplate(d) {
    const n = d.name.toLowerCase();
    let tpl = '';
    const base = d.name.replace(/\.(server|client)?\.?luau?$/i, '').replace(/\.luau?$/i, '');
    if (/\.server\.luau?$/.test(n)) tpl = 'local Players = game:GetService("Players")\n\n';
    else if (/\.client\.luau?$/.test(n)) tpl = 'local Players = game:GetService("Players")\nlocal player = Players.LocalPlayer\n\n';
    else if (/\.luau?$/.test(n) && n !== 'init.luau' && n !== 'init.lua' && /^[A-Z]/.test(base)) tpl = `local ${base.replace(/[^\w]/g, '')} = {}\n\n\n\nreturn ${base.replace(/[^\w]/g, '')}\n`;
    else if (/^init\.luau?$/.test(n)) tpl = 'local module = {}\n\n\n\nreturn module\n';
    if (!tpl) return;
    d.model.setValue(tpl);
    d.savedVersion = -1;
    const lines = tpl.split('\n');
    const line = /return/.test(tpl) ? 3 : lines.length;
    editor.setPosition({ lineNumber: line, column: 1 });
    renderTabs();
  }

  async function onPathRenamed(oldNode, newNode) {
    const oldPrefix = oldNode.path;
    for (const d of Array.from(docs.values())) {
      if (!d.path || (d.node && d.node.external)) continue;
      if (d.path !== oldPrefix && !d.path.startsWith(oldPrefix + '/')) continue;
      const newPath = newNode.path + d.path.slice(oldPrefix.length);
      Tree.children.clear();
      const node = d.path === oldPrefix ? newNode : await Tree.resolve(newPath);
      if (!node) continue;
      const wasDirty = isDirty(d);
      const value = d.model.getValue();
      const vs = editor.getModel() === d.model ? editor.saveViewState() : d.viewState;
      d.listener && d.listener.dispose();
      const uri = uriForPath(newPath);
      projectModels.delete(d.model.uri.toString());
      d.model.dispose();
      const existing = monaco.editor.getModel(uri);
      if (existing) existing.dispose();
      d.model = monaco.editor.createModel(value, languageFor(node.name), uri);
      const oldKey = d.key;
      d.key = 'file:' + (node.abs || node.path);
      d.name = node.name; d.path = newPath; d.node = node;
      d.savedVersion = wasDirty ? -1 : d.model.getAlternativeVersionId();
      d.viewState = vs;
      attachModel(d);
      docs.delete(oldKey);
      docs.set(d.key, d);
      tabOrder[tabOrder.indexOf(oldKey)] = d.key;
      if (activeKey === oldKey) { activeKey = d.key; editor.setModel(d.model); if (vs) editor.restoreViewState(vs); }
    }
    renderTabs();
    renderBreadcrumbs();
    updateStatus();
  }

  async function deleteNode(n) {
    if (settings.confirmDelete) {
      const what = n.kind === 'directory' ? `the folder "${n.name}" and its contents` : `"${n.name}"`;
      const msg = fs.kind === 'native' ? `It will be moved to the Recycle Bin.` : `<b>This cannot be undone</b> — browsers delete files permanently.`;
      const ok = await modal({ title: `Are you sure you want to delete ${what}?`, message: msg, buttons: [{ label: 'Cancel', value: false }, { label: fs.kind === 'native' ? 'Move to Recycle Bin' : 'Delete', value: true, primary: true }] });
      if (!ok) return;
    }
    try {
      await fs.remove(n);
      for (const d of Array.from(docs.values())) {
        if (d.path && (d.path === n.path || d.path.startsWith(n.path + '/')) && !(d.node && d.node.external)) await closeDoc(d.key, { force: true });
      }
      Tree.invalidate(parentPath(n.path));
      for (const k of Array.from(Tree.nodes.keys())) if (k === n.path || k.startsWith(n.path + '/')) Tree.nodes.delete(k);
      Tree.selected = null;
      Index.invalidate();
      Tree.render();
    } catch (e) { toast('Could not delete: ' + esc(e.message || e), 'error'); }
  }

  function startCreate(kind, parent) {
    if (!fs || !fs.root) { runCommand('file.openFolder'); return; }
    if (fs.readOnly) { toast('This browser opened the folder read-only. Use Chrome/Edge or the desktop app to create files.', 'warn', 6000); return; }
    showView('explorer');
    const dir = parent || Tree.targetDir();
    Tree.expanded.add(dir.path);
    Tree.pending = { mode: 'create', kind, parent: dir };
    Tree.render();
  }

  function setupTreeEvents() {
    const el = $('#explorer-tree');
    el.addEventListener('click', async (e) => {
      const row = e.target.closest('.tree-row');
      if (!row || !row.dataset.path) return;
      const n = Tree.nodes.get(row.dataset.path);
      if (!n) return;
      Tree.selected = n.path;
      if (n.kind === 'directory') await Tree.toggle(n);
      else { await Tree.render(); openNode(n); }
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = e.target.closest('.tree-row');
      const n = row && row.dataset.path ? Tree.nodes.get(row.dataset.path) : fs && fs.root;
      if (!n) return;
      if (row) { Tree.selected = n.path; Tree.render(); }
      const dir = n.kind === 'directory' ? n : Tree.nodes.get(parentPath(n.path)) || fs.root;
      const isRoot = n === fs.root;
      ctx.show(e.clientX, e.clientY, [
        n.kind === 'file' ? { label: 'Open', run: () => openNode(n) } : null,
        n.kind === 'file' && CE.Markdown && CE.Markdown.isMarkdownPath(n.path) ? { label: 'Open Preview', key: 'Ctrl+Shift+V', run: () => CE.Markdown.openPreview(n.path) } : null,
        n.kind === 'file' && CE.Markdown && CE.Markdown.isMarkdownPath(n.path) ? { label: 'Open Preview to the Side', key: 'Ctrl+K V', run: () => CE.Markdown.togglePreviewSide(n.path) } : null,
        n.kind === 'file' ? '-' : null,
        { label: 'New File…', run: () => startCreate('file', dir) },
        { label: 'New Folder…', run: () => startCreate('directory', dir) },
        { label: 'New Script (.server.luau)…', run: () => { startCreate('file', dir); setTimeout(() => { const i = $('#explorer-tree .inline-input'); if (i) { i.value = '.server.luau'; i.setSelectionRange(0, 0); } }, 10); } },
        { label: 'New LocalScript (.client.luau)…', run: () => { startCreate('file', dir); setTimeout(() => { const i = $('#explorer-tree .inline-input'); if (i) { i.value = '.client.luau'; i.setSelectionRange(0, 0); } }, 10); } },
        { label: 'New ModuleScript (.luau)…', run: () => { startCreate('file', dir); setTimeout(() => { const i = $('#explorer-tree .inline-input'); if (i) { i.value = '.luau'; i.setSelectionRange(0, 0); } }, 10); } },
        '-',
        { label: 'Copy Path', run: () => copyText(n.abs || n.path || fs.root.name) },
        { label: 'Copy Relative Path', run: () => copyText(n.path) },
        '-',
        isRoot ? null : { label: 'Rename…', key: 'F2', run: () => { Tree.pending = { mode: 'rename', node: n }; Tree.render(); } },
        isRoot ? null : { label: 'Delete', key: 'Delete', run: () => deleteNode(n) },
        isRoot ? { label: 'Refresh Explorer', run: () => Tree.refresh() } : null,
        isRoot ? { label: 'Close Folder', run: () => runCommand('file.closeFolder') } : null
      ]);
    });
    el.addEventListener('keydown', (e) => {
      const n = Tree.selected && Tree.nodes.get(Tree.selected);
      const rows = $$('.tree-row[data-path]', el);
      const idx = rows.findIndex(r => r.dataset.path === Tree.selected);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { Tree.selected = next.dataset.path; Tree.render().then(() => { const r = $(`.tree-row[data-path="${CSS.escape(Tree.selected)}"]`, el); r && r.scrollIntoView({ block: 'nearest' }); }); }
        return;
      }
      if (!n) return;
      if (e.key === 'F2') { e.preventDefault(); Tree.pending = { mode: 'rename', node: n }; Tree.render(); }
      else if (e.key === 'Delete') { e.preventDefault(); deleteNode(n); }
      else if (e.key === 'Enter') { e.preventDefault(); n.kind === 'directory' ? Tree.toggle(n) : openNode(n); }
      else if (e.key === 'ArrowRight' && n.kind === 'directory') { e.preventDefault(); Tree.toggle(n, true); }
      else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (n.kind === 'directory' && Tree.expanded.has(n.path)) Tree.toggle(n, false);
        else { const p = parentPath(n.path); if (p) { Tree.selected = p; Tree.render(); } }
      }
    });
    $('#explorer-root-header').addEventListener('contextmenu', (e) => {
      if (!fs || !fs.root) return;
      e.preventDefault();
      ctx.show(e.clientX, e.clientY, [
        { label: 'New File…', run: () => startCreate('file', fs.root) },
        { label: 'New Folder…', run: () => startCreate('directory', fs.root) },
        '-', { label: 'Refresh Explorer', run: () => Tree.refresh() }, { label: 'Collapse Folders', run: () => Tree.collapseAll() },
        '-', { label: 'Close Folder', run: () => runCommand('file.closeFolder') }
      ]);
    });
  }

  // =====================================================================
  // File index (quick open / search)
  // =====================================================================
  const SKIP_DIRS = new Set(['node_modules', '.git', '_Index', '.pesde', '.vs']);
  const Index = {
    files: null, building: null,
    invalidate() { this.files = null; },
    async get() {
      if (!fs || !fs.root) return [];
      if (this.files) return this.files;
      if (!this.building) this.building = this.build().finally(() => { this.building = null; });
      return this.building;
    },
    async build() {
      const out = [];
      const walk = async (dir, depth) => {
        if (out.length > 30000 || depth > 25) return;
        let kids;
        try { kids = await Tree.list(dir); } catch (e) { return; }
        for (const k of kids) {
          if (k.kind === 'directory') { if (!SKIP_DIRS.has(k.name)) await walk(k, depth + 1); }
          else out.push(k);
        }
      };
      await walk(fs.root, 0);
      this.files = out;
      return out;
    }
  };

  function fuzzy(query, text) {
    if (!query) return { score: 0, idx: [] };
    const q = query.toLowerCase(), t = text.toLowerCase();
    let ti = 0, score = 0, last = -2;
    const idx = [];
    for (const ch of q) {
      if (ch === ' ') continue;
      const pos = t.indexOf(ch, ti);
      if (pos < 0) return null;
      score += pos === last + 1 ? 6 : 1;
      if (pos === 0 || /[\/\\._\- ]/.test(t[pos - 1]) || (text[pos] !== t[pos] && text[pos - 1] === t[pos - 1])) score += 4;
      idx.push(pos); last = pos; ti = pos + 1;
    }
    return { score: score - t.length * 0.02, idx };
  }
  function highlight(text, idx) {
    if (!idx || !idx.length) return esc(text);
    const set = new Set(idx);
    let out = '';
    for (let i = 0; i < text.length; i++) out += set.has(i) ? `<b>${esc(text[i])}</b>` : esc(text[i]);
    return out;
  }

  // =====================================================================
  // Quick input (command palette / quick open / pickers)
  // =====================================================================
  const QI = {
    open: false, items: [], active: 0, opts: null,
    show(opts) {
      this.opts = opts;
      this.open = true;
      const root = $('#quickinput');
      root.classList.remove('hidden');
      const input = $('#qi-input');
      input.value = opts.value || '';
      input.placeholder = opts.placeholder || '';
      this.prevFocus = document.activeElement;
      setTimeout(() => { input.focus(); if (opts.selectPrefix != null) input.setSelectionRange(opts.selectPrefix, input.value.length); }, 0);
      this.update();
    },
    hide(cancelled) {
      if (!this.open) return;
      this.open = false;
      $('#quickinput').classList.add('hidden');
      const o = this.opts; this.opts = null;
      if (cancelled && o && o.onCancel) o.onCancel();
      if (editor && activeKey && docs.get(activeKey) && docs.get(activeKey).model) editor.focus();
    },
    async update() {
      const o = this.opts;
      if (!o) return;
      const value = $('#qi-input').value;
      if (o.onValue && o.onValue(value, this)) return;
      const token = this.token = {};
      const items = await o.provider(value);
      if (token !== this.token || !this.opts) return;
      this.items = items || [];
      this.active = 0;
      this.render();
      if (o.onActive && this.items[0]) o.onActive(this.items[0]);
    },
    render() {
      const list = $('#qi-list');
      if (!this.items.length) { list.innerHTML = `<div class="qi-empty">${esc((this.opts && this.opts.emptyText) || 'No matching results')}</div>`; return; }
      let html = '', lastGroup = null;
      this.items.slice(0, 300).forEach((it, i) => {
        if (it.group && it.group !== lastGroup) { html += `<div class="qi-sep">${esc(it.group)}</div>`; lastGroup = it.group; }
        html += `<div class="qi-item${i === this.active ? ' active' : ''}" data-i="${i}">${it.icon ? `<span class="icon">${it.icon}</span>` : ''}<span class="label">${it.labelHTML || esc(it.label)}</span><span class="desc">${esc(it.description || '')}</span>${it.kb ? `<span class="kb">${esc(prettyKey(it.kb))}</span>` : ''}</div>`;
      });
      list.innerHTML = html;
      const act = list.querySelector('.qi-item.active');
      if (act) act.scrollIntoView({ block: 'nearest' });
    },
    move(d) {
      if (!this.items.length) return;
      this.active = (this.active + d + this.items.length) % Math.min(this.items.length, 300);
      this.render();
      if (this.opts.onActive) this.opts.onActive(this.items[this.active]);
    },
    accept(i) {
      const it = this.items[i != null ? i : this.active];
      const o = this.opts;
      if (o && o.onAccept && o.onAccept($('#qi-input').value, this)) return;
      if (!it) return;
      this.hide(false);
      if (o && o.onSelect) o.onSelect(it);
      else if (it.run) it.run();
    }
  };
  CE.QI = QI;

  function setupQuickInput() {
    const input = $('#qi-input');
    input.addEventListener('input', () => QI.update());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); QI.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); QI.move(-1); }
      else if (e.key === 'PageDown') { e.preventDefault(); QI.move(10); }
      else if (e.key === 'PageUp') { e.preventDefault(); QI.move(-10); }
      else if (e.key === 'Enter') { e.preventDefault(); QI.accept(); }
      else if (e.key === 'Escape') { e.preventDefault(); QI.hide(true); }
    });
    $('#qi-list').addEventListener('mousedown', (e) => {
      const it = e.target.closest('.qi-item');
      if (it) { e.preventDefault(); QI.accept(+it.dataset.i); }
    });
    $('#quickinput').addEventListener('mousedown', (e) => { if (e.target.id === 'quickinput') QI.hide(true); });
  }

  /** Unified quick open: files, >commands, :line, @symbols */
  function quickOpen(prefix) {
    QI.show({
      value: prefix || '',
      placeholder: 'Search files by name (type > for commands, : to go to a line, @ for symbols)',
      onValue(v) {
        if (v.startsWith('>')) { QI.opts.provider = commandProvider; return false; }
        if (v.startsWith(':')) { QI.opts.provider = lineProvider; return false; }
        if (v.startsWith('@')) { QI.hide(false); runCommand('editor.gotoSymbol'); return true; }
        QI.opts.provider = fileProvider;
        return false;
      },
      onAccept(v) {
        if (v.startsWith(':')) {
          const m = /^:\s*(\d+)(?:[:,]\s*(\d+))?/.exec(v);
          if (m && editor.getModel()) { QI.hide(false); revealRange({ line: +m[1], col: m[2] ? +m[2] : 1 }); }
          return true;
        }
        return false;
      },
      provider: fileProvider
    });
  }

  async function fileProvider(q) {
    const items = [];
    const query = q.trim();
    // open editors first
    const recent = tabOrder.slice().reverse().map(k => docs.get(k)).filter(d => d && d.kind === 'file');
    if (!fs || !fs.root) {
      return recent.map(d => ({ label: d.name, description: d.path || '', icon: fileIcon(d.name, 'file'), run: () => activate(d.key) }))
        .concat([{ label: 'Open Folder…', icon: ICON.openFolder, run: () => runCommand('file.openFolder') }]);
    }
    if (!query) {
      for (const d of recent) items.push({ group: 'recently opened', label: d.name, description: parentPath(d.path), icon: fileIcon(d.name, 'file'), run: () => activate(d.key) });
      const files = await Index.get();
      for (const f of files.slice(0, 200)) if (!recent.some(d => d.path === f.path)) items.push({ group: 'files', label: f.name, description: parentPath(f.path), icon: fileIcon(f.name, 'file'), run: () => openNode(f) });
      return items;
    }
    const files = await Index.get();
    const scored = [];
    for (const f of files) {
      const mName = fuzzy(query, f.name);
      const mPath = mName ? null : fuzzy(query, f.path);
      const m = mName || mPath;
      if (!m) continue;
      scored.push({ f, score: m.score + (mName ? 20 : 0), idx: mName ? m.idx : null });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 150).map(s => ({ label: s.f.name, labelHTML: highlight(s.f.name, s.idx), description: parentPath(s.f.path), icon: fileIcon(s.f.name, 'file'), run: () => openNode(s.f) }));
  }

  function commandProvider(q) {
    const query = q.replace(/^>\s*/, '');
    const list = Object.values(COMMANDS).filter(c => c.title && !c.hidden);
    const scored = [];
    for (const c of list) {
      const label = (c.category ? c.category + ': ' : '') + c.title;
      const m = fuzzy(query, label);
      if (m) scored.push({ c, label, m });
    }
    if (query) scored.sort((a, b) => b.m.score - a.m.score);
    else scored.sort((a, b) => a.label.localeCompare(b.label));
    return scored.map(s => ({ label: s.label, labelHTML: highlight(s.label, s.m.idx), kb: s.c.key, run: () => runCommand(s.c.id) }));
  }

  function lineProvider(q) {
    const m = editor.getModel();
    if (!m) return [{ label: 'Open a file to go to a line.' }];
    const n = /^:\s*(\d+)/.exec(q);
    const total = m.getLineCount();
    if (!n) return [{ label: `Type a line number between 1 and ${total} to navigate to.` }];
    return [{ label: `Go to line ${n[1]}`, description: `(of ${total})` }];
  }

  function pickTheme() {
    const original = Themes.current;
    let accepted = false;
    const items = () => Themes.all().map(t => ({ label: t.name, description: t.preset ? t.type : 'custom · ' + t.type, theme: t, icon: ICON.palette, group: t.preset ? 'presets' : 'my themes' }));
    QI.show({
      placeholder: 'Select Color Theme (Up/Down keys to preview)',
      provider: (q) => {
        const all = items();
        if (!q) {
          setTimeout(() => { const i = all.findIndex(x => x.theme.id === original.id); if (i >= 0) { QI.active = i; QI.render(); } }, 0);
          return all;
        }
        return all.map(it => ({ it, m: fuzzy(q, it.label) })).filter(x => x.m).sort((a, b) => b.m.score - a.m.score).map(x => Object.assign({}, x.it, { labelHTML: highlight(x.it.label, x.m.idx), group: null }));
      },
      onActive: (it) => { if (it && it.theme) Themes.paint(it.theme); },
      onSelect: (it) => { accepted = true; Themes.select(it.theme.id); },
      onCancel: () => { if (!accepted) Themes.paint(original); }
    });
  }

  function pickLanguage() {
    const m = editor.getModel();
    if (!m) return;
    const langs = monaco.languages.getLanguages().filter(l => l.id !== 'lua').map(l => ({ id: l.id, label: (l.aliases && l.aliases[0]) || l.id, description: '(' + l.id + ')' }));
    langs.sort((a, b) => a.label.localeCompare(b.label));
    const top = ['luau', 'typescript'].map(id => langs.find(l => l.id === id)).filter(Boolean);
    QI.show({
      placeholder: 'Select Language Mode',
      provider: (q) => {
        const all = [...top.map(l => Object.assign({}, l, { group: 'roblox' })), ...langs.filter(l => !top.includes(l)).map(l => Object.assign({}, l, { group: 'other' }))];
        if (!q) return all;
        return all.map(l => ({ l, m: fuzzy(q, l.label) })).filter(x => x.m).sort((a, b) => b.m.score - a.m.score).map(x => Object.assign({}, x.l, { labelHTML: highlight(x.l.label, x.m.idx), group: null }));
      },
      onSelect: (it) => {
        monaco.editor.setModelLanguage(m, it.id);
        if (it.id === 'luau') CE.luauValidate(m, settings.luauDiagnostics); else monaco.editor.setModelMarkers(m, 'luau', []);
        renderTabs(); updateStatus();
      }
    });
  }

  function nudgeTransparency(d) {
    if (!settings.glass) setSetting('glass', true);
    const clamp = (v) => Math.max(0, Math.min(100, Math.round(v / 5) * 5));
    settings.panelTransparency = clamp(+settings.panelTransparency + d);
    settings.editorTransparency = clamp(+settings.editorTransparency + d);
    saveSettings();
    applyGlass();
    toast(`Panels ${settings.panelTransparency}% · Editor ${settings.editorTransparency}% transparent`, '', 1500);
    if (activeKey === 'page:settings') renderSettings();
  }

  function pickTransparency() {
    const orig = { glass: settings.glass, p: settings.panelTransparency, e: settings.editorTransparency };
    let accepted = false;
    const preview = (p, e) => {
      document.body.classList.add('glass');
      document.documentElement.style.setProperty('--glass-a', (100 - p) + '%');
      document.documentElement.style.setProperty('--glass-ae', (100 - e) + '%');
    };
    if (!settings.glass) { settings.glass = true; applyGlass(); }
    const levels = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const names = { 0: 'Solid', 30: 'Light frost', 50: 'Balanced', 70: 'See-through', 90: 'Almost clear', 100: 'Fully clear' };
    const items = [];
    for (const v of levels) items.push({ label: `${v}% transparent${names[v] ? '  —  ' + names[v] : ''}`, description: v === orig.p && v === orig.e ? 'current' : '', p: v, e: v, group: 'panels and editor' });
    items.push({ label: 'Clear editor, frosted side panels', description: 'editor 80% · panels 40%', p: 40, e: 80, group: 'mixed' });
    items.push({ label: 'Frosted editor, clear side panels', description: 'editor 40% · panels 80%', p: 80, e: 40, group: 'mixed' });
    items.push({ label: 'Fine-tune in Settings…', settingsLink: true, group: 'more' });
    QI.show({
      placeholder: 'Panel transparency (Up/Down to preview, Enter to keep)',
      provider: () => {
        setTimeout(() => { const i = items.findIndex(x => x.p === orig.p && x.e === orig.e); if (i >= 0) { QI.active = i; QI.render(); } }, 0);
        return items;
      },
      onActive: (it) => { if (it && !it.settingsLink) preview(it.p, it.e); },
      onSelect: (it) => {
        accepted = true;
        if (it.settingsLink) { settings.glass = orig.glass; applyGlass(); openPage('settings'); return; }
        settings.panelTransparency = it.p; settings.editorTransparency = it.e;
        saveSettings(); applyGlass();
        if (activeKey === 'page:settings') renderSettings();
      },
      onCancel: () => { if (!accepted) { settings.glass = orig.glass; saveSettings(); applyGlass(); } }
    });
  }

  function pickIndent() {
    const m = editor.getModel();
    if (!m) return;
    const o = m.getOptions();
    const items = [
      { label: 'Indent Using Tabs', run: () => { m.updateOptions({ insertSpaces: false }); updateStatus(); } },
      { label: 'Indent Using Spaces', run: () => { m.updateOptions({ insertSpaces: true }); updateStatus(); } },
      { label: 'Change Tab Size…', run: () => setTimeout(() => QI.show({ placeholder: 'Select Tab Size', provider: () => [1, 2, 3, 4, 6, 8].map(n => ({ label: String(n), description: n === o.tabSize ? 'current' : '', run: () => { m.updateOptions({ tabSize: n }); updateStatus(); } })) }), 0) },
      { label: 'Detect Indentation from Content', run: () => { m.detectIndentation(o.insertSpaces, o.tabSize); updateStatus(); } },
      { label: 'Convert Indentation to Tabs', run: () => { editor.getAction('editor.action.indentationToTabs').run(); updateStatus(); } },
      { label: 'Convert Indentation to Spaces', run: () => { editor.getAction('editor.action.indentationToSpaces').run(); updateStatus(); } }
    ];
    QI.show({ placeholder: 'Select Action', provider: (q) => items.filter(i => !q || fuzzy(q, i.label)) });
  }

  // =====================================================================
  // Commands & keybindings
  // =====================================================================
  const COMMANDS = {};
  function cmd(id, title, key, run, extra) { COMMANDS[id] = Object.assign({ id, title, key, run }, extra || {}); }
  function runCommand(id, ...args) {
    const c = COMMANDS[id];
    if (!c) { console.warn('Unknown command', id); return; }
    try { return c.run(...args); } catch (e) { console.error(e); toast(esc(e.message || e), 'error'); }
  }
  CE.runCommand = runCommand;
  const editorAction = (id) => () => {
    const d = docs.get(activeKey);
    if (!d || !d.model) return;
    editor.focus();
    const a = editor.getAction(id);
    if (a) a.run(); else editor.trigger('app', id, null);
  };

  function registerCommands() {
    cmd('file.newFile', 'New File', 'Alt+N', () => newUntitled(), { category: 'File', alt: 'Ctrl+N' });
    cmd('file.newLuau', 'New Luau File', null, () => newUntitled('luau'), { category: 'File' });
    cmd('file.newTS', 'New roblox-ts File', null, () => newUntitled('typescript'), { category: 'File' });
    cmd('file.newFileInExplorer', 'New File in Explorer…', null, () => startCreate('file'), { category: 'File' });
    cmd('file.newFolderInExplorer', 'New Folder in Explorer…', null, () => startCreate('directory'), { category: 'File' });
    cmd('file.openFolder', 'Open Folder…', 'Ctrl+K Ctrl+O', () => openFolder(), { category: 'File' });
    cmd('file.openFile', 'Open File…', 'Ctrl+O', () => openSingleFile(), { category: 'File' });
    cmd('file.closeFolder', 'Close Folder', null, () => closeFolder(), { category: 'File' });
    cmd('file.save', 'Save', 'Ctrl+S', () => { const d = docs.get(activeKey); if (d && d.model) saveDoc(d); }, { category: 'File' });
    cmd('file.saveAs', 'Save As…', 'Ctrl+Shift+S', () => { const d = docs.get(activeKey); if (d && d.model) saveDoc(d, { saveAs: true }); }, { category: 'File' });
    cmd('file.saveAll', 'Save All', 'Ctrl+Alt+S', () => saveAll(), { category: 'File' });
    cmd('file.revert', 'Revert File', null, async () => {
      const d = docs.get(activeKey);
      if (!d || d.kind !== 'file') return;
      const text = await fs.readFile(d.node);
      d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text }], () => null);
      d.savedVersion = d.model.getAlternativeVersionId(); d.savedText = text; renderTabs();
    }, { category: 'File' });
    cmd('editor.close', 'Close Editor', 'Alt+W', () => { if (activeKey) closeDoc(activeKey); }, { category: 'View', alt: 'Ctrl+W' });
    cmd('editor.closeAll', 'Close All Editors', null, () => closeMany(tabOrder.slice()), { category: 'View' });
    cmd('editor.reopenClosed', 'Reopen Closed Editor', 'Ctrl+Shift+T', async () => {
      const p = closedStack.pop();
      if (p) { const n = await Tree.resolve(p); if (n) openNode(n); }
    }, { category: 'View' });
    cmd('editor.nextTab', 'Next Editor', 'Ctrl+PageDown', () => cycleTab(1), { category: 'View', alt: 'Ctrl+Tab' });
    cmd('editor.prevTab', 'Previous Editor', 'Ctrl+PageUp', () => cycleTab(-1), { category: 'View', alt: 'Ctrl+Shift+Tab' });
    cmd('workbench.quickOpen', 'Go to File…', 'Ctrl+P', () => quickOpen(''), { category: 'Go' });
    cmd('workbench.commandPalette', 'Show All Commands', 'Ctrl+Shift+P', () => quickOpen('>'), { category: 'View', alt: 'F1' });
    cmd('editor.gotoLine', 'Go to Line…', 'Ctrl+G', () => quickOpen(':'), { category: 'Go' });
    cmd('editor.gotoSymbol', 'Go to Symbol in File…', 'Ctrl+Shift+O', editorAction('editor.action.quickOutline'), { category: 'Go' });
    cmd('editor.gotoDefinition', 'Go to Definition', 'F12', editorAction('editor.action.revealDefinition'), { category: 'Go' });
    cmd('editor.peekDefinition', 'Peek Definition', 'Alt+F12', editorAction('editor.action.peekDefinition'), { category: 'Go' });
    cmd('editor.findReferences', 'Find All References', 'Shift+F12', editorAction('editor.action.referenceSearch.trigger'), { category: 'Go' });
    cmd('editor.rename', 'Rename Symbol', 'F2', editorAction('editor.action.rename'), { category: 'Edit', hidden: false, editorOnly: true });
    cmd('editor.format', 'Format Document', 'Shift+Alt+F', () => { const d = docs.get(activeKey); if (d && d.model) formatModel(d.model); }, { category: 'Edit', editorOnly: true });
    cmd('editor.undo', 'Undo', 'Ctrl+Z', () => { editor.focus(); editor.trigger('menu', 'undo'); }, { category: 'Edit', editorOnly: true });
    cmd('editor.redo', 'Redo', 'Ctrl+Y', () => { editor.focus(); editor.trigger('menu', 'redo'); }, { category: 'Edit', editorOnly: true });
    cmd('editor.find', 'Find', 'Ctrl+F', editorAction('actions.find'), { category: 'Edit', editorOnly: true });
    cmd('editor.replace', 'Replace', 'Ctrl+H', editorAction('editor.action.startFindReplaceAction'), { category: 'Edit', editorOnly: true });
    cmd('editor.toggleComment', 'Toggle Line Comment', 'Ctrl+/', editorAction('editor.action.commentLine'), { category: 'Edit', editorOnly: true });
    cmd('editor.blockComment', 'Toggle Block Comment', 'Shift+Alt+A', editorAction('editor.action.blockComment'), { category: 'Edit', editorOnly: true });
    cmd('editor.selectAll', 'Select All', 'Ctrl+A', editorAction('editor.action.selectAll'), { category: 'Selection', editorOnly: true });
    cmd('editor.copyLineDown', 'Copy Line Down', 'Shift+Alt+Down', editorAction('editor.action.copyLinesDownAction'), { category: 'Selection', editorOnly: true });
    cmd('editor.moveLineUp', 'Move Line Up', 'Alt+Up', editorAction('editor.action.moveLinesUpAction'), { category: 'Selection', editorOnly: true });
    cmd('editor.moveLineDown', 'Move Line Down', 'Alt+Down', editorAction('editor.action.moveLinesDownAction'), { category: 'Selection', editorOnly: true });
    cmd('editor.addCursorAbove', 'Add Cursor Above', 'Ctrl+Alt+Up', editorAction('editor.action.insertCursorAbove'), { category: 'Selection', editorOnly: true });
    cmd('editor.addCursorBelow', 'Add Cursor Below', 'Ctrl+Alt+Down', editorAction('editor.action.insertCursorBelow'), { category: 'Selection', editorOnly: true });
    cmd('editor.selectNextOccurrence', 'Add Next Occurrence to Selection', 'Ctrl+D', editorAction('editor.action.addSelectionToNextFindMatch'), { category: 'Selection', editorOnly: true });
    cmd('editor.selectAllOccurrences', 'Select All Occurrences', 'Ctrl+Shift+L', editorAction('editor.action.selectHighlights'), { category: 'Selection', editorOnly: true });
    cmd('editor.fold', 'Fold All', 'Ctrl+K Ctrl+0', editorAction('editor.foldAll'), { category: 'View', editorOnly: true });
    cmd('editor.unfold', 'Unfold All', 'Ctrl+K Ctrl+J', editorAction('editor.unfoldAll'), { category: 'View', editorOnly: true });
    cmd('markdown.preview', 'Markdown: Open Preview', 'Ctrl+Shift+V', () => CE.Markdown && CE.Markdown.openPreview(), { category: 'View' });
    cmd('markdown.previewSide', 'Markdown: Open Preview to the Side', 'Ctrl+K V', () => CE.Markdown && CE.Markdown.togglePreviewSide(), { category: 'View' });
    cmd('editor.toggleWordWrap', 'Toggle Word Wrap', 'Alt+Z', () => setSetting('wordWrap', settings.wordWrap === 'on' ? 'off' : 'on'), { category: 'View' });
    cmd('editor.toggleMinimap', 'Toggle Minimap', null, () => setSetting('minimap', !settings.minimap), { category: 'View' });
    cmd('editor.fontBigger', 'Editor Font Zoom In', 'Ctrl+=', () => setSetting('fontSize', Math.min(40, +settings.fontSize + 1)), { category: 'View' });
    cmd('editor.fontSmaller', 'Editor Font Zoom Out', 'Ctrl+-', () => setSetting('fontSize', Math.max(8, +settings.fontSize - 1)), { category: 'View' });
    cmd('editor.fontReset', 'Editor Font Zoom Reset', 'Ctrl+0', () => setSetting('fontSize', DEFAULTS.fontSize), { category: 'View' });
    cmd('editor.changeLanguage', 'Change Language Mode', 'Ctrl+K M', () => pickLanguage(), { category: 'View' });
    cmd('editor.indentation', 'Change Indentation', null, () => pickIndent(), { category: 'View' });
    cmd('editor.trimWhitespace', 'Trim Trailing Whitespace', null, editorAction('editor.action.trimTrailingWhitespace'), { category: 'Edit', editorOnly: true });
    cmd('editor.toggleEol', 'Toggle Line Endings (LF/CRLF)', null, () => { const m = editor.getModel(); if (m) { m.pushEOL(m.getEOL() === '\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF); updateStatus(); renderTabs(); } }, { category: 'View' });
    cmd('view.explorer', 'Show Explorer', 'Ctrl+Shift+E', () => showView('explorer', true), { category: 'View' });
    cmd('view.search', 'Search in Files', 'Ctrl+Shift+F', () => { showView('search', true); const i = $('#search-input'); const sel = editor && editor.getModel() ? editor.getModel().getValueInRange(editor.getSelection()) : ''; if (sel && !sel.includes('\n')) i.value = sel; i.focus(); i.select(); }, { category: 'View' });
    cmd('view.outline', 'Show Outline', null, () => showView('outline', true), { category: 'View' });
    cmd('view.themes', 'Show Themes', null, () => showView('themes', true), { category: 'View' });
    cmd('view.scm', 'Show Source Control', 'Ctrl+Shift+G', () => showView('scm', true), { category: 'View' });
    cmd('view.toggleSidebar', 'Toggle Side Bar', 'Ctrl+B', () => toggleSidebar(), { category: 'View' });
    cmd('view.problems', 'Toggle Problems Panel', 'Ctrl+Shift+M', () => togglePanel(), { category: 'View' });
    cmd('view.welcome', 'Welcome', null, () => openPage('welcome'), { category: 'Help' });
    cmd('view.shortcuts', 'Keyboard Shortcuts', 'Ctrl+K Ctrl+S', () => openPage('shortcuts'), { category: 'Help' });
    cmd('settings.open', 'Open Settings', 'Ctrl+,', () => openPage('settings'), { category: 'Preferences' });
    cmd('theme.pick', 'Color Theme', 'Ctrl+K Ctrl+T', () => pickTheme(), { category: 'Preferences' });
    cmd('theme.openEditor', 'Open Theme Editor', null, () => openPage('theme-editor', { themeId: Themes.current && Themes.current.id }), { category: 'Preferences' });
    cmd('theme.import', 'Import Theme (JSON or VS Code theme)…', null, () => importTheme(), { category: 'Preferences' });
    cmd('appearance.setBackground', 'Set Background Image…', null, () => chooseWallpaper(), { category: 'Appearance' });
    cmd('appearance.removeBackground', 'Remove Background Image', null, () => removeWallpaper(), { category: 'Appearance' });
    cmd('appearance.transparency', 'Panel Transparency…', null, () => pickTransparency(), { category: 'Appearance' });
    cmd('appearance.moreTransparent', 'More Transparent Panels', null, () => { nudgeTransparency(10); }, { category: 'Appearance' });
    cmd('appearance.lessTransparent', 'Less Transparent Panels', null, () => { nudgeTransparency(-10); }, { category: 'Appearance' });
    cmd('appearance.toggleGlass', 'Toggle Glass Effect', null, () => setSetting('glass', !settings.glass), { category: 'Appearance' });
    cmd('theme.export', 'Export Current Theme…', null, () => exportTheme(Themes.current), { category: 'Preferences' });
    cmd('explorer.refresh', 'Refresh Explorer', null, () => Tree.refresh(), { category: 'Explorer' });
    cmd('explorer.collapse', 'Collapse Folders in Explorer', null, () => Tree.collapseAll(), { category: 'Explorer' });
    cmd('rbxts.reload', 'Reload roblox-ts Project Types', null, () => detectProject(true), { category: 'roblox-ts' });
    cmd('luau.insertServices', 'Insert Common Services', null, () => {
      const m = editor.getModel(); if (!m) return;
      const text = 'local Players = game:GetService("Players")\nlocal ReplicatedStorage = game:GetService("ReplicatedStorage")\nlocal RunService = game:GetService("RunService")\n';
      editor.executeEdits('app', [{ range: new monaco.Range(1, 1, 1, 1), text }]);
    }, { category: 'Luau' });
    cmd('app.reload', 'Reload Window', null, async () => { if (anyDirty()) { const ok = await modal({ title: 'Reload with unsaved changes?', message: 'Unsaved changes will be lost.', buttons: [{ label: 'Cancel', value: false }, { label: 'Reload', value: true, primary: true }] }); if (!ok) return; } window.onbeforeunload = null; location.reload(); }, { category: 'Developer' });
    if (window.nativeApp) cmd('app.devtools', 'Toggle Developer Tools', 'Ctrl+Shift+I', () => window.nativeApp.toggleDevTools(), { category: 'Developer', globalOnly: true });
  }

  function cycleTab(dir) {
    if (!tabOrder.length) return;
    const i = tabOrder.indexOf(activeKey);
    activate(tabOrder[(i + dir + tabOrder.length) % tabOrder.length]);
  }

  // ---- key handling ----
  function prettyKey(k) { return isMac ? k.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧') : k; }
  function parseKey(s) {
    const parts = s.split('+');
    let key = parts.pop();
    if (key === '' && s.endsWith('++')) key = '+';
    const mods = new Set(parts.map(p => p.toLowerCase()));
    return { ctrl: mods.has('ctrl'), shift: mods.has('shift'), alt: mods.has('alt'), key: key.toLowerCase() };
  }
  function eventKey(e) {
    let k = e.key;
    if (k === ' ') k = 'space';
    if (/^Arrow/.test(k)) k = k.slice(5);
    if (e.code && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
    if (e.code && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
    if (e.code === 'Equal') k = '=';
    if (e.code === 'Minus') k = '-';
    if (e.code === 'Comma') k = ',';
    if (e.code === 'Slash') k = '/';
    if (e.code === 'Backslash') k = '\\';
    return k.toLowerCase();
  }
  function matches(e, combo) {
    const ctrl = isMac ? e.metaKey : e.ctrlKey;
    return ctrl === combo.ctrl && e.shiftKey === combo.shift && e.altKey === combo.alt && eventKey(e) === combo.key;
  }
  let chordPending = null;
  function setupKeys() {
    const bindings = [];
    for (const c of Object.values(COMMANDS)) {
      for (const k of [c.key, c.alt]) {
        if (!k) continue;
        const parts = k.split(' ');
        bindings.push({ c, first: parseKey(parts[0]), second: parts[1] ? parseKey(parts[1]) : null });
      }
    }
    // Commands Monaco already handles itself when the editor has focus
    const monacoOwned = new Set(['editor.gotoLine', 'editor.gotoSymbol', 'editor.gotoDefinition', 'editor.peekDefinition', 'editor.findReferences', 'editor.rename',
      'editor.undo', 'editor.redo', 'editor.find', 'editor.replace', 'editor.toggleComment', 'editor.blockComment', 'editor.selectAll', 'editor.copyLineDown',
      'editor.moveLineUp', 'editor.moveLineDown', 'editor.addCursorAbove', 'editor.addCursorBelow', 'editor.selectNextOccurrence', 'editor.selectAllOccurrences', 'editor.fold', 'editor.unfold', 'editor.format']);
    window.addEventListener('keydown', (e) => {
      if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return;
      if (QI.open && !e.ctrlKey && !e.metaKey) return;
      if (document.querySelector('.modal-back')) return;
      const inMonaco = !!(e.target && e.target.closest && e.target.closest('.monaco-editor'));
      const inInput = !inMonaco && e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (chordPending) {
        const first = chordPending; chordPending = null;
        const b = bindings.find(b => b.second && b.first === first.first && matches(e, b.second))
          || bindings.find(b => b.second && first.first.key === b.first.key && first.first.ctrl === b.first.ctrl && matches(e, b.second));
        if (b) { e.preventDefault(); e.stopPropagation(); runCommand(b.c.id); }
        return;
      }
      for (const b of bindings) {
        if (!matches(e, b.first)) continue;
        if (inMonaco && monacoOwned.has(b.c.id)) return;
        if (inInput && (b.c.editorOnly || ['ctrl+a', 'ctrl+z', 'ctrl+y'].includes('ctrl+' + b.first.key))) return;
        if (b.c.editorOnly && !inMonaco) continue;
        if (b.second) {
          if (inMonaco) return; // Monaco handles its own chords; ours are registered on the editor too
          e.preventDefault(); e.stopPropagation();
          chordPending = b;
          setTimeout(() => { chordPending = null; }, 1500);
          return;
        }
        e.preventDefault(); e.stopPropagation();
        runCommand(b.c.id);
        return;
      }
      if (e.key === 'Escape') { ctx.hide(); }
    }, true);

    // Chords inside Monaco
    const KM = monaco.KeyMod, KC = monaco.KeyCode;
    const chord = (a, b) => KM.chord(a, b);
    editor.addCommand(chord(KM.CtrlCmd | KC.KeyK, KM.CtrlCmd | KC.KeyO), () => runCommand('file.openFolder'));
    editor.addCommand(chord(KM.CtrlCmd | KC.KeyK, KM.CtrlCmd | KC.KeyT), () => runCommand('theme.pick'));
    editor.addCommand(chord(KM.CtrlCmd | KC.KeyK, KM.CtrlCmd | KC.KeyS), () => runCommand('view.shortcuts'));
    editor.addCommand(chord(KM.CtrlCmd | KC.KeyK, KC.KeyM), () => runCommand('editor.changeLanguage'));
    editor.addCommand(chord(KM.CtrlCmd | KC.KeyK, KC.KeyV), () => runCommand('markdown.previewSide'));
    editor.addCommand(KM.CtrlCmd | KM.Shift | KC.KeyV, () => runCommand('markdown.preview'));
    editor.addCommand(KC.F1, () => runCommand('workbench.commandPalette'));
    editor.addCommand(KM.Shift | KM.Alt | KC.KeyF, () => runCommand('editor.format'));
  }

  // =====================================================================
  // Menus
  // =====================================================================
  const MENUS = [
    ['File', ['file.newFile', 'file.newLuau', 'file.newTS', '-', 'file.openFolder', 'file.openFile', 'recent', '-', 'file.save', 'file.saveAs', 'file.saveAll', 'file.revert', '-', 'settings.open', 'theme.pick', 'theme.openEditor', 'appearance.setBackground', '-', 'editor.close', 'file.closeFolder']],
    ['Edit', ['editor.undo', 'editor.redo', '-', 'editor.find', 'editor.replace', 'view.search', '-', 'editor.toggleComment', 'editor.blockComment', 'editor.format', 'editor.trimWhitespace', '-', 'editor.rename']],
    ['Selection', ['editor.selectAll', 'editor.copyLineDown', 'editor.moveLineUp', 'editor.moveLineDown', '-', 'editor.addCursorAbove', 'editor.addCursorBelow', 'editor.selectNextOccurrence', 'editor.selectAllOccurrences']],
    ['View', ['workbench.commandPalette', '-', 'view.explorer', 'view.search', 'view.outline', 'view.themes', 'view.problems', '-', 'view.toggleSidebar', 'editor.toggleMinimap', 'editor.toggleWordWrap', '-', 'markdown.preview', 'markdown.previewSide', '-', 'editor.fontBigger', 'editor.fontSmaller', 'editor.fontReset', '-', 'editor.fold', 'editor.unfold']],
    ['Go', ['workbench.quickOpen', 'editor.gotoLine', 'editor.gotoSymbol', '-', 'editor.gotoDefinition', 'editor.peekDefinition', 'editor.findReferences', '-', 'editor.nextTab', 'editor.prevTab', 'editor.reopenClosed']],
    ['Help', ['view.welcome', 'view.shortcuts', '-', 'rbxts.reload', 'app.reload', window.nativeApp ? 'app.devtools' : null, '-', 'app.checkUpdates', 'about']]
  ];
  function setupMenubar() {
    const bar = $('#menubar');
    bar.innerHTML = '';
    let openIdx = -1;
    MENUS.forEach(([name, ids], i) => {
      const b = document.createElement('button');
      b.className = 'menu-btn';
      b.textContent = name;
      const open = () => {
        const r = b.getBoundingClientRect();
        $$('.menu-btn', bar).forEach(x => x.classList.remove('open'));
        b.classList.add('open');
        openIdx = i;
        const items = [];
        for (const id of ids) {
          if (id === '-') { items.push('-'); continue; }
          if (!id) continue;
          if (id === 'recent') {
            const rec = store.get('recentFolders', []);
            if (IS_NATIVE && rec.length) for (const p of rec.slice(0, 6)) items.push({ label: 'Open Recent: ' + p.split(/[\\/]/).pop(), run: () => openFolder(p) });
            continue;
          }
          if (id === 'about') { items.push({ label: 'About Umbra', run: () => modal({ title: 'Umbra', message: 'A VS Code-style editor for Luau and roblox-ts, built on Monaco (the editor that powers VS Code).<br><br>Mode: ' + (fs ? fs.label : '') + '<br>Monaco ' + (monaco && monaco.editor ? '0.52' : ''), buttons: [{ label: 'OK', value: true, primary: true }] }) }); continue; }
          const c = COMMANDS[id];
          if (!c) continue;
          items.push({ label: c.title, key: c.key, run: () => runCommand(id), checked: (id === 'editor.toggleMinimap' && settings.minimap) || (id === 'editor.toggleWordWrap' && settings.wordWrap === 'on') });
        }
        ctx.show(r.left, r.bottom + 2, items, { onClose: () => { b.classList.remove('open'); openIdx = -1; } });
      };
      b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); if (openIdx === i) { ctx.hide(); } else open(); });
      b.addEventListener('mouseenter', () => { if (openIdx >= 0 && openIdx !== i) open(); });
      bar.appendChild(b);
    });
  }

  // =====================================================================
  // Sidebar, views, sash, panel
  // =====================================================================
  let currentView = store.get('view', 'explorer');
  function showView(name, focus) {
    const sb = $('#sidebar');
    if (currentView === name && !sb.classList.contains('collapsed') && focus === 'toggle') { toggleSidebar(); return; }
    currentView = name;
    sb.classList.remove('collapsed');
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    $$('.ab-btn[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    if (name === 'outline') scheduleOutline(0);
    if (name === 'themes') renderThemesView();
    if (focus === true && name === 'explorer') $('#explorer-tree').focus();
    CE.emit('view', name);
    store.set('view', name);
    store.set('sidebarHidden', false);
  }
  function toggleSidebar() {
    const sb = $('#sidebar');
    sb.classList.toggle('collapsed');
    const hidden = sb.classList.contains('collapsed');
    $$('.ab-btn[data-view]').forEach(b => b.classList.toggle('active', !hidden && b.dataset.view === currentView));
    store.set('sidebarHidden', hidden);
  }
  function setupSidebar() {
    $$('.ab-btn[data-view]').forEach(b => b.addEventListener('click', () => showView(b.dataset.view, 'toggle')));
    $('#ab-settings').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      ctx.show(r.right + 4, r.top - 120, [
        { label: 'Command Palette…', key: 'Ctrl+Shift+P', run: () => runCommand('workbench.commandPalette') },
        '-',
        { label: 'Settings', key: 'Ctrl+,', run: () => runCommand('settings.open') },
        { label: 'Keyboard Shortcuts', run: () => runCommand('view.shortcuts') },
        '-',
        { label: 'Color Theme', key: 'Ctrl+K Ctrl+T', run: () => runCommand('theme.pick') },
        { label: 'Theme Editor', run: () => runCommand('theme.openEditor') },
        { label: 'Background Image…', run: () => runCommand('appearance.setBackground') },
        { label: 'Panel Transparency…', run: () => runCommand('appearance.transparency') },
        { label: settings.glass ? 'Turn Off Glass Effect' : 'Turn On Glass Effect', run: () => runCommand('appearance.toggleGlass') }
      ]);
    });
    const w = store.get('sidebarWidth', 260);
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
    const sash = $('#sash');
    sash.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sash.classList.add('dragging');
      const startX = e.clientX, startW = $('#sidebar').getBoundingClientRect().width;
      const move = (ev) => {
        const nw = Math.max(170, Math.min(window.innerWidth * 0.7, startW + ev.clientX - startX));
        document.documentElement.style.setProperty('--sidebar-w', nw + 'px');
      };
      const up = () => {
        sash.classList.remove('dragging');
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        store.set('sidebarWidth', Math.round($('#sidebar').getBoundingClientRect().width));
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
    $('[data-cmd]') && $$('[data-cmd]').forEach(b => b.addEventListener('click', () => runCommand(b.dataset.cmd)));
    $('#command-center').addEventListener('click', () => quickOpen(''));
    $('#panel-close').addEventListener('click', () => togglePanel(false));
    showView(currentView);
    if (store.get('sidebarHidden', false)) toggleSidebar();
  }
  function togglePanel(force) {
    const p = $('#panel');
    const show = force != null ? force : !p.classList.contains('visible');
    p.classList.toggle('visible', show);
    if (show) renderProblems();
  }

  // =====================================================================
  // Problems
  // =====================================================================
  function allMarkers() {
    return monaco.editor.getModelMarkers({}).filter(m => m.severity >= monaco.MarkerSeverity.Warning);
  }
  function renderProblems() {
    const markers = allMarkers();
    const errs = markers.filter(m => m.severity === monaco.MarkerSeverity.Error).length;
    const warns = markers.length - errs;
    $('#sb-problems').innerHTML = `<span class="sev-error" style="display:flex">${ICON.error.replace('<svg', '<svg width="14" height="14"')}</span>${errs}<span class="sev-warning" style="display:flex;margin-left:6px">${ICON.warning.replace('<svg', '<svg width="14" height="14"')}</span>${warns}`;
    $('#panel-count').textContent = markers.length;
    if (!$('#panel').classList.contains('visible')) return;
    const byUri = new Map();
    for (const m of markers) { const k = m.resource.toString(); if (!byUri.has(k)) byUri.set(k, []); byUri.get(k).push(m); }
    const list = $('#problems-list');
    if (!markers.length) { list.innerHTML = '<div style="padding:8px 16px;color:var(--muted)">No problems have been detected.</div>'; return; }
    let html = '';
    for (const [uri, ms] of byUri) {
      const d = Array.from(docs.values()).find(x => x.model && x.model.uri.toString() === uri);
      const path = d ? (d.path || d.name) : decodeURIComponent(uri.replace(/^file:\/\/\//, ''));
      const name = path.split('/').pop();
      html += `<div class="tree-row" style="padding-left:8px;font-weight:600"><span class="icon">${fileIcon(name, 'file')}</span><span class="label">${esc(name)}</span><span class="desc">${esc(parentPath(path))}</span><span class="badge-r">${ms.length}</span></div>`;
      ms.sort((a, b) => a.startLineNumber - b.startLineNumber);
      for (const m of ms) {
        const sev = m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning';
        html += `<div class="tree-row problem" style="padding-left:28px" data-uri="${esc(uri)}" data-line="${m.startLineNumber}" data-col="${m.startColumn}"><span class="sev sev-${sev}">${ICON[sev]}</span><span class="label">${esc(m.message.split('\n')[0])}</span><span class="desc">${esc(m.source || m.owner || '')} [Ln ${m.startLineNumber}, Col ${m.startColumn}]</span></div>`;
      }
    }
    list.innerHTML = html;
  }
  function setupProblems() {
    $('#problems-list').addEventListener('click', async (e) => {
      const row = e.target.closest('.problem');
      if (!row) return;
      const uri = row.dataset.uri;
      const reveal = { line: +row.dataset.line, col: +row.dataset.col };
      const d = Array.from(docs.values()).find(x => x.model && x.model.uri.toString() === uri);
      if (d) { activate(d.key); revealRange(reveal); return; }
      if (uri.startsWith('file:///')) {
        const n = await Tree.resolve(decodeURIComponent(uri.slice(8)));
        if (n) openNode(n, { reveal });
      }
    });
    $('#sb-problems').addEventListener('click', () => togglePanel());
    monaco.editor.onDidChangeMarkers(debounce(() => renderProblems(), 150));
    renderProblems();
  }

  // =====================================================================
  // Status bar
  // =====================================================================
  function updateStatus() {
    if (!editor) return;
    const d = docs.get(activeKey);
    const m = d && d.model;
    const folderLabel = fs && fs.root ? fs.root.name : 'No Folder';
    $('#sb-folder').innerHTML = `${ICON.remote.replace('<svg', '<svg width="14" height="14"')}<span>${esc(folderLabel)}</span>`;
    $('#command-center-label').textContent = fs && fs.root ? fs.root.name : 'Umbra';
    $('#sb-mode').textContent = fs ? (fs.kind === 'readonly' ? '⚠ Read-only (use Chrome/Edge or the desktop app to save)' : '') : '';
    if (m) {
      const pos = editor.getPosition() || { lineNumber: 1, column: 1 };
      const sel = editor.getSelection();
      const selLen = sel && !sel.isEmpty() ? m.getValueInRange(sel).length : 0;
      $('#sb-cursor').textContent = `Ln ${pos.lineNumber}, Col ${pos.column}${selLen ? ` (${selLen} selected)` : ''}`;
      const o = m.getOptions();
      $('#sb-indent').textContent = (o.insertSpaces ? 'Spaces: ' : 'Tab Size: ') + o.tabSize;
      $('#sb-eol').textContent = m.getEOL() === '\n' ? 'LF' : 'CRLF';
      $('#sb-encoding').textContent = 'UTF-8';
      const lang = m.getLanguageId();
      $('#sb-language').textContent = languageName(lang);
      const st = CE.rbxtsState;
      $('#sb-rbxts').textContent = lang === 'typescript' && st ? (st.mode === 'project' ? '✓ @rbxts types' : 'Built-in Roblox types') : '';
    } else {
      ['#sb-cursor', '#sb-indent', '#sb-eol', '#sb-language', '#sb-rbxts', '#sb-encoding'].forEach(s => { $(s).textContent = ''; });
    }
    $('#sb-theme').innerHTML = Themes.current ? `${ICON.palette.replace('<svg', '<svg width="13" height="13"')}${esc(Themes.current.name)}` : '';
  }
  function setupStatus() {
    $('#sb-folder').addEventListener('click', () => fs && fs.root ? quickOpen('') : runCommand('file.openFolder'));
    $('#sb-cursor').addEventListener('click', () => quickOpen(':'));
    $('#sb-indent').addEventListener('click', pickIndent);
    $('#sb-eol').addEventListener('click', () => runCommand('editor.toggleEol'));
    $('#sb-language').addEventListener('click', pickLanguage);
    $('#sb-theme').addEventListener('click', pickTheme);
    $('#sb-rbxts').addEventListener('click', () => {
      const st = CE.rbxtsState;
      modal({
        title: 'roblox-ts typings',
        message: st.mode === 'project'
          ? 'Using the real <b>@rbxts</b> type definitions from this project\'s <code>node_modules</code>, with full type checking.'
          : 'Using the editor\'s <b>built-in</b> Roblox typings (common classes, services, datatypes and enums).<br><br>For complete types, open a roblox-ts project folder after running <code>npm install</code> — the editor loads <code>node_modules/@rbxts</code> automatically.',
        buttons: [{ label: 'Reload Types', value: 'reload' }, { label: 'OK', value: true, primary: true }]
      }).then(v => { if (v === 'reload') detectProject(true); });
    });
  }

  // =====================================================================
  // Outline
  // =====================================================================
  const SYMBOL_STYLE = {
    function: ['ƒ', '#B180D7'], method: ['ƒ', '#B180D7'], variable: ['x', '#75BEFF'], type: ['T', '#EE9D28'], class: ['C', '#EE9D28'],
    interface: ['I', '#75BEFF'], enum: ['E', '#EE9D28'], property: ['p', '#75BEFF'], module: ['{}', '#CBCB41'], const: ['c', '#75BEFF'], let: ['x', '#75BEFF']
  };
  const symIcon = (kind) => { const s = SYMBOL_STYLE[kind] || ['•', '#999']; return `<span style="color:${s[1]};font-weight:700;font-family:var(--mono-font);font-size:12px">${s[0]}</span>`; };
  let outlineTimer = null;
  function scheduleOutline(ms) {
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(renderOutline, ms == null ? 500 : ms);
  }
  async function renderOutline() {
    if (currentView !== 'outline' || $('#sidebar').classList.contains('collapsed')) return;
    const el = $('#outline-tree');
    const d = docs.get(activeKey);
    if (!d || !d.model) { el.innerHTML = '<div class="view-empty hint">No symbols — open a Luau or TypeScript file.</div>'; return; }
    const m = d.model;
    let items = [];
    if (m.getLanguageId() === 'luau') {
      const walk = (list, depth) => { for (const s of list) { items.push({ name: s.name, kind: s.kind, line: s.sel.line + 1, col: s.sel.col + 1, depth }); walk(s.children || [], depth + 1); } };
      walk(CE.luauAnalysis(m).symbols, 0);
    } else if (m.getLanguageId() === 'typescript' || m.getLanguageId() === 'javascript') {
      try {
        const getter = m.getLanguageId() === 'typescript' ? await monaco.languages.typescript.getTypeScriptWorker() : await monaco.languages.typescript.getJavaScriptWorker();
        const w = await getter(m.uri);
        const tree = await w.getNavigationTree(m.uri.toString());
        const walk = (node, depth) => {
          for (const c of node.childItems || []) {
            if (c.kind === 'alias') continue;
            const pos = m.getPositionAt((c.nameSpan || c.spans[0]).start);
            items.push({ name: c.text, kind: c.kind, line: pos.lineNumber, col: pos.column, depth });
            if (c.kind !== 'function' || depth < 1) walk(c, depth + 1);
          }
        };
        if (tree) walk(tree, 0);
      } catch (e) { items = []; }
    }
    if (d !== docs.get(activeKey)) return;
    if (!items.length) { el.innerHTML = '<div class="view-empty hint">No symbols found in this file.</div>'; return; }
    el.innerHTML = items.map(s => `<div class="tree-row" style="padding-left:${12 + s.depth * 14}px" data-line="${s.line}" data-col="${s.col}"><span class="icon">${symIcon(s.kind)}</span><span class="label">${esc(s.name)}</span><span class="desc">${s.line}</span></div>`).join('');
  }
  function setupOutline() {
    $('#outline-tree').addEventListener('click', (e) => {
      const r = e.target.closest('.tree-row');
      if (r) revealRange({ line: +r.dataset.line, col: +r.dataset.col });
    });
  }

  // =====================================================================
  // Search in files
  // =====================================================================
  const TEXT_SKIP_EXT = new Set([...IMAGE_EXT, ...BINARY_EXT, 'lock']);
  let searchToken = 0;
  let lastSearch = null;
  function buildRegex() {
    const q = $('#search-input').value;
    if (!q) return null;
    const cs = $('#search-case').classList.contains('on');
    const ww = $('#search-word').classList.contains('on');
    const rx = $('#search-regex').classList.contains('on');
    let src = rx ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (ww) src = '\\b' + src + '\\b';
    try { return new RegExp(src, 'g' + (cs ? '' : 'i') + 'm'); } catch (e) { return { error: e.message }; }
  }
  async function runSearch() {
    const token = ++searchToken;
    const results = $('#search-results');
    const summary = $('#search-summary');
    const re = buildRegex();
    if (!re) { results.innerHTML = ''; summary.textContent = ''; lastSearch = null; return; }
    if (re.error) { summary.textContent = 'Invalid regular expression: ' + re.error; results.innerHTML = ''; return; }
    if (!fs || !fs.root) {
      summary.textContent = 'Searching open files only — open a folder to search a project.';
    }
    const include = $('#search-include').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const files = fs && fs.root ? await Index.get() : [];
    const openDocs = Array.from(docs.values()).filter(d => d.model);
    const targets = [];
    const seen = new Set();
    for (const d of openDocs) { const key = d.path || d.key; seen.add(key); targets.push({ name: d.name, path: d.path || d.name, doc: d }); }
    for (const f of files) if (!seen.has(f.path)) targets.push({ name: f.name, path: f.path, node: f });
    let total = 0, fileCount = 0;
    const groups = [];
    results.innerHTML = '';
    summary.textContent = 'Searching…';
    const MAX = 5000;
    for (const t of targets) {
      if (token !== searchToken) return;
      if (TEXT_SKIP_EXT.has(extOf(t.name))) continue;
      if (include.length && !include.some(i => t.path.toLowerCase().includes(i))) continue;
      let text;
      try { text = t.doc ? t.doc.model.getValue() : await fs.readFile(t.node); } catch (e) { continue; }
      if (text.length > 3 * 1024 * 1024 || text.indexOf('\u0000') >= 0) continue;
      re.lastIndex = 0;
      const matches = [];
      let m;
      const lineStarts = [0];
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
      const lineOf = (off) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= off) lo = mid; else hi = mid - 1; } return lo; };
      while ((m = re.exec(text))) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        const ln = lineOf(m.index);
        const ls = lineStarts[ln];
        const le = ln + 1 < lineStarts.length ? lineStarts[ln + 1] - 1 : text.length;
        const lineText = text.slice(ls, le).replace(/\r$/, '');
        matches.push({ line: ln + 1, col: m.index - ls + 1, len: m[0].length, lineText });
        if (matches.length > 1000) break;
      }
      if (!matches.length) continue;
      total += matches.length; fileCount++;
      groups.push({ t, matches, text });
      appendSearchGroup(results, t, matches);
      summary.textContent = `${total} result${total === 1 ? '' : 's'} in ${fileCount} file${fileCount === 1 ? '' : 's'}…`;
      if (total > MAX) break;
      if (fileCount % 20 === 0) await new Promise(r => setTimeout(r, 0));
    }
    if (token !== searchToken) return;
    summary.textContent = total ? `${total}${total > MAX ? '+' : ''} result${total === 1 ? '' : 's'} in ${fileCount} file${fileCount === 1 ? '' : 's'}` : 'No results found.';
    lastSearch = { re, groups };
  }
  function appendSearchGroup(container, t, matches) {
    const head = document.createElement('div');
    head.className = 'tree-row expanded';
    head.style.paddingLeft = '4px';
    head.innerHTML = `<span class="twistie">${ICON.chevron}</span><span class="icon">${fileIcon(t.name, 'file')}</span><span class="label">${esc(t.name)}</span><span class="desc">${esc(parentPath(t.path))}</span><span class="badge-r">${matches.length}</span>`;
    const body = document.createElement('div');
    for (const mt of matches) {
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = '34px';
      const start = Math.max(0, mt.col - 1 - 30);
      const pre = (start > 0 ? '…' : '') + mt.lineText.slice(start, mt.col - 1).replace(/^\s+/, '');
      const hit = mt.lineText.substr(mt.col - 1, mt.len);
      const post = mt.lineText.slice(mt.col - 1 + mt.len, mt.col - 1 + mt.len + 120);
      row.innerHTML = `<span class="match-preview">${esc(pre)}<mark>${esc(hit)}</mark>${esc(post)}</span>`;
      row.title = `Line ${mt.line}`;
      row.onclick = async () => {
        const reveal = { line: mt.line, col: mt.col, endLine: mt.line, endCol: mt.col + mt.len };
        if (t.doc && docs.has(t.doc.key)) { activate(t.doc.key); revealRange(reveal); }
        else if (t.node) openNode(t.node, { reveal });
      };
      body.appendChild(row);
    }
    head.onclick = () => { head.classList.toggle('expanded'); body.style.display = head.classList.contains('expanded') ? '' : 'none'; };
    container.appendChild(head);
    container.appendChild(body);
  }
  async function replaceAll() {
    if (!lastSearch || !lastSearch.groups.length) { toast('Search for something first.'); return; }
    const rep = $('#replace-input').value;
    const n = lastSearch.groups.reduce((a, g) => a + g.matches.length, 0);
    const ok = await modal({ title: `Replace ${n} occurrence${n === 1 ? '' : 's'} across ${lastSearch.groups.length} file${lastSearch.groups.length === 1 ? '' : 's'} with "${rep}"?`, message: 'Open files are changed in the editor (you can undo there). Files that are not open are written to disk immediately.', buttons: [{ label: 'Cancel', value: false }, { label: 'Replace All', value: true, primary: true }] });
    if (!ok) return;
    let changed = 0;
    for (const g of lastSearch.groups) {
      const re = new RegExp(lastSearch.re.source, lastSearch.re.flags);
      const d = g.t.doc && docs.has(g.t.doc.key) ? g.t.doc : Array.from(docs.values()).find(x => x.path === g.t.path && x.model);
      try {
        if (d) {
          const out = d.model.getValue().replace(re, rep);
          d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: out }], () => null);
        } else if (g.t.node && !fs.readOnly) {
          const text = await fs.readFile(g.t.node);
          await fs.writeFile(g.t.node, text.replace(re, rep));
        }
        changed++;
      } catch (e) { toast('Could not replace in ' + esc(g.t.name) + ': ' + esc(e.message || e), 'error'); }
    }
    toast(`Replaced in ${changed} file${changed === 1 ? '' : 's'}.`);
    runSearch();
  }
  function setupSearch() {
    const run = debounce(runSearch, 300);
    $('#search-input').addEventListener('input', run);
    $('#search-include').addEventListener('input', run);
    $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } });
    for (const id of ['search-case', 'search-word', 'search-regex']) $('#' + id).addEventListener('click', (e) => { e.currentTarget.classList.toggle('on'); runSearch(); });
    $('#replace-all').addEventListener('click', replaceAll);
    $('#search-clear').addEventListener('click', () => { $('#search-input').value = ''; $('#replace-input').value = ''; runSearch(); });
  }

  // =====================================================================
  // Folder handling, roblox-ts project detection
  // =====================================================================
  async function openFolder(absPath) {
    let root;
    try { root = await fs.openFolder(absPath); }
    catch (e) { if (e && e.name !== 'AbortError') toast('Could not open folder: ' + esc(e.message || e), 'error'); return; }
    if (!root) return;
    await useRoot(root);
  }

  let activeRoot = null;
  async function useRoot(root, restoreTabs) {
    // close file tabs from the old folder
    if (activeRoot && root !== activeRoot) {
      const ok = await closeMany(tabOrder.filter(k => { const d = docs.get(k); return d && d.kind === 'file' && !(d.node && d.node.external); }));
      if (!ok) { fs.root = activeRoot; return; }
    }
    for (const uri of projectModels) { const m = monaco.editor.getModel(monaco.Uri.parse(uri)); if (m && !Array.from(docs.values()).some(d => d.model === m)) m.dispose(); }
    projectModels.clear();
    activeRoot = root;
    Tree.reset();
    Index.invalidate();
    showView('explorer');
    await Tree.render();
    updateStatus();
    if (fs.kind === 'native' && root.abs) {
      const rec = store.get('recentFolders', []).filter(p => p !== root.abs);
      rec.unshift(root.abs);
      store.set('recentFolders', rec.slice(0, 10));
    }
    document.title = root.name + ' — Umbra';
    if (restoreTabs) await restoreFileTabs(restoreTabs);
    scheduleSession();
    detectProject(false);
    CE.emit('folder', root);
    if (activeKey == null || activeKey === 'page:welcome') renderWelcome();
  }

  async function closeFolder() {
    if (!fs || !fs.root) return;
    const ok = await closeMany(tabOrder.filter(k => { const d = docs.get(k); return d && d.kind === 'file' && !(d.node && d.node.external); }));
    if (!ok) return;
    for (const uri of projectModels) { const m = monaco.editor.getModel(monaco.Uri.parse(uri)); if (m) m.dispose(); }
    projectModels.clear();
    fs.root = null;
    activeRoot = null;
    Tree.reset(); Index.invalidate();
    try { localStorage.removeItem('ce.lastFolder.native'); } catch (e) { /* */ }
    await CE.idb.set('lastFolder', null);
    CE.rbxtsUseBuiltin(settings.tsTypeCheck);
    Tree.render(); updateStatus(); scheduleSession();
    CE.emit('folder', null);
    if (!activeKey) renderWelcome();
  }

  async function openSingleFile() {
    try {
      const res = await fs.openFile();
      if (!res) return;
      // If the file is inside the open folder (native), open it as a folder file
      if (fs.root && res.node.abs && fs.root.abs && res.node.abs.toLowerCase().startsWith(fs.root.abs.toLowerCase())) {
        const rel = res.node.abs.slice(fs.root.abs.length + 1).split(/[\\/]/).join('/');
        const n = await Tree.resolve(rel);
        if (n) { openNode(n); return; }
      }
      openNode(res.node, { text: res.text });
    } catch (e) { if (e && e.name !== 'AbortError') toast('Could not open file: ' + esc(e.message || e), 'error'); }
  }

  /** JSON with comments and trailing commas (tsconfig.json, Rojo project files, .luaurc) -> plain JSON */
  function stripJsonc(text) {
    const STR = /("(?:[^"\\\n]|\\.)*")/.source;
    return String(text == null ? '' : text).replace(/^﻿/, '')
      .replace(new RegExp(STR + '|\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/', 'g'), (m, s) => s || '')
      .replace(new RegExp(STR + '|,(?=\\s*[}\\]])', 'g'), (m, s) => s || '');
  }
  CE.stripJsonc = stripJsonc;
  CE.parseJsonc = (text) => JSON.parse(stripJsonc(text));

  let detectToken = 0;
  async function detectProject(manual) {
    const token = ++detectToken;
    if (!fs || !fs.root) { CE.rbxtsUseBuiltin(settings.tsTypeCheck); return; }
    try {
      const rootKids = await Tree.list(fs.root);
      const nm = rootKids.find(k => k.name === 'node_modules' && k.kind === 'directory');
      const tsconfigNode = rootKids.find(k => k.name === 'tsconfig.json');
      let tsconfig = null;
      if (tsconfigNode) { try { tsconfig = JSON.parse(stripJsonc(await fs.readFile(tsconfigNode))); } catch (e) { tsconfig = null; } }
      const scopes = [];
      if (nm) for (const k of await fs.readDir(nm)) if (k.kind === 'directory' && ['@rbxts', '@flamework', '@rbxts-js', '@rbxutil'].includes(k.name)) scopes.push(k);
      const isRbxts = scopes.some(s => s.name === '@rbxts');
      if (!isRbxts) {
        CE.rbxtsUseBuiltin(settings.tsTypeCheck);
        if (manual) toast(tsconfigNode ? 'No <code>node_modules/@rbxts</code> found. Run <b>npm install</b> in the project, then reload types.' : 'Using built-in Roblox typings (no roblox-ts project here).', 'warn', 6000);
        updateStatus();
        await preloadProjectSources(token);
        return;
      }
      const files = [];
      let total = 0;
      const walk = async (dir, rel, depth) => {
        if (depth > 8 || files.length > 4000 || total > 60e6) return;
        let kids;
        try { kids = await fs.readDir(dir); } catch (e) { return; }
        for (const k of kids) {
          if (token !== detectToken) return;
          const p = rel + '/' + k.name;
          if (k.kind === 'directory') { if (k.name !== 'node_modules' && !k.name.startsWith('.')) await walk(k, p, depth + 1); continue; }
          if (/\.d\.ts$/.test(k.name) || (k.name === 'package.json' && depth <= 1)) {
            try { const content = await fs.readFile(k); total += content.length; files.push({ path: 'node_modules' + p, content }); } catch (e) { /* skip */ }
          }
        }
      };
      for (const scope of scopes) {
        for (const pkg of await fs.readDir(scope)) if (pkg.kind === 'directory') await walk(pkg, '/' + scope.name + '/' + pkg.name, 0);
      }
      if (token !== detectToken) return;
      await CE.rbxtsUseProject(files, tsconfig);
      updateStatus();
      toast(`roblox-ts project detected — loaded <b>${files.length}</b> type files from node_modules/@rbxts.`, '', 4500);
      await preloadProjectSources(token);
    } catch (e) {
      console.error(e);
      CE.rbxtsUseBuiltin(settings.tsTypeCheck);
    }
  }

  /** Create models for the project's .ts/.tsx files so imports between files resolve. */
  async function preloadProjectSources(token) {
    const files = await Index.get();
    const ts = files.filter(f => /\.(ts|tsx)$/.test(f.name) && !/\.d\.ts$/.test(f.name) && !/^(out|include)\//.test(f.path)).slice(0, 400);
    const dts = files.filter(f => /\.d\.ts$/.test(f.name) && !/^(node_modules|out)\//.test(f.path)).slice(0, 100);
    for (const f of [...dts, ...ts]) {
      if (token !== detectToken) return;
      const uri = uriForPath(f.path);
      if (monaco.editor.getModel(uri)) continue;
      try {
        const text = await fs.readFile(f);
        if (text.length > 400000) continue;
        if (token !== detectToken) return;
        monaco.editor.createModel(text, 'typescript', uri);
        projectModels.add(uri.toString());
      } catch (e) { /* skip */ }
    }
  }

  // =====================================================================
  // Session persistence
  // =====================================================================
  const scheduleSession = debounce(saveSession, 400);
  function saveSession() {
    if (!editor) return;
    saveViewState();
    const tabs = [];
    for (const k of tabOrder) {
      const d = docs.get(k);
      if (!d) continue;
      if (d.kind === 'file' && !(d.node && d.node.external)) tabs.push({ t: 'file', path: d.path, vs: d.viewState || null });
      else if (d.kind === 'untitled') tabs.push({ t: 'untitled', name: d.name, lang: d.model.getLanguageId(), text: d.model.getValue().slice(0, 500000), vs: d.viewState || null });
      else if (d.kind === 'page' && d.page !== 'welcome' && !(CE.pages && CE.pages[d.page] && CE.pages[d.page].transient)) tabs.push({ t: 'page', page: d.page });
    }
    const a = docs.get(activeKey);
    store.set('session', {
      tabs,
      active: a ? (a.kind === 'file' ? 'file:' + a.path : a.kind === 'untitled' ? 'untitled:' + a.name : a.key) : null,
      expanded: Array.from(Tree.expanded)
    });
  }
  async function restoreFileTabs(session) {
    for (const t of session.tabs || []) {
      if (t.t !== 'file') continue;
      const n = await Tree.resolve(t.path);
      if (!n) continue;
      const d = await openNode(n, { focus: false });
      if (d && t.vs) d.viewState = t.vs;
    }
    if (session.expanded) { for (const p of session.expanded) Tree.expanded.add(p); Tree.render(); }
    // put tabs back in their saved order
    const orderKey = (d) => d.kind === 'file' ? 't:file:' + d.path : d.kind === 'untitled' ? 't:untitled:' + d.name : 't:' + d.key;
    const saved = (session.tabs || []).map(t => t.t === 'file' ? 't:file:' + t.path : t.t === 'untitled' ? 't:untitled:' + t.name : 't:page:' + t.page);
    const rank = (k) => { const d = docs.get(k); const i = d ? saved.indexOf(orderKey(d)) : -1; return i < 0 ? 1e6 : i; };
    tabOrder.sort((a, b) => rank(a) - rank(b));
    renderTabs();
    const target = session.active && Array.from(docs.values()).find(d => (d.kind === 'file' && 'file:' + d.path === session.active) || (d.kind === 'untitled' && 'untitled:' + d.name === session.active) || d.key === session.active);
    if (target) activate(target.key);
  }
  function restoreUntitled(session) {
    for (const t of session.tabs || []) {
      if (t.t === 'untitled') {
        const d = newUntitled(t.lang, t.text);
        if (t.vs) d.viewState = t.vs;
        const num = parseInt(String(t.name).replace(/\D+/g, ''), 10);
        if (num) untitledCounter = Math.max(untitledCounter, num);
      } else if (t.t === 'page') openPage(t.page);
    }
  }

  // =====================================================================
  // Pages: welcome, settings, shortcuts
  // =====================================================================
  let lastFolderInfo = null;
  const SAMPLE = 'local Players = game:GetService("Players")\n\nPlayers.PlayerAdded:Connect(function(p)\n\tprint("Hi", p.Name, 42)\nend)';
  function miniPreview(t) {
    const s = t.syntax;
    const c = (k, txt) => `<span style="color:${s[k]}">${esc(txt)}</span>`;
    return `${c('keyword', 'local')} ${c('variable', 'Players')} ${c('operator', '=')} ${c('builtin', 'game')}:${c('function', 'GetService')}(${c('string', '"Players"')})\n${c('comment', '-- greet players')}\n${c('control', 'if')} ${c('variable', 'ok')} ${c('control', 'then')} ${c('function', 'print')}(${c('number', '42')}) ${c('control', 'end')}`;
  }
  function renderWelcome() {
    const pg = $('#page-welcome');
    if (!pg.classList.contains('visible')) return;
    const cur = Themes.current ? Themes.current.id : '';
    const rec = IS_NATIVE ? store.get('recentFolders', []) : [];
    const link = (cmdId, icon, label) => `<div class="link" data-cmd="${cmdId}">${icon}<span>${esc(label)}</span></div>`;
    const themes = Themes.all().slice(0, 12);
    let recentHTML = '';
    if (lastFolderInfo && (!fs.root)) recentHTML += `<div class="link" data-reopen="1">${ICON.history}<span>Reopen <b>${esc(lastFolderInfo.name)}</b></span></div>`;
    for (const p of rec.slice(0, 6)) if (!fs.root || p !== fs.root.abs) recentHTML += `<div class="link" data-recent="${esc(p)}">${ICON.openFolder}<span>${esc(p.split(/[\\/]/).pop())}</span><span class="muted" style="font-size:12px">${esc(p)}</span></div>`;
    pg.innerHTML = `<div class="welcome">
      <h1>Umbra<small>Luau &amp; roblox-ts editing, VS Code style</small></h1>
      <div>
        <h2>Start</h2>
        ${link('file.newLuau', ICON.newFile, 'New Luau File…')}
        ${link('file.newTS', ICON.newFile, 'New roblox-ts File…')}
        ${link('file.openFolder', ICON.openFolder, 'Open Folder…')}
        ${link('file.openFile', ICON.file, 'Open File…')}
        ${recentHTML ? `<h2 style="margin-top:22px">Recent</h2>${recentHTML}` : ''}
        <h2 style="margin-top:22px">Learn</h2>
        ${link('workbench.commandPalette', ICON.search, 'Show All Commands  (Ctrl+Shift+P)')}
        ${link('view.shortcuts', ICON.keyboard, 'Keyboard Shortcuts')}
        ${link('settings.open', ICON.gear, 'Settings')}
        ${fs && fs.kind === 'readonly' ? '<p class="muted" style="margin-top:16px;line-height:1.5">⚠ This browser can only open folders read-only. Use Chrome or Edge (or the desktop app via <b>Start Umbra.bat</b>) to save files.</p>' : ''}
        ${fs && fs.kind === 'browser' ? '<p class="muted" style="margin-top:16px;line-height:1.5;font-size:12px">Running in the browser. For the full desktop app (recycle-bin deletes, no permission prompts), run <b>Start Umbra.bat</b>.</p>' : ''}
      </div>
      <div>
        <h2>Pick a theme</h2>
        <div class="theme-grid">${themes.map(t => `<div class="theme-tile${t.id === cur ? ' active' : ''}" data-theme="${esc(t.id)}"><div class="prev" style="background:${t.ui.editor};color:${t.ui.editorFg}">${miniPreview(t)}</div><div class="nm">${esc(t.name)}</div></div>`).join('')}</div>
        <div style="margin-top:12px">${link('theme.openEditor', ICON.edit, 'Customize in the Theme Editor…')}${link('theme.pick', ICON.palette, 'Browse all themes  (Ctrl+K Ctrl+T)')}</div>
      </div>
      <div class="wide">
        <h2>Roblox tips</h2>
        <div class="shortcut-list">
          <span>${scriptIcon('#4FA3FF', 'S')}</span><span><code>name.server.luau</code> → Script &nbsp;·&nbsp; <code>name.client.luau</code> → LocalScript &nbsp;·&nbsp; <code>name.luau</code> → ModuleScript (Rojo naming)</span>
          <span>${badgeIcon('TS', '#3178C6')}</span><span>Open a roblox-ts project (after <code>npm install</code>) and the real <code>@rbxts</code> types load automatically.</span>
          <span>${ICON.palette}</span><span>Click a <code>Color3.fromRGB(…)</code> swatch in Luau to pick a color visually.</span>
          <span>${ICON.newFile}</span><span>Type <code>class</code>, <code>datastore</code>, <code>leaderstats</code>, <code>remote</code> or <code>tween</code> and press Tab for snippets.</span>
        </div>
      </div>
    </div>`;
    $$('[data-cmd]', pg).forEach(el => el.onclick = () => runCommand(el.dataset.cmd));
    $$('[data-theme]', pg).forEach(el => el.onclick = () => Themes.select(el.dataset.theme));
    $$('[data-recent]', pg).forEach(el => el.onclick = () => openFolder(el.dataset.recent));
    const re = $('[data-reopen]', pg);
    if (re) re.onclick = reopenLastFolder;
  }

  async function reopenLastFolder() {
    if (!lastFolderInfo) return;
    try {
      const root = await fs.restore(lastFolderInfo);
      if (root) { lastFolderInfo = null; await useRoot(root, settings.restoreSession ? store.get('session', null) : null); }
    } catch (e) { toast('Could not reopen folder: ' + esc(e.message || e), 'error'); }
  }

  function renderSettings() {
    const pg = $('#page-settings');
    const control = (s) => {
      const v = settings[s.key];
      if (s.type === 'bool') return `<button class="switch${v ? ' on' : ''}" data-key="${s.key}" role="switch" aria-checked="${!!v}"></button>`;
      if (s.type === 'number') return `<input class="field" type="number" min="${s.min}" max="${s.max}" data-key="${s.key}" value="${esc(v)}" style="width:90px">`;
      if (s.type === 'text') return `<input class="field" type="text" data-key="${s.key}" value="${esc(v)}">`;
      if (s.type === 'select') return `<select class="field" data-key="${s.key}">${s.options.map(o => `<option value="${esc(o)}"${String(o) === String(v) ? ' selected' : ''}>${esc((s.labels && s.labels[o]) || o)}</option>`).join('')}</select>`;
      if (s.type === 'range') return `<input class="range" type="range" min="${s.min}" max="${s.max}" data-key="${s.key}" value="${esc(v)}"><span class="range-val">${esc(v)}${s.unit || ''}</span>`;
      if (s.type === 'action') return `<button class="btn" data-action="${s.key}">${esc(s.label)}</button>`;
      if (s.type === 'mcpPanel') return `<div id="mcp-settings" class="mcp-settings"></div>`;
      if (s.type === 'updatePanel') return `<div id="update-settings" class="upd-settings"></div>`;
      if (s.type === 'robloxApiPanel') return `<div id="roblox-api-settings"></div>`;
      if (s.type === 'luauLspPanel') return `<div id="luau-lsp-settings"></div>`;
      if (s.type === 'wallpaperPicker') return `<div class="wp-picker">${wallpaperUrl ? `<div class="wp-thumb" style="background-image:url('${wallpaperUrl}')"></div>` : '<div class="wp-thumb empty">No image</div>'}<button class="btn primary" data-wp="choose">${wallpaperUrl ? 'Change…' : 'Choose Image…'}</button>${wallpaperUrl ? '<button class="btn" data-wp="remove">Remove</button>' : ''}</div>`;
      if (s.type === 'theme') return `<select class="field" data-key="${s.key}">${Themes.all().map(t => `<option value="${esc(t.id)}"${t.id === v ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`;
      return '';
    };
    pg.innerHTML = `<div class="settings"><h1>Settings</h1><div class="sub">Changes apply immediately and are saved automatically.</div>
      ${SETTINGS_SCHEMA.map(([group, items]) => `<h2>${esc(group)}</h2>${items.map(s => `<div class="setting"><div><div class="t">${esc(s.title)}</div>${s.desc ? `<div class="d">${esc(s.desc)}</div>` : ''}</div><div class="ctl">${control(s)}</div></div>`).join('')}`).join('')}
      <h2>Reset</h2><div class="setting"><div><div class="t">Restore Defaults</div><div class="d">Reset all settings (themes you created are kept).</div></div><div class="ctl"><button class="btn" id="settings-reset">Reset Settings</button></div></div>
    </div>`;
    $$('.switch', pg).forEach(el => el.onclick = () => { const k = el.dataset.key; setSetting(k, !settings[k]); el.classList.toggle('on', !!settings[k]); });
    $$('input.range', pg).forEach(el => {
      el.oninput = () => {
        const s = SETTINGS_SCHEMA.flatMap(g => g[1]).find(x => x.key === el.dataset.key);
        el.nextElementSibling.textContent = el.value + (s.unit || '');
        setSetting(el.dataset.key, +el.value);
      };
    });
    if (CE.renderMcpSettings && $('#mcp-settings', pg)) CE.renderMcpSettings($('#mcp-settings', pg));
    if (CE.renderUpdateSettings && $('#update-settings', pg)) CE.renderUpdateSettings($('#update-settings', pg));
    if (CE.renderRobloxApiSettings && $('#roblox-api-settings', pg)) CE.renderRobloxApiSettings($('#roblox-api-settings', pg));
    if (CE.renderLuauLspSettings && $('#luau-lsp-settings', pg)) CE.renderLuauLspSettings($('#luau-lsp-settings', pg));
    $$('[data-wp]', pg).forEach(el => el.onclick = () => el.dataset.wp === 'choose' ? chooseWallpaper() : removeWallpaper());
    $$('[data-action]', pg).forEach(el => { const s = SETTINGS_SCHEMA.flatMap(g => g[1]).find(x => x.key === el.dataset.action); el.onclick = () => s.run(); });
    $$('input.field, select.field', pg).forEach(el => el.onchange = () => {
      const k = el.dataset.key;
      const s = SETTINGS_SCHEMA.flatMap(g => g[1]).find(x => x.key === k);
      let v = el.value;
      if (s.type === 'number' || (s.type === 'select' && typeof s.options[0] === 'number')) v = +v;
      setSetting(k, v);
    });
    $('#settings-reset', pg).onclick = async () => {
      const ok = await modal({ title: 'Reset all settings to defaults?', buttons: [{ label: 'Cancel', value: false }, { label: 'Reset', value: true, primary: true }] });
      if (!ok) return;
      Object.assign(settings, DEFAULTS);
      saveSettings();
      applySettings('tabSize'); applySettings('theme'); applySettings('luauDiagnostics'); applySettings('glass');
      renderSettings();
    };
  }

  function renderShortcuts() {
    const pg = $('#page-shortcuts');
    const rows = Object.values(COMMANDS).filter(c => c.key).sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.title.localeCompare(b.title));
    const kbd = (k) => k.split(' ').map(ch => ch.split('+').map(x => `<kbd>${esc(prettyKey(x + '+').slice(0, -1) || x)}</kbd>`).join('+')).join(' ');
    pg.innerHTML = `<div class="shortcuts"><h1>Keyboard Shortcuts</h1>
      <p class="muted" style="color:var(--muted);line-height:1.5">In a browser tab, Ctrl+N, Ctrl+W and Ctrl+Tab are reserved by the browser — use <kbd>Alt</kbd>+<kbd>N</kbd>, <kbd>Alt</kbd>+<kbd>W</kbd> and <kbd>Ctrl</kbd>+<kbd>PageDown</kbd>. All shortcuts work in the desktop app.</p>
      <table>${rows.map(c => `<tr><td>${esc((c.category ? c.category + ': ' : '') + c.title)}</td><td style="text-align:right;white-space:nowrap">${kbd(c.key)}${c.alt ? ' &nbsp;or&nbsp; ' + kbd(c.alt) : ''}</td></tr>`).join('')}
      <tr><td>Trigger Suggestions</td><td style="text-align:right">${kbd('Ctrl+Space')}</td></tr>
      <tr><td>Multi-cursor</td><td style="text-align:right">${kbd('Alt+Click')}</td></tr>
      <tr><td>Column (box) selection</td><td style="text-align:right">${kbd('Shift+Alt+Drag')}</td></tr></table></div>`;
  }

  // =====================================================================
  /** Open a folder, or a file (in the open folder's tree when it's inside it), from an absolute OS path. */
  async function openOSPath(p) {
    try {
      const st = await window.nativeFS.stat(p);
      if (!st) return;
      if (st.isDirectory) { await openFolder(p); return; }
      const norm = (x) => String(x || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (fs.root && fs.root.abs && norm(p).startsWith(norm(fs.root.abs) + '/')) {
        const rel = String(p).replace(/\\/g, '/').slice(String(fs.root.abs).replace(/\\/g, '/').replace(/\/+$/, '').length + 1);
        const node = await Tree.resolve(rel);
        if (node) { await openNode(node); return; }
      }
      const name = String(p).split(/[\\/]/).pop();
      const text = await window.nativeFS.readFile(p);
      openNode({ name, kind: 'file', path: name, abs: p, external: true }, { text });
    } catch (e) { toast('Could not open ' + esc(p) + ': ' + esc(e.message || e), 'error'); }
  }

  // Drag & drop files/folders from the OS
  // =====================================================================
  function setupDrop() {
    window.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', async (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      const items = Array.from(e.dataTransfer.items || []);
      const files = Array.from(e.dataTransfer.files || []);
      if (fs.kind === 'native' && window.nativeApp && window.nativeApp.pathForFile) {
        for (const f of files) {
          const p = window.nativeApp.pathForFile(f);
          if (!p) continue;
          const st = await window.nativeFS.stat(p);
          if (st && st.isDirectory) { await openFolder(p); return; }
          const text = await window.nativeFS.readFile(p);
          openNode({ name: f.name, kind: 'file', path: f.name, abs: p, external: true }, { text });
        }
        return;
      }
      const handles = await Promise.all(items.map(it => (it.kind === 'file' && it.getAsFileSystemHandle) ? it.getAsFileSystemHandle().catch(() => null) : null));
      for (let i = 0; i < files.length || i < handles.length; i++) {
        const h = handles[i];
        if (h && h.kind === 'directory' && fs.kind === 'browser') { await useRoot(await fs._useRoot(h)); return; }
        if (h && h.kind === 'file') { const f = await h.getFile(); openNode({ name: h.name, kind: 'file', path: h.name, handle: h, external: true }, { text: await f.text() }); continue; }
        const f = files[i];
        if (f) openNode({ name: f.name, kind: 'file', path: f.name, external: true, readOnlyFile: true }, { text: await f.text() });
      }
    });
  }

  // =====================================================================
  // Boot
  // =====================================================================
  CE.boot = async function (m) {
    monaco = m;
    CE.monaco = m;
    fs = CE.createFS();
    CE.fs = fs;
    Themes.load();

    CE.registerLuau(monaco);
    CE.registerRobloxTS(monaco);
    monaco.languages.typescript.javascriptDefaults.setCompilerOptions({ target: monaco.languages.typescript.ScriptTarget.ESNext, allowNonTsExtensions: true, allowJs: true, checkJs: false });
    if (settings.tsTypeCheck) CE.rbxtsUseBuiltin(true);

    editor = monaco.editor.create($('#monaco-host'), Object.assign({
      model: null, automaticLayout: true, fixedOverflowWidgets: true, mouseWheelZoom: true, padding: { top: 6 },
      scrollBeyondLastLine: true, renderLineHighlight: 'all', colorDecorators: true, 'semanticHighlighting.enabled': true,
      suggest: { showStatusBar: true, preview: true }, inlineSuggest: { enabled: true }, linkedEditing: true,
      scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12 }, folding: true, showFoldingControls: 'mouseover',
      unicodeHighlight: { ambiguousCharacters: false }, dragAndDrop: true
    }, editorOptions()));
    CE.editor = editor;
    await loadWallpaperImage();
    document.body.classList.toggle('glass', !!settings.glass);
    applyGlass();
    Themes.select(settings.theme, false);

    editor.onDidChangeCursorPosition(() => updateStatus());
    editor.onDidChangeCursorSelection(() => updateStatus());
    editor.onDidChangeModelLanguage(() => { updateStatus(); renderTabs(); });
    editor.onDidChangeConfiguration((e) => {
      if (e.hasChanged(monaco.editor.EditorOption.fontInfo)) {
        const fsz = editor.getOption(monaco.editor.EditorOption.fontSize);
        if (fsz !== settings.fontSize) { settings.fontSize = fsz; saveSettings(); }
      }
    });
    editor.onDidBlurEditorText(() => {
      if (settings.autoSave === 'onFocusChange') { const d = docs.get(activeKey); if (d && d.kind === 'file' && isDirty(d)) saveDoc(d, { silent: true, noFormat: true }); }
    });
    window.addEventListener('blur', () => {
      if (settings.autoSave === 'onFocusChange') for (const d of docs.values()) if (d.kind === 'file' && isDirty(d)) saveDoc(d, { silent: true, noFormat: true });
    });

    registerCommands();
    setupMenubar();
    setupSidebar();
    setupTreeEvents();
    setupQuickInput();
    setupKeys();
    setupStatus();
    setupProblems();
    setupOutline();
    setupSearch();
    setupDrop();
    renderThemesView();
    CE.ThemeEditor.init({ monaco, Themes, modal, toast, store, importTheme, exportTheme, deleteThemeConfirm, miniPreview });

    window.addEventListener('beforeunload', (e) => {
      saveSession();
      if (anyDirty() && !CE.allowUnload) { e.preventDefault(); e.returnValue = ''; return ''; }
    });

    CE.app = {
      docs, get tabOrder() { return tabOrder; }, get activeKey() { return activeKey; }, activeDoc: () => docs.get(activeKey),
      Index, Tree, saveDoc, formatModel, revealRange, showView, openNode, closeDoc, isDirty, activate, renderTabs, updateStatus,
      cmd, COMMANDS, settings, setSetting, modal, toast, parentPath, languageFor, uriForPath, extOf, IMAGE_EXT, BINARY_EXT, ctx, ICON, fileIcon, esc, QI, fuzzy,
      deleteNode, onPathRenamed, openFolder, openPage, saveAll, anyDirty, saveSession
    };
    CE.emit('ready');
    CE.onSplashHidden = () => {
      if (CE.pendingOverlay && window.nativeApp && window.nativeApp.setTitleBarOverlay) window.nativeApp.setTitleBarOverlay(CE.pendingOverlay);
      CE.pendingOverlay = null;
    };
    const splash = window.Splash || { step() {}, done() {} };
    try {
    splash.step(74, 'Restoring your workspace…');

    // ---- restore ----
    const session = settings.restoreSession ? store.get('session', null) : null;
    if (session) restoreUntitled(session);
    const last = await fs.lastFolder().catch(() => null);
    if (last && settings.restoreSession) {
      if (!last.needsPermission) {
        try {
          splash.step(86, 'Opening ' + (last.name || 'your folder') + '…');
          const root = await fs.restore(last);
          if (root) await useRoot(root, session);
        } catch (e) { lastFolderInfo = last; }
      } else lastFolderInfo = last;
    }
    if (!tabOrder.length) activate(null);
    else if (!activeKey) activate(tabOrder[0]);
    Tree.render();
    updateStatus();
    // opened with a folder / file ("Open with Umbra", or a second launch)
    if (window.nativeApp && window.nativeApp.takeOpenPath && fs.kind === 'native') {
      window.nativeApp.onOpenPath((p) => openOSPath(p));
      const p = await window.nativeApp.takeOpenPath().catch(() => null);
      if (p) await openOSPath(p);
    }
    if (fs.kind === 'readonly') toast('Your browser does not support saving to folders. Files will download instead. Use Chrome/Edge or the desktop app for full support.', 'warn', 8000);
    } finally {
      splash.done();
    }
  };

  CE.getDocs = () => docs;
  CE.isDirty = isDirty;
})();
