/*
 * Package browser for Wally and pesde: every package in the official registries, with search,
 * Relevance / Newest / Oldest / Name sorting, favorites, details + README,
 * "Add to wally.toml / pesde.toml" and "wally install / pesde install".
 *
 * pesde data: registry.pesde.daimond113.com (search, versions, README) and the
 * pesde-pkg/index repository (every version's publish date; read with git in the desktop app).
 *
 * Data sources:
 *  - Package list: GitHub tree of UpliftGames/wally-index (1 request, cached)
 *  - Publish dates: the index's commit history ("Publish scope/name@version"),
 *    read with git in the desktop app, or page by page from the GitHub API otherwise
 *  - Search ranking + metadata + README: api.wally.run (the official registry API)
 */
(function () {
  'use strict';
  const CE = window.CE;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const REGISTRY = 'https://api.wally.run';
  const RAW = 'https://raw.githubusercontent.com/UpliftGames/wally-index/main/';
  const GH = 'https://api.github.com/repos/UpliftGames/wally-index';
  const WALLY_VERSION = '0.3.2';
  // wally.run's "Popular Packages"
  const POPULAR = ['evaera/cmdr', 'roblox/roact', 'evaera/promise', 'roblox/testez', 'sleitnick/knit', 'howmanysmall/janitor'];
  const CACHE_KEY = 'wallyIndex';
  const CACHE_HOURS = 6;

  function newData(source, cacheKey) {
    return {
      source, cacheKey,
      ids: [], idSet: new Set(),
      meta: new Map(),          // id -> { description, latest, versions?, realm?/targets?, full? }
      pubs: new Map(),          // id -> { first, last, count, versions: Map(version -> ts), partial? }
      history: { complete: false, source: null, newestPage: 0, oldestPage: null, lastPage: null, loading: false, error: null, rateReset: null },
      favorites: new Set(CE.store ? CE.store.get(source + 'Favorites', []) : []),
      loading: false, loadError: null, loadedAt: 0
    };
  }
  const newState = () => ({
    query: '', sort: 'relevance', filter: 'all',
    apiResults: null, apiFor: null,
    selected: null, shown: 0, list: [],
    project: null           // { deps: Map(id -> {alias, spec, section}) } from wally.toml / pesde.toml
  });
  const DATA = { wally: newData('wally', 'wallyIndex'), pesde: newData('pesde', 'pesdeIndex') };
  const STATES = { wally: newState(), pesde: newState() };
  let source = (CE.store && CE.store.get('pkgSource', 'wally')) === 'pesde' ? 'pesde' : 'wally';
  let W = DATA[source];
  let state = STATES[source];
  CE.Wally = DATA.wally;
  CE.Pesde = DATA.pesde;
  const isPesde = () => source === 'pesde';
  const MANIFEST = () => (isPesde() ? 'pesde.toml' : 'wally.toml');
  function uiStatus(D, text) { if (W === D) renderStatus(text); }

  // ---------------- helpers ----------------
  function parseVersion(v) {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || ''));
    return m ? [+m[1], +m[2], +m[3], m[4] || null] : [0, 0, 0, String(v)];
  }
  function cmpVersion(a, b) {
    const x = parseVersion(a), y = parseVersion(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    if (x[3] === y[3]) return 0;
    if (!x[3]) return 1;
    if (!y[3]) return -1;
    return x[3] < y[3] ? -1 : 1;
  }
  function ago(ts) {
    if (!ts) return '';
    const s = Math.max(0, Date.now() / 1000 - ts);
    const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
    for (const [n, u] of units) if (s >= n) { const k = Math.floor(s / n); return `${k} ${u}${k > 1 ? 's' : ''} ago`; }
    return 'just now';
  }
  const fmtDate = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const aliasFor = (name) => name.split(/[-_]/).filter(Boolean).map(p => p[0].toUpperCase() + p.slice(1)).join('') || name;
  const idParts = (id) => { const i = id.indexOf('/'); return { scope: id.slice(0, i), name: id.slice(i + 1) }; };

  async function getJSON(url, opts) {
    const r = await fetch(url, opts);
    if (!r.ok) {
      const err = new Error(`${r.status} ${r.statusText || ''}`.trim());
      err.status = r.status;
      err.reset = r.headers.get('x-ratelimit-reset');
      err.remaining = r.headers.get('x-ratelimit-remaining');
      throw err;
    }
    return { json: await r.json(), headers: r.headers };
  }

  // ================= Wally data source =================
  function makeWally(D) {
  // ---------------- history parsing ----------------
  const PUB_RE = /^Publish ([a-z0-9_-]+\/[a-z0-9_-]+)@(\S+)/i;
  function addPublish(id, version, ts) {
    let p = D.pubs.get(id);
    if (!p) { p = { first: ts, last: ts, count: 0, versions: new Map() }; D.pubs.set(id, p); }
    if (ts < p.first) p.first = ts;
    if (ts > p.last) p.last = ts;
    if (!p.versions.has(version)) { p.versions.set(version, ts); p.count++; }
  }
  function parseGitLog(text) {
    for (const line of text.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const m = PUB_RE.exec(line.slice(tab + 1));
      if (m) addPublish(m[1].toLowerCase(), m[2], +line.slice(0, tab));
    }
  }
  // returns [oldest, newest] commit time in the page
  function addCommits(commits) {
    let lo = Infinity, hi = 0;
    for (const c of commits) {
      const ts = Math.floor(Date.parse(c.commit && c.commit.committer && c.commit.committer.date) / 1000);
      if (!ts) continue;
      lo = Math.min(lo, ts); hi = Math.max(hi, ts);
      const m = PUB_RE.exec(c.commit.message || '');
      if (m) addPublish(m[1].toLowerCase(), m[2], ts);
    }
    return [lo, hi];
  }

  // ---------------- loading ----------------
  async function loadIndex(force) {
    if (D.loading) return D.loading;
    D.loading = (async () => {
      D.loadError = null;
      uiStatus(D, 'Loading the Wally package list…');
      const cached = !force && CE.idb ? await CE.idb.get(D.cacheKey) : null;
      if (cached && cached.ids && Date.now() - cached.time < CACHE_HOURS * 3600e3) {
        setIds(cached.ids);
        if (cached.pubs) { for (const [id, p] of cached.pubs) D.pubs.set(id, { first: p[0], last: p[1], count: p[2], versions: new Map(p[3]) }); D.history.complete = !!cached.complete; D.history.source = cached.source; }
        if (cached.meta) for (const [id, m] of cached.meta) if (!D.meta.has(id)) D.meta.set(id, m);
        D.loadedAt = cached.time;
      } else {
        // 1) package list from the index tree
        let ids = null;
        try {
          const { json } = await getJSON(GH + '/git/trees/main?recursive=1', { headers: { Accept: 'application/vnd.github+json' } });
          ids = json.tree.filter(e => e.type === 'blob' && /^[^/]+\/[^/]+$/.test(e.path) && !/\/owners\.json$/.test(e.path)).map(e => e.path.toLowerCase());
        } catch (e) {
          if (e.status === 403 || e.status === 429) D.history.rateReset = e.reset;
          D.loadError = e;
        }
        // 2) full history with git (desktop app)
        D.pubs.clear();
        D.history = { complete: false, source: null, newestPage: 0, oldestPage: null, lastPage: null, loading: false, error: null, rateReset: D.history.rateReset };
        if (window.nativeRojo && window.nativeRojo.wallyHistory) {
          try {
            uiStatus(D, 'Reading Wally publish history…');
            const text = await window.nativeRojo.wallyHistory();
            if (text) { parseGitLog(text); D.history.complete = true; D.history.source = 'git'; }
          } catch (e) { console.warn('wally history via git failed', e); }
        }
        if (!ids && D.pubs.size) ids = Array.from(D.pubs.keys());
        if (!ids) throw D.loadError || new Error('Could not load the package list.');
        D.loadError = null;
        setIds(ids);
        D.loadedAt = Date.now();
        saveCache();
      }
      return D.ids;
    })().finally(() => { D.loading = false; });
    return D.loading;
  }
  function setIds(ids) {
    D.ids = Array.from(new Set(ids)).sort();
    D.idSet = new Set(D.ids);
  }
  let saveTimer = null;
  function saveCache() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!CE.idb || !D.ids.length) return;
      const pubs = D.history.complete ? Array.from(D.pubs.entries()).map(([id, p]) => [id, [p.first, p.last, p.count, Array.from(p.versions.entries())]]) : null;
      const meta = Array.from(D.meta.entries()).filter(([, m]) => !m.full).slice(0, 8000).map(([id, m]) => [id, { description: m.description, latest: m.latest, realm: m.realm }]);
      CE.idb.set(D.cacheKey, { time: D.loadedAt || Date.now(), ids: D.ids, pubs, complete: D.history.complete, source: D.history.source, meta });
    }, 1500);
  }

  /** Load more publish history from the GitHub API (when git isn't available). */
  async function loadHistoryPage(direction) {
    const H = D.history;
    if (H.complete || H.loading) return false;
    H.loading = true;
    H.error = null;
    try {
      if (direction === 'newest') {
        const page = H.newestPage + 1;
        const { json, headers } = await getJSON(`${GH}/commits?per_page=100&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } });
        const [lo] = addCommits(json);
        if (lo < Infinity) H.newestUntil = Math.min(H.newestUntil || Infinity, lo);
        H.newestPage = page;
        if (H.lastPage == null) { const m = /[?&]page=(\d+)>;\s*rel="last"/.exec(headers.get('link') || ''); H.lastPage = m ? +m[1] : page; }
        if (!json.length || page >= H.lastPage) H.complete = true;
      } else {
        if (H.lastPage == null) {
          const { headers } = await getJSON(`${GH}/commits?per_page=100&page=1`, { headers: { Accept: 'application/vnd.github+json' } });
          const m = /[?&]page=(\d+)>;\s*rel="last"/.exec(headers.get('link') || '');
          H.lastPage = m ? +m[1] : 1;
        }
        const page = H.oldestPage == null ? H.lastPage : H.oldestPage - 1;
        if (page < 1) { H.complete = true; return false; }
        const { json } = await getJSON(`${GH}/commits?per_page=100&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } });
        const [, hi] = addCommits(json);
        if (hi) H.oldestUntil = Math.max(H.oldestUntil || 0, hi);
        H.oldestPage = page;
        if (page <= H.newestPage + 1) H.complete = true;
      }
      H.source = 'github';
      return true;
    } catch (e) {
      H.error = e.status === 403 || e.status === 429
        ? `GitHub's hourly limit for unsigned requests was reached${e.reset ? ` — more history loads after ${new Date(e.reset * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}.`
        : 'Could not load publish history: ' + e.message;
      return false;
    } finally { H.loading = false; }
  }

  // metadata for list rows (description, latest version) from the index files
  const metaQueue = new Set();
  let metaRunning = 0;
  function wantMeta(id) {
    if (D.meta.has(id) || metaQueue.has(id)) return;
    metaQueue.add(id);
    pumpMeta();
  }
  function pumpMeta() {
    while (metaRunning < 8 && metaQueue.size) {
      const id = metaQueue.values().next().value;
      metaQueue.delete(id);
      metaRunning++;
      fetch(RAW + id).then(r => (r.ok ? r.text() : null)).then(text => {
        if (text) applyIndexFile(id, text);
        else D.meta.set(id, { description: null, latest: null, missing: true });
        if (W === D) updateRow(id);
        if (W === D && state.selected === id) renderDetail();
      }).catch(() => { /* offline */ }).finally(() => { metaRunning--; pumpMeta(); saveCache(); });
    }
  }
  function applyIndexFile(id, text) {
    const versions = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { versions.push(JSON.parse(line)); } catch (e) { /* skip */ }
    }
    versions.sort((a, b) => cmpVersion(b.package.version, a.package.version));
    const stable = versions.find(v => !parseVersion(v.package.version)[3]) || versions[0];
    const prev = D.meta.get(id) || {};
    D.meta.set(id, Object.assign({}, prev, {
      description: stable ? stable.package.description : prev.description,
      latest: stable ? stable.package.version : prev.latest,
      realm: stable ? stable.package.realm : prev.realm,
      versions
    }));
  }

  // full metadata for the details pane (registry API: includes homepage/repository)
  async function loadFull(id) {
    const m = D.meta.get(id);
    if (m && m.full) return m;
    const { scope, name } = idParts(id);
    const { json } = await getJSON(`${REGISTRY}/v1/package-metadata/${scope}/${name}`);
    const versions = (json.versions || []).slice().sort((a, b) => cmpVersion(b.package.version, a.package.version));
    const stable = versions.find(v => !parseVersion(v.package.version)[3]) || versions[0];
    const full = Object.assign({}, m || {}, {
      full: true, versions,
      description: stable && stable.package.description,
      latest: stable && stable.package.version,
      realm: stable && stable.package.realm
    });
    D.meta.set(id, full);
    return full;
  }


  // which packages have a trustworthy date for this sort while history is still loading
  function knownFn(sort) {
    const H = D.history, P = D.pubs;
    return sort === 'newest'
      ? (id) => P.has(id) && H.newestUntil != null && P.get(id).last >= H.newestUntil
      : (id) => P.has(id) && H.oldestUntil != null && P.get(id).first <= H.oldestUntil;
  }
  return { loadIndex, loadHistoryPage, wantMeta, loadFull, saveCache, knownFn };
  }

  // ================= pesde data source =================
  const PESDE_API = 'https://registry.pesde.daimond113.com/v1/';
  const PESDE_RAW = 'https://raw.githubusercontent.com/pesde-pkg/index/main/';
  const PESDE_INDEX = 'https://github.com/pesde-pkg/index';
  const pesdeUrl = (id) => PESDE_API + 'packages/' + encodeURIComponent(id);
  const tomlStr = (v) => { const m = /^"((?:[^"\\]|\\.)*)"/.exec(v || ''); if (!m) return String(v || '').trim(); try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return m[1]; } };

  /** A file of the pesde index: TOML tables named ["<version> <target>"] (+ .target, .target.scripts, .engines, .dependencies). */
  function parsePesdeIndexFile(text) {
    const entries = new Map();
    const meta = {};
    let cur = null, sub = null;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === '#') continue;
      let m = /^\[\s*"([^"]+)"\s*(?:\.\s*([\w.]+))?\s*\]$/.exec(line);
      if (m) {
        let e = entries.get(m[1]);
        if (!e) { const sp = m[1].split(' '); e = { version: sp[0], target: sp[1] || 'roblox', scripts: {}, engines: {}, deps: {}, authors: [] }; entries.set(m[1], e); }
        cur = e; sub = m[2] || '';
        continue;
      }
      if (line[0] === '[') { cur = /^\[\s*meta\s*\]$/.test(line) ? meta : null; sub = ''; continue; }
      if (!cur) continue;
      m = /^("[^"]+"|[\w.-]+)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      const k = m[1].replace(/"/g, ''), v = m[2];
      if (cur === meta) { meta[k] = tomlStr(v); continue; }
      if (sub === '') {
        if (k === 'published_at') cur.published = Math.floor(Date.parse(tomlStr(v)) / 1000) || null;
        else if (k === 'description' || k === 'license' || k === 'repository') cur[k] = tomlStr(v);
        else if (k === 'yanked') cur.yanked = /^true/.test(v);
        else if (k === 'authors') cur.authors = Array.from(v.matchAll(/"((?:[^"\\]|\\.)*)"/g), x => tomlStr('"' + x[1] + '"'));
      } else if (sub === 'target') { if (k === 'environment') cur.target = tomlStr(v); }
      else if (sub === 'target.scripts') cur.scripts[k] = tomlStr(v);
      else if (sub === 'engines') cur.engines[k] = tomlStr(v);
      else if (sub === 'dependencies') cur.deps[k] = parsePesdeDep(v);
    }
    return { entries: Array.from(entries.values()), meta };
  }
  /** `[{ name = "a/b", version = "^1", target = "lune" }, "dev"]` or a registry dependency object */
  function parsePesdeDep(v) {
    if (typeof v === 'object' && v) {
      const [info, kind] = Array.isArray(v) ? v : [v, 'standard'];
      return { id: info.name || info.wally || null, wally: !!info.wally, version: info.version || '', target: info.target || null, kind: kind || 'standard' };
    }
    const g = (k) => { const m = new RegExp('\\b' + k + '\\s*=\\s*"([^"]*)"').exec(v); return m ? m[1] : null; };
    const kind = /,\s*"(\w+)"\s*\]\s*$/.exec(v);
    return { id: g('name') || g('wally'), wally: !!g('wally'), version: g('version') || '', target: g('target'), kind: kind ? kind[1] : 'standard' };
  }

  function makePesde(D) {
    // one package's versions (from the index file or the registry) -> pubs + list metadata
    function apply(id, list, extra) {
      const p = { first: Infinity, last: 0, count: 0, versions: new Map() };
      for (const e of list) {
        if (!e.published) continue;
        p.first = Math.min(p.first, e.published); p.last = Math.max(p.last, e.published);
        const prev = p.versions.get(e.version);
        if (prev == null || e.published < prev) p.versions.set(e.version, e.published);
      }
      p.count = p.versions.size;
      if (p.count) D.pubs.set(id, p);
      const versions = Array.from(new Set(list.map(e => e.version))).sort((a, b) => cmpVersion(b, a));
      const usable = versions.filter(v => list.some(e => e.version === v && !e.yanked));
      const latest = usable.find(v => !parseVersion(v)[3]) || usable[0] || versions[0];
      const at = list.filter(e => e.version === latest);
      const prev = D.meta.get(id) || {};
      D.meta.set(id, Object.assign({}, prev, {
        description: (at.find(e => e.description) || {}).description || prev.description || '',
        latest, targets: Array.from(new Set(at.map(e => e.target))),
      }, extra || {}));
    }

    async function loadIndex(force) {
      if (D.loading) return D.loading;
      D.loading = (async () => {
        D.loadError = null;
        uiStatus(D, 'Loading the pesde package list…');
        const cached = !force && CE.idb ? await CE.idb.get(D.cacheKey) : null;
        if (cached && cached.ids && Date.now() - cached.time < CACHE_HOURS * 3600e3) {
          setIds(cached.ids);
          for (const [id, m] of cached.meta || []) D.meta.set(id, m);
          for (const [id, p] of cached.pubs || []) D.pubs.set(id, { first: p[0], last: p[1], count: p[2], versions: new Map(p[3]), partial: !!p[4] });
          D.history.complete = !!cached.complete; D.history.source = cached.source;
          D.loadedAt = cached.time;
          return D.ids;
        }
        D.pubs.clear(); D.meta.clear();
        D.history = { complete: false, source: null, loading: false, error: null, done: 0, total: 0 };
        // desktop app: the whole index with git (every version and its publish date)
        if (window.nativeRojo && window.nativeRojo.pesdeIndex) {
          try {
            uiStatus(D, 'Downloading the pesde index…');
            const files = await window.nativeRojo.pesdeIndex();
            if (files && Object.keys(files).length) {
              for (const [id, text] of Object.entries(files)) {
                const { entries, meta } = parsePesdeIndexFile(text);
                if (entries.length) apply(id.toLowerCase(), entries, meta.deprecated ? { deprecated: meta.deprecated } : null);
              }
              setIds(Array.from(D.meta.keys()));
              D.history.complete = true; D.history.source = 'git';
            }
          } catch (e) { console.warn('pesde index via git failed', e); }
        }
        if (!D.ids.length) {
          // the registry's search lists every package (50 per page, newest first)
          const page = async (offset) => (await getJSON(PESDE_API + 'search?query=&offset=' + offset)).json;
          const first = await page(0);
          const pages = [first];
          const offsets = [];
          for (let o = 50; o < first.count; o += 50) offsets.push(o);
          for (let i = 0; i < offsets.length; i += 4) pages.push(...await Promise.all(offsets.slice(i, i + 4).map(page)));
          for (const pg of pages) for (const r of pg.data || []) addSearchResult(r);
          setIds(Array.from(D.meta.keys()));
          D.history.source = 'registry';
        }
        D.loadedAt = Date.now();
        saveCache();
        return D.ids;
      })().catch((e) => { D.loadError = e; throw e; }).finally(() => { D.loading = false; });
      return D.loading;
    }
    function addSearchResult(r) {
      const id = String(r.name).toLowerCase();
      const ts = Math.floor(Date.parse(r.published_at) / 1000) || null;
      const prev = D.meta.get(id) || {};
      D.meta.set(id, Object.assign({}, prev, {
        description: r.description || '', latest: r.version, targets: (r.targets || []).map(t => t.kind),
        license: r.license, authors: r.authors, repository: r.repository, deprecated: r.deprecated || prev.deprecated
      }));
      if (ts && !D.pubs.has(id)) D.pubs.set(id, { first: ts, last: ts, count: 1, versions: new Map([[r.version, ts]]), partial: true });
      return id;
    }
    function setIds(ids) { D.ids = Array.from(new Set(ids)).sort(); D.idSet = new Set(D.ids); }
    let saveTimer = null;
    function saveCache() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!CE.idb || !D.ids.length) return;
        const meta = Array.from(D.meta.entries()).map(([id, m]) => [id, { description: m.description, latest: m.latest, targets: m.targets, deprecated: m.deprecated }]);
        const pubs = Array.from(D.pubs.entries()).map(([id, p]) => [id, [p.first, p.last, p.count, Array.from(p.versions.entries()), p.partial ? 1 : 0]]);
        CE.idb.set(D.cacheKey, { time: D.loadedAt || Date.now(), ids: D.ids, meta, pubs, complete: D.history.complete, source: D.history.source });
      }, 1500);
    }

    /** Without git: first-publish dates come from each package's index file, a batch at a time. */
    async function loadHistoryPage() {
      const H = D.history;
      if (H.complete || H.loading) return false;
      H.loading = true; H.error = null;
      try {
        const todo = D.ids.filter(id => !D.pubs.has(id) || D.pubs.get(id).partial);
        H.total = D.ids.length; H.done = H.total - todo.length;
        const batch = todo.slice(0, 60);
        let i = 0;
        await Promise.all(Array.from({ length: 8 }, async () => {
          while (i < batch.length) {
            const id = batch[i++];
            try {
              const r = await fetch(PESDE_RAW + id);
              if (r.ok) { const { entries, meta } = parsePesdeIndexFile(await r.text()); if (entries.length) apply(id, entries, meta.deprecated ? { deprecated: meta.deprecated } : null); }
              else if (D.pubs.has(id)) D.pubs.get(id).partial = false;
            } catch (e) { /* offline: try again later */ }
          }
        }));
        H.done = D.ids.filter(id => D.pubs.has(id) && !D.pubs.get(id).partial).length;
        if (todo.length <= batch.length) { H.complete = true; H.source = 'index'; }
        saveCache();
        return true;
      } catch (e) {
        H.error = 'Could not load publish dates: ' + e.message;
        return false;
      } finally { H.loading = false; }
    }

    function knownFn(sort) {
      const P = D.pubs;
      return sort === 'newest' ? (id) => P.has(id) : (id) => P.has(id) && !P.get(id).partial;
    }

    async function loadFull(id) {
      const m = D.meta.get(id);
      if (m && m.full) return m;
      const { json } = await getJSON(pesdeUrl(id));
      const list = [];
      for (const [version, v] of Object.entries(json.versions || {})) {
        for (const [target, t] of Object.entries(v.targets || {})) {
          const deps = {};
          for (const [alias, d] of Object.entries(t.dependencies || {})) deps[alias] = parsePesdeDep(d);
          list.push({ version, target, description: v.description, published: Math.floor(Date.parse(t.published_at) / 1000) || null, yanked: !!t.yanked,
            license: t.license, authors: t.authors || [], repository: t.repository, deps, lib: t.target && t.target.lib, bin: t.target && t.target.bin });
        }
      }
      if (!list.length) throw new Error('package not found');
      apply(id, list, { full: true, entries: list, deprecated: json.deprecated || '' });
      const p = D.pubs.get(id);
      if (p) p.partial = false;
      return D.meta.get(id);
    }

    async function search(q) {
      const { json } = await getJSON(PESDE_API + 'search?query=' + encodeURIComponent(q));
      return (json.data || []).map(addSearchResult);
    }

    async function readme(id, version) {
      const m = D.meta.get(id) || {};
      const at = (m.entries || []).filter(e => e.version === version).map(e => e.target);
      const target = at[0] || (m.targets || [])[0] || 'roblox';
      const r = await fetch(pesdeUrl(id) + '/' + encodeURIComponent(version) + '/' + encodeURIComponent(target) + '/readme');
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('README download failed (' + r.status + ')');
      return r.text();
    }

    return { loadIndex, loadHistoryPage, wantMeta() {}, loadFull, saveCache, knownFn, search, readme, autoHistory: true };
  }

  const SOURCES = { wally: makeWally(DATA.wally), pesde: makePesde(DATA.pesde) };
  const SRC = () => SOURCES[source];
  const loadIndex = (force) => SRC().loadIndex(force);
  const loadHistoryPage = (dir) => SRC().loadHistoryPage(dir);
  const wantMeta = (id) => SRC().wantMeta(id);
  const loadFull = (id) => SRC().loadFull(id);
  const saveCache = () => SRC().saveCache();
  CE.Pesde.parseIndexFile = parsePesdeIndexFile;
  CE.Pesde.rojoBlocks = () => pesdeRojoBlocks();
  CE.Pesde.nameError = (n) => pesdeNameError(n);

  // README from the package zip
  const readmeCache = new Map();
  async function loadReadme(id, version) {
    const key = source + ':' + id + '@' + version;
    if (isPesde()) {
      if (!readmeCache.has(key)) { const p = SOURCES.pesde.readme(id, version); readmeCache.set(key, p); p.catch(() => readmeCache.delete(key)); }
      return readmeCache.get(key);
    }
    if (readmeCache.has(key)) return readmeCache.get(key);
    const { scope, name } = idParts(id);
    const p = (async () => {
      const r = await fetch(`${REGISTRY}/v1/package-contents/${scope}/${name}/${version}`, { headers: { 'Wally-Version': WALLY_VERSION } });
      if (!r.ok) throw new Error('download failed (' + r.status + ')');
      const buf = await r.arrayBuffer();
      return zipReadText(buf, (n) => /(^|\/)readme(\.md|\.markdown|\.txt)?$/i.test(n));
    })();
    readmeCache.set(key, p);
    p.catch(() => readmeCache.delete(key));
    return p;
  }
  async function zipReadText(buf, test) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = [];
    for (let n = 0; n < count && off + 46 <= buf.byteLength; n++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true), extraLen = dv.getUint16(off + 30, true), commentLen = dv.getUint16(off + 32, true);
      const local = dv.getUint32(off + 42, true);
      entries.push({ name: dec.decode(new Uint8Array(buf, off + 46, nameLen)), method, csize, local });
      off += 46 + nameLen + extraLen + commentLen;
    }
    const e = entries.filter(x => test(x.name)).sort((a, b) => a.name.split('/').length - b.name.split('/').length || a.name.length - b.name.length)[0];
    if (!e) return null;
    const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
    const data = new Uint8Array(buf, start, e.csize);
    if (e.method === 0) return dec.decode(data);
    if (e.method === 8 && typeof DecompressionStream !== 'undefined') {
      const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      return dec.decode(out);
    }
    return null;
  }

  // registry search (relevance), debounced
  let searchTimer = null, searchSeq = 0;
  function runApiSearch() {
    clearTimeout(searchTimer);
    const q = state.query.trim();
    if (q.length < 2) { state.apiResults = null; state.apiFor = null; return; }
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      const st = state, src = source;
      try {
        if (src === 'pesde') {
          const ids = await SOURCES.pesde.search(q);
          if (seq !== searchSeq || st !== state) return;
          st.apiResults = ids; st.apiFor = q;
          rebuild(true);
          return;
        }
        const { json } = await getJSON(`${REGISTRY}/v1/package-search?query=${encodeURIComponent(q)}`);
        if (seq !== searchSeq || st !== state) return;
        state.apiResults = json.map(p => {
          const id = (p.scope + '/' + p.name).toLowerCase();
          const prev = W.meta.get(id) || {};
          if (!prev.latest) W.meta.set(id, Object.assign({}, prev, { description: p.description, latest: (p.versions || [])[0] }));
          return id;
        });
        state.apiFor = q;
        rebuild(true);
      } catch (e) { /* keep local results */ }
    }, 250);
  }

  // ---------------- wally.toml ----------------
  async function readProjectToml() {
    if (isPesde()) return readPesdeToml();
    state.project = null;
    if (!CE.fs || !CE.fs.root) return null;
    try {
      const node = await CE.app.Tree.resolve('wally.toml');
      if (!node) return null;
      const d = Array.from(CE.app.docs.values()).find(x => x.path === 'wally.toml' && x.model);
      const text = d ? d.model.getValue() : await CE.fs.readFile(node);
      const deps = new Map();
      let section = null;
      for (const line of text.split(/\r?\n/)) {
        const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
        if (h) { section = h[1].trim(); continue; }
        if (!/dependencies$/.test(section || '')) continue;
        const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"@]+)@([^"]+)"/.exec(line);
        if (m) deps.set(m[2].toLowerCase(), { alias: m[1], spec: m[3], section });
      }
      state.project = { deps, text, node };
      return state.project;
    } catch (e) { return null; }
  }

  async function addToToml(id, version, realm, dev) {
    if (isPesde()) return addToPesdeToml(id, version, dev);
    if (!CE.fs || !CE.fs.root) throw new Error('Open your project folder first.');
    if (CE.fs.readOnly) throw new Error('This folder is open read-only.');
    let node = await CE.app.Tree.resolve('wally.toml');
    let text;
    const openDoc = () => Array.from(CE.app.docs.values()).find(x => x.path === 'wally.toml' && x.model);
    if (!node) {
      const ok = await CE.modal({ title: 'Create wally.toml?', message: 'This project has no <code>wally.toml</code> yet. Create one with this package as its first dependency?', buttons: [{ label: 'Cancel', value: false }, { label: 'Create', value: true, primary: true }] });
      if (!ok) return null;
      const projName = (CE.fs.root.name || 'project').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
      text = `[package]\nname = "me/${projName}"\nversion = "0.1.0"\nregistry = "https://github.com/UpliftGames/wally-index"\nrealm = "shared"\n\n[dependencies]\n`;
      node = await CE.fs.createFile(CE.fs.root, 'wally.toml');
      CE.app.Tree.invalidate('');
    } else {
      const d = openDoc();
      text = d ? d.model.getValue() : await CE.fs.readFile(node);
    }
    const section = dev ? 'dev-dependencies' : realm === 'server' ? 'server-dependencies' : 'dependencies';
    const { name } = idParts(id);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const lineFor = (alias) => `${alias} = "${id}@${version}"`;
    // already present? update in place
    const existing = lines.findIndex(l => new RegExp('=\\s*"' + id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '@', 'i').test(l));
    let action;
    if (existing >= 0) {
      const alias = (/^\s*([A-Za-z0-9_-]+)/.exec(lines[existing]) || [])[1] || aliasFor(name);
      lines[existing] = lineFor(alias);
      action = 'updated';
    } else {
      let alias = aliasFor(name);
      const taken = new Set(lines.map(l => (/^\s*([A-Za-z0-9_-]+)\s*=/.exec(l) || [])[1]).filter(Boolean));
      if (taken.has(alias)) alias = aliasFor(idParts(id).scope) + alias;
      let h = lines.findIndex(l => l.trim() === `[${section}]`);
      if (h < 0) {
        while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
        lines.push('', `[${section}]`);
        h = lines.length - 1;
      }
      let end = h + 1;
      while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
      let insertAt = end;
      while (insertAt > h + 1 && lines[insertAt - 1].trim() === '') insertAt--;
      lines.splice(insertAt, 0, lineFor(alias));
      action = 'added';
    }
    let out = lines.join(eol);
    if (!out.endsWith(eol)) out += eol;
    const d = openDoc();
    if (d) {
      d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: out }], () => null);
      await CE.app.saveDoc(d, { silent: true, noFormat: true });
    } else {
      await CE.fs.writeFile(node, out);
    }
    CE.app.Tree.render();
    await readProjectToml();
    return { action, section };
  }

  async function removeFromToml(id) {
    if (isPesde()) return removeFromPesdeToml(id);
    const p = await readProjectToml();
    if (!p || !p.deps.has(id)) return;
    const lines = p.text.split(/\r?\n/);
    const eol = p.text.includes('\r\n') ? '\r\n' : '\n';
    const i = lines.findIndex(l => new RegExp('=\\s*"' + id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '@', 'i').test(l));
    if (i < 0) return;
    lines.splice(i, 1);
    const out = lines.join(eol);
    const d = Array.from(CE.app.docs.values()).find(x => x.path === 'wally.toml' && x.model);
    if (d) { d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: out }], () => null); await CE.app.saveDoc(d, { silent: true, noFormat: true }); }
    else await CE.fs.writeFile(p.node, out);
    await readProjectToml();
  }

  // ---------------- pesde.toml ----------------
  const PESDE_DEP_SECTIONS = /^(dependencies|dev_dependencies|peer_dependencies)$/;
  const docFor = (path) => Array.from(CE.app.docs.values()).find(x => x.path === path && x.model);
  async function readText(path) {
    const node = await CE.app.Tree.resolve(path);
    if (!node) return { node: null, text: null };
    const d = docFor(path);
    return { node, text: d ? d.model.getValue() : await CE.fs.readFile(node) };
  }
  async function writeText(path, node, text) {
    const d = docFor(path);
    if (d) {
      d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text }], () => null);
      await CE.app.saveDoc(d, { silent: true, noFormat: true });
    } else {
      await CE.fs.writeFile(node, text);
      CE.emit('saved', { path });
    }
  }
  /** "game.ReplicatedStorage.Packages" / game:GetService("ReplicatedStorage").Packages → ["ReplicatedStorage", "Packages"] */
  function placePath(v) {
    const s = String(v || '').replace(/\s+/g, '')
      .replace(/:(?:GetService|WaitForChild|FindFirstChild)\(["']([^"']+)["'][^)]*\)/g, '.$1').replace(/\[["']([^"']+)["']\]/g, '.$1');
    const parts = s.split('.').filter(Boolean);
    if (parts[0] === 'game') parts.shift();
    return parts.length ? parts : null;
  }
  function parsePesdeManifest(text) {
    const deps = new Map(), place = {};
    let section = null, env = null, table = null, hasPlace = false;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, '').trim();
      if (!line || line[0] === '#') continue;
      const h = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
      if (h) {
        section = h[1].replace(/"/g, '');
        if (section === 'place') hasPlace = true;
        const t = /^(dependencies|dev_dependencies|peer_dependencies)\.([\w-]+)$/.exec(section);
        table = t ? { alias: t[2], section: t[1] } : null;
        continue;
      }
      const m = /^("?[\w-]+"?)\s*=\s*(.+)$/.exec(line);
      if (!m) continue;
      const k = m[1].replace(/"/g, ''), v = m[2];
      if (section === 'target' && k === 'environment') env = tomlStr(v);
      else if (section === 'place') place[k] = placePath(tomlStr(v));
      else if (table) {
        if (k === 'name') deps.set(tomlStr(v).toLowerCase(), { alias: table.alias, spec: '', section: table.section });
        else if (k === 'version') for (const d of deps.values()) if (d.alias === table.alias && d.section === table.section) d.spec = tomlStr(v);
      } else if (PESDE_DEP_SECTIONS.test(section || '')) {
        let id = null, spec = '';
        if (v[0] === '{') {
          const n = /\bname\s*=\s*"([^"]+)"/.exec(v), ver = /\bversion\s*=\s*"([^"]+)"/.exec(v);
          if (n) { id = n[1]; spec = ver ? ver[1] : ''; }
        } else if (v[0] === '"') {
          const sm = /^"([^"@#:]+\/[^"@#:]+)(?:@([^"]+))?"/.exec(v);
          if (sm) { id = sm[1]; spec = sm[2] || ''; }
        }
        if (id) deps.set(id.toLowerCase(), { alias: k, spec, section });
      }
    }
    return { deps, env, place, hasPlace };
  }
  async function readPesdeToml() {
    state.project = null;
    if (!CE.fs || !CE.fs.root) return null;
    try {
      const { node, text } = await readText('pesde.toml');
      if (!node) return null;
      const p = parsePesdeManifest(text);
      state.project = Object.assign(p, { text, node });
      return state.project;
    } catch (e) { return null; }
  }

  // pesde package names: scope 3-32 and name 1-32 characters of a-z, 0-9 and _, not only digits, no _ at either end
  function pesdePart(s, min) {
    const p = String(s || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32).replace(/_+$/, '');
    return p.length >= min && !/^\d+$/.test(p) ? p : null;
  }
  function pesdeNameError(full) {
    const i = String(full).indexOf('/');
    if (i < 0) return 'it needs to look like scope/name';
    const parts = [['scope', full.slice(0, i), 3], ['name', full.slice(i + 1), 1]];
    for (const [what, part, min] of parts) {
      if (part.length < min || part.length > 32) return `the ${what} "${part}" must be ${min}-32 characters long`;
      if (/[^a-z0-9_]/.test(part)) return `the ${what} "${part}" can only use lowercase letters, digits and _`;
      if (/^\d+$/.test(part)) return `the ${what} "${part}" can't be only digits`;
      if (/^_|_$/.test(part)) return `the ${what} "${part}" can't start or end with _`;
    }
    return null;
  }
  const pesdeProjectName = () => 'local/' + (pesdePart(CE.fs.root.name, 1) || 'project');

  /** pesde refuses to run with an invalid project name: offer to fix it. Returns false if the user says no. */
  async function checkPesdeName() {
    const { node, text } = await readText('pesde.toml');
    if (!node) return true;
    const m = /^(\s*name\s*=\s*)"([^"]*)"/m.exec(text);
    if (!m) return true;
    const err = pesdeNameError(m[2]);
    if (!err) return true;
    const i = m[2].indexOf('/');
    const fixed = (pesdePart(i > 0 ? m[2].slice(0, i) : '', 3) || 'local') + '/' + (pesdePart(i >= 0 ? m[2].slice(i + 1) : m[2], 1) || pesdePart(CE.fs.root.name, 1) || 'project');
    const ok = await CE.modal({ title: 'Fix the name in pesde.toml?', message: `pesde can't use the project name <code>${esc(m[2])}</code>: ${esc(err)}. Change it to <code>${esc(fixed)}</code>?`, buttons: [{ label: 'Cancel', value: false }, { label: 'Fix It', value: true, primary: true }] });
    if (!ok) return false;
    await writeText('pesde.toml', node, text.replace(m[0], `${m[1]}"${fixed}"`));
    return true;
  }

  /** What `pesde init` writes for a Roblox project using Rojo (pesde/scripts_rojo). */
  /** Latest pesde/scripts_rojo: its version, script names, peer dependencies and engines (what `pesde init` copies). */
  async function pesdeScriptsInfo() {
    let scriptsVer = '0.2.0', scripts = ['roblox_sync_config_generator', 'sourcemap_generator'], peers = [{ alias: 'rojo', id: 'pesde/rojo', version: '^7.5.1', target: 'lune' }], engines = { pesde: '^0.7.0', lune: '^0.10.2' };
    try {
      const r = await fetch(PESDE_RAW + 'pesde/scripts_rojo');
      if (r.ok) {
        const { entries } = parsePesdeIndexFile(await r.text());
        const last = entries.filter(e => !e.yanked).sort((a, b) => cmpVersion(b.version, a.version))[0];
        if (last) {
          scriptsVer = last.version;
          if (Object.keys(last.scripts).length) scripts = Object.keys(last.scripts);
          peers = Object.entries(last.deps).filter(([, d]) => d.kind === 'peer' && d.id).map(([alias, d]) => ({ alias, id: d.id, version: d.version, target: d.target || 'lune' }));
          if (Object.keys(last.engines).length) engines = last.engines;
        }
      }
    } catch (e) { /* offline: the defaults above */ }
    return { scriptsVer, scripts, peers, engines };
  }
  /** The [scripts] / [engines] / [dev_dependencies] blocks for a Roblox + Rojo pesde project. */
  async function pesdeRojoBlocks() {
    const { scriptsVer, scripts, peers, engines } = await pesdeScriptsInfo();
    return {
      scripts: ['[scripts]', ...scripts.map(n => `${n} = ".pesde/scripts/${n}.luau"`)].join('\n'),
      engines: ['[engines]', ...Object.entries(engines).map(([k, v]) => `${k} = "${v}"`)].join('\n'),
      devDeps: ['[dev_dependencies]', `scripts = { name = "pesde/scripts_rojo", version = "^${scriptsVer}", target = "lune" }`,
        ...peers.map(p => `${p.alias} = { name = "${p.id}", version = "${p.version}", target = "${p.target}" }`)].join('\n')
    };
  }
  async function pesdeTemplate() {
    const { scriptsVer, scripts, peers, engines } = await pesdeScriptsInfo();
    return [
      `name = "${pesdeProjectName()}"`, 'version = "0.1.0"', 'private = true', '',
      '[target]', 'environment = "roblox"', '',
      '[indices]', `default = "${PESDE_INDEX}"`, '',
      '[scripts]', ...scripts.map(n => `${n} = ".pesde/scripts/${n}.luau"`), '',
      '[engines]', ...Object.entries(engines).map(([k, v]) => `${k} = "${v}"`), '',
      '[dev_dependencies]', `scripts = { name = "pesde/scripts_rojo", version = "^${scriptsVer}", target = "lune" }`,
      ...peers.map(p => `${p.alias} = { name = "${p.id}", version = "${p.version}", target = "${p.target}" }`), '',
      '[dependencies]', ''
    ].join('\n');
  }

  function insertInSection(lines, section, line) {
    let h = lines.findIndex(l => l.trim() === `[${section}]`);
    if (h < 0) {
      while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
      lines.push('', `[${section}]`);
      h = lines.length - 1;
    }
    let end = h + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
    let at = end;
    while (at > h + 1 && lines[at - 1].trim() === '') at--;
    lines.splice(at, 0, line);
  }
  const pesdeLineIndex = (lines, id) => {
    const re = new RegExp('\\bname\\s*=\\s*"' + id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '"', 'i');
    let section = '';
    return lines.findIndex(l => { const h = /^\s*\[([^\]]+)\]/.exec(l); if (h) { section = h[1]; return false; } return PESDE_DEP_SECTIONS.test(section) && re.test(l); });
  };

  async function addToPesdeToml(id, version, dev) {
    if (!CE.fs || !CE.fs.root) throw new Error('Open your project folder first.');
    if (CE.fs.readOnly) throw new Error('This folder is open read-only.');
    let { node, text } = await readText('pesde.toml');
    if (!node) {
      const ok = await CE.modal({ title: 'Create pesde.toml?', message: 'This project has no <code>pesde.toml</code> yet. Create one for a Roblox + Rojo project (what <code>pesde init</code> sets up) with this package as its first dependency?', buttons: [{ label: 'Cancel', value: false }, { label: 'Create', value: true, primary: true }] });
      if (!ok) return null;
      text = await pesdeTemplate();
      node = await CE.fs.createFile(CE.fs.root, 'pesde.toml');
      CE.app.Tree.invalidate('');
    }
    const man = parsePesdeManifest(text);
    const env = man.env || 'roblox';
    const m = W.meta.get(id) || {};
    const targets = (m.entries || []).filter(e => e.version === version).map(e => e.target);
    const avail = targets.length ? targets : (m.targets || []);
    let target = null;
    if (avail.length && !avail.includes(env)) {
      target = env === 'roblox_server' && avail.includes('roblox') ? 'roblox' : avail.includes('luau') ? 'luau' : avail.includes('roblox') ? 'roblox' : avail[0];
    }
    const section = dev ? 'dev_dependencies' : 'dependencies';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const spec = '^' + version;
    const existing = pesdeLineIndex(lines, id);
    let action;
    if (existing >= 0) {
      lines[existing] = /\bversion\s*=/.test(lines[existing]) ? lines[existing].replace(/\bversion\s*=\s*"[^"]*"/, `version = "${spec}"`) : lines[existing].replace(/\}\s*$/, `, version = "${spec}" }`);
      action = 'updated';
    } else {
      const { scope, name } = idParts(id);
      let alias = name;
      const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|self|cart)$/;
      if (RESERVED.test(alias) || Array.from(man.deps.values()).some(d => d.alias === alias)) alias = scope + '_' + name;
      insertInSection(lines, section, `${alias} = { name = "${id}", version = "${spec}"${target ? `, target = "${target}"` : ''} }`);
      action = 'added';
    }
    let out = lines.join(eol);
    if (!out.endsWith(eol)) out += eol;
    await writeText('pesde.toml', node, out);
    CE.app.Tree.render();
    await readPesdeToml();
    return { action, section };
  }

  async function removeFromPesdeToml(id) {
    const p = await readPesdeToml();
    if (!p || !p.deps.has(id)) return;
    const lines = p.text.split(/\r?\n/);
    const eol = p.text.includes('\r\n') ? '\r\n' : '\n';
    const i = pesdeLineIndex(lines, id);
    if (i < 0) throw new Error('Remove it from pesde.toml by hand (it is written as its own table).');
    lines.splice(i, 1);
    await writeText('pesde.toml', p.node, lines.join(eol));
    await readPesdeToml();
  }

  let installLog = '';
  const TOOL_TITLE = { wally: 'Wally', pesde: 'pesde' };
  async function runInstall(tool) {
    tool = tool || source;
    const Title = TOOL_TITLE[tool];
    const N = window.nativeRojo;
    if (!N) { CE.toast(`Run <code>${tool} install</code> in a terminal (the desktop app can run it for you).`, 'warn', 6000); return; }
    if (!CE.fs || !CE.fs.root) { CE.toast('Open your project folder first.', 'warn'); return; }
    const root = CE.fs.root.abs;
    if (tool === 'pesde' && !(await checkPesdeName())) return;
    let info = await N.find(root, CE.settings[tool + 'Path'] || null, tool);
    if (!info) {
      const ok = await CE.modal({ title: `${Title} is not installed`, message: `Download the latest ${Title} for this computer? (Rokit / Aftman / Foreman${tool === 'pesde' ? ' / ~/.pesde' : ''} installs are found automatically.)`, buttons: [{ label: 'Cancel', value: false }, { label: `Install ${Title}`, value: true, primary: true }] });
      if (!ok) return;
      installLog = `Installing ${Title}…`;
      renderDetail();
      try { info = await N.install(tool); } catch (e) { installLog = `Could not install ${Title}: ` + e.message; renderDetail(); return; }
    }
    installLog = `> ${tool} install\n`;
    renderDetail();
    const r = await N.exec({ kind: tool, rojoPath: info.path, args: ['install'], cwd: root, label: tool + ' install' });
    installLog += (r.output || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') + (r.code === 0 ? '\nDone.' : `\n${tool} exited with code ${r.code}.`);
    await CE.app.Tree.refresh();
    CE.app.Index.invalidate();
    if (r.code === 0) {
      let mapped = [];
      try { mapped = await mapPackagesInProject(tool); } catch (e) { installLog += '\nCould not update default.project.json: ' + e.message; }
      if (mapped.length) installLog += '\nUpdated default.project.json: ' + mapped.join(', ') + '.';
      CE.toast('Packages installed.' + (mapped.length ? ` Added ${mapped.map(m => '<b>' + esc(m) + '</b>').join(', ')} to default.project.json.` : ''), '', 6000);
    }
    renderDetail();
  }

  // Wally's install folders and where they go in the game
  const PACKAGE_FOLDERS = [
    { dir: 'Packages', path: ['ReplicatedStorage', 'Packages'] },
    { dir: 'ServerPackages', path: ['ServerScriptService', 'ServerPackages'] },
    { dir: 'DevPackages', path: ['ReplicatedStorage', 'DevPackages'] }
  ];
  // pesde's folders: where pesde.toml's [place] says, else ReplicatedStorage.Packages / ServerScriptService.Packages
  async function pesdeFolders() {
    const { text } = await readText('pesde.toml');
    const man = text ? parsePesdeManifest(text) : { place: {}, hasPlace: false };
    return {
      man, text,
      folders: [
        { dir: 'roblox_packages', path: man.place.shared || ['ReplicatedStorage', 'Packages'], key: 'shared', fallback: ['ReplicatedStorage', 'roblox_packages'] },
        { dir: 'roblox_server_packages', path: man.place.server || ['ServerScriptService', 'Packages'], key: 'server', fallback: ['ServerScriptService', 'roblox_server_packages'] }
      ]
    };
  }
  /**
   * Make sure the Rojo project syncs the folders `wally install` created:
   * ReplicatedStorage.Packages, ServerScriptService.ServerPackages, ReplicatedStorage.DevPackages.
   * Returns what was added, e.g. ["ReplicatedStorage.Packages"].
   */
  async function mapPackagesInProject(tool) {
    tool = tool || 'wally';
    const Tree = CE.app.Tree;
    const pz = tool === 'pesde' ? await pesdeFolders() : null;
    const FOLDERS = pz ? pz.folders : PACKAGE_FOLDERS;
    const node = await Tree.resolve('default.project.json');
    if (!node) return [];
    const doc = Array.from(CE.app.docs.values()).find(x => x.path === 'default.project.json' && x.model);
    const text = doc ? doc.model.getValue() : await CE.fs.readFile(node);
    let proj;
    try { proj = CE.parseJsonc ? CE.parseJsonc(text) : JSON.parse(text); } catch (e) { throw new Error('it is not valid JSON'); }
    if (!proj || typeof proj.tree !== 'object') return [];
    const tree = proj.tree;
    const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    // folders some node already syncs
    const synced = new Set();
    const visit = (n, depth) => {
      if (!n || typeof n !== 'object' || depth > 20) return;
      if (typeof n.$path === 'string') synced.add(norm(n.$path));
      for (const k of Object.keys(n)) if (!k.startsWith('$')) visit(n[k], depth + 1);
    };
    visit(tree, 0);
    const added = [], places = {};
    const put = (path, dir) => {
      let n = tree;
      for (let i = 0; i < path.length - 1; i++) {
        if (!n[path[i]]) n[path[i]] = { $className: i === 0 ? path[i] : 'Folder' };
        n = n[path[i]];
        if (typeof n !== 'object') return false;
      }
      const last = path[path.length - 1];
      if (n[last]) return false; // something else already uses that name
      const entry = { $path: dir, $ignoreUnknownInstances: true };
      // ReplicatedStorage: Shared, Packages, Client…
      if (n.Shared && !Object.keys(n).includes(last)) {
        const keys = Object.keys(n), copy = {};
        for (const k of keys) { copy[k] = n[k]; delete n[k]; }
        for (const k of keys) { n[k] = copy[k]; if (k === 'Shared') n[last] = entry; }
      } else n[last] = entry;
      return true;
    };
    for (const f of FOLDERS) {
      const d = await Tree.resolve(f.dir);
      if (!d || d.kind !== 'directory' || synced.has(f.dir)) continue;
      // a project whose root is a single folder ($path at the top) can't hold services
      if (tree.$path || (tree.$className && tree.$className !== 'DataModel')) continue;
      let path = f.path;
      if (!put(path, f.dir)) { if (!f.fallback || !put(f.fallback, f.dir)) continue; path = f.fallback; }
      added.push(path.join('.'));
      if (f.key) places[f.key] = path;
    }
    if (!added.length) return [];
    // pesde links packages across targets through [place]: record where they went
    if (pz && pz.text != null && Object.keys(places).length) {
      const missing = Object.entries(places).filter(([k]) => !pz.man.place[k]);
      if (missing.length) {
        const { node: pn, text: pt } = await readText('pesde.toml');
        const eol = pt.includes('\r\n') ? '\r\n' : '\n';
        const lines = pt.split(/\r?\n/);
        for (const [k, path] of missing) insertInSection(lines, 'place', `${k} = "game.${path.join('.')}"`);
        let out = lines.join(eol);
        if (!out.endsWith(eol)) out += eol;
        await writeText('pesde.toml', pn, out);
      }
    }
    const indent = (/\n([ \t]+)"/.exec(text) || [, '\t'])[1];
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let out = CE.formatRojoProject ? CE.formatRojoProject(proj, indent, eol) : JSON.stringify(proj, null, indent).replace(/\n/g, eol) + eol;
    if (!/\r?\n$/.test(text)) out = out.replace(/\r?\n$/, '');
    if (doc) {
      doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: out }], () => null);
      await CE.app.saveDoc(doc, { silent: true, noFormat: true });
    } else {
      await CE.fs.writeFile(node, out);
      CE.emit('saved', { path: 'default.project.json' });
    }
    if (CE.LuauModules) CE.LuauModules.reset();
    return added;
  }
  DATA.wally.mapPackagesInProject = DATA.pesde.mapPackagesInProject = mapPackagesInProject;

  // ---------------- list building ----------------
  function fuzzyScore(q, id) {
    const { scope, name } = idParts(id);
    if (name === q) return 1000;
    if (id === q) return 1000;
    if (name.startsWith(q)) return 800 - name.length;
    if (name.includes(q)) return 600 - name.indexOf(q) - name.length;
    if (id.includes(q)) return 400 - id.length;
    // all words
    const words = q.split(/[\s/]+/).filter(Boolean);
    if (words.length > 1 && words.every(w => id.includes(w))) return 300 - id.length;
    const m = CE.app.fuzzy(q, name);
    return m ? 100 + m.score : null;
  }

  function sortIds(ids) {
    const P = W.pubs;
    if (state.sort === 'newest') return ids.slice().sort((a, b) => ((P.get(b) || {}).last || 0) - ((P.get(a) || {}).last || 0) || a.localeCompare(b));
    if (state.sort === 'oldest') return ids.slice().sort((a, b) => ((P.get(a) || {}).first || Infinity) - ((P.get(b) || {}).first || Infinity) || a.localeCompare(b));
    if (state.sort === 'name') return ids.slice().sort((a, b) => idParts(a).name.localeCompare(idParts(b).name) || a.localeCompare(b));
    return ids;
  }

  function rebuild(keepScroll) {
    const q = state.query.trim().toLowerCase();
    const popular = isPesde() ? [] : POPULAR;
    let ids;
    if (q) {
      const scored = [];
      const api = state.apiResults && state.apiFor && state.apiFor.toLowerCase() === q ? state.apiResults : [];
      const apiRank = new Map(api.map((id, i) => [id, i]));
      const pool = new Set([...W.ids, ...api]);
      for (const id of pool) {
        const m = W.meta.get(id);
        let s = apiRank.has(id) ? 5000 - apiRank.get(id) : fuzzyScore(q, id);
        if (s == null && m && m.description && m.description.toLowerCase().includes(q)) s = 50;
        if (s != null && idParts(id).name === q) s += 10000 + (popular.includes(id) ? 5000 : 0) + Math.min(999, ((W.pubs.get(id) || {}).count || 0) * 10);
        if (s != null) scored.push([id, s]);
      }
      scored.sort((a, b) => b[1] - a[1]);
      ids = scored.map(x => x[0]);
    } else {
      // relevance without a query: wally.run's popular packages, then the most actively published
      const P = W.pubs;
      const pop = popular.filter(id => W.idSet.has(id) || !W.ids.length);
      const rest = W.ids.filter(id => !popular.includes(id));
      if (P.size) rest.sort((a, b) => ((P.get(b) || {}).count || 0) - ((P.get(a) || {}).count || 0) || ((P.get(b) || {}).last || 0) - ((P.get(a) || {}).last || 0) || a.localeCompare(b));
      ids = pop.concat(rest);
    }
    if (state.filter === 'favorites') ids = ids.filter(id => W.favorites.has(id));
    if (state.filter === 'project') ids = state.project ? ids.filter(id => state.project.deps.has(id)) : [];
    if (state.filter === 'project' && state.project) for (const id of state.project.deps.keys()) if (!ids.includes(id) && (!q || id.includes(q))) ids.push(id);
    if (state.filter === 'favorites') for (const id of W.favorites) if (!ids.includes(id) && (!q || id.includes(q))) ids.push(id);
    if (state.sort !== 'relevance') {
      if ((state.sort === 'newest' || state.sort === 'oldest') && !W.history.complete) {
        // only order what we have dates for; the rest follows once history loads
        // a package is placed correctly only if its date falls inside the stretch of history loaded so far
        const ok = SRC().knownFn(state.sort);
        const known = ids.filter(ok);
        const unknown = ids.filter(id => !ok(id));
        ids = sortIds(known).concat(q || state.filter !== 'all' ? sortIds(unknown) : []);
      } else ids = sortIds(ids);
    }
    state.list = ids;
    renderList(keepScroll);
  }

  // ---------------- rendering ----------------
  let root = null;
  const STAR = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 1.6l1.95 4.1 4.45.55-3.27 3.08.84 4.42L8 11.6l-3.97 2.15.84-4.42L1.6 6.25l4.45-.55z" fill="currentColor"/></svg>';
  const STAR_O = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 1.6l1.95 4.1 4.45.55-3.27 3.08.84 4.42L8 11.6l-3.97 2.15.84-4.42L1.6 6.25l4.45-.55z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
  const ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 4.5L8 1.8l5.5 2.7v7L8 14.2l-5.5-2.7z" fill="none" stroke="#E8A33D" stroke-width="1.2" stroke-linejoin="round"/><path d="M2.5 4.5L8 7.2l5.5-2.7M8 7.2v7" fill="none" stroke="#E8A33D" stroke-width="1.2"/></svg>';

  function shell(el) {
    el.innerHTML = `<div class="wly">
      <div class="wly-left">
        <div class="wly-top">
          <div class="wly-title">${ICON}<b>Packages</b>
            <div class="wly-seg wly-src" id="wly-src"><button data-s="wally">Wally</button><button data-s="pesde">pesde</button></div>
            <span class="wly-count" id="wly-count"></span>
            <button class="btn tiny" id="wly-newpkg" title="Create a package you can publish to Wally / pesde">New Package…</button>
            <button class="btn tiny" id="wly-publish" title="Check and publish the package in this folder">Publish…</button>
            <button class="btn tiny" id="wly-refresh" title="Reload the package list">Refresh</button></div>
          <div class="wly-search"><svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <input id="wly-q" type="text" placeholder="Search packages (name, scope or description)" spellcheck="false" autocomplete="off"></div>
          <div class="wly-bar">
            <div class="wly-seg" id="wly-filter">
              <button data-f="all">All</button><button data-f="favorites">${STAR} Favorites</button><button data-f="project">In Project</button>
            </div>
            <label class="wly-sort">Sort <select class="field" id="wly-sort">
              <option value="relevance">Relevance</option><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="name">Name (A–Z)</option>
            </select></label>
          </div>
          <div class="wly-note" id="wly-note"></div>
        </div>
        <div class="wly-list" id="wly-list"></div>
      </div>
      <div class="wly-detail" id="wly-detail"></div>
    </div>`;
    const q = el.querySelector('#wly-q');
    q.value = state.query;
    q.addEventListener('input', () => { state.query = q.value; rebuild(); runApiSearch(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const i = state.list.indexOf(state.selected);
        const n = state.list[Math.max(0, Math.min(state.list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (n) select(n, true);
      } else if (e.key === 'Enter' && state.list[0] && !state.selected) select(state.list[0], true);
    });
    el.querySelector('#wly-sort').value = state.sort;
    el.querySelector('#wly-sort').onchange = (e) => { state.sort = e.target.value; CE.store.set(source + 'Sort', state.sort); rebuild(); ensureHistoryForSort(); };
    el.querySelectorAll('#wly-src button').forEach(b => b.onclick = () => switchSource(b.dataset.s));
    el.querySelectorAll('#wly-filter button').forEach(b => b.onclick = async () => {
      state.filter = b.dataset.f;
      if (state.filter === 'project') await readProjectToml();
      renderFilter(); rebuild();
    });
    el.querySelector('#wly-refresh').onclick = async () => { await reload(true); };
    el.querySelector('#wly-newpkg').onclick = () => CE.runCommand('package.new');
    el.querySelector('#wly-publish').onclick = () => CE.runCommand('package.publish');
    const list = el.querySelector('#wly-list');
    list.addEventListener('click', (e) => {
      const star = e.target.closest('.wly-star');
      const row = e.target.closest('.wly-row');
      if (!row) return;
      if (star) { e.stopPropagation(); toggleFav(row.dataset.id); return; }
      select(row.dataset.id);
    });
    list.addEventListener('scroll', () => {
      if (list.scrollTop + list.clientHeight > list.scrollHeight - 600) {
        if (state.shown < state.list.length) moreRows();
        else if (list.scrollTop + list.clientHeight > list.scrollHeight - 40) maybeLoadMoreHistory();
      }
    });
    renderFilter();
  }

  function renderFilter() {
    if (!root) return;
    root.querySelectorAll('#wly-filter button').forEach(b => b.classList.toggle('on', b.dataset.f === state.filter));
    root.querySelectorAll('#wly-src button').forEach(b => b.classList.toggle('on', b.dataset.s === source));
    const q = root.querySelector('#wly-q');
    if (q) q.placeholder = `Search ${TOOL_TITLE[source]} packages (name, scope or description)`;
  }

  /** Show the other registry (each keeps its own search, sort, filter and selection). */
  async function switchSource(s) {
    if (!SOURCES[s] || s === source) return;
    source = s;
    CE.store.set('pkgSource', s);
    W = DATA[s];
    state = STATES[s];
    if (!state.sortLoaded) { state.sort = CE.store.get(s + 'Sort', 'relevance'); state.sortLoaded = true; }
    installLog = '';
    if (root) {
      root.querySelector('#wly-q').value = state.query;
      root.querySelector('#wly-sort').value = state.sort;
      root.querySelector('#wly-list').scrollTop = 0;
    }
    renderFilter();
    renderDetail();
    await readProjectToml();
    if (!W.ids.length) await reload(false); else rebuild();
    if (state.selected) renderDetail();
    ensureHistoryForSort();
  }

  function renderStatus(text) {
    const list = root && root.querySelector('#wly-list');
    if (list && !W.ids.length) list.innerHTML = `<div class="wly-empty"><div class="spinner small"></div> ${esc(text)}</div>`;
  }

  const PAGE = 80;
  function renderList(keepScroll) {
    if (!root) return;
    const list = root.querySelector('#wly-list');
    const prevScroll = list.scrollTop;
    state.shown = 0;
    list.innerHTML = '';
    const count = root.querySelector('#wly-count');
    const total = W.ids.length;
    count.textContent = state.query || state.filter !== 'all' ? `${state.list.length.toLocaleString()} match${state.list.length === 1 ? '' : 'es'}` : `${total.toLocaleString()} packages`;
    renderNote();
    if (!state.list.length) {
      const msg = state.filter === 'favorites' ? (W.favorites.size ? 'No favorites match.' : 'No favorites yet — click the ☆ star on any package.')
        : state.filter === 'project' ? (state.project ? `No dependencies in ${MANIFEST()} match.` : (CE.fs && CE.fs.root ? `This project has no ${MANIFEST()} yet. Use "Add to ${MANIFEST()}" on a package to create one.` : 'Open your project folder to see its packages.'))
        : W.loading ? 'Loading…' : W.loadError ? '' : 'No packages match your search.';
      list.innerHTML = `<div class="wly-empty">${esc(msg)}</div>`;
      return;
    }
    moreRows();
    if (keepScroll) list.scrollTop = prevScroll;
  }

  function tagsFor(m) {
    if (!isPesde()) return m.realm === 'server' ? '<span class="tag">server</span>' : '';
    const t = (m.targets || []).filter(x => x !== 'roblox');
    return (m.deprecated ? '<span class="tag dep">deprecated</span>' : '') + t.map(x => `<span class="tag">${esc(x === 'roblox_server' ? 'server' : x)}</span>`).join('');
  }
  function rowHTML(id) {
    const { scope, name } = idParts(id);
    const m = W.meta.get(id) || {};
    const p = W.pubs.get(id);
    const fav = W.favorites.has(id);
    const inProj = state.project && state.project.deps.get(id);
    const date = state.sort === 'oldest' ? (p && p.first) : (p && p.last);
    return `<div class="wly-row${id === state.selected ? ' sel' : ''}" data-id="${esc(id)}">
      <button class="wly-star${fav ? ' on' : ''}" title="${fav ? 'Remove from favorites' : 'Add to favorites'}">${fav ? STAR : STAR_O}</button>
      <div class="wly-main">
        <div class="wly-name"><span class="sc">${esc(scope)}/</span><b>${esc(name)}</b>${m.latest ? `<span class="ver">${esc(m.latest)}</span>` : ''}${tagsFor(m)}${inProj ? '<span class="tag proj">in project</span>' : ''}</div>
        <div class="wly-desc">${m.description ? esc(m.description) : m.latest || m.missing ? '<i>No description</i>' : '<span class="sk"></span>'}</div>
      </div>
      <div class="wly-date" title="${date ? (state.sort === 'oldest' ? 'First published ' : 'Last published ') + fmtDate(date) : ''}">${date ? ago(date) : ''}</div>
    </div>`;
  }

  let rowObserver = null;
  function moreRows() {
    if (!root) return;
    const list = root.querySelector('#wly-list');
    const from = state.shown, to = Math.min(state.list.length, from + PAGE);
    if (from >= to) return;
    list.querySelector('.wly-more') && list.querySelector('.wly-more').remove();
    list.insertAdjacentHTML('beforeend', state.list.slice(from, to).map(rowHTML).join(''));
    state.shown = to;
    if (!rowObserver) {
      rowObserver = new IntersectionObserver((entries) => {
        for (const en of entries) if (en.isIntersecting) { wantMeta(en.target.dataset.id); rowObserver.unobserve(en.target); }
      }, { root: list, rootMargin: '300px' });
    }
    list.querySelectorAll('.wly-row:not([data-obs])').forEach(r => { r.dataset.obs = '1'; if (!W.meta.has(r.dataset.id)) rowObserver.observe(r); });
    if (state.shown >= state.list.length) addHistoryButton();
  }

  // Without git, publish dates come from GitHub one page (100 publishes) at a time.
  function addHistoryButton() {
    const list = root && root.querySelector('#wly-list');
    if (!list || list.querySelector('.wly-more')) return;
    if (!(state.sort === 'newest' || state.sort === 'oldest') || W.history.complete || isPesde()) return;
    list.insertAdjacentHTML('beforeend', `<div class="wly-more">${W.history.error ? esc(W.history.error) : '<button class="btn" id="wly-morehist">Load more packages</button>'}</div>`);
    const b = list.querySelector('#wly-morehist');
    if (b) b.onclick = () => maybeLoadMoreHistory();
  }

  function updateRow(id) {
    if (!root) return;
    const row = root.querySelector(`.wly-row[data-id="${CSS.escape(id)}"]`);
    if (row) { const tmp = document.createElement('div'); tmp.innerHTML = rowHTML(id); const n = tmp.firstElementChild; n.dataset.obs = '1'; row.replaceWith(n); }
  }

  function renderNote() {
    const note = root && root.querySelector('#wly-note');
    if (!note) return;
    const H = W.history;
    let html = '';
    if (W.loadError && !W.ids.length) {
      html = `Could not load packages: ${esc(W.loadError.message)}. ${W.loadError.status === 403 ? 'GitHub limits unsigned requests per hour — try again later.' : 'Check your internet connection.'} <button class="btn tiny" id="wly-retry">Retry</button>`;
    } else if (isPesde() && state.sort === 'oldest' && !H.complete) {
      html = H.error ? esc(H.error) : `<div class="spinner small"></div> Loading first-publish dates… ${(H.done || 0).toLocaleString()} / ${(H.total || W.ids.length).toLocaleString()}`;
    } else if (!isPesde() && (state.sort === 'newest' || state.sort === 'oldest') && !H.complete) {
      html = H.error ? esc(H.error) : `Publish dates load in pages from GitHub (${state.list.length.toLocaleString()} shown so far).${window.nativeRojo ? ' Install <b>git</b> to load the full history instantly.' : ' The desktop app with git loads the full history instantly.'}`;
    }
    note.innerHTML = html;
    note.style.display = html ? '' : 'none';
    const retry = note.querySelector('#wly-retry');
    if (retry) retry.onclick = () => reload(true);
  }

  async function maybeLoadMoreHistory() {
    if (!(state.sort === 'newest' || state.sort === 'oldest') || W.history.complete || W.history.loading || W.history.error) return;
    if (isPesde()) return ensureHistoryForSort();
    const list = root && root.querySelector('#wly-list');
    if (list) { const m = list.querySelector('.wly-more'); if (m) m.remove(); list.insertAdjacentHTML('beforeend', '<div class="wly-more"><div class="spinner small"></div> Loading more publish history…</div>'); }
    const ok = await loadHistoryPage(state.sort);
    if (ok) { rebuild(true); }
    else { renderNote(); const m = root && root.querySelector('.wly-more'); if (m) m.remove(); }
  }
  async function ensureHistoryForSort() {
    const H = W.history;
    if (H.complete) return;
    if (isPesde()) {
      // pesde: newest dates come with the list; oldest needs every package's first version (loads by itself)
      const D = W;
      while (W === D && state.sort === 'oldest' && !D.history.complete && !D.history.error) {
        if (D.history.loading) return;
        renderNote();
        const ok = await SRC().loadHistoryPage('oldest');
        if (W !== D) return;
        rebuild(true);
        if (!ok) break;
      }
      return;
    }
    if ((state.sort === 'newest' && !H.newestPage) || (state.sort === 'oldest' && H.oldestPage == null)) await maybeLoadMoreHistory();
  }

  function toggleFav(id) {
    if (W.favorites.has(id)) W.favorites.delete(id); else W.favorites.add(id);
    CE.store.set(source + 'Favorites', Array.from(W.favorites));
    if (state.filter === 'favorites') rebuild(true); else updateRow(id);
    if (state.selected === id) renderDetail();
  }

  async function select(id, scrollIntoView) {
    state.selected = id;
    installLog = '';
    if (root) {
      root.querySelectorAll('.wly-row.sel').forEach(r => r.classList.remove('sel'));
      const row = root.querySelector(`.wly-row[data-id="${CSS.escape(id)}"]`);
      if (row) { row.classList.add('sel'); if (scrollIntoView) row.scrollIntoView({ block: 'nearest' }); }
    }
    renderDetail();
    try { await loadFull(id); } catch (e) { /* fall back to index data */ wantMeta(id); }
    if (state.selected === id) renderDetail();
  }

  /** Everything the details pane shows, for either registry. */
  function detailInfo(id) {
    const { scope, name } = idParts(id);
    const m = W.meta.get(id) || {};
    const p = W.pubs.get(id);
    const inProj = state.project && state.project.deps.get(id);
    if (isPesde()) {
      const entries = m.entries || [];
      const version = m.latest || (p ? Array.from(p.versions.keys()).sort(cmpVersion).pop() : null);
      const at = entries.filter(e => e.version === version);
      const e0 = at[0] || {};
      const groups = { standard: [], peer: [], dev: [] };
      for (const [alias, d] of Object.entries(e0.deps || {})) {
        if (!d.id) continue;
        (groups[d.kind] || groups.standard).push({ alias, id: d.id.toLowerCase(), label: d.id, spec: d.version + (d.target ? ' · ' + d.target : ''), src: d.wally ? 'wally' : 'pesde' });
      }
      const versions = entries.length ? Array.from(new Set(entries.map(e => e.version))).sort((a, b) => cmpVersion(b, a)) : (p ? Array.from(p.versions.keys()).sort((a, b) => cmpVersion(b, a)) : []);
      const targets = at.length ? at.map(e => e.target) : (m.targets || []);
      const alias = inProj ? inProj.alias : name;
      return {
        version, versions, full: !!m.full, targets,
        realm: targets.length ? targets.join(', ') : null, realmLabel: 'Targets',
        license: e0.license || m.license, authors: e0.authors && e0.authors.length ? e0.authors : (m.authors || []),
        repository: e0.repository || m.repository, homepage: null,
        site: `https://pesde.dev/packages/${scope}/${name}`, siteName: 'pesde.dev',
        deprecated: m.deprecated,
        groups: [['', groups.standard], ['Peer', groups.peer], ['Dev', groups.dev]],
        line: (v) => `${alias} = { name = "${id}", version = "^${v}" }`,
        server: false, hasDeps: !!entries.length
      };
    }
    const versions = m.versions || [];
    const latest = versions.find(v => v.package.version === m.latest) || versions[0];
    const pkg = latest ? latest.package : {};
    const version = m.latest || (p ? Array.from(p.versions.keys()).sort(cmpVersion).pop() : null);
    const group = (obj) => Object.entries(obj || {}).map(([alias, spec]) => {
      const mm = /^([^@]+)@(.+)$/.exec(spec) || [];
      return { alias, id: (mm[1] || spec).toLowerCase(), label: mm[1] || spec, spec: mm[2] || '', src: 'wally' };
    });
    const alias = inProj ? inProj.alias : aliasFor(name);
    return {
      version, full: !!m.full,
      versions: versions.length ? versions.map(v => v.package.version) : (p ? Array.from(p.versions.keys()).sort((a, b) => cmpVersion(b, a)) : []),
      realm: pkg.realm, realmLabel: 'Realm', license: pkg.license, authors: pkg.authors || [],
      repository: pkg.repository, homepage: pkg.homepage,
      site: `https://wally.run/package/${scope}/${name}`, siteName: 'wally.run',
      groups: latest ? [['', group(latest.dependencies)], ['Server', group(latest['server-dependencies'])], ['Dev', group(latest['dev-dependencies'])]] : [],
      line: (v) => `${alias} = "${id}@${v}"`,
      server: pkg.realm === 'server', hasDeps: !!latest
    };
  }

  function depLinks(list) {
    if (!list.length) return '<span class="muted">None</span>';
    return list.map(d => `<div class="wly-dep"><code>${esc(d.alias)}</code> <a href="#" data-open="${esc(d.id)}" data-src="${d.src}">${esc(d.label)}</a> <span class="muted">${esc(d.spec)}${d.src !== source ? ' · ' + TOOL_TITLE[d.src] : ''}</span></div>`).join('');
  }

  async function renderDetail() {
    const el = root && root.querySelector('#wly-detail');
    if (!el) return;
    const id = state.selected;
    if (!id) {
      el.innerHTML = `<div class="wly-placeholder">${ICON}<p>Select a package to see its details, versions and README.</p>
        <p class="muted small">Data from the official ${isPesde() ? 'pesde registry (pesde.dev)' : 'Wally registry (wally.run)'}. Click ☆ to keep a package in Favorites.</p></div>`;
      return;
    }
    const { scope, name } = idParts(id);
    const m = W.meta.get(id) || {};
    const p = W.pubs.get(id);
    const fav = W.favorites.has(id);
    const I = detailInfo(id);
    const inProj = state.project && state.project.deps.get(id);
    const version = I.version;
    const man = MANIFEST();
    const inSpec = inProj && (inProj.spec === version || inProj.spec === '^' + version);
    const links = [
      `<a href="${esc(I.site)}" target="_blank" rel="noopener">${I.siteName}</a>`,
      I.repository ? `<a href="${esc(I.repository)}" target="_blank" rel="noopener">Repository</a>` : '',
      I.homepage ? `<a href="${esc(I.homepage)}" target="_blank" rel="noopener">Homepage</a>` : ''
    ].filter(Boolean).join(' · ');
    const grp = I.groups.filter(([, list], i) => i === 0 || list.length);
    el.innerHTML = `<div class="wly-d">
      <div class="wly-d-head">
        <div><div class="wly-d-scope">${esc(scope)}/</div><h2>${esc(name)}</h2></div>
        <button class="btn${fav ? ' fav-on' : ''}" id="wly-fav">${fav ? STAR + ' Favorited' : STAR_O + ' Favorite'}</button>
      </div>
      ${I.deprecated ? `<div class="wly-deprecated">Deprecated: ${esc(I.deprecated)}</div>` : ''}
      <p class="wly-d-desc">${m.description ? esc(m.description) : '<span class="muted">No description.</span>'}</p>
      <div class="wly-d-stats">
        ${version ? `<div><span>Latest</span><b>${esc(version)}</b></div>` : ''}
        <div><span>Versions</span><b>${I.versions.length || (p ? p.count : '–')}</b></div>
        ${I.realm ? `<div><span>${I.realmLabel}</span><b>${esc(I.realm)}</b></div>` : ''}
        ${I.license ? `<div><span>License</span><b>${esc(I.license)}</b></div>` : ''}
        ${p ? `<div><span>Updated</span><b title="${fmtDate(p.last)}">${ago(p.last)}</b></div>${p.partial ? '' : `<div><span>Created</span><b>${fmtDate(p.first)}</b></div>`}` : ''}
      </div>
      ${I.authors.length ? `<div class="wly-d-authors"><span class="muted">By</span> ${I.authors.map(a => esc(String(a).replace(/\s*[<(][^>)]*[>)]\s*/g, ' ').trim())).filter(Boolean).join(', ')}</div>` : ''}
      <div class="wly-d-links">${links}</div>
      ${version ? `<div class="wly-install">
        <div class="wly-code"><code id="wly-line">${esc(I.line(version))}</code><button class="btn tiny" id="wly-copy">Copy</button></div>
        <div class="rojo-row">
          <button class="btn primary" id="wly-add">${inProj ? (inSpec ? '✓ In ' + man : 'Update in ' + man) : 'Add to ' + man}</button>
          ${inProj ? '<button class="btn" id="wly-remove">Remove</button>' : ''}
          ${window.nativeRojo ? `<button class="btn" id="wly-install" title="Download the packages listed in ${man}">Run ${source} install</button>` : ''}
          ${!I.server ? '<label class="wly-dev"><input type="checkbox" id="wly-devdep"> dev dependency</label>' : ''}
        </div>
        ${inProj ? `<div class="muted small">In this project as <code>${esc(inProj.alias)}</code> = ${esc(inProj.spec)} (${esc(inProj.section)})</div>` : ''}
        ${installLog ? `<pre class="wly-log">${esc(installLog)}</pre>` : ''}
      </div>` : ''}
      ${I.hasDeps ? `<div class="wly-sec"><h3>Dependencies</h3>${grp.map(([label, list]) => (label ? `<h4>${label}</h4>` : '') + depLinks(list)).join('')}</div>` : ''}
      ${I.versions.length ? `<div class="wly-sec"><h3>Versions</h3><div class="wly-versions">${I.versions.slice(0, 60).map(v => {
        const ts = p && p.versions.get(v);
        return `<div class="wly-ver"><code>${esc(v)}</code><span class="muted">${ts ? fmtDate(ts) : ''}</span><button class="btn tiny" data-copyver="${esc(v)}">Copy</button></div>`;
      }).join('')}</div></div>` : ''}
      <div class="wly-sec"><h3>README</h3><div class="wly-readme" id="wly-readme"><div class="muted"><div class="spinner small"></div> Loading README…</div></div></div>
    </div>`;
    el.scrollTop = 0;
    bindDetail(el, id, version, I);
    if (version) {
      try {
        const text = await loadReadme(id, version);
        if (state.selected !== id) return;
        const box = el.querySelector('#wly-readme');
        if (box) box.innerHTML = text ? renderMarkdown(text) : '<span class="muted">This package has no README.</span>';
        if (box) box.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
      } catch (e) {
        const box = el.querySelector('#wly-readme');
        if (box && state.selected === id) box.innerHTML = '<span class="muted">Could not load the README.</span>';
      }
    } else {
      const box = el.querySelector('#wly-readme');
      if (box) box.innerHTML = '<span class="muted">Loading package information…</span>';
    }
  }

  function bindDetail(el, id, version, I) {
    const $ = (s) => el.querySelector(s);
    const man = MANIFEST(), tool = source;
    $('#wly-fav').onclick = () => toggleFav(id);
    const copy = (text, btn) => navigator.clipboard.writeText(text).then(() => { if (btn) { const t = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = t; }, 1200); } });
    if ($('#wly-copy')) $('#wly-copy').onclick = (e) => copy($('#wly-line').textContent, e.currentTarget);
    el.querySelectorAll('[data-copyver]').forEach(b => b.onclick = () => copy(I.line(b.dataset.copyver), b));
    el.querySelectorAll('[data-open]').forEach(a => a.onclick = (e) => {
      e.preventDefault();
      if (a.dataset.src && a.dataset.src !== source) switchSource(a.dataset.src).then(() => select(a.dataset.open, true));
      else select(a.dataset.open);
    });
    if ($('#wly-add')) $('#wly-add').onclick = async () => {
      try {
        const r = await addToToml(id, version, I.server ? 'server' : 'shared', $('#wly-devdep') && $('#wly-devdep').checked);
        if (!r) return;
        CE.toast(`${r.action === 'added' ? 'Added' : 'Updated'} <b>${esc(id)}@${esc(version)}</b> in ${man} [${esc(r.section)}].${window.nativeRojo ? ` Click "Run ${tool} install" to download it.` : ` Run <code>${tool} install</code> to download it.`}`, '', 6000);
        renderDetail(); updateRow(id);
      } catch (e) { CE.toast(esc(e.message), 'error', 6000); }
    };
    if ($('#wly-remove')) $('#wly-remove').onclick = async () => {
      try { await removeFromToml(id); CE.toast(`Removed ${esc(id)} from ${man}.`); } catch (e) { CE.toast(esc(e.message), 'warn', 6000); }
      renderDetail(); updateRow(id); if (state.filter === 'project') rebuild(true);
    };
    if ($('#wly-install')) $('#wly-install').onclick = () => runInstall(tool).catch(e => { installLog += '\n' + e.message; renderDetail(); });
  }

  // ---------------- tiny markdown renderer (safe: escapes everything first) ----------------
  function renderMarkdown(src) {
    src = src.replace(/\r\n/g, '\n')
      .replace(/<img[^>]*\bsrc=["'](https?:[^"']+)["'][^>]*>/gi, '![]($1)')
      .replace(/<a[^>]*\bhref=["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(div|p|span|center|picture|source|details|summary|sup|sub|b|i|strong|em|h\d)[^>]*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    const inline = (t) => esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/!\[([^\]]*)\]\((https?:[^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, '<img alt="$1" src="$2" loading="lazy">')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, '<a href="$2">$1</a>')
      .replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~([^~]+)~~/g, '<s>$1</s>');
    const lines = src.split('\n');
    let html = '', i = 0, para = [];
    const flush = () => { if (para.length) { html += '<p>' + inline(para.join(' ')) + '</p>'; para = []; } };
    while (i < lines.length) {
      const l = lines[i];
      const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(l);
      if (fence) {
        flush();
        const body = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
        i++;
        html += `<pre><code>${esc(body.join('\n'))}</code></pre>`;
        continue;
      }
      const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
      if (h) { flush(); const n = Math.min(6, h[1].length + 1); html += `<h${n}>${inline(h[2])}</h${n}>`; i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); html += '<hr>'; i++; continue; }
      if (/^\s*>/.test(l)) {
        flush();
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        html += '<blockquote>' + renderMarkdown(body.join('\n')) + '</blockquote>';
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        flush();
        const ordered = /^\s*\d/.test(l);
        const items = [];
        while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          if (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, '').replace(/^\[( |x)\]\s*/i, (m) => (/x/i.test(m) ? '☑ ' : '☐ ')));
          else items[items.length - 1] += ' ' + lines[i].trim();
          i++;
        }
        html += `<${ordered ? 'ol' : 'ul'}>${items.map(t => '<li>' + inline(t) + '</li>').join('')}</${ordered ? 'ol' : 'ul'}>`;
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l) && lines[i + 1] && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        flush();
        const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        const head = row(l);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(row(lines[i++]));
        html += `<table><thead><tr>${head.map(c => '<th>' + inline(c) + '</th>').join('')}</tr></thead><tbody>${rows.map(r => '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('')}</tbody></table>`;
        continue;
      }
      if (!l.trim()) { flush(); i++; continue; }
      para.push(l.trim());
      i++;
    }
    flush();
    return html;
  }
  W.renderMarkdown = renderMarkdown;

  // ---------------- page ----------------
  async function reload(force) {
    try {
      await loadIndex(force);
    } catch (e) {
      W.loadError = e;
    }
    rebuild();
    if (state.selected) renderDetail();
  }

  CE.pages = CE.pages || {};
  CE.pages.wally = {
    title: 'Packages',
    icon: ICON,
    async render(el, opts) {
      const fresh = !el.querySelector('.wly');
      root = el;
      if (opts && opts.source && opts.source !== source && SOURCES[opts.source]) {
        if (fresh) { source = opts.source; W = DATA[source]; state = STATES[source]; CE.store.set('pkgSource', source); }
        else { await switchSource(opts.source); opts.source = null; }
      }
      if (fresh) {
        if (!state.sortLoaded) { state.sort = CE.store.get(source + 'Sort', CE.store.get('wallySort', 'relevance')); state.sortLoaded = true; }
        shell(el);
        renderDetail();
      }
      if (opts && opts.query != null && opts.query !== state.query) { state.query = opts.query; el.querySelector('#wly-q').value = state.query; runApiSearch(); }
      await readProjectToml();
      if (!W.ids.length) await reload(false); else if (fresh) rebuild();
      if (opts && opts.select) select(opts.select, true);
      setTimeout(() => { const q = el.querySelector('#wly-q'); if (q && fresh) q.focus(); }, 30);
      ensureHistoryForSort();
    },
    onClose() { if (root) root.innerHTML = ''; root = null; rowObserver = null; }
  };

  CE.on('ready', () => {
    CE.app.cmd('wally.open', 'Browse Wally Packages', null, () => CE.openPage('wally', { source: 'wally' }), { category: 'Packages' });
    CE.app.cmd('pesde.open', 'Browse pesde Packages', null, () => CE.openPage('wally', { source: 'pesde' }), { category: 'Packages' });
    CE.app.cmd('wally.install', 'Run wally install', null, () => runInstall('wally').catch(e => CE.toast(esc(e.message), 'error')), { category: 'Packages' });
    CE.app.cmd('pesde.install', 'Run pesde install', null, () => runInstall('pesde').catch(e => CE.toast(esc(e.message), 'error')), { category: 'Packages' });
    const btn = document.getElementById('ab-wally');
    if (btn) btn.onclick = () => CE.openPage('wally');
    CE.on('folder', () => { readProjectToml().then(() => { if (root) { rebuild(true); renderDetail(); } }); });
    CE.on('saved', (d) => { if (d && d.path === MANIFEST()) readProjectToml().then(() => { if (root) { rebuild(true); renderDetail(); } }); });
  });
})();
