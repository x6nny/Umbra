/*
 * Umbra's color picker: a themed popup (saturation/brightness square, hue and alpha sliders,
 * HEX / RGB / HSL fields, theme + recent swatches, screen eyedropper).
 * Used by the Theme Editor and by the Color3 swatches in Luau / roblox-ts code.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const RECENT_KEY = 'umbra.colors.recent';

  // ------------------------------------------------------------ color math
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  function parseHex(h) {
    const m = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(h || '').trim());
    if (!m) return null;
    let s = m[1];
    if (s.length <= 4) s = s.split('').map(c => c + c).join('');
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16), a: s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1 };
  }
  const h2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0').toUpperCase();
  function toHex(c, alpha) { return '#' + h2(c.r) + h2(c.g) + h2(c.b) + (alpha && c.a < 0.999 ? h2(c.a * 255) : ''); }
  function rgbToHsv({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s: max ? d / max : 0, v: max };
  }
  function hsvToRgb({ h, s, v }) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return { r: f(5) * 255, g: f(3) * 255, b: f(1) * 255 };
  }
  function rgbToHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    let h = 0, s = 0;
    if (d) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s, l };
  }
  function hslToRgb({ h, s, l }) {
    const a = s * Math.min(l, 1 - l);
    const f = (n) => { const k = (n + h / 30) % 12; return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255; };
    return { r: f(0), g: f(8), b: f(4) };
  }

  const recent = {
    get() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter(x => parseHex(x)); } catch (e) { return []; } },
    add(hex) {
      const list = [hex, ...this.get().filter(x => x.toUpperCase() !== hex.toUpperCase())].slice(0, 9);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    }
  };
  function themeSwatches() {
    const t = CE.Themes && CE.Themes.current;
    if (!t) return [];
    const list = [t.ui.accent, t.syntax.keyword, t.syntax.string, t.syntax.number, t.syntax.function, t.syntax.type, t.syntax.comment, t.ui.editorFg, t.ui.editor];
    const seen = new Set(), out = [];
    for (const c of list) { const p = parseHex(c); if (!p) continue; const h = toHex(p, false); if (!seen.has(h)) { seen.add(h); out.push(h); } }
    return out.slice(0, 9);
  }

  // ------------------------------------------------------------ popup
  let cur = null;
  const EYE = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M10.6 2.3a1.7 1.7 0 0 1 2.4 0l.7.7a1.7 1.7 0 0 1 0 2.4l-1.3 1.3.7.7-1 1-.7-.7-5.2 5.2c-.3.3-.7.5-1.1.5H3.5l-1 .9-.9-.9.9-1v-1.6c0-.4.2-.8.5-1.1L8.2 3.5l-.7-.7 1-1 .7.7z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

  /**
   * open({ anchor: Element|DOMRect, color: '#RRGGBB(AA)', alpha: bool, title?, onInput(hex), onChange(hex), onCancel() })
   */
  function open(opts) {
    close(true);
    const start = parseHex(opts.color) || { r: 0, g: 0, b: 0, a: 1 };
    const alpha = !!opts.alpha;
    if (!alpha) start.a = 1;
    const st = Object.assign(rgbToHsv(start), { a: start.a });
    const original = toHex(start, alpha);
    let mode = localStorageGet('umbra.colors.mode') || 'hex';

    const pop = document.createElement('div');
    pop.className = 'cp-pop';
    pop.tabIndex = -1;
    pop.innerHTML = `
      ${opts.title ? `<div class="cp-title">${escapeHtml(opts.title)}</div>` : ''}
      <div class="cp-sv" tabindex="0" aria-label="Saturation and brightness"><div class="cp-sv-w"></div><div class="cp-sv-b"></div><div class="cp-sv-thumb"></div></div>
      <div class="cp-row">
        <button class="cp-eye" title="Pick a color from the screen"${window.EyeDropper ? '' : ' disabled'}>${EYE}</button>
        <div class="cp-sliders">
          <div class="cp-slider cp-hue" tabindex="0" aria-label="Hue"><div class="cp-knob"></div></div>
          ${alpha ? '<div class="cp-slider cp-alpha" tabindex="0" aria-label="Transparency"><div class="cp-alpha-grad"></div><div class="cp-knob"></div></div>' : ''}
        </div>
        <div class="cp-preview" title="Left: original (click to restore) · Right: new"><button class="cp-old"></button><div class="cp-new"></div></div>
      </div>
      <div class="cp-fields">
        <div class="cp-modes">${['hex', 'rgb', 'hsl'].map(m => `<button data-mode="${m}">${m.toUpperCase()}</button>`).join('')}</div>
        <div class="cp-inputs"></div>
      </div>
      <div class="cp-sw"></div>`;
    document.body.appendChild(pop);

    const $ = (s) => pop.querySelector(s);
    const sv = $('.cp-sv'), hue = $('.cp-hue'), alp = $('.cp-alpha');
    let raf = 0, lastSent = original, editingField = null;

    const rgb = () => Object.assign(hsvToRgb(st), { a: st.a });
    const hex = () => toHex(rgb(), alpha);

    function paint(skipFields) {
      const c = rgb();
      const solid = toHex(c, false);
      pop.style.setProperty('--cp-hue', `hsl(${st.h}, 100%, 50%)`);
      pop.style.setProperty('--cp-solid', solid);
      pop.style.setProperty('--cp-color', `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${st.a})`);
      pop.style.setProperty('--cp-old', `rgba(${start.r}, ${start.g}, ${start.b}, ${start.a})`);
      $('.cp-sv-thumb').style.left = (st.s * 100) + '%';
      $('.cp-sv-thumb').style.top = ((1 - st.v) * 100) + '%';
      hue.querySelector('.cp-knob').style.left = (st.h / 360 * 100) + '%';
      if (alp) alp.querySelector('.cp-knob').style.left = (st.a * 100) + '%';
      if (!skipFields) renderFields();
    }
    function emit() {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const h = hex();
        if (h !== lastSent) { lastSent = h; try { opts.onInput && opts.onInput(h); } catch (e) { console.warn(e); } }
      });
    }
    function set(next, skipFields) { Object.assign(st, next); paint(skipFields); emit(); }

    // fields
    function renderFields() {
      pop.querySelectorAll('.cp-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
      const box = $('.cp-inputs');
      const c = rgb();
      let fields;
      if (mode === 'hex') fields = [['hex', 'HEX', hex(), 'wide']];
      else if (mode === 'rgb') fields = [['r', 'R', Math.round(c.r)], ['g', 'G', Math.round(c.g)], ['b', 'B', Math.round(c.b)]];
      else { const l = rgbToHsl(c); fields = [['h', 'H', Math.round(l.h)], ['s', 'S', Math.round(l.s * 100)], ['l', 'L', Math.round(l.l * 100)]]; }
      if (alpha && mode !== 'hex') fields.push(['a', 'A', Math.round(st.a * 100)]);
      const focusedKey = editingField;
      if (box.dataset.mode === mode && box.children.length === fields.length) {
        // keep the field the user is typing in
        fields.forEach(([k, , v]) => { const inp = box.querySelector(`input[data-f="${k}"]`); if (inp && k !== focusedKey) inp.value = v; });
        return;
      }
      box.dataset.mode = mode;
      box.innerHTML = fields.map(([k, label, v, wide]) => `<label class="cp-f${wide ? ' wide' : ''}"><input data-f="${k}" value="${v}" spellcheck="false"${k === 'hex' ? '' : ' inputmode="numeric"'}>${wide ? '' : `<span>${label}</span>`}</label>`).join('');
      box.querySelectorAll('input').forEach(inp => {
        inp.addEventListener('focus', () => { editingField = inp.dataset.f; inp.select(); });
        inp.addEventListener('blur', () => { editingField = null; applyField(inp, true); });
        inp.addEventListener('input', () => applyField(inp, false));
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); applyField(inp, true); close(true); }
          else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && inp.dataset.f !== 'hex') {
            e.preventDefault();
            inp.value = String((parseFloat(inp.value) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
            applyField(inp, false);
          }
        });
      });
    }
    function applyField(inp, final) {
      const k = inp.dataset.f, box = $('.cp-inputs');
      const val = (f) => parseFloat((box.querySelector(`input[data-f="${f}"]`) || {}).value);
      if (k === 'hex') {
        const p = parseHex(inp.value);
        if (!p) { inp.classList.toggle('bad', final || inp.value.replace('#', '').length >= 6); return; }
        inp.classList.remove('bad');
        set(Object.assign(rgbToHsv(p), { a: alpha ? p.a : 1 }), !final);
        return;
      }
      if (k === 'a') { const a = val('a'); if (!isNaN(a)) set({ a: clamp(a, 0, 100) / 100 }, !final); return; }
      if (mode === 'rgb') {
        const r = val('r'), g = val('g'), b = val('b');
        if ([r, g, b].some(isNaN)) return;
        set(rgbToHsv({ r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255) }), !final);
      } else {
        const h = val('h'), s = val('s'), l = val('l');
        if ([h, s, l].some(isNaN)) return;
        const c = hslToRgb({ h: ((h % 360) + 360) % 360, s: clamp(s, 0, 100) / 100, l: clamp(l, 0, 100) / 100 });
        const hsv = rgbToHsv(c);
        if (hsv.s === 0 || hsv.v === 0) hsv.h = ((h % 360) + 360) % 360;
        set(hsv, !final);
      }
      if (final) renderFields();
    }
    pop.querySelectorAll('.cp-modes button').forEach(b => b.onclick = () => { mode = b.dataset.mode; localStorageSet('umbra.colors.mode', mode); renderFields(); });

    // dragging
    function drag(el, fn) {
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        el.focus();
        el.setPointerCapture(e.pointerId);
        const move = (ev) => { const r = el.getBoundingClientRect(); fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); };
        move(e);
        const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      });
    }
    drag(sv, (x, y) => set({ s: x, v: 1 - y }));
    drag(hue, (x) => set({ h: Math.min(359.9, x * 360) }));
    if (alp) drag(alp, (x) => set({ a: Math.round(x * 100) / 100 }));
    const keys = (el, fn) => el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.01;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      if (d) { e.preventDefault(); fn(d[0], d[1]); }
    });
    keys(sv, (dx, dy) => set({ s: clamp(st.s + dx, 0, 1), v: clamp(st.v + dy, 0, 1) }));
    keys(hue, (dx) => set({ h: clamp(st.h + dx * 360, 0, 359.9) }));
    if (alp) keys(alp, (dx) => set({ a: clamp(Math.round((st.a + dx) * 100) / 100, 0, 1) }));

    $('.cp-old').onclick = () => set(Object.assign(rgbToHsv(start), { a: start.a }));
    $('.cp-eye').onclick = async () => {
      if (!window.EyeDropper) return;
      try {
        const r = await new window.EyeDropper().open();
        const p = parseHex(r.sRGBHex);
        if (p) set(Object.assign(rgbToHsv(p), { a: st.a }));
      } catch (e) { /* canceled */ }
    };

    // swatches
    function renderSwatches() {
      const groups = [['Theme', themeSwatches()], ['Recent', recent.get()]].filter(g => g[1].length);
      $('.cp-sw').innerHTML = groups.map(([label, list]) => `<div class="cp-sw-label">${label}</div><div class="cp-sw-row">${list.map(c => `<button class="cp-chip" data-c="${c}" title="${c}" style="--c:${c}"></button>`).join('')}</div>`).join('');
      pop.querySelectorAll('.cp-chip').forEach(b => b.onclick = () => { const p = parseHex(b.dataset.c); if (p) set(Object.assign(rgbToHsv(p), { a: alpha ? p.a : 1 })); });
    }
    renderSwatches();

    // place next to the anchor, inside the window
    const rect = opts.anchor && opts.anchor.getBoundingClientRect ? opts.anchor.getBoundingClientRect() : (opts.anchor || { left: 100, top: 100, right: 100, bottom: 100 });
    const pw = pop.offsetWidth, ph = pop.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let left = rect.left, top = rect.bottom + 6;
    if (top + ph > vh - 8) top = rect.top - ph - 6;
    if (top < 8) top = clamp(vh / 2 - ph / 2, 8, Math.max(8, vh - ph - 8));
    if (left + pw > vw - 8) left = Math.max(8, Math.min(rect.right, vw - 8) - pw);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';

    const onDown = (e) => { if (!pop.contains(e.target) && !(opts.anchor && opts.anchor.contains && opts.anchor.contains(e.target))) close(true); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Enter' && !(e.target && e.target.tagName === 'INPUT')) { e.preventDefault(); e.stopPropagation(); close(true); }
    };
    setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlurWin);
    function onBlurWin() { /* keep open while the eyedropper is in use */ }

    cur = {
      pop, opts, original, alpha,
      finish(commit) {
        document.removeEventListener('pointerdown', onDown, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('blur', onBlurWin);
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        const h = hex();
        pop.remove();
        if (commit) {
          if (h !== lastSent) { try { opts.onInput && opts.onInput(h); } catch (e) { /* */ } }
          if (h.toUpperCase() !== original.toUpperCase()) recent.add(h);
          try { opts.onChange && opts.onChange(h); } catch (e) { console.warn(e); }
        } else {
          if (lastSent !== original) { try { opts.onInput && opts.onInput(original); } catch (e) { /* */ } }
          try { opts.onCancel && opts.onCancel(); } catch (e) { /* */ }
        }
      }
    };
    paint();
    sv.focus({ preventScroll: true });
    return cur;
  }
  function close(commit) {
    if (!cur) return;
    const c = cur;
    cur = null;
    c.finish(commit);
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function localStorageGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* */ } }

  CE.ColorPicker = { open, close, isOpen: () => !!cur, parseHex, toHex };

  // ============================================================ Color3 swatches in code
  const COLOR_RE = /Color3\.(fromRGB|new|fromHex)\(\s*([^)]*?)\s*\)/g;
  const LANGS = new Set(['luau', 'typescript']);
  const state = new WeakMap(); // model -> { ids: [], items: [{ range, kind, hex, quote }] }
  const known = new Set();
  let styleEl = null;

  function scan(model) {
    const items = [];
    const text = model.getValue();
    if (text.length > 2e6) return items;
    COLOR_RE.lastIndex = 0;
    let m;
    while ((m = COLOR_RE.exec(text))) {
      const kind = m[1], args = m[2];
      let c = null, quote = '"';
      if (kind === 'fromHex') {
        const hm = /^(["'])#?([0-9a-fA-F]{6})\1$/.exec(args);
        if (!hm) continue;
        quote = hm[1];
        c = parseHex(hm[2]);
      } else {
        const nums = args.split(',').map(s => s.trim());
        if (nums.length !== 3 || !nums.every(s => /^-?\d*\.?\d+$/.test(s))) continue;
        const div = kind === 'fromRGB' ? 255 : 1;
        const [r, g, b] = nums.map(n => clamp(parseFloat(n) / div, 0, 1) * 255);
        c = { r, g, b, a: 1 };
      }
      const s = model.getPositionAt(m.index), e = model.getPositionAt(m.index + m[0].length);
      items.push({ start: s, end: e, kind, quote, hex: toHex(c, false) });
    }
    return items;
  }
  function ensureStyle(hex) {
    const cls = 'c3c-' + hex.slice(1);
    if (known.has(cls)) return cls;
    known.add(cls);
    if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'c3-swatch-colors'; document.head.appendChild(styleEl); }
    styleEl.sheet.insertRule(`.monaco-editor .${cls} { --c3: ${hex}; }`, styleEl.sheet.cssRules.length);
    return cls;
  }
  function decorate(model) {
    if (!model || model.isDisposed() || !LANGS.has(model.getLanguageId())) return;
    const prev = state.get(model) || { ids: [], items: [] };
    const items = scan(model);
    const decos = items.map(it => ({
      range: new monaco.Range(it.start.lineNumber, it.start.column, it.end.lineNumber, it.end.column),
      options: { before: { content: ' ', inlineClassName: 'c3-swatch ' + ensureStyle(it.hex), inlineClassNameAffectsLetterSpacing: true }, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
    }));
    const ids = model.deltaDecorations(prev.ids, decos);
    state.set(model, { ids, items });
  }
  const timers = new WeakMap();
  function decorateSoon(model) {
    clearTimeout(timers.get(model));
    timers.set(model, setTimeout(() => decorate(model), 120));
  }

  function format(kind, c, quote) {
    const R = Math.round(c.r), G = Math.round(c.g), B = Math.round(c.b);
    if (kind === 'fromHex') return `Color3.fromHex(${quote}${toHex(c, false)}${quote})`;
    if (kind === 'new') return `Color3.new(${+(c.r / 255).toFixed(3)}, ${+(c.g / 255).toFixed(3)}, ${+(c.b / 255).toFixed(3)})`;
    return `Color3.fromRGB(${R}, ${G}, ${B})`;
  }

  function openForSwatch(editor, model, item, anchorEl) {
    let range = new monaco.Range(item.start.lineNumber, item.start.column, item.end.lineNumber, item.end.column);
    const originalText = model.getValueInRange(range);
    let edited = false;
    const write = (hex) => {
      if (model.isDisposed()) return;
      const c = parseHex(hex);
      const text = format(item.kind, c, item.quote);
      if (text === model.getValueInRange(range)) return;
      if (!edited) { editor.pushUndoStop(); edited = true; }
      editor.executeEdits('color-picker', [{ range, text, forceMoveMarkers: true }]);
      // the edit keeps everything on one line
      range = new monaco.Range(range.startLineNumber, range.startColumn, range.startLineNumber, range.startColumn + text.length);
    };
    open({
      anchor: anchorEl,
      color: item.hex,
      alpha: false,
      title: item.kind === 'fromHex' ? 'Color3.fromHex' : item.kind === 'new' ? 'Color3.new' : 'Color3.fromRGB',
      onInput: write,
      onChange: () => { if (edited) editor.pushUndoStop(); editor.focus(); },
      onCancel: () => {
        if (edited && !model.isDisposed()) {
          editor.executeEdits('color-picker', [{ range, text: originalText, forceMoveMarkers: true }]);
          editor.pushUndoStop();
        }
        editor.focus();
      }
    });
  }

  function hookEditor() {
    const editor = CE.editor;
    if (!editor || editor.__c3hooked) return;
    editor.__c3hooked = true;
    const watch = (model) => {
      if (!model || model.__c3watched) return;
      model.__c3watched = true;
      model.onDidChangeContent(() => decorateSoon(model));
      model.onDidChangeLanguage(() => decorateSoon(model));
      decorateSoon(model);
    };
    monaco.editor.getModels().forEach(watch);
    monaco.editor.onDidCreateModel(watch);
    editor.onDidChangeModel(() => { const m = editor.getModel(); if (m) { watch(m); decorate(m); } });
    editor.onMouseDown((e) => {
      const el = e.target && e.target.element;
      if (!el || !el.classList || !el.classList.contains('c3-swatch')) return;
      const model = editor.getModel();
      const st = model && state.get(model);
      if (!st) return;
      const pos = e.target.position || (e.target.range && { lineNumber: e.target.range.startLineNumber, column: e.target.range.startColumn });
      if (!pos) return;
      // the swatch sits right before `Color3`: match by position (closest on the line)
      let best = null;
      for (const it of st.items) {
        if (it.start.lineNumber !== pos.lineNumber) continue;
        const d = Math.abs(it.start.column - pos.column);
        if (!best || d < best.d) best = { it, d };
      }
      if (!best || best.d > 1) return;
      e.event.preventDefault();
      e.event.stopPropagation();
      openForSwatch(editor, model, best.it, el);
    });
  }
  if (CE.editor) hookEditor(); else CE.on('ready', hookEditor);
})();
