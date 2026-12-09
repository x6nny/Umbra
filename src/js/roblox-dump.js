/*
 * The complete Roblox API, kept up to date.
 *
 * Umbra ships a small built-in API list; this loads the full API dump that Roblox Studio exports
 * (every class, property, method, event, callback and enum, e.g. Enum.StepFrequency) plus the
 * official documentation, from the Roblox Client Tracker. It's cached (Cache Storage) so it also
 * works offline, and refreshed when Roblox publishes a new version.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const API = CE.RobloxAPI;
  const TRACKER = 'https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/';
  const URLS = {
    version: [TRACKER + 'version.txt'],
    dump: [TRACKER + 'API-Dump.json'],
    docs: ['https://luau-lsp.pages.dev/api-docs/en-us.json', TRACKER + 'api-docs/en-us.json']
  };
  const CACHE = 'umbra-roblox-api-v1';
  const CHECK_EVERY = 6 * 60 * 60 * 1000;

  const R = CE.RobloxDump = {
    status: 'idle',      // idle | loading | ready | error
    version: null,       // Roblox version of the data in use
    checkedAt: 0,
    counts: null,        // { classes, enums, members }
    error: null,
    load,
    apply
  };

  // ------------------------------------------------------------ cache
  async function cacheGet(key) {
    try {
      if (!window.caches) return null;
      const c = await caches.open(CACHE);
      const r = await c.match('https://umbra.cache/' + key);
      if (!r) return null;
      return { text: await r.text(), time: Number(r.headers.get('x-umbra-time') || 0), version: r.headers.get('x-umbra-version') || null };
    } catch (e) { return null; }
  }
  async function cachePut(key, text, version) {
    try {
      if (!window.caches) return;
      const c = await caches.open(CACHE);
      await c.put('https://umbra.cache/' + key, new Response(text, { headers: { 'content-type': 'application/json', 'x-umbra-time': String(Date.now()), 'x-umbra-version': version || '' } }));
    } catch (e) { /* quota or unsupported: keep it in memory only */ }
  }
  async function fetchText(urls) {
    let last = null;
    for (const u of urls) {
      try {
        const res = await fetch(u, { cache: 'no-store' });
        if (res.ok) return await res.text();
        last = new Error(u + ' answered ' + res.status);
      } catch (e) { last = e; }
    }
    throw last || new Error('download failed');
  }

  // ------------------------------------------------------------ apply
  const hasTag = (x, tag) => Array.isArray(x && x.Tags) && x.Tags.includes(tag);
  function typeText(vt) {
    if (!vt) return 'any';
    const name = String(vt.Name || 'any');
    if (vt.Category === 'Primitive') return ({ bool: 'boolean', int: 'number', int64: 'number', float: 'number', double: 'number', void: '()', null: 'nil' })[name] || name;
    if (vt.Category === 'Enum') return 'Enum.' + name;
    if (name === 'Array') return '{any}';
    if (name === 'Dictionary' || name === 'Map') return '{[string]: any}';
    if (name === 'Objects') return '{Instance}';
    if (name === 'Tuple' || name === 'Variant') return 'any';
    return name;
  }
  function securityOk(m) {
    const s = m.Security;
    if (!s) return true;
    return (typeof s === 'string' ? s : s.Read || 'None') === 'None';
  }

  /** Use an API dump (+ docs) for completions, hover and type checking. */
  function apply(dump, docs) {
    if (!dump || !Array.isArray(dump.Classes) || !Array.isArray(dump.Enums)) throw new Error('not an API dump');
    docs = docs || {};
    const docOf = (key) => { const d = docs[key]; return d && typeof d.documentation === 'string' ? d.documentation : ''; };
    let members = 0;

    // enums: Enum.StepFrequency.Hz30 ...
    const enums = {};
    for (const e of dump.Enums) {
      if (!e || !e.Name || hasTag(e, 'Hidden')) continue;
      const items = (e.Items || []).filter(i => i && i.Name && !hasTag(i, 'Hidden')).sort((a, b) => (a.Value || 0) - (b.Value || 0));
      enums[e.Name] = items.map(i => i.Name);
    }
    for (const k in enums) API.enums[k] = enums[k];

    // classes and services
    const classNames = new Set(API.classes);
    const services = [];
    for (const c of dump.Classes) {
      if (!c || !c.Name || hasTag(c, 'Hidden') || hasTag(c, 'NotScriptable')) continue;
      classNames.add(c.Name);
      if (hasTag(c, 'Service')) services.push(c);
      members += (c.Members || []).length;
    }
    API.classes = Array.from(classNames).sort();

    // services keep the simple entry format the older completion code uses
    for (const c of services) {
      const entries = API.services[c.Name] || {};
      for (const m of c.Members || []) {
        if (!m || !m.Name || entries[m.Name] || hasTag(m, 'Hidden') || hasTag(m, 'NotScriptable') || !securityOk(m)) continue;
        const doc = docOf('@roblox/globaltype/' + c.Name + '.' + m.Name);
        const params = (m.Parameters || []).map(p => p.Name + (p.Default !== undefined ? '?' : '') + ': ' + typeText(p.Type));
        if (m.MemberType === 'Property') entries[m.Name] = { kind: 'prop', name: m.Name, sig: ': ' + typeText(m.ValueType), params: null, doc, owner: c.Name, sep: '' };
        else if (m.MemberType === 'Function') entries[m.Name] = { kind: 'method', name: m.Name, sig: '(' + params.join(', ') + ')' + (m.ReturnType && m.ReturnType.Name !== 'void' ? ' -> ' + typeText(m.ReturnType) : ''), params, doc, owner: c.Name, sep: '' };
        else if (m.MemberType === 'Event') entries[m.Name] = { kind: 'event', name: m.Name, sig: '(' + params.join(', ') + ')', params, doc, owner: c.Name, sep: '' };
      }
      API.services[c.Name] = entries;
    }
    API.serviceNames = Object.keys(API.services).sort();

    // the type engine: every class with its members, inheritance and docs
    if (CE.LuauTypes && CE.LuauTypes.setDump) CE.LuauTypes.setDump({ classes: dump.Classes, docs });

    // enum docs for hover
    API.enumDocs = API.enumDocs || {};
    for (const k in enums) { const d = docOf('@roblox/enum/' + k); if (d) API.enumDocs[k] = d; }

    R.counts = { classes: classNames.size, enums: Object.keys(API.enums).length, members };
    if (CE.emit) CE.emit('roblox-api', R);
  }

  // ------------------------------------------------------------ load
  let busy = null;
  async function load(force) {
    if (busy) return busy;
    busy = (async () => {
      R.error = null;
      // 1. whatever is cached, right away (also offline)
      if (!R.version) {
        const [cd, cdoc] = await Promise.all([cacheGet('dump'), cacheGet('docs')]);
        if (cd) {
          try {
            apply(JSON.parse(cd.text), cdoc ? JSON.parse(cdoc.text) : null);
            R.version = cd.version; R.checkedAt = cd.time; R.status = 'ready';
          } catch (e) { /* broken cache: download again */ }
        }
      }
      // 2. refresh when Roblox has a newer version
      if (!force && R.version && Date.now() - R.checkedAt < CHECK_EVERY) return R;
      R.status = R.version ? 'ready' : 'loading';
      emitStatus();
      try {
        let version = null;
        try { version = (await fetchText(URLS.version)).trim(); } catch (e) { /* the dump itself still works */ }
        if (!force && version && version === R.version) { R.checkedAt = Date.now(); await touch(); R.status = 'ready'; return R; }
        const dumpText = await fetchText(URLS.dump);
        let docsText = null;
        try { docsText = await fetchText(URLS.docs); } catch (e) { /* docs are optional */ }
        apply(JSON.parse(dumpText), docsText ? JSON.parse(docsText) : null);
        R.version = version || 'latest';
        R.checkedAt = Date.now();
        R.status = 'ready';
        await cachePut('dump', dumpText, R.version);
        if (docsText) await cachePut('docs', docsText, R.version);
      } catch (e) {
        R.error = e.message || String(e);
        R.status = R.version ? 'ready' : 'error';
      }
      return R;
    })().finally(() => { busy = null; emitStatus(); });
    return busy;
  }
  async function touch() {
    // keep the cached copy, but remember that it was checked now
    const cd = await cacheGet('dump');
    if (cd) await cachePut('dump', cd.text, cd.version);
  }
  function emitStatus() { if (CE.emit) CE.emit('roblox-api-status', R); renderPanel(); }

  // ------------------------------------------------------------ Settings → Languages panel
  let panel = null;
  function renderPanel(el) {
    if (el) panel = el;
    if (!panel || !panel.isConnected) return;
    const c = R.counts;
    const state = R.status === 'loading' ? 'Downloading the Roblox API…'
      : R.status === 'error' ? `Couldn't download the Roblox API (${esc(R.error)}). Using the built-in list.`
      : c ? `Roblox ${esc(R.version || '')}: ${c.classes.toLocaleString()} classes, ${c.enums.toLocaleString()} enums, ${c.members.toLocaleString()} members.`
      : 'Using the built-in list.';
    panel.innerHTML = `<div class="rapi-panel"><span>${state}${R.checkedAt ? ` <span class="muted">Checked ${new Date(R.checkedAt).toLocaleString()}.</span>` : ''}</span><button class="btn" data-rapi="update">${R.status === 'loading' ? 'Updating…' : 'Update Now'}</button></div>`;
    const b = panel.querySelector('[data-rapi="update"]');
    b.disabled = R.status === 'loading';
    b.onclick = () => load(true);
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  CE.renderRobloxApiSettings = renderPanel;

  function start() {
    if (CE.app && CE.app.cmd) CE.app.cmd('roblox.updateApi', 'Roblox: Update API Data', null, () => load(true).then(() => CE.toast && CE.toast(R.status === 'ready' && R.counts ? `Roblox API ${esc(R.version)}: ${R.counts.classes} classes, ${R.counts.enums} enums.` : `Couldn't update the Roblox API: ${esc(R.error || 'unknown error')}`, R.status === 'ready' ? '' : 'error')), { category: 'Roblox' });
    setTimeout(() => load(false), 400);
    setInterval(() => load(false), CHECK_EVERY);
  }
  if (CE.app && CE.app.cmd) start(); else CE.on('ready', start);
})();
