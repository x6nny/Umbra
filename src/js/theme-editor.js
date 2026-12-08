/*
 * Theme Editor page: edit every workbench and syntax color with live preview.
 * Editing a preset automatically creates a custom copy. Custom themes save automatically.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const SAMPLE = [
    '--!strict',
    '-- Theme preview: edit colors on the left and watch this update live',
    'local Players = game:GetService("Players")',
    'local TweenService = game:GetService("TweenService")',
    '',
    'export type Stats = { coins: number, level: number }',
    '',
    'local MAX_LEVEL = 100',
    'local Shop = {}',
    'Shop.__index = Shop',
    '',
    'function Shop.new(owner: Player): Shop',
    '\tlocal self = setmetatable({}, Shop)',
    '\tself.owner = owner',
    '\tself.stats = { coins = 0, level = 1 } :: Stats',
    '\treturn self',
    'end',
    '',
    'function Shop:Buy(price: number): boolean',
    '\tif self.stats.coins < price then',
    '\t\twarn(`{self.owner.Name} cannot afford {price}`)',
    '\t\treturn false',
    '\tend',
    '\tself.stats.coins -= price',
    '\tlocal part = Instance.new("Part")',
    '\tpart.Color = Color3.fromRGB(255, 170, 0)',
    '\tTweenService:Create(part, TweenInfo.new(0.5), { Transparency = 1 }):Play()',
    '\treturn true',
    'end',
    '',
    'return Shop'
  ].join('\n');

  let deps = null;
  let state = {
    draft: null,         // theme being edited
    snapshot: null,      // theme at the time it was loaded (for revert)
    previewEditor: null,
    container: null,
    saveTimer: null
  };

  const clone = (t) => JSON.parse(JSON.stringify({ id: t.id, name: t.name, type: t.type, preset: !!t.preset, ui: t.ui, syntax: t.syntax, styles: t.styles || {} }));

  function load(themeId) {
    const t = deps.Themes.get(themeId) || deps.Themes.current;
    state.draft = clone(t);
    state.snapshot = clone(t);
  }

  /** Called before the first change to a preset: fork it into a custom theme. */
  function ensureEditable() {
    const d = state.draft;
    if (!d.preset) return false;
    d.id = deps.Themes.newId();
    d.preset = false;
    d.name = uniqueName(d.name + ' (Custom)');
    state.snapshot = clone(d);
    deps.Themes.upsertCustom(d);
    deps.Themes.select(d.id);
    deps.toast(`Created <b>${esc(d.name)}</b> — presets stay untouched, your edits go into this copy.`);
    return true;
  }

  function uniqueName(base) {
    const names = new Set(deps.Themes.all().map(t => t.name));
    if (!names.has(base)) return base;
    let i = 2;
    while (names.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  }

  function persistSoon() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      const d = state.draft;
      if (!d || d.preset) return;
      deps.Themes.upsertCustom(d);
      deps.Themes.select(d.id);
      const s = state.container && state.container.querySelector('.te-saved');
      if (s) { s.textContent = 'Saved'; setTimeout(() => { if (s) s.textContent = ''; }, 1200); }
    }, 400);
  }

  let paintQueued = false;
  function paint() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      const t = CE.completeTheme(state.draft);
      deps.Themes.paint(t);
      updateMini();
    });
  }

  function change(fn, rerender) {
    const forked = ensureEditable();
    fn(state.draft);
    paint();
    persistSoon();
    if (forked || rerender) renderMain();
  }

  // ---------------- rendering ----------------
  function render(container, opts) {
    state.container = container;
    if (!state.draft || (opts && opts.themeId && opts.themeId !== state.draft.id && opts._loaded !== opts.themeId)) {
      load(opts && opts.themeId);
      if (opts) opts._loaded = opts.themeId;
    }
    if (!container.querySelector('.te')) {
      container.innerHTML = `<div class="te">
        <div class="te-list"></div>
        <div class="te-main"></div>
        <div class="te-preview">
          <div class="te-mini"></div>
          <div class="te-preview-label">Live preview</div>
          <div class="te-preview-editor"></div>
        </div>
      </div>`;
      createPreviewEditor(container.querySelector('.te-preview-editor'));
    }
    renderList();
    renderMain();
    updateMini();
  }

  function createPreviewEditor(host) {
    if (state.previewEditor) { state.previewEditor.dispose(); state.previewEditor = null; }
    const m = deps.monaco;
    const model = m.editor.getModel(m.Uri.parse('inmemory://theme-preview/preview.luau')) || m.editor.createModel(SAMPLE, 'luau', m.Uri.parse('inmemory://theme-preview/preview.luau'));
    state.previewEditor = m.editor.create(host, {
      model, automaticLayout: true, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false,
      fontFamily: CE.settings.fontFamily, fontLigatures: !!CE.settings.fontLigatures, renderLineHighlight: 'all', lineNumbersMinChars: 3,
      padding: { top: 6 }, bracketPairColorization: { enabled: !!CE.settings.bracketColors }, stickyScroll: { enabled: false }
    });
    state.previewEditor.setSelection(new m.Range(19, 10, 19, 13));
  }

  function renderList() {
    const el = state.container.querySelector('.te-list');
    const cur = state.draft ? state.draft.id : null;
    const card = (t) => `<div class="theme-card${t.id === cur ? ' active' : ''}" data-id="${esc(t.id)}" title="${t.preset ? 'Preset — edits create a copy' : 'Custom theme'}">${CE.swatchHTML(t)}<span class="name">${esc(t.name)}</span></div>`;
    el.innerHTML = `<div style="display:flex;gap:6px;margin:0 4px 8px"><button class="btn primary" data-act="new" style="flex:1">+ New Theme</button><button class="btn" data-act="import" title="Import a Umbra or VS Code theme JSON">Import</button></div>
      <div class="themes-group">My Themes</div>${deps.Themes.custom.length ? deps.Themes.custom.map(card).join('') : '<div class="te-note" style="padding:0 6px">None yet — pick a preset below and change any color, or click New Theme.</div>'}
      <div class="themes-group">Presets</div>${CE.PRESET_THEMES.map(card).join('')}`;
    el.querySelectorAll('.theme-card').forEach(c => c.onclick = () => {
      load(c.dataset.id);
      deps.Themes.select(c.dataset.id);
      renderList(); renderMain(); updateMini();
    });
    el.querySelector('[data-act=new]').onclick = newTheme;
    el.querySelector('[data-act=import]').onclick = () => deps.importTheme();
  }

  async function newTheme() {
    const base = state.draft || clone(deps.Themes.current);
    const name = await deps.modal({ title: 'New theme', message: `Starts as a copy of <b>${esc(base.name)}</b>.`, input: { value: uniqueName('My Theme') }, buttons: [{ label: 'Cancel', value: null }, { label: 'Create', value: true, primary: true }], cancelValue: null });
    if (!name) return;
    const t = clone(base);
    t.id = deps.Themes.newId(); t.name = name; t.preset = false;
    deps.Themes.upsertCustom(t);
    deps.Themes.select(t.id);
    load(t.id);
    renderList(); renderMain(); updateMini();
  }

  function renderMain() {
    const el = state.container.querySelector('.te-main');
    const d = state.draft;
    const full = CE.completeTheme(d);
    const isPreset = d.preset;
    let html = `<div class="te-head">
        <input class="field" id="te-name" value="${esc(d.name)}" ${isPreset ? 'title="Change a color to create an editable copy"' : ''}>
        <select class="field" id="te-type" style="width:90px"><option value="dark"${d.type !== 'light' ? ' selected' : ''}>Dark</option><option value="light"${d.type === 'light' ? ' selected' : ''}>Light</option></select>
      </div>
      <div class="te-note">${isPreset
        ? `<b>${esc(d.name)}</b> is a preset. Change anything and an editable copy is created for you automatically.`
        : 'Custom theme — changes are applied live and saved automatically. <span class="te-saved" style="color:var(--accent)"></span>'}</div>
      <div class="te-toolbar">
        <button class="btn" data-act="apply">Use This Theme</button>
        <button class="btn" data-act="duplicate">Duplicate</button>
        <button class="btn" data-act="export">Export JSON</button>
        ${isPreset ? '' : '<button class="btn" data-act="revert" title="Undo all changes since you opened this theme">Revert Changes</button>'}
        ${isPreset ? '' : '<button class="btn danger" data-act="delete">Delete</button>'}
      </div>
      <div class="te-section"><h3>Quick start</h3>
        <div class="te-row" data-key="__accent"><label>Accent color <span style="color:var(--muted);font-size:12px">(focus, active tab, selection)</span></label><button class="cp-swatch" data-quick="accent" style="--c:${full.ui.accent.slice(0, 7)}" title="Pick the accent color"></button><span></span></div>
        <div class="te-row"><label>Background tint <span style="color:var(--muted);font-size:12px">(editor + side bars)</span></label><button class="cp-swatch" data-quick="background" style="--c:${full.ui.editor.slice(0, 7)}" title="Pick the background tint"></button><span></span></div>
      </div>`;

    html += `<div class="te-section"><h3>Syntax colors</h3>`;
    for (const [key, label, sample] of CE.THEME_SYNTAX_KEYS) {
      const st = (d.styles || {})[key] || '';
      const v = full.syntax[key];
      html += `<div class="te-row" data-key="syntax.${key}">
        <label>${esc(label)}<span class="sample" style="color:${v};${/italic/.test(st) ? 'font-style:italic;' : ''}${/bold/.test(st) ? 'font-weight:700;' : ''}">${esc(sample)}</span></label>
        <div style="display:flex;gap:6px;align-items:center"><span class="styles"><button data-style="bold" data-sk="${key}" class="${/bold/.test(st) ? 'on' : ''}" title="Bold"><b>B</b></button><button data-style="italic" data-sk="${key}" class="${/italic/.test(st) ? 'on' : ''}" title="Italic"><i>I</i></button></span><button class="cp-swatch" data-k="syntax.${key}" style="--c:${CE.color.normalizeHex(v) || '#000000'}" title="Pick a color"></button></div>
        <input class="field hex" value="${CE.color.normalizeHex(v) || ''}" data-k="syntax.${key}" spellcheck="false">
      </div>`;
    }
    html += `</div>`;
    for (const [group, keys] of CE.THEME_UI_KEYS) {
      html += `<div class="te-section"><h3>${esc(group)}</h3>`;
      for (const [key, label] of keys) {
        const v = full.ui[key];
        html += `<div class="te-row" data-key="ui.${key}">
          <label>${esc(label)}</label>
          <button class="cp-swatch" data-k="ui.${key}" style="--c:${CE.color.normalizeHex(v) || '#000000'}" title="Pick a color"></button>
          <input class="field hex" value="${CE.color.normalizeHex(v) || ''}" data-k="ui.${key}" spellcheck="false" title="#RRGGBB or #RRGGBBAA (with transparency)">
        </div>`;
      }
      html += `</div>`;
    }
    html += `<div class="te-note" style="margin-top:20px">Tip: hex fields accept transparency (<code>#RRGGBBAA</code>) — useful for selection and line highlight colors. You can also import any VS Code color theme JSON.</div>`;
    el.innerHTML = html;
    bindMain(el);
  }

  function setByPath(d, path, value) {
    const [section, key] = path.split('.');
    d[section] = d[section] || {};
    d[section][key] = value;
  }

  function bindMain(el) {
    const d = () => state.draft;
    el.querySelector('#te-name').onchange = (e) => {
      const v = e.target.value.trim();
      if (!v) { e.target.value = d().name; return; }
      change(t => { t.name = v; });
      setTimeout(renderList, 450);
    };
    el.querySelector('#te-type').onchange = (e) => change(t => { t.type = e.target.value; });
    // swatches open Umbra's color picker; elements are looked up each time because editing a
    // preset makes a copy and re-renders this panel while the picker is open
    const swatchFor = (k) => el.querySelector(`.cp-swatch[data-k="${k}"]`);
    const hexFor = (k) => el.querySelector(`input.hex[data-k="${k}"]`);
    el.querySelectorAll('.cp-swatch[data-k]').forEach(btn => {
      btn.onclick = () => {
        const k = btn.dataset.k;
        const label = (btn.closest('.te-row').querySelector('label') || {}).firstChild;
        CE.ColorPicker.open({
          anchor: btn,
          color: CE.color.normalizeHex(hexFor(k).value) || '#000000',
          alpha: true,
          title: label && label.textContent ? label.textContent.trim() : '',
          onInput: (v) => {
            const hf = hexFor(k), sw = swatchFor(k);
            if (hf) { hf.value = v; hf.style.borderColor = ''; }
            if (sw) sw.style.setProperty('--c', v);
            change(t => setByPath(t, k, v));
            updateSample(el, k, v);
          }
        });
      };
    });
    el.querySelectorAll('input.hex[data-k]').forEach(inp => {
      inp.addEventListener('change', () => {
        const k = inp.dataset.k;
        const v = CE.color.normalizeHex(inp.value);
        if (!v) { inp.style.borderColor = '#f14c4c'; return; }
        inp.style.borderColor = '';
        inp.value = v;
        const sw = swatchFor(k);
        if (sw) sw.style.setProperty('--c', v);
        change(t => setByPath(t, k, v));
        updateSample(el, k, v);
      });
    });
    el.querySelectorAll('[data-style]').forEach(b => b.onclick = () => {
      const key = b.dataset.sk, style = b.dataset.style;
      change(t => {
        t.styles = t.styles || {};
        const set = new Set((t.styles[key] || '').split(/\s+/).filter(Boolean));
        if (set.has(style)) set.delete(style); else set.add(style);
        t.styles[key] = Array.from(set).join(' ');
      }, true);
    });
    const qa = el.querySelector('[data-quick=accent]');
    const quick = (btn, apply) => {
      btn.onclick = () => {
        const sw = () => el.querySelector(`[data-quick="${btn.dataset.quick}"]`);
        CE.ColorPicker.open({
          anchor: btn, alpha: false,
          color: getComputedStyle(btn).getPropertyValue('--c').trim() || '#000000',
          title: btn.dataset.quick === 'accent' ? 'Accent color' : 'Background tint',
          onInput: (v) => { const b = sw(); if (b) b.style.setProperty('--c', v); apply(v.toUpperCase()); },
          onChange: () => renderMain()
        });
      };
    };
    quick(qa, (v) => change(t => {
      t.ui.accent = v;
      t.ui.listActive = CE.color.mix(t.ui.accent, t.ui.sideBar || t.ui.editor, 0.35);
      t.ui.selection = CE.color.alpha(t.ui.accent, 0.35);
      if (t.ui.statusBar && CE.color.luminance(t.ui.statusBar) > 0 && t.ui.statusBar !== t.ui.sideBar && t.ui.statusBar !== t.ui.activityBar) t.ui.statusBar = t.ui.accent;
    }));
    const qb = el.querySelector('[data-quick=background]');
    quick(qb, (bg) => change(t => {
      const dark = CE.color.luminance(bg) < 0.5;
      const shade = (amt) => CE.color.mix(dark ? '#000000' : '#FFFFFF', bg, amt);
      t.type = dark ? 'dark' : 'light';
      t.ui.editor = bg;
      t.ui.sideBar = shade(0.18); t.ui.activityBar = shade(0.25); t.ui.titleBar = shade(0.25);
      t.ui.tabBar = shade(0.25); t.ui.tabInactive = shade(0.18); t.ui.tabActive = bg;
      t.ui.sideBarHeader = t.ui.sideBar;
      delete t.ui.lineHighlight; delete t.ui.listHover; delete t.ui.widget; delete t.ui.input; delete t.ui.border; delete t.ui.indentGuide; delete t.ui.lineNumber;
      if (!t.ui.statusBar || t.ui.statusBar === t.ui.sideBar) t.ui.statusBar = t.ui.sideBar;
    }));

    el.querySelectorAll('[data-act]').forEach(b => b.onclick = () => action(b.dataset.act));
  }

  function updateSample(el, k, v) {
    if (!k.startsWith('syntax.')) return;
    const row = el.querySelector(`.te-row[data-key="${k}"] .sample`);
    if (row) row.style.color = v;
  }

  async function action(act) {
    const d = state.draft;
    if (act === 'apply') { deps.Themes.select(d.preset ? d.id : d.id); deps.toast(`Using <b>${esc(d.name)}</b>.`); }
    else if (act === 'duplicate') {
      const t = clone(d); t.id = deps.Themes.newId(); t.preset = false; t.name = uniqueName(d.name + ' Copy');
      deps.Themes.upsertCustom(t); deps.Themes.select(t.id); load(t.id); renderList(); renderMain(); updateMini();
    } else if (act === 'export') deps.exportTheme(CE.completeTheme(d));
    else if (act === 'revert') {
      state.draft = clone(state.snapshot);
      deps.Themes.upsertCustom(state.draft);
      deps.Themes.select(state.draft.id);
      renderList(); renderMain(); updateMini();
    } else if (act === 'delete') {
      const ok = await deps.modal({ title: `Delete theme "${d.name}"?`, buttons: [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }] });
      if (!ok) return;
      deps.Themes.removeCustom(d.id);
      load(deps.Themes.current.id);
      renderList(); renderMain(); updateMini();
    }
  }

  function updateMini() {
    if (!state.container) return;
    const el = state.container.querySelector('.te-mini');
    if (!el) return;
    const t = CE.completeTheme(state.draft);
    const u = t.ui, s = t.syntax;
    el.style.background = u.editor;
    el.innerHTML = `
      <div class="m-title" style="background:${u.titleBar};color:${u.titleBarFg};border-bottom:1px solid ${u.border}">${esc(t.name)}</div>
      <div class="m-ab" style="background:${u.activityBar};border-right:1px solid ${u.border};display:flex;flex-direction:column;align-items:center;gap:8px;padding-top:8px">
        <span style="width:14px;height:14px;border-radius:3px;border:2px solid ${u.activityBarFg}"></span><span style="width:14px;height:14px;border-radius:50%;border:2px solid ${u.activityBarInactiveFg}"></span></div>
      <div class="m-sb" style="background:${u.sideBar};color:${u.sideBarFg}">
        <div style="opacity:.7;font-size:9px;text-transform:uppercase">Explorer</div>
        <div>📁 src</div><div style="background:${u.listActive}">&nbsp;&nbsp;Shop.luau</div><div style="background:${u.listHover}">&nbsp;&nbsp;Main.server.luau</div></div>
      <div class="m-ed">
        <div class="m-tabs" style="background:${u.tabBar}"><span style="background:${u.tabActive};color:${u.tabActiveFg};border-top:1px solid ${u.accent}">Shop.luau</span><span style="background:${u.tabInactive};color:${u.tabInactiveFg}">init.luau</span></div>
        <div style="padding:6px 8px;font-family:var(--mono-font);line-height:1.55;color:${u.editorFg};background:${u.editor}">
          <div><span style="color:${s.keyword}">local</span> <span style="color:${s.variable}">coins</span> <span style="color:${s.operator}">=</span> <span style="color:${s.number}">10</span></div>
          <div style="background:${u.lineHighlight}"><span style="color:${s.control}">if</span> <span style="color:${s.builtin}">game</span>:<span style="color:${s.function}">IsLoaded</span>() <span style="color:${s.control}">then</span></div>
          <div><span style="color:${s.comment}">-- ${esc('ready')}</span> <span style="background:${u.selection}"><span style="color:${s.string}">"hi"</span></span></div>
        </div>
      </div>
      <div class="m-status" style="background:${u.statusBar};color:${u.statusBarFg}">Ln 2, Col 5 · Luau</div>`;
  }

  CE.ThemeEditor = {
    init(d) {
      deps = d;
      CE.on('theme', (t) => {
        // keep the list highlight in sync when the theme changes elsewhere
        if (state.container && state.container.classList.contains('visible') && state.draft && t.id !== state.draft.id) {
          load(t.id); renderList(); renderMain(); updateMini();
        }
      });
    },
    render,
    onClose() {
      if (state.previewEditor) { state.previewEditor.dispose(); state.previewEditor = null; }
      if (state.container) state.container.innerHTML = '';
      state.draft = null;
    }
  };
})();
