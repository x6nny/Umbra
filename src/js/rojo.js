/*
 * Rojo integration (editor side): serve/stop, Studio plugin, build, sourcemap, logs.
 * The desktop app runs the processes (electron/rojo.js); the browser version shows a hint.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const N = () => window.nativeRojo;
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

  const R = {
    available: !!window.nativeRojo,
    info: null,          // { path, source, version }
    checked: false,
    projects: [],        // project file names in the root
    project: null,
    isRbxts: false,
    serveId: null,
    rbxtscId: null,
    state: 'stopped',    // stopped | starting | listening | error
    port: null,
    error: null,
    installing: null,    // progress text
    busy: null,          // text of a running one-off command
    logs: []
  };
  CE.Rojo = R;

  const MAX_LOG = 1500;
  function log(text, kind) {
    const lines = stripAnsi(String(text)).replace(/\r\n/g, '\n').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (const l of lines) R.logs.push({ t: l, k: kind || 'out' });
    if (R.logs.length > MAX_LOG) R.logs.splice(0, R.logs.length - MAX_LOG);
    const pre = document.getElementById('rojo-log');
    if (pre) {
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
      for (const l of lines) {
        const div = document.createElement('div');
        div.className = 'rl-' + (kind || 'out');
        div.textContent = l || ' ';
        pre.appendChild(div);
      }
      while (pre.childNodes.length > MAX_LOG) pre.removeChild(pre.firstChild);
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    }
  }
  R.log = log;

  const rootDir = () => (CE.fs && CE.fs.root && CE.fs.root.abs) || null;

  async function detectProject() {
    R.projects = []; R.isRbxts = false;
    if (!CE.fs || !CE.fs.root) { R.project = null; return; }
    try {
      const kids = await CE.app.Tree.list(CE.fs.root);
      R.projects = kids.filter(k => k.kind === 'file' && /\.project\.json$/i.test(k.name)).map(k => k.name).sort((a, b) => (a === 'default.project.json' ? -1 : b === 'default.project.json' ? 1 : a.localeCompare(b)));
      const pkg = kids.find(k => k.name === 'package.json');
      if (pkg && kids.some(k => k.name === 'tsconfig.json')) {
        try { const j = JSON.parse(await CE.fs.readFile(pkg)); R.isRbxts = !!((j.devDependencies && (j.devDependencies['roblox-ts'] || j.devDependencies['@rbxts/compiler-types'])) || (j.dependencies && j.dependencies['roblox-ts'])); } catch (e) { /* */ }
      }
    } catch (e) { /* */ }
    if (!R.projects.includes(R.project)) R.project = R.projects[0] || null;
  }

  async function findRojo() {
    if (!R.available) return null;
    try { R.info = await N().find(rootDir(), CE.settings.rojoPath || null); } catch (e) { R.info = null; }
    R.checked = true;
    return R.info;
  }

  async function refresh() {
    await detectProject();
    await findRojo();
    render();
  }
  R.refresh = refresh;

  function needRojo() {
    if (!R.available) throw new Error('Rojo sync needs the desktop app. Start it with "Start Umbra.bat".');
    if (!CE.fs || !CE.fs.root) throw new Error('Open your Rojo project folder first.');
    if (!R.info) throw new Error('Rojo is not installed. Click "Install Rojo" in the Rojo panel.');
  }

  async function start(opts) {
    opts = opts || {};
    if (R.serveId) return status();
    if (!R.info) await findRojo();
    needRojo();
    await detectProject();
    const project = opts.project || R.project;
    if (!project) throw new Error('This folder has no *.project.json file. Use "Create Rojo Project" (rojo init) first.');
    const port = opts.port || +CE.settings.rojoPort || 34872;
    R.project = project;
    R.port = port;
    R.error = null;
    R.state = 'starting';
    log(`> rojo serve ${project} --port ${port}`, 'cmd');
    if (R.isRbxts && CE.settings.rojoWithRbxtsc && !R.rbxtscId) {
      try {
        log('> npx rbxtsc -w', 'cmd');
        R.rbxtscId = await N().run({ kind: 'rbxtsc', cwd: rootDir(), label: 'rbxtsc -w' });
      } catch (e) { log('Could not start the roblox-ts compiler: ' + e.message, 'err'); }
    }
    try {
      R.serveId = await N().run({ kind: 'rojo', rojoPath: R.info.path, args: ['serve', project, '--port', String(port)], cwd: rootDir(), label: 'rojo serve' });
    } catch (e) {
      R.state = 'error'; R.error = e.message; log(e.message, 'err'); render(); throw e;
    }
    render();
    // wait briefly for the "listening" line
    for (let i = 0; i < 40 && R.state === 'starting'; i++) await new Promise(r => setTimeout(r, 100));
    return status();
  }
  R.start = start;

  async function stop() {
    const ids = [R.serveId, R.rbxtscId].filter(Boolean);
    for (const id of ids) { try { await N().kill(id); } catch (e) { /* */ } }
    R.serveId = null; R.rbxtscId = null;
    R.state = 'stopped';
    log('Rojo stopped.', 'cmd');
    render();
    return status();
  }
  R.stop = stop;

  async function execRojo(args, label) {
    if (!R.info) await findRojo();
    needRojo();
    R.busy = label;
    render();
    log('> rojo ' + args.join(' '), 'cmd');
    try {
      const r = await N().exec({ kind: 'rojo', rojoPath: R.info.path, args, cwd: rootDir(), label });
      if (r.code !== 0) throw new Error(stripAnsi(r.output).trim().split('\n').slice(-6).join('\n') || ('rojo exited with code ' + r.code));
      return stripAnsi(r.output).trim();
    } finally {
      R.busy = null;
      render();
    }
  }

  async function build(output, project) {
    await detectProject();
    project = project || R.project;
    if (!project) throw new Error('No *.project.json file in this folder.');
    const out = await execRojo(['build', project, '-o', output], 'Building…');
    CE.app.Tree.invalidate(CE.app.parentPath(output.replace(/\\/g, '/')));
    CE.app.Index.invalidate();
    CE.app.Tree.render();
    return out || ('Built ' + output);
  }
  R.build = build;

  async function buildInteractive() {
    try {
      await detectProject();
      if (!R.project) { CE.toast('No Rojo project file here. Create one first.', 'warn'); return; }
      const name = (CE.fs.root.name || 'game').replace(/[^\w\- ]+/g, '') || 'game';
      const target = await N().saveDialog(rootDir() + (rootDir().includes('\\') ? '\\' : '/') + name + '.rbxl');
      if (!target) return;
      await build(target);
      CE.toast('Built <b>' + esc(target.split(/[\\/]/).pop()) + '</b>. Open it in Roblox Studio.');
    } catch (e) { CE.toast(esc(e.message), 'error', 7000); }
  }

  async function pluginInstall() {
    try {
      await execRojo(['plugin', 'install'], 'Installing plugin…');
      CE.toast('Rojo plugin installed in Roblox Studio. Restart Studio if it was open, then find it under the Plugins tab.', '', 7000);
    } catch (e) { CE.toast('Could not install the plugin: ' + esc(e.message), 'error', 8000); }
  }

  async function sourcemap() {
    try {
      await detectProject();
      if (!R.project) throw new Error('No *.project.json file in this folder.');
      await execRojo(['sourcemap', R.project, '-o', 'sourcemap.json'], 'Generating sourcemap…');
      CE.app.Tree.invalidate(''); CE.app.Index.invalidate(); CE.app.Tree.render();
      CE.toast('Wrote <b>sourcemap.json</b>.');
    } catch (e) { CE.toast(esc(e.message), 'error', 7000); }
  }

  /**
   * Writes a project file the way people lay them out by hand: a blank line between instances
   * ("Shared", "Packages", "Client"…), none between $path / $properties keys.
   */
  function formatProject(proj, ind, eol) {
    ind = ind || '  '; eol = eol || '\n';
    const ser = (v, depth, isInstance) => {
      if (v === null || typeof v !== 'object') return JSON.stringify(v);
      const pad = ind.repeat(depth + 1), end = ind.repeat(depth);
      if (Array.isArray(v) && v.length && v.length <= 12 && v.every(x => x === null || typeof x !== 'object')) return '[' + v.map(x => JSON.stringify(x)).join(', ') + ']';
      if (Array.isArray(v)) return v.length ? '[' + eol + v.map(x => pad + ser(x, depth + 1, false)).join(',' + eol) + eol + end + ']' : '[]';
      const keys = Object.keys(v);
      if (!keys.length) return '{}';
      return '{' + eol + keys.map((k, i) => {
        const c = v[k];
        const childIsInstance = isInstance ? !k.startsWith('$') : (depth === 0 && k === 'tree');
        const blank = isInstance && i > 0 && !k.startsWith('$') && c && typeof c === 'object' && !Array.isArray(c);
        return (blank ? eol : '') + pad + JSON.stringify(k) + ': ' + ser(c, depth + 1, childIsInstance);
      }).join(',' + eol) + eol + end + '}';
    };
    return ser(proj, 0, false) + eol;
  }
  CE.formatRojoProject = formatProject;

  /**
   * Umbra's starting layout: shared code and client code both live in ReplicatedStorage.
   * The client folder is a Script with RunContext = Client (so it runs from ReplicatedStorage);
   * "emitLegacyScripts": false makes Rojo create init.client.luau as that Script instead of a LocalScript.
   * Packages is added once there's a Packages folder (after `wally install`).
   */
  function applyUmbraLayout(proj, hasPackages) {
    const tree = proj.tree && typeof proj.tree === 'object' ? proj.tree : (proj.tree = { $className: 'DataModel' });
    const rs = {};
    const old = tree.ReplicatedStorage && typeof tree.ReplicatedStorage === 'object' ? tree.ReplicatedStorage : {};
    for (const k of Object.keys(old)) if (k.startsWith('$')) rs[k] = old[k];
    rs.Shared = { $path: 'src/shared', $ignoreUnknownInstances: true };
    if (hasPackages) rs.Packages = { $path: 'Packages', $ignoreUnknownInstances: true };
    rs.Client = { $path: 'src/client', $ignoreUnknownInstances: true, $properties: { RunContext: { Enum: 2 } } };
    for (const k of Object.keys(old)) if (!(k in rs)) rs[k] = old[k];
    // the client folder moved out of StarterPlayerScripts
    const sp = tree.StarterPlayer;
    if (sp && sp.StarterPlayerScripts && sp.StarterPlayerScripts.Client && /^src\/client\/?$/.test(String(sp.StarterPlayerScripts.Client.$path || ''))) {
      delete sp.StarterPlayerScripts.Client;
      const empty = (o) => Object.keys(o).every(k => k.startsWith('$') && k !== '$path');
      if (empty(sp.StarterPlayerScripts)) delete sp.StarterPlayerScripts;
      if (empty(sp)) delete tree.StarterPlayer;
    }
    // keep the services in their order, ReplicatedStorage first after "$className" if it wasn't there
    const t = {};
    for (const k of Object.keys(tree)) if (k.startsWith('$')) t[k] = tree[k];
    if (!('ReplicatedStorage' in tree)) t.ReplicatedStorage = rs;
    for (const k of Object.keys(tree)) if (!k.startsWith('$')) t[k] = k === 'ReplicatedStorage' ? rs : tree[k];
    const out = {};
    for (const k of Object.keys(proj)) {
      if (k === 'tree') { if (!('emitLegacyScripts' in proj)) out.emitLegacyScripts = false; out.tree = t; }
      else out[k] = k === 'emitLegacyScripts' ? false : proj[k];
    }
    return out;
  }
  R.applyUmbraLayout = applyUmbraLayout;

  async function initProject() {
    try {
      const out = await execRojo(['init'], 'Creating project…');
      log(out);
      CE.app.Tree.invalidate(''); CE.app.Index.invalidate();
      // rojo init's layout → Umbra's (Shared + Client in ReplicatedStorage)
      try {
        const node = await CE.app.Tree.resolve('default.project.json');
        if (node) {
          const text = await CE.fs.readFile(node);
          const pk = await CE.app.Tree.resolve('Packages');
          const proj = applyUmbraLayout(CE.parseJsonc ? CE.parseJsonc(text) : JSON.parse(text), !!(pk && pk.kind === 'directory'));
          const ind = (/\n([ \t]+)"/.exec(text) || [, '  '])[1];
          await CE.fs.writeFile(node, formatProject(proj, ind, text.includes('\r\n') ? '\r\n' : '\n'));
          if (CE.LuauModules) CE.LuauModules.reset();
        }
      } catch (e) { log('Could not apply the Umbra project layout: ' + e.message, 'err'); }
      CE.app.Tree.invalidate(''); CE.app.Index.invalidate();
      await CE.app.Tree.render();
      await refresh();
      CE.toast('Created a Rojo project: <b>Shared</b> and <b>Client</b> in ReplicatedStorage, <b>Server</b> in ServerScriptService.');
    } catch (e) { CE.toast('rojo init failed: ' + esc(e.message), 'error', 7000); }
  }

  async function install() {
    if (!R.available) return;
    R.installing = 'Starting…';
    render();
    try {
      R.info = await N().install();
      log(`Installed Rojo ${R.info.version} to ${R.info.path}`, 'cmd');
      CE.toast(`Rojo ${esc(R.info.version)} installed.`);
    } catch (e) {
      CE.toast('Could not install Rojo: ' + esc(e.message), 'error', 8000);
      log('Install failed: ' + e.message, 'err');
    } finally {
      R.installing = null;
      R.checked = true;
      render();
    }
  }

  async function locate() {
    const p = await N().pickBinary();
    if (!p) return;
    CE.setSetting('rojoPath', p);
    await findRojo();
    if (!R.info) CE.toast('That file did not run as Rojo.', 'error');
    render();
  }

  function status() {
    return {
      installed: !!R.info, version: R.info && R.info.version, rojoPath: R.info && R.info.path, source: R.info && R.info.source,
      projectFiles: R.projects, project: R.project, robloxTs: R.isRbxts,
      serving: !!R.serveId, state: R.state, port: R.serveId ? R.port : null, error: R.error,
      compilerWatching: !!R.rbxtscId,
      howToConnect: R.serveId ? `In Roblox Studio open the Plugins tab → Rojo → Connect (address localhost, port ${R.port}).` : undefined
    };
  }
  R.status = status;

  // ---------------- two-way sync: Rojo syncback ----------------
  // Studio → files. `rojo syncback` (Rojo 7.7+) reads a place file saved from Studio and writes its
  // scripts, models and properties into the project. Umbra backs up everything it touches first.
  const FSN = () => window.nativeFS;
  const SYNCBACK_MIN = [7, 7, 0];
  function versionAtLeast(v, min) {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(v || '');
    if (!m) return false;
    for (let i = 0; i < 3; i++) { const a = +m[i + 1]; if (a !== min[i]) return a > min[i]; }
    return true;
  }
  R.canSyncback = () => !!(R.info && versionAtLeast(R.info.version, SYNCBACK_MIN));
  const sbKey = () => 'umbra.syncback:' + (rootDir() || '');
  function sbGet() { try { return JSON.parse(localStorage.getItem(sbKey())) || {}; } catch (e) { return {}; } }
  function sbSet(o) {
    const v = Object.assign(sbGet(), o);
    try { localStorage.setItem(sbKey(), JSON.stringify(v)); } catch (e) { /* */ }
    watchPlace();
    return v;
  }
  R.syncbackSettings = sbGet;
  function watchPlace() {
    const sb = sbGet();
    if (FSN() && FSN().watchFile) FSN().watchFile(rootDir() && sb.auto && sb.file ? sb.file : null).catch(() => {});
  }
  const fileName = (p) => String(p || '').split(/[\\/]/).pop();

  function parseSyncback(out) {
    const lines = stripAnsi(out || '').split(/\r?\n/);
    const writes = [], removes = [];
    for (const l of lines) {
      let m = /^\s*Writing (.+?)\s*$/.exec(l); if (m) { writes.push(m[1]); continue; }
      m = /^\s*Removing (.+?)\s*$/.exec(l); if (m) removes.push(m[1]);
    }
    const sum = /Would write (\d+) files?\/folders? and remove (\d+)/i.exec(out || '');
    return { writes, removes, writeCount: sum ? +sum[1] : writes.length, removeCount: sum ? +sum[2] : removes.length };
  }

  async function choosePlace() {
    const sb = sbGet();
    const p = await N().pickPlace(sb.file || rootDir());
    if (!p) return null;
    sbSet({ file: p, confirmed: false });
    render();
    return p;
  }
  R.choosePlace = choosePlace;

  /** opts.auto: started by Studio saving the place file. */
  async function syncBack(opts) {
    opts = opts || {};
    if (R.syncing) { R.syncAgain = opts; return null; }
    const sb = sbGet();
    if (!sb.file) { if (opts.auto) return null; if (!(await choosePlace())) return null; return syncBack(opts); }
    await detectProject();
    if (!R.project) throw new Error('No *.project.json file in this folder.');
    if (!R.info) await findRojo();
    needRojo();
    if (!R.canSyncback()) throw new Error(`Sync back needs Rojo 7.7 or newer. You have ${R.info.version}.`);
    R.syncing = true; R.syncError = null;
    render();
    try {
      const args = ['syncback', R.project, '--input', sb.file];
      const preview = parseSyncback(await execRojo(args.concat(['--dry-run', '--list']), 'Checking what changed in Studio…'));
      if (!preview.writeCount && !preview.removeCount) {
        if (!opts.auto) CE.toast('Nothing to sync back: the project already matches <b>' + esc(fileName(sb.file)) + '</b>.');
        return { writes: 0, removes: 0 };
      }
      // ask the first time, whenever files would be deleted, and for manual runs
      const mustAsk = !opts.auto || !sb.confirmed || preview.removeCount > 0;
      if (mustAsk) {
        const list = preview.removes.slice(0, 12).map(x => `<div class="sb-rm">− ${esc(x)}</div>`).join('') + (preview.removes.length > 12 ? `<div class="muted">…and ${preview.removes.length - 12} more</div>` : '');
        const ok = await CE.app.modal({
          title: opts.auto ? 'Studio saved the place: sync back?' : 'Sync back from Studio?',
          message: `Rojo will write what's in <b>${esc(fileName(sb.file))}</b> into this project: <b>${preview.writeCount}</b> file${preview.writeCount === 1 ? '' : 's'}/folders to write` +
            (preview.removeCount ? ` and <b>${preview.removeCount}</b> to remove (they're not in Studio):<div class="sb-list">${list}</div>` : '.') +
            `<br><span class="muted">Umbra backs up everything it changes first, so you can undo it from the Rojo panel.</span>`,
          buttons: [{ label: 'Cancel', value: false }, { label: preview.removeCount ? 'Sync Back and Remove' : 'Sync Back', value: true, primary: true, danger: preview.removeCount > 0 }]
        });
        if (!ok) { log('Sync back cancelled.', 'cmd'); return null; }
        sbSet({ confirmed: true });
      }
      // back up every path syncback will touch
      let backup = null;
      try { backup = await N().backup(rootDir(), preview.writes.concat(preview.removes)); }
      catch (e) { throw new Error('Could not back up the project before syncing back: ' + e.message); }
      const out = await execRojo(args.concat(['--non-interactive']), 'Syncing back from Studio…');
      if (out) log(out);
      R.lastSync = { time: Date.now(), file: sb.file, writes: preview.writeCount, removes: preview.removeCount, backup: backup && backup.id, auto: !!opts.auto };
      // the folder watcher reloads open tabs; refresh the tree and indexes right away too
      CE.app.Tree.children.clear(); CE.app.Index.invalidate(); CE.app.Tree.render();
      if (CE.LuauModules && CE.LuauModules.reset) CE.LuauModules.reset();
      CE.toast(`Synced back from Studio: ${preview.writeCount} written${preview.removeCount ? ', ' + preview.removeCount + ' removed' : ''}.`, '', 4000);
      return R.lastSync;
    } catch (e) {
      R.syncError = e.message;
      throw e;
    } finally {
      R.syncing = false;
      render();
      if (R.syncAgain) { const again = R.syncAgain; R.syncAgain = null; syncBack(again).catch(err => CE.toast(esc(err.message), 'error', 7000)); }
    }
  }
  R.syncBack = syncBack;

  async function undoSyncBack() {
    const last = R.lastSync;
    if (!last || !last.backup) return;
    const ok = await CE.app.modal({ title: 'Undo sync back?', message: 'Put the project files back the way they were before the last sync back from Studio?', buttons: [{ label: 'Cancel', value: false }, { label: 'Undo', value: true, primary: true }] });
    if (!ok) return;
    const r = await N().restore(last.backup);
    log(`Undid sync back: restored ${r.restored}, removed ${r.removed}.`, 'cmd');
    R.lastSync = null;
    CE.app.Tree.children.clear(); CE.app.Index.invalidate(); CE.app.Tree.render();
    if (CE.LuauModules && CE.LuauModules.reset) CE.LuauModules.reset();
    CE.toast('Sync back undone.');
    render();
  }
  R.undoSyncBack = undoSyncBack;

  function onPlaceSaved(ev) {
    const sb = sbGet();
    if (!sb.auto || !sb.file || !ev || String(ev.path).toLowerCase() !== String(sb.file).toLowerCase()) return;
    if (!R.serveId) {
      // without live sync, Studio may not have your latest file edits, and syncing back would undo them
      log(`${fileName(sb.file)} was saved, but Rojo isn't serving, so it wasn't synced back. Start serving, or use Sync Back Now.`, 'err');
      if (!R.pausedNotice) { R.pausedNotice = true; CE.toast('Studio saved the place, but automatic sync back only runs while Rojo is serving.', 'warn', 6000); }
      return;
    }
    R.pausedNotice = false;
    log(`${fileName(sb.file)} saved in Studio: syncing back…`, 'cmd');
    syncBack({ auto: true }).catch(e => { log('Sync back failed: ' + e.message, 'err'); CE.toast('Sync back failed: ' + esc(e.message), 'error', 7000); });
  }

  function syncCardHTML() {
    const sb = sbGet();
    const ok = R.canSyncback();
    const ver = R.info ? R.info.version : null;
    const last = R.lastSync;
    const ago = last ? Math.max(0, Math.round((Date.now() - last.time) / 60000)) : 0;
    return `<div class="rojo-card sync">
      <b>Two-way sync</b>
      <div class="sync-part"><div class="sync-h">Script edits, live</div>
        <p>In Studio, open the Rojo plugin's settings and turn on <b>Two-Way Sync</b>. Edits to scripts you make in Studio are then saved to your files, and Umbra reloads them as they change.${CE.DiskSync && CE.DiskSync.available ? '' : ' <span class="muted">(Live reload needs the desktop app.)</span>'}</p></div>
      <div class="sync-part"><div class="sync-h">Everything, when you save in Studio</div>
        <p>Rojo's <b>sync back</b> brings new scripts, parts, models and properties from a place file into this project.</p>
        ${!R.info ? '' : !ok ? `<div class="sync-warn">Sync back needs Rojo 7.7 or newer. You have ${esc(ver)}${R.info.source === 'Umbra' ? '. <button class="btn tiny" data-r="install">Update Rojo</button>' : ` (from ${esc(R.info.source || 'your PATH')}). ${/^(Rokit|Aftman|Foreman|project)$/.test(R.info.source) ? 'Raise the Rojo version in your project\'s <code>rokit.toml</code>, <code>aftman.toml</code> or <code>foreman.toml</code> and install it again.' : 'Install a newer Rojo there.'}`}</div>` : ''}
        <div class="sync-file"><span class="muted">Place file</span> ${sb.file ? `<code title="${esc(sb.file)}">${esc(fileName(sb.file))}</code>` : '<span class="muted">none yet</span>'} <button class="btn tiny" data-r="sbChoose">${sb.file ? 'Change…' : 'Choose…'}</button></div>
        <label class="sync-auto"><input type="checkbox" data-r-check="sbAuto" ${sb.auto ? 'checked' : ''} ${sb.file && ok ? '' : 'disabled'}><span>Sync back every time Studio saves this file <span class="muted">(while Rojo is serving)</span></span></label>
        <div class="rojo-row"><button class="btn" data-r="sbNow" ${ok && R.projects.length && !R.syncing ? '' : 'disabled'}>${R.syncing ? 'Syncing back…' : 'Sync Back Now'}</button>
          ${last && last.backup ? `<button class="btn" data-r="sbUndo" ${R.syncing ? 'disabled' : ''}>Undo Last Sync Back</button>` : ''}</div>
        ${last ? `<div class="muted small">Last sync back ${ago ? ago + ' min ago' : 'just now'}: ${last.writes} written${last.removes ? ', ' + last.removes + ' removed' : ''}.</div>` : ''}
        ${R.syncError ? `<div class="sync-warn">${esc(R.syncError)}</div>` : ''}
        <div class="muted small">In Studio, save the place to this file with <b>File → Save to File</b>. If you opened the place from the file, <b>Ctrl+S</b> saves to it.</div>
      </div>
    </div>`;
  }

  // ---------------- UI ----------------
  const DOT = { stopped: '#8a8a8a', starting: '#e0a526', listening: '#3fb950', error: '#f14c4c' };
  function render() {
    renderStatusBar();
    const body = document.getElementById('rojo-body');
    if (!body) return;
    if (!R.available) {
      body.innerHTML = `<div class="rojo-card"><b>Rojo sync runs in the desktop app.</b><p>Open the editor with <b>Start Umbra.bat</b> to start Rojo and connect to Roblox Studio from here.</p></div>`;
      return;
    }
    if (!CE.fs || !CE.fs.root) {
      body.innerHTML = `<div class="rojo-card"><p>Open a Rojo project folder to sync it with Roblox Studio.</p><button class="btn primary" data-r="open">Open Folder</button></div>`;
      bind(body);
      return;
    }
    const serving = !!R.serveId;
    let html = '';
    // Rojo binary
    if (R.installing) {
      html += `<div class="rojo-card"><div class="spinner small"></div> Installing Rojo… <span class="muted">${esc(R.installing)}</span></div>`;
    } else if (!R.info) {
      html += `<div class="rojo-card warn"><b>Rojo isn't installed${R.checked ? '' : ' (checking…)'}</b>
        <p>Install it with one click, or point to an existing <code>rojo.exe</code>. Rokit / Aftman / Foreman installs are found automatically.</p>
        <div class="rojo-row"><button class="btn primary" data-r="install">Install Rojo</button><button class="btn" data-r="locate">Locate rojo.exe…</button></div></div>`;
    }
    // project
    if (!R.projects.length) {
      html += `<div class="rojo-card"><b>No Rojo project in this folder.</b><p>Create a <code>default.project.json</code> and a <code>src</code> folder with the standard layout.</p>
        <button class="btn" data-r="init" ${R.info ? '' : 'disabled'}>Create Rojo Project</button></div>`;
    }
    // serve card
    html += `<div class="rojo-card serve">
      <div class="rojo-state"><span class="dot" style="background:${DOT[R.state] || DOT.stopped}"></span>
        <span>${serving ? (R.state === 'listening' ? `Serving on port <b>${R.port}</b>` : 'Starting…') : R.state === 'error' ? 'Rojo stopped with an error' : 'Not serving'}</span></div>
      ${R.projects.length > 1 ? `<label class="rojo-label">Project</label><select class="field" id="rojo-project" ${serving ? 'disabled' : ''}>${R.projects.map(p => `<option${p === R.project ? ' selected' : ''}>${esc(p)}</option>`).join('')}</select>` : R.projects.length ? `<div class="muted small">Project: <code>${esc(R.project)}</code></div>` : ''}
      <div class="rojo-row">
        <button class="btn ${serving ? '' : 'primary'} big" data-r="${serving ? 'stop' : 'start'}" ${(!R.info || !R.projects.length) && !serving ? 'disabled' : ''}>${serving ? 'Stop' : 'Start Serving'}</button>
        <input class="field port" id="rojo-port" type="number" min="1024" max="65535" value="${esc(serving ? R.port : CE.settings.rojoPort)}" ${serving ? 'disabled' : ''} title="Port">
      </div>
      ${serving && R.state === 'listening' ? `<div class="rojo-hint">In <b>Roblox Studio</b>: open the <b>Plugins</b> tab → <b>Rojo</b> → <b>Connect</b> (localhost : ${R.port}).</div>` : ''}
      ${R.isRbxts ? `<div class="muted small">roblox-ts compiler: ${R.rbxtscId ? '<span style="color:#3fb950">watching</span>' : CE.settings.rojoWithRbxtsc ? 'starts with Rojo' : 'off (see Settings)'}</div>` : ''}
    </div>`;
    if (R.projects.length) html += syncCardHTML();
    // actions
    html += `<div class="rojo-actions">
      <button class="rojo-action" data-r="plugin" ${R.info ? '' : 'disabled'}><b>Install Studio Plugin</b><span>Adds the matching Rojo plugin to Roblox Studio</span></button>
      <button class="rojo-action" data-r="build" ${R.info && R.projects.length ? '' : 'disabled'}><b>Build Place File…</b><span>Make a .rbxl / .rbxlx from your project</span></button>
      <button class="rojo-action" data-r="sourcemap" ${R.info && R.projects.length ? '' : 'disabled'}><b>Generate sourcemap.json</b><span>For tools like luau-lsp</span></button>
    </div>`;
    if (R.busy) html += `<div class="rojo-card"><div class="spinner small"></div> ${esc(R.busy)}</div>`;
    if (R.info) html += `<div class="muted small rojo-ver">Rojo ${esc(R.info.version)} · ${esc(R.info.source)}</div>`;
    html += `<div class="rojo-log-head"><span>Output</span><button class="btn tiny" data-r="clear">Clear</button></div><div id="rojo-log" class="rojo-log"></div>`;
    body.innerHTML = html;
    const pre = document.getElementById('rojo-log');
    for (const l of R.logs) { const d = document.createElement('div'); d.className = 'rl-' + l.k; d.textContent = l.t || ' '; pre.appendChild(d); }
    pre.scrollTop = pre.scrollHeight;
    bind(body);
  }
  R.render = render;

  function bind(body) {
    body.querySelectorAll('[data-r]').forEach(b => b.onclick = async () => {
      const a = b.dataset.r;
      try {
        if (a === 'open') CE.runCommand('file.openFolder');
        else if (a === 'install') await install();
        else if (a === 'locate') await locate();
        else if (a === 'init') await initProject();
        else if (a === 'start') {
          const port = +document.getElementById('rojo-port').value;
          if (port && port !== +CE.settings.rojoPort) CE.setSetting('rojoPort', port);
          const sel = document.getElementById('rojo-project');
          await start({ project: sel ? sel.value : null, port });
        }
        else if (a === 'stop') await stop();
        else if (a === 'plugin') await pluginInstall();
        else if (a === 'build') await buildInteractive();
        else if (a === 'sourcemap') await sourcemap();
        else if (a === 'clear') { R.logs = []; render(); }
        else if (a === 'sbChoose') await choosePlace();
        else if (a === 'sbNow') await syncBack();
        else if (a === 'sbUndo') await undoSyncBack();
      } catch (e) { CE.toast(esc(e.message), 'error', 7000); }
    });
    const sel = body.querySelector('#rojo-project');
    if (sel) sel.onchange = () => { R.project = sel.value; };
    const auto = body.querySelector('[data-r-check="sbAuto"]');
    if (auto) auto.onchange = async () => {
      if (auto.checked && !sbGet().confirmed) {
        // the first sync back always asks; run it now so it isn't a surprise later
        sbSet({ auto: true });
        try { await syncBack(); } catch (e) { CE.toast(esc(e.message), 'error', 7000); }
        if (!sbGet().confirmed) { sbSet({ auto: false }); auto.checked = false; }
        render();
        return;
      }
      sbSet({ auto: auto.checked });
      render();
    };
  }

  function renderStatusBar() {
    const el = document.getElementById('sb-rojo');
    if (!el) return;
    if (!R.available || !CE.fs || !CE.fs.root || (!R.projects.length && !R.serveId)) { el.innerHTML = ''; return; }
    const st = R.serveId ? R.state : 'stopped';
    el.innerHTML = `<span class="dot" style="background:${DOT[st]}"></span>${R.serveId ? (st === 'listening' ? 'Rojo :' + R.port : 'Rojo starting…') : 'Rojo'}`;
    el.title = R.serveId ? 'Rojo is serving — click to open the Rojo panel' : 'Rojo is not running — click to open the Rojo panel';
  }

  // ---------------- wiring ----------------
  function setup() {
    if (R.available) {
      N().onOutput(({ id, stream, data }) => {
        const tag = id === R.rbxtscId ? 'ts' : stream === 'stderr' ? 'err' : 'out';
        log(data, tag);
        if (id === R.serveId) {
          if (/Rojo server listening|listening on|Visit http/i.test(data)) { R.state = 'listening'; render(); }
          if (/address already in use|os error 10048|error/i.test(data) && R.state !== 'listening') { R.error = stripAnsi(data).trim(); }
        }
      });
      N().onExit(({ id, code }) => {
        if (id === R.serveId) {
          R.serveId = null;
          R.state = code === 0 || code === null ? 'stopped' : 'error';
          log(`rojo serve exited${code != null ? ' (code ' + code + ')' : ''}`, code ? 'err' : 'cmd');
          if (code && code !== 1) CE.toast('Rojo stopped unexpectedly. See the Rojo panel output.', 'error', 6000);
          else if (code === 1 && R.error) CE.toast('Rojo stopped: ' + esc(R.error.split('\n')[0]), 'error', 7000);
          if (R.rbxtscId) { N().kill(R.rbxtscId); R.rbxtscId = null; }
          render();
        } else if (id === R.rbxtscId) {
          R.rbxtscId = null;
          log('roblox-ts compiler exited', 'cmd');
          render();
        }
      });
      N().onInstallProgress(({ stage, tool }) => { if (tool && tool !== 'rojo') return; R.installing = stage; render(); });
      if (window.nativeFS && window.nativeFS.onFileChanged) window.nativeFS.onFileChanged(onPlaceSaved);
    }
    const sb = document.getElementById('sb-rojo');
    if (sb) sb.onclick = () => CE.app.showView('rojo');

    const c = CE.app.cmd;
    c('rojo.showView', 'Show Rojo', null, () => CE.app.showView('rojo'), { category: 'Rojo' });
    c('rojo.start', 'Start Serving', null, () => start().catch(e => CE.toast(esc(e.message), 'error', 7000)), { category: 'Rojo' });
    c('rojo.stop', 'Stop Serving', null, () => stop(), { category: 'Rojo' });
    c('rojo.toggle', 'Start / Stop Serving', null, () => (R.serveId ? stop() : start().catch(e => CE.toast(esc(e.message), 'error', 7000))), { category: 'Rojo' });
    c('rojo.plugin', 'Install Studio Plugin', null, () => pluginInstall(), { category: 'Rojo' });
    c('rojo.build', 'Build Place File…', null, () => buildInteractive(), { category: 'Rojo' });
    c('rojo.sourcemap', 'Generate sourcemap.json', null, () => sourcemap(), { category: 'Rojo' });
    c('rojo.install', 'Install Rojo', null, () => install(), { category: 'Rojo' });
    c('rojo.init', 'Create Rojo Project (rojo init)', null, () => initProject(), { category: 'Rojo' });
    c('rojo.refresh', 'Refresh Rojo', null, () => refresh(), { category: 'Rojo' });
    c('rojo.syncBack', 'Sync Back from Studio', null, () => syncBack().catch(e => CE.toast(esc(e.message), 'error', 7000)), { category: 'Rojo' });
    c('rojo.undoSyncBack', 'Undo Last Sync Back', null, () => undoSyncBack().catch(e => CE.toast(esc(e.message), 'error', 7000)), { category: 'Rojo' });

    CE.on('folder', async (root) => {
      if (R.serveId) await stop();
      R.lastSync = null; R.syncError = null;
      watchPlace();
      await refresh();
      if (root && R.available && CE.settings.rojoAutoStart && R.projects.length && R.info) {
        start().catch(e => CE.toast('Could not start Rojo: ' + esc(e.message), 'error', 7000));
      }
    });
    refresh();
    watchPlace();
  }
  CE.on('ready', setup);
})();
