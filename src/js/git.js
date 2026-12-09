/*
 * Git / Source Control (desktop app): changes view with stage / unstage / discard, commit,
 * push / pull / sync / fetch, branches, merge, stash, init and clone, diffs in editor tabs,
 * change bars in the editor gutter, Explorer colors and a history of recent commits.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const N = () => window.nativeGit;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, el) => (el || document).querySelector(s);
  const svg = (d, w) => `<svg viewBox="0 0 16 16" width="${w || 16}" height="${w || 16}">${d}</svg>`;
  const I = {
    check: svg('<path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'),
    refresh: svg('<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5" fill="none" stroke="currentColor" stroke-linecap="round"/>'),
    more: svg('<circle cx="3.5" cy="8" r="1.1" fill="currentColor"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor"/>'),
    plus: svg('<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
    minus: svg('<path d="M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
    discard: svg('<path d="M5 4L2.5 6.5 5 9M2.8 6.5H10a3.3 3.3 0 0 1 0 6.6H6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'),
    file: svg('<path d="M4 1.5h5l3 3v10H4z M9 1.5v3h3" fill="none" stroke="currentColor" stroke-linejoin="round"/>'),
    branch: svg('<circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="11.5" cy="5.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M4.5 5.1v5.8M11.5 7.1c0 3-4 2.5-6.6 4.3" fill="none" stroke="currentColor" stroke-width="1.1"/>', 14),
    sync: svg('<path d="M12.5 6A4.8 4.8 0 0 0 3.6 5M3.5 10a4.8 4.8 0 0 0 8.9 1M3.4 2.6V5.2H6M12.6 13.4v-2.6H10" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>', 14),
    cloud: svg('<path d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.7-.8A3.4 3.4 0 0 0 4.5 12.5zM8 7v4.5M6.2 8.6L8 6.8l1.8 1.8" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round"/>', 14),
    diff: svg('<path d="M4 2v7M1 5.5h6M9 11h6M3 13.5h4M12 2.5v6" stroke="#E2C08D" stroke-width="1.3" stroke-linecap="round" fill="none"/>'),
    chevron: svg('<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>', 14),
    commit: svg('<circle cx="8" cy="8" r="2.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M1.5 8h3.9M10.6 8h3.9" stroke="currentColor" stroke-width="1.2"/>', 14),
    prev: svg('<path d="M8 12V4M4.5 7.5L8 4l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'),
    next: svg('<path d="M8 4v8M4.5 8.5L8 12l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'),
    split: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor"/><path d="M8 2.5v11" stroke="currentColor"/>')
  };

  const G = CE.Git = {
    available: null, version: '', reason: '',
    top: null, prefix: '',
    head: null, branch: null, detached: false, initial: false, upstream: null, ahead: 0, behind: 0,
    conflicts: [], staged: [], changes: [],
    status: new Map(), dirs: new Map(), ignored: new Set(),
    remotes: [], commits: [], merging: false,
    busy: 0, op: '', progress: '', log: [],
    collapsed: new Set(CE.store ? CE.store.get('scmCollapsed', ['commits']) : ['commits'])
  };
  const S = () => CE.settings || {};

  // ---------------- running git ----------------
  let opSeq = 0;
  async function git(args, opts = {}) {
    if (!N()) throw new Error('Git needs the desktop app.');
    const cwd = opts.cwd || G.top || (CE.fs && CE.fs.root && CE.fs.root.abs);
    const id = 'op' + (++opSeq);
    const r = await N().run({ cwd, args, input: opts.input, progress: !!opts.progress, id });
    logLine('> git ' + args.map(a => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' '), (r.stdout || '').length > 2000 ? '' : r.stdout, r.stderr);
    if (r.missing) { G.available = false; G.reason = 'missing'; render(); throw new Error('Git is not installed.'); }
    if (r.code !== 0 && !opts.allowFail) {
      const e = new Error(cleanErr(r.stderr || r.stdout) || ('git exited with code ' + r.code));
      e.result = r;
      throw e;
    }
    return r;
  }
  function logLine(cmd, out, err) {
    G.log.push(cmd);
    for (const t of [out, err]) if (t && t.trim()) G.log.push(t.replace(/\s+$/, ''));
    if (G.log.length > 400) G.log.splice(0, G.log.length - 400);
  }
  const cleanErr = (t) => String(t || '').split(/\r?\n/).map(l => l.replace(/^(error|fatal|hint): ?/, '')).filter(l => l.trim() && !/^\s*\(use "git/.test(l)).slice(0, 6).join('\n').slice(0, 600);
  function showError(e, what) {
    const msg = esc(e && e.message || e).replace(/\n/g, '<br>');
    CE.toast(`${what ? esc(what) + ': ' : ''}${msg}`, 'error', 9000);
  }

  /** Mutating operations run one at a time and show progress in the view and status bar. */
  async function op(label, fn, opts = {}) {
    if (G.busy && !opts.parallel) { CE.toast('Git is busy (' + esc(G.op) + ')…', 'warn'); return; }
    G.busy++; G.op = label; G.progress = '';
    render(); renderStatusBar();
    try { return await fn(); }
    catch (e) { if (!opts.quiet) showError(e, opts.errorTitle || label); else throw e; }
    finally {
      G.busy--; G.op = ''; G.progress = '';
      await refresh(true);
      if (opts.reload) await reloadOpenDocs();
    }
  }

  // repo path (relative to the repository top) <-> editor path (relative to the opened folder)
  const toEditor = (rp) => (G.prefix ? (rp.startsWith(G.prefix) ? rp.slice(G.prefix.length) : null) : rp);
  const toRepo = (p) => G.prefix + p;

  // ---------------- status ----------------
  const LETTER = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', T: 'M', U: '!', '?': 'U' };
  const CLS = { M: 'modified', T: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'added', '?': 'untracked', '!': 'conflict' };
  const TITLE = { M: 'Modified', T: 'Type changed', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Untracked', '!': 'Conflict' };
  const RANK = { conflict: 4, deleted: 3, modified: 2, renamed: 2, added: 1, untracked: 1 };

  async function detect() {
    G.top = null; G.prefix = '';
    if (!N()) { G.available = false; G.reason = 'browser'; return; }
    if (!CE.fs || !CE.fs.root || !CE.fs.root.abs) return;
    if (G.available == null || G.available === false) {
      try {
        const r = await N().run({ args: ['--version'] });
        if (r.missing || r.code !== 0) { G.available = false; G.reason = 'missing'; return; }
        G.available = true; G.version = (r.stdout.match(/\d+\.\d+(\.\d+)?/) || [''])[0];
      } catch (e) { G.available = false; G.reason = 'missing'; return; }
    }
    const r = await N().run({ cwd: CE.fs.root.abs, args: ['rev-parse', '--show-toplevel', '--show-prefix'] });
    if (r.code !== 0) return;
    const lines = r.stdout.split(/\r?\n/);
    G.top = lines[0].trim();
    G.prefix = (lines[1] || '').trim();
  }

  let lastRaw = null, refreshing = null, again = false;
  async function refresh(force) {
    if (refreshing) { again = true; return refreshing; }
    refreshing = (async () => {
      do {
        again = false;
        try { await doRefresh(force); } catch (e) { console.warn('git refresh', e); }
      } while (again);
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function doRefresh(force) {
    if (!G.top) {
      const had = G.status.size || G.ignored.size;
      G.status.clear(); G.dirs.clear(); G.ignored.clear(); G.staged = []; G.changes = []; G.conflicts = []; G.commits = [];
      if (had) CE.app.Tree.render();
      render(); renderStatusBar(); updateGutter();
      return;
    }
    const [st, ig] = await Promise.all([
      git(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], { allowFail: true }),
      S().gitDecorations !== false ? git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { allowFail: true }) : Promise.resolve({ stdout: '' })
    ]);
    if (st.code !== 0) { await detect(); if (!G.top) return doRefresh(force); return; }
    const raw = st.stdout + '\u0001' + ig.stdout;
    const changed = raw !== lastRaw;
    lastRaw = raw;
    if (changed || force) {
      parseStatus(st.stdout);
      G.ignored = new Set(ig.stdout.split('\0').filter(Boolean).map(p => toEditor(p.replace(/\/$/, ''))).filter(p => p != null));
      baseCache.clear();
      await loadExtras();
      CE.app.Tree.render();
      updateGutter();
    }
    render(); renderStatusBar();
  }

  function parseStatus(out) {
    const parts = out.split('\0');
    G.head = null; G.branch = null; G.detached = false; G.initial = false; G.upstream = null; G.ahead = 0; G.behind = 0;
    const staged = [], changes = [], conflicts = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p) continue;
      if (p.startsWith('# ')) {
        const [, key, ...rest] = p.split(' ');
        const val = rest.join(' ');
        if (key === 'branch.oid') { G.head = val === '(initial)' ? null : val; G.initial = val === '(initial)'; }
        else if (key === 'branch.head') { G.detached = val === '(detached)'; G.branch = G.detached ? null : val; }
        else if (key === 'branch.upstream') G.upstream = val;
        else if (key === 'branch.ab') { const m = /\+(\d+) -(\d+)/.exec(val); if (m) { G.ahead = +m[1]; G.behind = +m[2]; } }
        continue;
      }
      const t = p[0];
      if (t === '1' || t === '2') {
        const f = p.split(' ');
        const xy = f[1];
        const path = f.slice(t === '1' ? 8 : 9).join(' ');
        const orig = t === '2' ? parts[++i] : null;
        if (xy[0] !== '.') staged.push(entry(path, xy[0], orig, 'staged'));
        if (xy[1] !== '.') changes.push(entry(path, xy[1], null, 'changes'));
      } else if (t === 'u') {
        const f = p.split(' ');
        conflicts.push(entry(f.slice(10).join(' '), '!', null, 'conflict', f[1]));
      } else if (t === '?') {
        changes.push(entry(p.slice(2), '?', null, 'changes'));
      }
    }
    const byName = (a, b) => a.rp.localeCompare(b.rp);
    G.staged = staged.sort(byName); G.changes = changes.sort(byName); G.conflicts = conflicts.sort(byName);
    // explorer decorations: worktree state wins over index state, conflicts over everything
    G.status = new Map(); G.dirs = new Map();
    for (const list of [G.staged, G.changes, G.conflicts]) {
      for (const e of list) {
        if (e.path == null) continue;
        const prev = G.status.get(e.path);
        if (!prev || RANK[e.cls] >= RANK[prev.cls] || list !== G.staged) G.status.set(e.path, e);
        const segs = e.path.split('/');
        for (let k = 1; k < segs.length; k++) {
          const dir = segs.slice(0, k).join('/');
          const cur = G.dirs.get(dir);
          if (!cur || RANK[e.cls] > RANK[cur]) G.dirs.set(dir, e.cls);
        }
      }
    }
  }
  function entry(rp, code, orig, group, xy) {
    const path = toEditor(rp);
    return { rp, path, orig, code, group, xy, letter: LETTER[code] || code, cls: CLS[code] || 'modified', title: TITLE[code] || code, name: rp.slice(rp.lastIndexOf('/') + 1), dir: rp.includes('/') ? rp.slice(0, rp.lastIndexOf('/')) : '' };
  }

  async function loadExtras() {
    const [rem, log, merge] = await Promise.all([
      git(['remote', '-v'], { allowFail: true }),
      G.initial ? Promise.resolve({ stdout: '' }) : git(['log', '-n', '40', '--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1f%D%x1e'], { allowFail: true }),
      git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { allowFail: true })
    ]);
    const remotes = new Map();
    for (const line of rem.stdout.split(/\r?\n/)) { const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)/.exec(line); if (m && !remotes.has(m[1])) remotes.set(m[1], m[2]); }
    G.remotes = Array.from(remotes, ([name, url]) => ({ name, url }));
    G.commits = log.stdout.split('\x1e').map(s => s.trim()).filter(Boolean).map(s => {
      const [hash, short, author, at, subject, refs] = s.split('\x1f');
      return { hash, short, author, at: +at, subject, refs: (refs || '').split(',').map(x => x.trim()).filter(Boolean) };
    });
    G.merging = merge.code === 0;
  }

  // ---------------- explorer decorations ----------------
  function isIgnored(path) {
    if (!G.ignored.size) return false;
    if (G.ignored.has(path)) return true;
    for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) if (G.ignored.has(path.slice(0, i))) return true;
    return false;
  }
  CE.decorate = function (path, kind) {
    if (!G.top || S().gitDecorations === false) return null;
    const st = G.status.get(path);
    if (st) return { cls: 'scm-' + st.cls, badge: st.letter, title: st.title };
    if (kind === 'directory' && G.dirs.has(path)) return { cls: 'scm-' + G.dirs.get(path), badge: '•', title: 'Contains changes' };
    if (isIgnored(path)) return { cls: 'scm-ignored', title: 'Ignored' };
    return null;
  };

  // ---------------- view ----------------
  let message = CE.store ? CE.store.get('scmMessage', '') : '';
  function ago(ts) {
    const s = Math.max(0, Date.now() / 1000 - ts);
    for (const [n, u] of [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']]) if (s >= n) { const k = Math.floor(s / n); return `${k} ${u}${k > 1 ? 's' : ''} ago`; }
    return 'just now';
  }
  function actionBtn(id, icon, title) { return `<button data-scm="${id}" title="${esc(title)}">${icon}</button>`; }

  function render() {
    const body = $('#scm-body'), actions = $('#scm-actions');
    if (!body) return;
    renderBadge();
    if (G.available === false || !CE.fs || !CE.fs.root || !G.top) {
      actions.innerHTML = G.top ? '' : (G.available ? actionBtn('refresh', I.refresh, 'Refresh') : '');
      body.innerHTML = emptyState();
      bindEmpty(body);
      return;
    }
    actions.innerHTML = actionBtn('commit', I.check, 'Commit (Ctrl+Enter)') + actionBtn('refresh', I.refresh, 'Refresh') + actionBtn('more', I.more, 'More Actions…');
    const total = G.staged.length + G.changes.length + G.conflicts.length;
    const where = G.branch || (G.head ? G.head.slice(0, 8) : 'main');
    const syncLabel = !G.upstream ? (G.branch && G.remotes.length ? `${I.cloud} Publish Branch` : '') : (G.ahead || G.behind) ? `${I.sync} Sync Changes ${G.behind ? G.behind + '↓ ' : ''}${G.ahead ? G.ahead + '↑' : ''}` : '';
    const commitLabel = G.merging && !G.conflicts.length ? 'Commit Merge' : (G.staged.length || !total || S().gitSmartCommit === 'never') ? 'Commit' : 'Commit All';
    const useSync = !total && syncLabel && !G.merging;
    let html = `${G.busy ? `<div class="scm-progress"><div></div></div>` : ''}
      <div class="scm-input">
        <textarea id="scm-message" rows="1" spellcheck="true" placeholder="Message (Ctrl+Enter to commit on '${esc(where)}')">${esc(message)}</textarea>
        <button class="btn primary scm-commit" id="scm-commit-btn" ${G.busy ? 'disabled' : ''}>${useSync ? syncLabel : I.check + ' ' + commitLabel}</button>
        ${G.busy ? `<div class="scm-op">${esc(G.op)}${G.progress ? ' — ' + esc(G.progress) : ''}</div>` : ''}
        ${G.merging ? `<div class="scm-note">Merging${G.conflicts.length ? ` — resolve ${G.conflicts.length} conflict${G.conflicts.length > 1 ? 's' : ''}, then stage the files` : ''}. <a href="#" data-scm="mergeAbort">Abort merge</a></div>` : ''}
      </div>`;
    const section = (id, title, list, acts) => {
      if (!list.length) return '';
      const closed = G.collapsed.has(id);
      return `<div class="scm-sec${closed ? ' closed' : ''}" data-sec="${id}">
        <div class="scm-sec-head" data-toggle="${id}"><span class="tw">${I.chevron}</span><span class="t">${title}</span><span class="acts">${acts}</span><span class="count">${list.length}</span></div>
        ${closed ? '' : list.map(e => rowHTML(e, id)).join('')}
      </div>`;
    };
    html += section('conflicts', 'Merge Changes', G.conflicts, actionBtn('stageAllConflicts', I.plus, 'Stage All Merge Changes'));
    html += section('staged', 'Staged Changes', G.staged, actionBtn('unstageAll', I.minus, 'Unstage All Changes'));
    html += section('changes', 'Changes', G.changes, actionBtn('discardAll', I.discard, 'Discard All Changes') + actionBtn('stageAll', I.plus, 'Stage All Changes'));
    if (!total && !G.busy) html += `<div class="scm-clean">${G.initial ? 'No changes yet. Create or add files, then commit them here.' : 'No changes. Your working tree is clean.'}</div>`;
    if (G.commits.length) {
      const closed = G.collapsed.has('commits');
      html += `<div class="scm-sec${closed ? ' closed' : ''}" data-sec="commits">
        <div class="scm-sec-head" data-toggle="commits"><span class="tw">${I.chevron}</span><span class="t">Commits</span><span class="acts"></span><span class="count">${G.commits.length >= 40 ? '40+' : G.commits.length}</span></div>
        ${closed ? '' : G.commits.map(c => `<div class="scm-commit-row" data-commit="${c.hash}" title="${esc(c.subject)}\n${esc(c.author)} · ${new Date(c.at * 1000).toLocaleString()}\n${c.short}">
          <span class="dot">${I.commit}</span><span class="label">${esc(c.subject)}</span>${c.refs.map(r => `<span class="ref${/^HEAD/.test(r) ? ' head' : /\//.test(r) ? ' remote' : ''}">${esc(r.replace(/^HEAD -> /, ''))}</span>`).join('')}<span class="desc">${esc(c.author)} · ${ago(c.at)}</span></div>`).join('')}
      </div>`;
    }
    const keepScroll = body.scrollTop;
    const hadFocus = document.activeElement && document.activeElement.id === 'scm-message';
    const sel = hadFocus ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    body.innerHTML = html;
    body.scrollTop = keepScroll;
    const ta = $('#scm-message');
    autosize(ta);
    if (hadFocus) { ta.focus(); ta.setSelectionRange(sel[0], sel[1]); }
    bind(body, actions);
  }
  function rowHTML(e, sec) {
    const acts = sec === 'staged' ? actionBtn('open', I.file, 'Open File') + actionBtn('unstage', I.minus, 'Unstage Changes')
      : sec === 'conflicts' ? actionBtn('open', I.file, 'Open File') + actionBtn('stage', I.plus, 'Stage (Mark Resolved)')
        : actionBtn('open', I.file, 'Open File') + actionBtn('discard', I.discard, 'Discard Changes') + actionBtn('stage', I.plus, 'Stage Changes');
    return `<div class="scm-row scm-${e.cls}" data-rp="${esc(e.rp)}" data-sec="${sec}" title="${esc(e.rp)} • ${esc(e.title)}${e.orig ? ' (from ' + esc(e.orig) + ')' : ''}">
      <span class="icon">${CE.app.fileIcon(e.name, 'file')}</span><span class="label${e.code === 'D' ? ' strike' : ''}">${esc(e.name)}</span><span class="desc">${esc(e.dir)}</span>
      <span class="acts">${acts}</span><span class="letter">${esc(e.letter)}</span></div>`;
  }
  function autosize(ta) { if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(200, ta.scrollHeight + 2) + 'px'; }

  function emptyState() {
    if (G.available === false && G.reason === 'browser') return `<div class="scm-empty"><p>Source control needs the desktop app (it runs <b>git</b> on your computer).</p><p class="muted">Start Umbra with <b>Start Umbra.bat</b>.</p></div>`;
    if (G.available === false) return `<div class="scm-empty"><p><b>Git isn't installed</b> (or isn't on your PATH).</p><p>Install it from <a href="https://git-scm.com/downloads" target="_blank" rel="noopener">git-scm.com</a>, then restart Umbra.</p><button class="btn" data-scm="recheck">Check Again</button></div>`;
    if (!CE.fs || !CE.fs.root) return `<div class="scm-empty"><p>Open a folder to use source control, or clone a repository.</p><button class="btn primary" data-scm="openFolder">Open Folder</button><button class="btn" data-scm="clone">Clone Repository</button></div>`;
    if (G.available == null) return `<div class="scm-empty muted"><div class="spinner small"></div> Looking for git…</div>`;
    return `<div class="scm-empty"><p>This folder isn't a git repository yet.</p>
      <button class="btn primary" data-scm="init">Initialize Repository</button>
      <p class="muted small">Creates a repository here and adds a .gitignore for Roblox projects (Packages, node_modules, …) if there isn't one.</p>
      <button class="btn" data-scm="clone">Clone Repository</button></div>`;
  }
  function bindEmpty(body) {
    body.querySelectorAll('[data-scm]').forEach(b => b.onclick = (ev) => { ev.preventDefault(); runAction(b.dataset.scm); });
    const a = $('#scm-actions');
    a && a.querySelectorAll('[data-scm]').forEach(b => b.onclick = () => runAction(b.dataset.scm));
  }

  function bind(body, actions) {
    actions.querySelectorAll('[data-scm]').forEach(b => b.onclick = (ev) => runAction(b.dataset.scm, null, ev));
    const ta = $('#scm-message');
    ta.oninput = () => { message = ta.value; CE.store.set('scmMessage', message); autosize(ta); };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); } };
    $('#scm-commit-btn').onclick = () => {
      const total = G.staged.length + G.changes.length + G.conflicts.length;
      if (!total && !G.merging && (G.ahead || G.behind || (!G.upstream && G.branch && G.remotes.length))) return G.upstream ? sync() : publish();
      commit();
    };
    body.querySelectorAll('[data-toggle]').forEach(h => h.onclick = (e) => {
      if (e.target.closest('button')) return;
      const id = h.dataset.toggle;
      if (G.collapsed.has(id)) G.collapsed.delete(id); else G.collapsed.add(id);
      CE.store.set('scmCollapsed', Array.from(G.collapsed));
      render();
    });
    body.querySelectorAll('.scm-sec-head [data-scm]').forEach(b => b.onclick = (e) => { e.stopPropagation(); runAction(b.dataset.scm); });
    body.querySelectorAll('.scm-row').forEach(row => {
      const e = findEntry(row.dataset.rp, row.dataset.sec);
      row.onclick = (ev) => {
        const b = ev.target.closest('[data-scm]');
        if (b) { ev.stopPropagation(); runAction(b.dataset.scm, e); return; }
        openChange(e);
      };
      row.oncontextmenu = (ev) => { ev.preventDefault(); rowMenu(ev, e); };
    });
    body.querySelectorAll('.scm-note [data-scm]').forEach(b => b.onclick = (ev) => { ev.preventDefault(); runAction(b.dataset.scm); });
    body.querySelectorAll('[data-commit]').forEach(r => r.onclick = () => showCommit(G.commits.find(c => c.hash === r.dataset.commit)));
  }
  function findEntry(rp, sec) {
    const list = sec === 'staged' ? G.staged : sec === 'conflicts' ? G.conflicts : G.changes;
    return list.find(e => e.rp === rp);
  }
  function rowMenu(ev, e) {
    const items = [
      { label: 'Open Changes', run: () => openChange(e) },
      { label: 'Open File', run: () => openFile(e) },
      '-',
      e.group === 'staged' ? { label: 'Unstage Changes', run: () => unstage([e]) } : { label: 'Stage Changes', run: () => stage([e]) },
      e.group === 'changes' ? { label: 'Discard Changes', run: () => discard([e]) } : null,
      e.code === '?' ? { label: 'Add to .gitignore', run: () => addToGitignore(e) } : null,
      '-',
      { label: 'Copy Path', run: () => navigator.clipboard.writeText(e.rp) }
    ].filter(Boolean);
    CE.app.ctx.show(ev.clientX, ev.clientY, items);
  }

  function renderBadge() {
    const b = $('#scm-badge');
    if (!b) return;
    const n = G.top ? G.staged.length + G.changes.length + G.conflicts.length : 0;
    b.textContent = n > 999 ? '999+' : n ? String(n) : '';
    b.style.display = n ? '' : 'none';
  }
  function renderStatusBar() {
    const br = $('#sb-git'), sy = $('#sb-git-sync');
    if (!br || !sy) return;
    if (!G.top) { br.style.display = 'none'; sy.style.display = 'none'; return; }
    br.style.display = '';
    const dirty = G.changes.length || G.staged.length ? '*' : '';
    const name = G.branch || (G.head ? G.head.slice(0, 8) : 'main');
    br.innerHTML = `${I.branch}<span>${esc(name)}${dirty}${G.merging ? ' (merging)' : ''}</span>`;
    br.title = `${G.detached ? 'Detached at ' : ''}${name}${dirty ? ' — uncommitted changes' : ''} • Checkout Branch…`;
    sy.style.display = '';
    if (G.busy) { sy.innerHTML = `<span class="spin">${I.sync}</span><span>${esc(G.op)}</span>`; sy.title = G.progress || G.op; }
    else if (!G.upstream) { sy.innerHTML = G.branch && G.remotes.length ? `${I.cloud}` : ''; sy.title = 'Publish Branch'; sy.style.display = G.branch && G.remotes.length ? '' : 'none'; }
    else { sy.innerHTML = `${I.sync}<span>${G.behind ? G.behind + '↓ ' : ''}${G.ahead ? G.ahead + '↑' : ''}</span>`; sy.title = `Synchronize Changes with ${G.upstream}`; }
  }

  // ---------------- actions ----------------
  function runAction(id, e, ev) {
    switch (id) {
      case 'refresh': return detect().then(() => refresh(true));
      case 'recheck': G.available = null; return detect().then(() => refresh(true));
      case 'commit': return commit();
      case 'more': return moreMenu(ev);
      case 'open': return openFile(e);
      case 'stage': return stage([e]);
      case 'unstage': return unstage([e]);
      case 'discard': return discard([e]);
      case 'stageAll': return stage(G.changes, true);
      case 'stageAllConflicts': return stage(G.conflicts);
      case 'unstageAll': return unstage(G.staged, true);
      case 'discardAll': return discard(G.changes);
      case 'init': return init();
      case 'clone': return clone();
      case 'openFolder': return CE.runCommand('file.openFolder');
      case 'mergeAbort': return mergeAbort();
    }
  }
  function moreMenu(ev) {
    const items = [
      { label: 'Pull', run: pull }, { label: 'Push', run: push }, { label: 'Sync', run: sync }, { label: 'Fetch', run: fetch }, '-',
      { label: 'Commit (Amend)', run: () => commit({ amend: true }) }, { label: 'Undo Last Commit', run: undoCommit }, '-',
      { label: 'Checkout to…', run: checkout }, { label: 'Create Branch…', run: createBranch }, { label: 'Merge Branch…', run: merge }, { label: 'Delete Branch…', run: deleteBranch }, '-',
      { label: 'Stash Changes', run: stash }, { label: 'Pop Latest Stash', run: stashPop }, '-',
      { label: 'Add Remote…', run: addRemote }, { label: 'Show Git Output', run: showOutput }
    ];
    const r = ev && ev.currentTarget ? ev.currentTarget.getBoundingClientRect() : { left: 200, bottom: 80 };
    CE.app.ctx.show(r.left, r.bottom + 2, items);
  }

  async function stage(list, all) {
    if (!list || !list.length) return;
    await op('Staging', () => (all ? git(['add', '-A']) : git(['add', '-A', '--', ...list.map(e => e.rp)])));
  }
  async function unstage(list, all) {
    if (!list || !list.length) return;
    await op('Unstaging', () => {
      if (G.initial) return git(['rm', '--cached', '-r', '-q', '--', ...(all ? ['.'] : list.map(e => e.rp))]);
      return git(['reset', '-q', '--', ...(all ? ['.'] : list.map(e => e.rp))]);
    });
  }
  async function discard(list) {
    if (!list || !list.length) return;
    const tracked = list.filter(e => e.code !== '?'), untracked = list.filter(e => e.code === '?');
    const what = list.length === 1 ? `<b>${esc(list[0].rp)}</b>` : `${list.length} files`;
    const msg = untracked.length && !tracked.length
      ? `Delete ${what}? ${untracked.length === 1 ? 'It isn\'t' : 'They aren\'t'} tracked by git, so this can't be undone.`
      : `Discard the changes in ${what}? This can't be undone.${untracked.length ? ` ${untracked.length} new file${untracked.length > 1 ? 's' : ''} will be deleted.` : ''}`;
    const ok = await CE.modal({ title: 'Discard Changes', message: msg, buttons: [{ label: 'Cancel', value: false }, { label: untracked.length && !tracked.length ? 'Delete' : 'Discard', value: true, danger: true }] });
    if (!ok) return;
    await op('Discarding', async () => {
      if (tracked.length) {
        const r = await git(['restore', '--worktree', '--', ...tracked.map(e => e.rp)], { allowFail: true });
        if (r.code !== 0) await git(['checkout', '--', ...tracked.map(e => e.rp)]);
      }
      if (untracked.length) await git(['clean', '-f', '-q', '--', ...untracked.map(e => e.rp)]);
    }, { reload: true });
    if (untracked.length) await CE.app.Tree.refresh();
  }

  async function commit(opts = {}) {
    if (!G.top) return;
    const ta = $('#scm-message');
    let msg = (ta ? ta.value : message).trim();
    const total = G.staged.length + G.changes.length + G.conflicts.length;
    if (G.conflicts.length) { CE.toast('Resolve the merge conflicts and stage those files before committing.', 'warn', 6000); return; }
    if (!msg && !opts.amend && !G.merging) { CE.toast('Type a commit message first.', 'warn'); if (ta) ta.focus(); return; }
    let all = false;
    if (!G.staged.length && !opts.amend && !G.merging) {
      if (!total) { CE.toast('There are no changes to commit.', 'warn'); return; }
      let mode = S().gitSmartCommit || 'ask';
      if (mode === 'never') { CE.toast('Stage the changes you want to commit first (the + button).', 'warn', 6000); return; }
      if (mode === 'ask') {
        const r = await CE.modal({ title: 'Commit All Changes?', message: 'There are no staged changes. Stage all your changes and commit them?', buttons: [{ label: 'Cancel', value: null }, { label: 'Always', value: 'always' }, { label: 'Yes', value: 'yes', primary: true }] });
        if (!r) return;
        if (r === 'always') CE.app.setSetting('gitSmartCommit', 'always');
      }
      all = true;
    }
    // save open files first so the commit has what's on screen
    for (const d of CE.app.docs.values()) if (d.kind === 'file' && CE.app.isDirty(d)) await CE.app.saveDoc(d, { silent: true, noFormat: true });
    const run = async () => {
      if (all) await git(['add', '-A']);
      const args = ['commit'];
      if (opts.amend) args.push('--amend');
      if (msg) args.push('-F', '-'); else args.push('--no-edit');
      await git(args, { input: msg ? msg + '\n' : undefined });
    };
    let done = false;
    await op(opts.amend ? 'Amending commit' : 'Committing', async () => {
      try { await run(); done = true; }
      catch (e) {
        if (/tell me who you are|identity unknown|user\.(email|name)/i.test(e.message)) {
          if (await askIdentity()) { await run(); done = true; return; }
          return;
        }
        throw e;
      }
    });
    if (done) {
      message = ''; CE.store.set('scmMessage', '');
      const t = $('#scm-message'); if (t) { t.value = ''; autosize(t); }
      render();
    }
  }
  async function askIdentity() {
    const name = await CE.modal({ title: 'Who are you?', message: 'Git needs a name and email for your commits (saved in your global git config). Your name:', input: { placeholder: 'Your Name' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Next', value: true, primary: true }] });
    if (!name || !name.trim()) return false;
    const email = await CE.modal({ title: 'Who are you?', message: 'Your email (use the one on your GitHub account to link commits to it):', input: { placeholder: 'you@example.com' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Save', value: true, primary: true }] });
    if (!email || !email.trim()) return false;
    await git(['config', '--global', 'user.name', name.trim()]);
    await git(['config', '--global', 'user.email', email.trim()]);
    return true;
  }
  async function undoCommit() {
    if (G.initial || !G.head) { CE.toast('There is no commit to undo.', 'warn'); return; }
    const c = G.commits[0];
    const ok = await CE.modal({ title: 'Undo Last Commit', message: `Undo <b>${esc(c ? c.subject : 'the last commit')}</b>? Its changes go back to Staged Changes and its message back into the message box.`, buttons: [{ label: 'Cancel', value: false }, { label: 'Undo', value: true, primary: true }] });
    if (!ok) return;
    await op('Undoing commit', async () => {
      const body = await git(['log', '-1', '--format=%B']);
      const parent = await git(['rev-parse', '-q', '--verify', 'HEAD~1'], { allowFail: true });
      if (parent.code === 0) await git(['reset', '--soft', 'HEAD~1']);
      else await git(['update-ref', '-d', 'HEAD']).catch(() => git(['symbolic-ref', 'HEAD', 'refs/heads/' + (G.branch || 'main')]));
      message = body.stdout.trim(); CE.store.set('scmMessage', message);
    });
  }

  // ---------------- remotes ----------------
  async function pickRemote(title) {
    if (!G.remotes.length) return addRemote();
    if (G.remotes.length === 1) return G.remotes[0].name;
    return new Promise((resolve) => {
      CE.app.QI.show({ placeholder: title, onCancel: () => resolve(null), provider: (q) => G.remotes.filter(r => !q || r.name.includes(q)).map(r => ({ label: r.name, description: r.url, run: () => resolve(r.name) })) });
    });
  }
  async function addRemote() {
    const url = await CE.modal({ title: 'Add Remote', message: 'Repository URL (for example https://github.com/you/my-game.git). Create an empty repository on GitHub first if you don\'t have one.', input: { placeholder: 'https://github.com/…' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Add', value: true, primary: true }] });
    if (!url || !url.trim()) return null;
    let name = G.remotes.some(r => r.name === 'origin') ? null : 'origin';
    if (!name) {
      name = await CE.modal({ title: 'Remote Name', message: 'A remote called origin already exists. Name for this one:', input: { value: 'upstream' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Add', value: true, primary: true }] });
      if (!name || !name.trim()) return null;
      name = name.trim();
    }
    let ok = false;
    await op('Adding remote', async () => { await git(['remote', 'add', name, url.trim()]); ok = true; });
    return ok ? name : null;
  }
  async function publish() {
    if (!G.branch) { CE.toast('Check out a branch before publishing.', 'warn'); return; }
    const remote = await pickRemote('Pick a remote to publish the branch to');
    if (!remote) return;
    await op('Publishing', () => git(['push', '--progress', '-u', remote, G.branch], { progress: true }), { errorTitle: 'Publish failed' });
  }
  async function push() {
    if (!G.upstream) return publish();
    await op('Pushing', () => git(['push', '--progress'], { progress: true }), { errorTitle: 'Push failed' });
  }
  async function pull() {
    if (!G.upstream) { CE.toast(G.remotes.length ? 'This branch has no upstream yet — publish it first.' : 'Add a remote first (More Actions → Add Remote).', 'warn', 6000); return; }
    await op('Pulling', () => git(['pull', '--progress', '--no-rebase'], { progress: true }), { reload: true, errorTitle: 'Pull failed' });
    CE.app.Tree.refresh();
  }
  async function sync() {
    if (!G.upstream) return publish();
    if (S().gitConfirmSync !== false) {
      const r = await CE.modal({ title: 'Sync Changes', message: `This will pull and push commits from and to <b>${esc(G.upstream)}</b>.`, buttons: [{ label: 'Cancel', value: null }, { label: "Don't Ask Again", value: 'always' }, { label: 'OK', value: 'ok', primary: true }] });
      if (!r) return;
      if (r === 'always') CE.app.setSetting('gitConfirmSync', false);
    }
    await op('Syncing', async () => {
      await git(['pull', '--progress', '--no-rebase'], { progress: true });
      await git(['push', '--progress'], { progress: true });
    }, { reload: true, errorTitle: 'Sync failed' });
    CE.app.Tree.refresh();
  }
  async function fetch(quiet) {
    if (!G.top || !G.remotes.length) { if (!quiet) CE.toast('This repository has no remotes.', 'warn'); return; }
    if (quiet) { if (G.busy) return; try { await git(['fetch', '--quiet'], { allowFail: true }); } catch (e) { /* offline */ } await refresh(); return; }
    await op('Fetching', () => git(['fetch', '--progress', '--prune'], { progress: true }), { errorTitle: 'Fetch failed' });
  }

  // ---------------- branches ----------------
  async function refs() {
    const r = await git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(refname:short)%09%(objectname:short)%09%(committerdate:relative)%09%(upstream:short)', 'refs/heads', 'refs/remotes']);
    return r.stdout.split(/\r?\n/).filter(Boolean).map(l => { const [ref, name, sha, when, up] = l.split('\t'); return { remote: ref.startsWith('refs/remotes/'), name, sha, when, up }; }).filter(b => !/\/HEAD$/.test(b.name));
  }
  function pickRef(placeholder, list, extra) {
    return new Promise((resolve) => {
      CE.app.QI.show({
        placeholder, onCancel: () => resolve(null),
        provider: (q) => (extra || []).filter(x => !q || CE.app.fuzzy(q, x.label)).concat(list.filter(b => !q || CE.app.fuzzy(q, b.name)).map(b => ({
          label: b.name, description: `${b.sha}${b.when ? ' · ' + b.when : ''}${b.remote ? ' · remote' : b.name === G.branch ? ' · current' : ''}`, icon: I.branch, group: b.remote ? 'Remote branches' : 'Branches', run: () => resolve(b)
        })))
      });
    });
  }
  async function checkout() {
    if (!G.top) return;
    const list = await refs();
    const b = await pickRef('Select a branch to checkout', list, [
      { label: '+ Create new branch…', run: () => setTimeout(createBranch, 0) },
      { label: '+ Create new branch from…', run: () => setTimeout(() => createBranch(true), 0) }
    ]);
    if (!b || b.name === G.branch) return;
    await op('Checking out ' + b.name, async () => {
      if (b.remote) {
        const local = b.name.slice(b.name.indexOf('/') + 1);
        if (list.some(x => !x.remote && x.name === local)) await git(['switch', local]);
        else await git(['switch', '--track', b.name]);
      } else await git(['switch', b.name]);
    }, { reload: true, errorTitle: 'Checkout failed' });
    CE.app.Tree.refresh();
  }
  async function createBranch(fromPick) {
    if (!G.top) return;
    let from = null;
    if (fromPick === true) { const b = await pickRef('Select a ref to create the branch from', await refs()); if (!b) return; from = b.name; }
    const name = await CE.modal({ title: 'Create Branch', message: `New branch name${from ? ` (from <b>${esc(from)}</b>)` : ''}:`, input: { placeholder: 'feature/my-change' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Create', value: true, primary: true }] });
    if (!name || !name.trim()) return;
    const n = name.trim().replace(/\s+/g, '-');
    const ok = await git(['check-ref-format', '--branch', n], { allowFail: true });
    if (ok.code !== 0) { CE.toast(`"${esc(n)}" isn't a valid branch name.`, 'error'); return; }
    await op('Creating branch', () => git(from ? ['switch', '-c', n, from] : ['switch', '-c', n]), { reload: !!from, errorTitle: 'Create branch failed' });
  }
  async function deleteBranch() {
    const list = (await refs()).filter(b => !b.remote && b.name !== G.branch);
    if (!list.length) { CE.toast('There are no other local branches.', 'warn'); return; }
    const b = await pickRef('Select a branch to delete', list);
    if (!b) return;
    await op('Deleting branch', async () => {
      const r = await git(['branch', '-d', b.name], { allowFail: true });
      if (r.code !== 0) {
        if (/not fully merged/.test(r.stderr)) {
          const ok = await CE.modal({ title: 'Delete Branch', message: `<b>${esc(b.name)}</b> has commits that aren't merged anywhere. Delete it anyway?`, buttons: [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, danger: true }] });
          if (ok) await git(['branch', '-D', b.name]);
        } else throw new Error(cleanErr(r.stderr));
      }
    });
  }
  async function merge() {
    const list = (await refs()).filter(b => b.name !== G.branch);
    const b = await pickRef('Select a branch to merge into ' + (G.branch || 'HEAD'), list);
    if (!b) return;
    await op('Merging ' + b.name, async () => {
      const r = await git(['merge', '--no-edit', b.name], { allowFail: true });
      if (r.code !== 0) {
        if (/CONFLICT/.test(r.stdout + r.stderr)) { CE.toast('Merge conflicts — fix them in the files under <b>Merge Changes</b>, stage them, then commit.', 'warn', 8000); return; }
        throw new Error(cleanErr(r.stderr || r.stdout));
      }
    }, { reload: true, errorTitle: 'Merge failed' });
    CE.app.Tree.refresh();
  }
  async function mergeAbort() {
    const ok = await CE.modal({ title: 'Abort Merge', message: 'Stop the merge and go back to how things were before it?', buttons: [{ label: 'Cancel', value: false }, { label: 'Abort Merge', value: true, danger: true }] });
    if (ok) await op('Aborting merge', () => git(['merge', '--abort']), { reload: true });
  }
  async function stash() {
    if (!G.changes.length && !G.staged.length) { CE.toast('There are no changes to stash.', 'warn'); return; }
    const msg = await CE.modal({ title: 'Stash Changes', message: 'Optional message for this stash:', input: { placeholder: 'work in progress' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Stash', value: true, primary: true }] });
    if (msg == null) return;
    await op('Stashing', () => git(['stash', 'push', '--include-untracked', ...(msg.trim() ? ['-m', msg.trim()] : [])]), { reload: true });
    CE.app.Tree.refresh();
  }
  async function stashPop() {
    await op('Popping stash', async () => {
      const r = await git(['stash', 'pop'], { allowFail: true });
      if (r.code !== 0) throw new Error(/No stash entries/.test(r.stderr) ? 'There are no stashes.' : cleanErr(r.stderr || r.stdout));
    }, { reload: true });
    CE.app.Tree.refresh();
  }

  // ---------------- init / clone ----------------
  const GITIGNORE = [
    '# Wally / pesde packages', 'Packages/', 'ServerPackages/', 'DevPackages/', 'roblox_packages/', 'roblox_server_packages/', 'lune_packages/', 'luau_packages/', '',
    '# roblox-ts', 'node_modules/', 'out/', 'include/', '',
    '# Rojo / Studio', 'sourcemap.json', '*.rbxl.lock', '*.rbxlx.lock', '', '# OS', '.DS_Store', 'Thumbs.db', ''
  ].join('\n');
  async function init() {
    if (!CE.fs || !CE.fs.root) return;
    await op('Initializing', async () => {
      await git(['init'], { cwd: CE.fs.root.abs });
      CE.app.Tree.invalidate('');
      const has = CE.fs.exists ? await CE.fs.exists(CE.fs.root, '.gitignore') : !!(await CE.app.Tree.resolve('.gitignore'));
      if (!has) { await CE.fs.createFile(CE.fs.root, '.gitignore'); CE.app.Tree.invalidate(''); const n = await CE.app.Tree.resolve('.gitignore'); if (n) await CE.fs.writeFile(n, GITIGNORE); }
      await detect();
    });
    CE.app.Tree.invalidate(''); await CE.app.Tree.refresh();
  }
  async function clone() {
    if (!N()) { CE.toast('Cloning needs the desktop app.', 'warn'); return; }
    const url = await CE.modal({ title: 'Clone Repository', message: 'Repository URL:', input: { placeholder: 'https://github.com/owner/repo.git' }, buttons: [{ label: 'Cancel', value: null }, { label: 'Next', value: true, primary: true }] });
    if (!url || !url.trim()) return;
    const parent = await N().pickFolder('Choose where to put the repository');
    if (!parent) return;
    const name = url.trim().replace(/[\\/]+$/, '').split(/[\\/:]/).pop().replace(/\.git$/, '') || 'repo';
    const sep = parent.includes('\\') ? '\\' : '/';
    const dest = parent.replace(/[\\/]+$/, '') + sep + name;
    let ok = false;
    const prevTop = G.top;
    G.top = null;
    await op('Cloning ' + name, async () => { await git(['clone', '--progress', url.trim(), dest], { cwd: parent, progress: true }); ok = true; }, { errorTitle: 'Clone failed' });
    G.top = G.top || prevTop;
    if (!ok) return;
    const open = await CE.modal({ title: 'Repository Cloned', message: `Cloned into <code>${esc(dest)}</code>. Open it now?`, buttons: [{ label: 'Not Now', value: false }, { label: 'Open', value: true, primary: true }] });
    if (open) await CE.app.openFolder(dest);
  }
  async function addToGitignore(e) {
    CE.app.Tree.invalidate('');
    let node = await CE.app.Tree.resolve('.gitignore');
    if (!node) { await CE.fs.createFile(CE.fs.root, '.gitignore'); node = await CE.app.Tree.resolve('.gitignore'); }
    const text = await CE.fs.readFile(node);
    const line = '/' + (e.path || e.rp);
    await CE.fs.writeFile(node, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n');
    CE.app.Tree.render();
    refresh(true);
  }
  function showOutput() {
    CE.modal({ title: 'Git Output', message: `<pre class="scm-log">${esc(G.log.slice(-200).join('\n') || '(nothing yet)')}</pre>`, buttons: [{ label: 'Close', value: true, primary: true }] });
  }

  // ---------------- files ----------------
  async function openFile(e) {
    if (!e || e.path == null) { CE.toast('That file is outside the opened folder.', 'warn'); return; }
    const node = await CE.app.Tree.resolve(e.path);
    if (!node) { CE.toast(`${esc(e.path)} doesn't exist on disk (it was deleted).`, 'warn'); return; }
    CE.app.openNode(node);
  }
  function openChange(e) {
    if (!e) return;
    if (e.group === 'conflicts' || (e.code === '?' && e.group === 'changes')) return openFile(e);
    const mode = e.group === 'staged' ? 'staged' : 'working';
    openDiff({ mode, rp: e.rp, orig: e.orig, code: e.code });
  }
  function openDiff(o) {
    const name = o.rp.slice(o.rp.lastIndexOf('/') + 1);
    const suffix = o.mode === 'working' ? 'Working Tree' : o.mode === 'staged' ? 'Index' : o.short;
    CE.app.openPage('diff', Object.assign({ key: `${o.mode}:${o.hash || ''}:${o.rp}`, title: `${name} (${suffix})`, icon: I.diff }, o));
  }
  /** Reload open (unmodified) files whose contents changed on disk after a checkout, pull, discard… */
  async function reloadOpenDocs() {
    for (const d of CE.app.docs.values()) {
      if (d.kind !== 'file' || !d.node || CE.app.isDirty(d)) continue;
      try {
        const node = await CE.app.Tree.resolve(d.path);
        if (!node) continue;
        const text = await CE.fs.readFile(node);
        if (text !== d.model.getValue()) {
          d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text }], () => null);
          d.savedVersion = d.model.getAlternativeVersionId();
          d.savedText = text;
        }
      } catch (e) { /* deleted */ }
    }
    CE.app.renderTabs();
  }

  // texts for a diff
  async function show(spec) {
    const r = await git(['show', spec], { allowFail: true });
    return r.code === 0 ? r.stdout : null;
  }
  async function workingText(rp) {
    const p = toEditor(rp);
    if (p == null) return null;
    const d = Array.from(CE.app.docs.values()).find(x => x.path === p && x.model);
    if (d) return { text: d.model.getValue(), model: d.model };
    const node = await CE.app.Tree.resolve(p);
    return node ? { text: await CE.fs.readFile(node) } : null;
  }
  async function diffTexts(o) {
    if (o.mode === 'working') {
      const w = await workingText(o.rp);
      return { original: (await show(':' + o.rp)) || '', modified: w ? w.text : '', model: w && w.model, labels: ['Index', 'Working Tree'] };
    }
    if (o.mode === 'staged') {
      return { original: G.initial ? '' : (await show('HEAD:' + (o.orig || o.rp))) || '', modified: (await show(':' + o.rp)) || '', labels: ['HEAD', 'Index'] };
    }
    return { original: (await show(o.hash + '^:' + (o.orig || o.rp))) || '', modified: (await show(o.hash + ':' + o.rp)) || '', labels: [o.short + '^', o.short] };
  }

  // ---------------- diff page ----------------
  let diffEditor = null, ownModels = [], renderToken = null;
  CE.pages = CE.pages || {};
  CE.pages.diff = {
    title: 'Changes', icon: I.diff, transient: true,
    async render(el, o) {
      if (!o || !o.rp) { el.innerHTML = '<div class="scm-empty muted">Nothing to show.</div>'; return; }
      if (!el.querySelector('.scm-diff')) el.innerHTML = '<div class="scm-diff"><div class="scm-diff-head"></div><div class="scm-diff-body"></div></div>';
      const head = el.querySelector('.scm-diff-head'), body = el.querySelector('.scm-diff-body');
      const token = renderToken = {};
      const ro = CE.editor ? CE.editor.getRawOptions() : {};
      if (!diffEditor) {
        diffEditor = monaco.editor.createDiffEditor(body, {
          automaticLayout: true, readOnly: true, originalEditable: false, renderSideBySide: S().diffSideBySide !== false,
          ignoreTrimWhitespace: false, renderOverviewRuler: true, scrollBeyondLastLine: false, minimap: { enabled: false },
          fontSize: ro.fontSize, fontFamily: ro.fontFamily, lineHeight: ro.lineHeight, fontLigatures: ro.fontLigatures
        });
      }
      const p = toEditor(o.rp);
      head.innerHTML = `<div class="t">${I.diff}<b>${esc(o.rp.slice(o.rp.lastIndexOf('/') + 1))}</b><span class="muted">${esc(o.rp.includes('/') ? o.rp.slice(0, o.rp.lastIndexOf('/')) : '')}</span>
          <span class="lbl" id="diff-labels"></span></div>
        <div class="acts">
          <button class="btn tiny icon-btn" data-d="prev" title="Previous Change">${I.prev}</button><button class="btn tiny icon-btn" data-d="next" title="Next Change">${I.next}</button>
          <button class="btn tiny icon-btn" data-d="split" title="Toggle Inline / Side by Side">${I.split}</button>
          ${o.mode === 'working' ? '<button class="btn tiny" data-d="stage">Stage</button>' : o.mode === 'staged' ? '<button class="btn tiny" data-d="unstage">Unstage</button>' : ''}
          ${p != null ? '<button class="btn tiny" data-d="open">Open File</button>' : ''}
        </div>`;
      head.querySelectorAll('[data-d]').forEach(b => b.onclick = () => diffAction(b.dataset.d, o));
      let t;
      try { t = await diffTexts(o); } catch (e) { t = { original: '', modified: '', error: e.message }; }
      if (renderToken !== token || !diffEditor) return;
      const bin = /\0/.test(t.original) || /\0/.test(t.modified);
      $('#diff-labels').textContent = bin ? 'Binary file' : `${t.labels[0]} ↔ ${t.labels[1]}`;
      const lang = CE.app.languageFor(o.rp.slice(o.rp.lastIndexOf('/') + 1));
      const old = ownModels;
      const om = monaco.editor.createModel(bin ? '(binary file)' : t.original, lang);
      const mm = t.model && !bin ? t.model : monaco.editor.createModel(bin ? '(binary file)' : t.modified, lang);
      ownModels = mm === t.model ? [om] : [om, mm];
      diffEditor.setModel({ original: om, modified: mm });
      diffEditor.updateOptions({ renderSideBySide: S().diffSideBySide !== false });
      old.forEach(m => m.dispose());
      setTimeout(() => { if (renderToken === token && diffEditor && diffEditor.goToDiff) { try { diffEditor.revealFirstDiff ? diffEditor.revealFirstDiff() : diffEditor.goToDiff('next'); } catch (e) { /* none */ } } }, 120);
    },
    onClose() {
      // dispose when the last diff tab closes
      setTimeout(() => {
        if (Array.from(CE.app.docs.values()).some(d => d.kind === 'page' && d.page === 'diff')) return;
        if (diffEditor) { diffEditor.setModel(null); diffEditor.dispose(); diffEditor = null; }
        ownModels.forEach(m => m.dispose()); ownModels = [];
        const el = $('#page-diff'); if (el) el.innerHTML = '';
      }, 0);
    }
  };
  async function diffAction(a, o) {
    const e = { rp: o.rp, path: toEditor(o.rp), code: o.code };
    if (a === 'open') return openFile(e);
    if (a === 'prev' || a === 'next') { try { diffEditor.goToDiff(a === 'next' ? 'next' : 'previous'); } catch (err) { /* old monaco */ } return; }
    if (a === 'split') { CE.app.setSetting('diffSideBySide', S().diffSideBySide === false); if (diffEditor) diffEditor.updateOptions({ renderSideBySide: S().diffSideBySide !== false }); return; }
    if (a === 'stage') { await stage([e]); CE.toast(`Staged ${esc(e.rp)}.`); }
    if (a === 'unstage') { await unstage([e]); CE.toast(`Unstaged ${esc(e.rp)}.`); }
    const d = CE.app.activeDoc();
    if (d && d.kind === 'page' && d.page === 'diff') CE.pages.diff.render($('#page-diff'), d.opts);
  }

  async function showCommit(c) {
    if (!c) return;
    const r = await git(['show', '--name-status', '--format=', '-z', '-m', '--first-parent', c.hash], { allowFail: true });
    const parts = r.stdout.split('\0').filter(Boolean);
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      const st = parts[i];
      if (/^[RC]\d*$/.test(st)) { files.push({ code: st[0], orig: parts[i + 1], rp: parts[i + 2] }); i += 2; }
      else { files.push({ code: st[0], rp: parts[i + 1] }); i += 1; }
    }
    CE.app.QI.show({
      placeholder: `${c.short} · ${c.subject} — ${c.author}, ${ago(c.at)} (${files.length} file${files.length === 1 ? '' : 's'})`,
      emptyText: 'No file changes in this commit',
      provider: (q) => files.filter(f => !q || CE.app.fuzzy(q, f.rp)).map(f => ({
        label: f.rp.slice(f.rp.lastIndexOf('/') + 1), description: (TITLE[f.code] || f.code) + (f.rp.includes('/') ? ' · ' + f.rp.slice(0, f.rp.lastIndexOf('/')) : ''),
        icon: CE.app.fileIcon(f.rp, 'file'),
        run: () => openDiff({ mode: 'commit', hash: c.hash, short: c.short, rp: f.rp, orig: f.orig, code: f.code })
      }))
    });
  }

  // ---------------- editor change bars ----------------
  const baseCache = new Map();
  function baseText(rp) {
    if (!baseCache.has(rp)) baseCache.set(rp, show(':' + rp).then(t => (t == null || t.includes('\0') ? null : t)).catch(() => null));
    return baseCache.get(rp);
  }
  let gutter = null, gutterTimer = null, gutterSeq = 0;
  function updateGutter() { clearTimeout(gutterTimer); gutterTimer = setTimeout(applyGutter, 60); }
  async function applyGutter() {
    const ed = CE.editor;
    if (!ed) return;
    if (!gutter) gutter = ed.createDecorationsCollection();
    const model = ed.getModel();
    const d = CE.app.activeDoc && CE.app.activeDoc();
    const seq = ++gutterSeq;
    if (!G.top || !model || !d || d.model !== model || !d.path || S().gitGutter === false) { gutter.clear(); return; }
    const st = G.status.get(d.path);
    if ((st && st.code === '?') || isIgnored(d.path)) { gutter.clear(); return; }
    const base = await baseText(toRepo(d.path));
    if (seq !== gutterSeq || ed.getModel() !== model) return;
    if (base == null) { gutter.clear(); return; }
    const hunks = diffLines(base.split(/\r?\n/), model.getLinesContent());
    const decs = [];
    const lane = monaco.editor.OverviewRulerLane.Left;
    const lineCount = model.getLineCount();
    for (const h of hunks) {
      const aLen = h.aEnd - h.a, bLen = h.bEnd - h.b;
      if (bLen === 0) {
        const line = Math.min(Math.max(1, h.b), lineCount);
        decs.push({ range: new monaco.Range(line, 1, line, 1), options: { linesDecorationsClassName: 'git-gutter git-deleted' + (h.b === 0 ? ' top' : ''), overviewRuler: { color: '#f14c4ccc', position: lane } } });
      } else {
        const cls = aLen === 0 ? 'git-added' : 'git-modified';
        decs.push({ range: new monaco.Range(h.b + 1, 1, h.bEnd, 1), options: { isWholeLine: true, linesDecorationsClassName: 'git-gutter ' + cls, overviewRuler: { color: aLen === 0 ? '#487e02cc' : '#1b81a8cc', position: lane } } });
      }
    }
    gutter.set(decs);
  }

  /** Line diff (Myers) → hunks { a, aEnd, b, bEnd } (0-based, end exclusive). */
  function diffLines(a, b) {
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let ea = a.length, eb = b.length;
    while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
    const A = a.slice(s, ea), B = b.slice(s, eb);
    const n = A.length, m = B.length;
    if (!n && !m) return [];
    if (!n || !m) return [{ a: s, aEnd: ea, b: s, bEnd: eb }];
    const max = n + m, off = max + 1, LIMIT = 1500;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    let D = -1;
    outer: for (let d = 0; d <= max; d++) {
      if (d > LIMIT) return [{ a: s, aEnd: ea, b: s, bEnd: eb }];
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && A[x] === B[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { trace.push(v.slice(off - d, off + d + 1)); D = d; break outer; }
      }
      trace.push(v.slice(off - d, off + d + 1));
    }
    const delA = new Uint8Array(n), insB = new Uint8Array(m);
    let x = n, y = m;
    for (let d = D; d > 0; d--) {
      const prev = trace[d - 1];
      const get = (k) => prev[k + d - 1];
      const k = x - y;
      const pk = (k === -d || (k !== d && get(k - 1) < get(k + 1))) ? k + 1 : k - 1;
      const px = get(pk), py = px - pk;
      while (x > px && y > py) { x--; y--; }
      if (x === px) insB[py] = 1; else delA[px] = 1;
      x = px; y = py;
    }
    const hunks = [];
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && !delA[i] && !insB[j]) { i++; j++; continue; }
      const h = { a: i, b: j };
      while ((i < n && delA[i]) || (j < m && insB[j])) { while (i < n && delA[i]) i++; while (j < m && insB[j]) j++; }
      if (h.a === i && h.b === j) { i++; j++; continue; }
      hunks.push({ a: s + h.a, aEnd: s + i, b: s + h.b, bEnd: s + j });
    }
    return hunks;
  }
  G.diffLines = diffLines;

  // ---------------- wiring ----------------
  let fetchTimer = null;
  function scheduleFetch() {
    clearInterval(fetchTimer);
    if (S().gitAutoFetch) fetchTimer = setInterval(() => { if (G.top && document.visibilityState === 'visible') fetch(true); }, 180e3);
  }

  CE.on('ready', () => {
    const C = CE.app.cmd;
    const cat = { category: 'Git' };
    C('git.refresh', 'Git: Refresh', null, () => runAction('refresh'), cat);
    C('git.commit', 'Git: Commit', null, () => commit(), cat);
    C('git.commitAmend', 'Git: Commit (Amend)', null, () => commit({ amend: true }), cat);
    C('git.undoCommit', 'Git: Undo Last Commit', null, undoCommit, cat);
    C('git.stageAll', 'Git: Stage All Changes', null, () => stage(G.changes, true), cat);
    C('git.unstageAll', 'Git: Unstage All Changes', null, () => unstage(G.staged, true), cat);
    C('git.discardAll', 'Git: Discard All Changes', null, () => discard(G.changes), cat);
    C('git.push', 'Git: Push', null, push, cat);
    C('git.pull', 'Git: Pull', null, pull, cat);
    C('git.sync', 'Git: Sync', null, sync, cat);
    C('git.fetch', 'Git: Fetch', null, () => fetch(false), cat);
    C('git.publish', 'Git: Publish Branch', null, publish, cat);
    C('git.checkout', 'Git: Checkout to…', null, checkout, cat);
    C('git.branch', 'Git: Create Branch…', null, () => createBranch(false), cat);
    C('git.branchFrom', 'Git: Create Branch From…', null, () => createBranch(true), cat);
    C('git.deleteBranch', 'Git: Delete Branch…', null, deleteBranch, cat);
    C('git.merge', 'Git: Merge Branch…', null, merge, cat);
    C('git.mergeAbort', 'Git: Abort Merge', null, mergeAbort, cat);
    C('git.stash', 'Git: Stash', null, stash, cat);
    C('git.stashPop', 'Git: Pop Latest Stash', null, stashPop, cat);
    C('git.addRemote', 'Git: Add Remote…', null, addRemote, cat);
    C('git.init', 'Git: Initialize Repository', null, init, cat);
    C('git.clone', 'Git: Clone…', null, clone, cat);
    C('git.showOutput', 'Git: Show Git Output', null, showOutput, cat);
    C('git.openChange', 'Git: Open Changes', null, () => {
      const d = CE.app.activeDoc();
      if (!d || !d.path || !G.top) { CE.toast('Open a file in a git repository first.', 'warn'); return; }
      const st = G.changes.find(e => e.path === d.path) || G.staged.find(e => e.path === d.path);
      if (!st) { CE.toast('This file has no changes.', 'warn'); return; }
      openChange(st);
    }, cat);
    const br = $('#sb-git'), sy = $('#sb-git-sync');
    if (br) br.onclick = checkout;
    if (sy) sy.onclick = () => (G.busy ? null : G.upstream ? sync() : publish());
    if (N()) N().onProgress((d) => { if (G.busy) { G.progress = d.line; const o = $('.scm-op'); if (o) o.textContent = G.op + ' — ' + d.line; renderStatusBar(); } });
    CE.on('folder', async () => { lastRaw = null; baseCache.clear(); await detect(); await refresh(true); });
    CE.on('saved', () => refresh());
    CE.on('disk-changed', () => refresh());
    CE.on('view', (name) => { if (name === 'scm') { render(); refresh(); } });
    CE.on('settings', () => { scheduleFetch(); CE.app.Tree.render(); updateGutter(); });
    if (CE.editor) {
      CE.editor.onDidChangeModel(() => updateGutter());
      CE.editor.onDidChangeModelContent(() => { clearTimeout(gutterTimer); gutterTimer = setTimeout(applyGutter, 250); });
    }
    window.addEventListener('focus', () => { if (G.top) refresh(); });
    setInterval(() => { if (G.top && document.visibilityState === 'visible' && !G.busy) refresh(); }, 5000);
    scheduleFetch();
    render(); renderStatusBar();
    if (!N()) { G.available = false; G.reason = 'browser'; render(); }
    else if (CE.fs && CE.fs.root) detect().then(() => refresh(true));
  });

  // ---------------- for AI tools (MCP) ----------------
  async function need() {
    if (!N()) throw new Error('Git needs the desktop app.');
    if (!G.top) { await detect(); if (!G.top) throw new Error(G.available === false ? 'Git is not installed.' : 'The opened folder is not a git repository.'); }
  }
  G.api = {
    async status() {
      await need(); await refresh(true);
      const list = (l) => l.map(e => ({ path: e.rp, status: e.title, ...(e.orig ? { from: e.orig } : {}) }));
      return { branch: G.branch, detached: G.detached, upstream: G.upstream, ahead: G.ahead, behind: G.behind, merging: G.merging,
        conflicts: list(G.conflicts), staged: list(G.staged), changes: list(G.changes), remotes: G.remotes };
    },
    async diff(path, staged) {
      await need();
      const args = ['diff', '--no-ext-diff'];
      if (staged) args.push('--cached');
      if (path) args.push('--', G.prefix + String(path).replace(/^[\\/]+/, ''));
      const r = await git(args);
      return r.stdout.length > 200000 ? r.stdout.slice(0, 200000) + '\n… (truncated)' : (r.stdout || '(no changes)');
    },
    async log(n) {
      await need();
      const r = await git(['log', '-n', String(Math.min(200, Math.max(1, n || 20))), '--format=%h %ad %an%n    %s', '--date=short'], { allowFail: true });
      return r.stdout || '(no commits yet)';
    },
    async commit(msg, all) {
      await need();
      if (!msg || !String(msg).trim()) throw new Error('message is required');
      if (G.busy) throw new Error('git is busy: ' + G.op);
      G.busy++; G.op = 'Committing'; render();
      try {
        if (all) await git(['add', '-A']);
        const r = await git(['commit', '-F', '-'], { input: String(msg).trim() + '\n' });
        return r.stdout.trim();
      } finally { G.busy--; G.op = ''; await refresh(true); }
    }
  };

  G.refresh = refresh; G.detect = detect; G.render = render;
})();
