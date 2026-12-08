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

  async function initProject() {
    try {
      const out = await execRojo(['init'], 'Creating project…');
      log(out);
      CE.app.Tree.invalidate(''); CE.app.Index.invalidate();
      await CE.app.Tree.render();
      await refresh();
      CE.toast('Created a Rojo project (default.project.json and src/).');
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
      } catch (e) { CE.toast(esc(e.message), 'error', 7000); }
    });
    const sel = body.querySelector('#rojo-project');
    if (sel) sel.onchange = () => { R.project = sel.value; };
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

    CE.on('folder', async (root) => {
      if (R.serveId) await stop();
      await refresh();
      if (root && R.available && CE.settings.rojoAutoStart && R.projects.length && R.info) {
        start().catch(e => CE.toast('Could not start Rojo: ' + esc(e.message), 'error', 7000));
      }
    });
    refresh();
  }
  CE.on('ready', setup);
})();
