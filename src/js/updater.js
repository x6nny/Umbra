/*
 * Updates: checks GitHub Releases (through the desktop app, electron/updater.js), shows the
 * Umbra-styled update window, downloads the new installer and restarts into it.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const N = window.nativeUpdate || null;
  const SKIP_KEY = 'umbra.update.skip';
  const LAST_KEY = 'umbra.update.lastCheck';
  const AUTO_EVERY = 4 * 60 * 60 * 1000;
  const PENDING_KEY = 'umbra.update.pending'; // { from, to } while an update is being installed

  const U = CE.Updater = {
    status: 'idle',   // idle | checking | available | none | downloading | ready | error
    info: null,       // result of nativeUpdate.check()
    progress: null,   // { got, total, speed }
    error: null,
    version: null
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n >= 104857600 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  };
  const ICONS = {
    up: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 13V3.5M4 7.5 8 3.5l4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M6 12.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 7.5v6M12 17h.01" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    close: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>'
  };

  // ------------------------------------------------------------ release notes (small markdown)
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, (m, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener">${url.replace(/^https:\/\/(www\.)?github\.com\//, '')}</a>`);
  }
  function markdown(text) {
    const lines = esc(text || '').split(/\r?\n/);
    let html = '', list = null, code = false;
    const endList = () => { if (list) { html += '</' + list + '>'; list = null; } };
    for (const line of lines) {
      if (/^\s*```/.test(line)) { if (code) { html += '</code></pre>'; code = false; } else { endList(); html += '<pre><code>'; code = true; } continue; }
      if (code) { html += line + '\n'; continue; }
      const li = /^\s*[-*+]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (li || ol) {
        const kind = li ? 'ul' : 'ol';
        if (list !== kind) { endList(); html += '<' + kind + '>'; list = kind; }
        html += '<li>' + inline((li || ol)[1]) + '</li>';
        continue;
      }
      endList();
      const h = /^#{1,6}\s+(.*)$/.exec(line);
      if (h) html += '<h4>' + inline(h[1]) + '</h4>';
      else if (line.trim()) html += '<p>' + inline(line) + '</p>';
    }
    endList();
    if (code) html += '</code></pre>';
    return html || '<p class="upd-muted">No release notes.</p>';
  }

  // ------------------------------------------------------------ actions
  async function check(manual) {
    if (!N) return;
    if (U.status === 'downloading' || U.status === 'checking') return;
    U.status = 'checking'; U.error = null;
    render();
    try {
      U.info = await N.check();
      store.set(LAST_KEY, String(Date.now()));
      U.status = U.info.status === 'available' ? (U.info.downloaded ? 'ready' : 'available') : 'none';
    } catch (e) {
      U.status = 'error';
      U.error = { title: "Couldn't check for updates", message: e.message || String(e), retry: 'check' };
    }
    render();
    if (!manual && (U.status === 'available' || U.status === 'ready') && store.get(SKIP_KEY) !== U.info.latest.version) notify();
  }

  async function download() {
    if (!N || !U.info) return;
    U.status = 'downloading'; U.progress = { got: 0, total: (U.info.latest.asset && U.info.latest.asset.size) || 0, speed: 0 }; U.error = null;
    U.started = Date.now();
    render();
    try {
      await N.download();
      U.status = 'ready';
    } catch (e) {
      U.status = /canceled/i.test(e.message || '') ? 'available' : 'error';
      if (U.status === 'error') U.error = { title: "Couldn't download the update", message: e.message || String(e), retry: 'download' };
    }
    render();
    if (U.status === 'ready' && !win) { notify(); }
  }

  async function install() {
    const app = CE.app;
    if (app && app.anyDirty && app.anyDirty()) {
      const choice = await CE.modal({
        title: 'Save your changes before updating?',
        message: 'Umbra will close while it updates. Unsaved files would lose their changes.',
        buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't Save", value: 'discard' }, { label: 'Save All & Update', value: 'save', primary: true }],
        cancelValue: 'cancel'
      });
      if (choice === 'cancel') return;
      if (choice === 'save') { await app.saveAll(); if (app.anyDirty()) { CE.toast('Some files could not be saved, so the update was not started.', 'error', 6000); return; } }
    }
    try { if (app && app.saveSession) app.saveSession(); } catch (e) { /* ignore */ }
    if (U.info && U.info.latest) store.set(PENDING_KEY, JSON.stringify({ from: U.info.current, to: U.info.latest.version, at: Date.now() }));
    CE.allowUnload = true;
    U.status = 'installing';
    render();
    try { await N.install(); }
    catch (e) {
      CE.allowUnload = false;
      store.set(PENDING_KEY, null);
      U.status = 'error';
      U.error = { title: "Couldn't start the update", message: e.message || String(e), retry: 'install' };
      render();
    }
  }

  function skip() {
    if (U.info && U.info.latest) store.set(SKIP_KEY, U.info.latest.version);
    close();
    renderStatus();
  }

  // ------------------------------------------------------------ update window
  let win = null;
  function open() {
    if (win) { render(); return; }
    closeNote();
    win = document.createElement('div');
    win.className = 'upd-back';
    win.innerHTML = '<div class="upd-win" role="dialog" aria-label="Umbra Update"></div>';
    win.addEventListener('mousedown', (e) => { if (e.target === win && U.status !== 'installing') close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(win);
    render();
  }
  function close() {
    if (!win) return;
    document.removeEventListener('keydown', onKey, true);
    win.remove();
    win = null;
  }
  function onKey(e) {
    if (document.querySelector('#modal-root .modal-back')) return; // a prompt is open on top
    if (e.key === 'Escape' && U.status !== 'installing') { e.preventDefault(); e.stopPropagation(); close(); }
  }

  function render() {
    renderStatus();
    renderSettingsPanel();
    if (!win) return;
    const box = win.querySelector('.upd-win');
    const info = U.info || {};
    const latest = info.latest || null;
    const current = (info.current || U.version || '');
    const target = latest && (U.status === 'available' || U.status === 'downloading' || U.status === 'ready' || U.status === 'installing') ? latest.version : null;
    let title = '', sub = '', body = '', buttons = [], left = [];
    switch (U.status) {
      case 'idle': case 'checking':
        title = 'Checking for updates…';
        sub = 'Looking for a new release on GitHub.';
        body = '<div class="upd-spin"></div>';
        buttons = [{ label: 'Close', act: 'close' }];
        break;
      case 'none':
        title = 'Umbra is up to date';
        sub = info.noReleases ? `No releases have been published on GitHub yet. You're on version ${esc(current)}.` : `You have the latest version, ${esc(current)}.`;
        body = `<div class="upd-badge">${ICONS.check}</div>`;
        if (latest && latest.mismatch) {
          body += `<div class="upd-hint" style="margin-top:16px">The newest release on GitHub, <b>v${esc(latest.mismatch.tag)}</b>, has the installer <b>${esc(latest.mismatch.name)}</b>, which installs version ${esc(latest.mismatch.file)}. Installing it wouldn't change your version, so it isn't offered as an update. To fix it, build Umbra ${esc(latest.mismatch.tag)} (set <code>"version"</code> in package.json) and replace the installer on that release.</div>`;
        }
        buttons = [{ label: 'Done', act: 'close', primary: true }];
        if (latest) left.push({ label: 'Release Notes', act: 'notes' });
        break;
      case 'available': case 'downloading': case 'ready': case 'installing': {
        const a = latest.asset;
        const date = latest.publishedAt ? new Date(latest.publishedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
        title = U.status === 'ready' ? 'Ready to update' : U.status === 'installing' ? 'Starting the update…' : U.status === 'downloading' ? `Downloading Umbra ${esc(latest.version)}…` : `Umbra ${esc(latest.version)} is available`;
        sub = U.status === 'ready' || U.status === 'installing'
          ? 'Umbra will close, install the new version and open again. Your settings and open folders are kept.'
          : [`You have ${esc(current)}`, date && 'released ' + esc(date), a && mb(a.size)].filter(Boolean).join(' · ');
        let prog = '';
        if (U.status === 'downloading' && U.progress) {
          const pp = progParts(U.progress);
          prog = `<div class="upd-progress"><div class="upd-bar"><div style="width:${pp.pct.toFixed(1)}%"></div></div>
            <div class="upd-prog-row"><span>${pp.text}</span><b>${Math.floor(pp.pct)}%</b></div></div>`;
        }
        body = prog + `<div class="upd-notes-h">Release notes${latest.name && latest.name !== 'Umbra ' + latest.version && latest.name !== latest.version ? ' · ' + esc(latest.name) : ''}</div><div class="upd-notes">${markdown(latest.notes)}</div>`;
        if (U.status === 'available') {
          if (info.canInstall) buttons = [{ label: 'Later', act: 'close' }, { label: 'Download & Install', act: 'download', primary: true }];
          else buttons = [{ label: 'Later', act: 'close' }, { label: 'Open Download Page', act: 'page', primary: true }];
          left = [{ label: 'Skip This Version', act: 'skip' }, { label: 'View on GitHub', act: 'page' }];
        } else if (U.status === 'downloading') {
          buttons = [{ label: 'Cancel', act: 'cancel' }, { label: 'Hide', act: 'close', primary: true }];
        } else if (U.status === 'ready') {
          buttons = [{ label: 'Later', act: 'close' }, { label: 'Restart & Update', act: 'install', primary: true }];
          left = [{ label: 'View on GitHub', act: 'page' }];
        } else buttons = [];
        if (latest.mismatch && U.status === 'available') {
          body = `<div class="upd-hint">This release is tagged v${esc(latest.mismatch.tag)}, but its installer is version ${esc(latest.mismatch.file)}, so that's the version you'll get.</div>` + body;
        }
        if (!info.canInstall && U.status === 'available') {
          body = `<div class="upd-hint">${info.packaged ? 'This copy of Umbra wasn\'t installed with the Umbra installer, so it can\'t update itself.' : 'You\'re running Umbra from its source folder. Pull the latest code from GitHub, or install Umbra with its installer to get one-click updates.'}</div>` + body;
        }
        break;
      }
      case 'error':
        title = U.error.title;
        sub = 'Nothing was changed.';
        body = `<div class="upd-badge warn">${ICONS.warn}</div><div class="upd-error">${esc(U.error.message)}</div>`;
        buttons = [{ label: 'Close', act: 'close' }, { label: 'Try Again', act: U.error.retry || 'check', primary: true }];
        break;
    }
    box.innerHTML = `
      <div class="upd-brand">
        <div class="upd-c1"></div><div class="upd-c2"></div>
        <div class="upd-brand-mid">
          <img src="src/icon.png" alt="" width="86" height="86">
          <div class="upd-name">Umbra</div>
          <div class="upd-ver">${target ? esc(current) + ' <span>→</span> ' + esc(target) : 'Version ' + esc(current)}</div>
        </div>
        <div class="upd-tag">Luau · roblox-ts · Rojo · Wally · pesde</div>
      </div>
      <div class="upd-main">
        ${U.status !== 'installing' ? `<button class="upd-x" data-act="close" title="Close">${ICONS.close}</button>` : ''}
        <h2>${title}</h2>
        <div class="upd-sub">${sub}</div>
        <div class="upd-body">${body}</div>
        <div class="upd-foot">
          <div class="upd-links">${left.map(b => `<button class="upd-link" data-act="${b.act}">${esc(b.label)}</button>`).join('')}</div>
          <div class="upd-btns">${buttons.map(b => `<button class="upd-btn${b.primary ? ' primary' : ''}" data-act="${b.act}">${esc(b.label)}</button>`).join('')}</div>
        </div>
      </div>`;
    box.querySelectorAll('[data-act]').forEach(b => { b.onclick = () => act(b.dataset.act); });
    const primary = box.querySelector('.upd-btn.primary');
    if (primary) primary.focus();
  }

  function progParts(p) {
    const pct = p.total ? Math.min(100, (p.got / p.total) * 100) : 0;
    const rest = p.speed > 0 && p.total ? Math.max(0, (p.total - p.got) / p.speed) : null;
    const text = `${mb(p.got)} of ${mb(p.total)}${p.speed > 0 ? ' · ' + mb(p.speed) + '/s' : ''}${rest != null ? ' · about ' + (rest > 90 ? Math.ceil(rest / 60) + ' min' : Math.ceil(rest) + ' s') + ' left' : ''}`;
    return { pct, text };
  }

  function act(a) {
    switch (a) {
      case 'close': close(); break;
      case 'check': check(true); break;
      case 'download': download(); break;
      case 'cancel': N && N.cancel(); break;
      case 'install': install(); break;
      case 'skip': skip(); break;
      case 'page': case 'notes': {
        const url = U.info && U.info.latest ? U.info.latest.url : `https://github.com/${(U.info && U.info.repo) || 'x6nny/Umbra'}/releases`;
        window.open(url, '_blank');
        break;
      }
    }
  }

  // ------------------------------------------------------------ notification + status bar
  let note = null;
  function notify() {
    if (win || !U.info || !U.info.latest) return;
    closeNote();
    const v = U.info.latest.version;
    note = document.createElement('div');
    note.className = 'upd-note';
    note.innerHTML = `<img src="src/icon.png" alt="" width="34" height="34">
      <div class="upd-note-text"><b>${U.status === 'ready' ? 'Update ready to install' : 'Update available'}</b><span>Umbra ${esc(v)} ${U.status === 'ready' ? 'has been downloaded.' : 'is out. You have ' + esc(U.info.current) + '.'}</span></div>
      <div class="upd-note-btns"><button class="upd-btn small" data-n="later">Later</button><button class="upd-btn small primary" data-n="open">${U.status === 'ready' ? 'Restart' : 'View'}</button></div>`;
    note.querySelector('[data-n="later"]').onclick = closeNote;
    note.querySelector('[data-n="open"]').onclick = () => { closeNote(); if (U.status === 'ready') install(); else open(); };
    document.body.appendChild(note);
    requestAnimationFrame(() => note && note.classList.add('show'));
  }
  function closeNote() { if (note) { note.remove(); note = null; } }

  function renderStatus() {
    const el = document.getElementById('sb-update');
    if (!el) return;
    const latest = U.info && U.info.latest;
    let html = '', title = '';
    if (U.status === 'downloading' && U.progress && U.progress.total) {
      html = `${ICONS.up}<span>Updating ${Math.floor((U.progress.got / U.progress.total) * 100)}%</span>`;
      title = 'Downloading the Umbra update';
    } else if (U.status === 'ready') {
      html = `${ICONS.up}<span>Restart to Update</span>`;
      title = `Umbra ${latest.version} is ready to install`;
    } else if (U.status === 'available' && latest && store.get(SKIP_KEY) !== latest.version) {
      html = `${ICONS.up}<span>Update ${esc(latest.version)}</span>`;
      title = `Umbra ${latest.version} is available`;
    }
    el.innerHTML = html;
    el.title = title;
    el.classList.toggle('hidden', !html);
    el.classList.toggle('upd-sb-ready', U.status === 'ready');
  }

  // ------------------------------------------------------------ settings panel (Settings → Updates)
  let settingsEl = null;
  function renderSettingsPanel(el) {
    if (el) settingsEl = el;
    if (!settingsEl || !settingsEl.isConnected) return;
    const last = Number(store.get(LAST_KEY) || 0);
    const ago = last ? timeAgo(last) : 'never';
    const latest = U.info && U.info.latest;
    let state;
    if (!N) state = 'Updates work in the desktop app.';
    else if (U.status === 'checking') state = 'Checking…';
    else if (U.status === 'available') state = `Umbra ${esc(latest.version)} is available.`;
    else if (U.status === 'downloading') state = 'Downloading the update…';
    else if (U.status === 'ready') state = `Umbra ${esc(latest.version)} is downloaded and ready to install.`;
    else if (U.status === 'error') state = esc(U.error.message);
    else if (U.status === 'none') state = 'Up to date.';
    else state = '';
    const skipped = store.get(SKIP_KEY);
    settingsEl.innerHTML = `
      <div class="upd-set">
        <img src="src/icon.png" alt="" width="40" height="40">
        <div class="upd-set-text"><b>Umbra ${esc(U.version || '')}</b><span>${state} ${N ? 'Last checked: ' + ago + '.' : ''}</span>
          ${skipped ? `<span>Skipped version ${esc(skipped)}. <a href="#" data-u="unskip">Show it again</a></span>` : ''}
          ${N && U.local && !U.local.installed ? `<span>${U.local.packaged ? "This copy wasn't installed with the Umbra installer, so updates open the download page." : "Running from the source folder: updates can be checked, but install them by pulling from GitHub or using the installer."}</span>` : ''}
        </div>
        ${N ? `<button class="btn primary" data-u="check">${U.status === 'ready' ? 'Restart & Update' : U.status === 'available' ? 'View Update' : 'Check for Updates'}</button>` : ''}
      </div>`;
    const b = settingsEl.querySelector('[data-u="check"]');
    if (b) b.onclick = () => { if (U.status === 'available' || U.status === 'ready' || U.status === 'downloading') open(); else { open(); check(true); } };
    const un = settingsEl.querySelector('[data-u="unskip"]');
    if (un) un.onclick = (e) => { e.preventDefault(); store.set(SKIP_KEY, null); renderSettingsPanel(); renderStatus(); };
  }
  function timeAgo(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return new Date(t).toLocaleDateString();
  }
  CE.renderUpdateSettings = renderSettingsPanel;

  // ------------------------------------------------------------ start
  async function init() {
    const app = CE.app;
    app.cmd('app.checkUpdates', 'Check for Updates…', null, () => {
      if (!N) { CE.modal({ title: 'Updates', message: 'Updates are installed through the Umbra desktop app.', buttons: [{ label: 'OK', value: true, primary: true }] }); return; }
      open();
      if (U.status !== 'downloading' && U.status !== 'ready' && U.status !== 'available') check(true);
    }, { category: 'Help' });
    if (!N) return;
    const sb = document.getElementById('sb-update');
    if (sb) sb.onclick = () => { if (U.status === 'ready') install(); else open(); };
    N.onProgress((p) => {
      U.progress = p;
      if (p.done) return;
      if (win && U.status === 'downloading') {
        // update just the progress row, so the release notes keep their scroll position
        const bar = win.querySelector('.upd-bar > div'), row = win.querySelector('.upd-prog-row');
        if (bar && row) {
          const pp = progParts(p);
          bar.style.width = pp.pct.toFixed(1) + '%';
          row.innerHTML = `<span>${pp.text}</span><b>${Math.floor(pp.pct)}%</b>`;
        } else render();
      }
      renderStatus();
    });
    try { U.local = await N.info(); U.version = U.local.version; } catch (e) { U.local = null; }
    renderSettingsPanel();
    verifyPending();
    const auto = () => { if (app.settings.updateCheck !== false) check(false); };
    const last = Number(store.get(LAST_KEY) || 0);
    setTimeout(auto, Date.now() - last > 30 * 60 * 1000 ? 6000 : 20000);
    setInterval(auto, AUTO_EVERY);
  }
  /** After "Restart & Update": say whether the version really changed. */
  function verifyPending() {
    let p = null;
    try { p = JSON.parse(store.get(PENDING_KEY) || 'null'); } catch (e) { p = null; }
    if (!p || !U.version) return;
    if (Date.now() - (p.at || 0) > 24 * 3600 * 1000) { store.set(PENDING_KEY, null); return; }
    if (U.version === p.from && p.to !== p.from) {
      store.set(PENDING_KEY, null);
      setTimeout(() => CE.toast(`The update finished, but Umbra is still version <b>${esc(U.version)}</b> instead of <b>${esc(p.to)}</b>. The release's installer was probably built before its version number was raised. Rebuild it and replace it on GitHub.`, 'error', 12000), 1500);
    } else if (U.version !== p.from) {
      store.set(PENDING_KEY, null);
      setTimeout(() => CE.toast(`Umbra was updated to <b>${esc(U.version)}</b>.`, '', 6000), 1200);
    }
  }

  if (CE.app && CE.app.cmd) init(); else CE.on('ready', init);
})();
