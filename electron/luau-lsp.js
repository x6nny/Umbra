/*
 * luau-lsp manager (desktop app main process).
 *
 * Runs the official Luau language server (https://github.com/JohnnyMorganz/luau-lsp) for the
 * open folder: finds or downloads the binary, keeps the Roblox type definitions / API docs and
 * Roblox's live Luau FFlags cached, frames JSON-RPC over stdio, and keeps a Rojo sourcemap
 * up to date so the server understands the DataModel (game.ReplicatedStorage.Shared...).
 * The editor side (src/js/luau-lsp.js) speaks the actual protocol.
 */
const { spawn } = require('child_process');
const { generateSourcemap, countInstances } = require('./sourcemap');
const path = require('path');
const fs = require('fs');

const DEFS_URL = (level) => `https://luau-lsp.pages.dev/type-definitions/globalTypes.${level}.d.luau`;
const DOCS_URL = 'https://luau-lsp.pages.dev/api-docs/en-us.json';
const FFLAGS_URL = 'https://clientsettingscdn.roblox.com/v2/settings/application/PCDesktopClient';
const DAY = 24 * 3600 * 1000;
const SKIP_DIRS = new Set(['node_modules', '.git', 'Packages', 'ServerPackages', 'DevPackages', 'out', 'dist', 'include']);

/** VS Code-style file URI (luau-lsp is mostly tested against VS Code): file:///c%3A/Users/x/a.luau */
function fileUri(abs) {
  let p = String(abs).replace(/\\/g, '/');
  let drive = '';
  const m = /^([A-Za-z]):(.*)$/.exec(p);
  if (m) { drive = '/' + m[1].toLowerCase() + '%3A'; p = m[2]; }
  if (!p.startsWith('/')) p = '/' + p;
  return 'file://' + drive + p.split('/').map(encodeURIComponent).join('/');
}

/** Finds the Rojo project to build the sourcemap from: <root>/default.project.json, any *.project.json in
 *  the root, or else the only project folder a few levels down (e.g. a "Game/" sub-folder). */
function findProject(root, hint) {
  const inDir = (dir) => {
    let names; try { names = fs.readdirSync(dir); } catch (e) { return null; }
    if (names.includes('default.project.json')) return 'default.project.json';
    return names.filter(n => /\.project\.json$/i.test(n)).sort()[0] || null;
  };
  // the folder of the file you're working in, when the open folder holds several projects
  if (hint) {
    const h = path.resolve(root, hint);
    const rel = path.relative(root, h);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      const p = inDir(h);
      if (p) return rel ? (rel.split(path.sep).join('/') + '/' + p) : p;
    }
  }
  const top = inDir(root);
  if (top) return top;
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || found.length > 1) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      const sub = path.join(dir, e.name);
      const p = inDir(sub);
      if (p) found.push(path.relative(root, path.join(sub, p)).replace(/\\/g, '/'));
      else walk(sub, depth + 1);
    }
  };
  walk(root, 1);
  return found.length === 1 ? found[0] : null;
}

function createLuauLsp({ userDataDir, send, fetchImpl, rojo }) {
  const dir = path.join(userDataDir, 'luau-lsp');
  const f = fetchImpl || globalThis.fetch;
  let child = null, buf = Buffer.alloc(0), gen = 0;
  let sm = null, smWatch = null, smTimer = null;
  let state = { status: 'stopped' };
  const log = [];

  function addLog(line) {
    const l = String(line).replace(/\s+$/, '');
    if (!l) return;
    for (const x of l.split(/\r?\n/)) { log.push(x); send('lsp:log', x); }
    while (log.length > 600) log.shift();
  }
  function setState(s) { state = Object.assign({}, s); send('lsp:status', state); }

  /** Downloads url to file unless the cached copy is younger than maxAge; a stale cache beats no file. */
  async function cached(url, file, maxAge) {
    const p = path.join(dir, file);
    let st = null; try { st = fs.statSync(p); } catch (e) { /* */ }
    if (st && Date.now() - st.mtimeMs < maxAge) return p;
    try {
      const r = await f(url, { headers: { 'User-Agent': 'umbra' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (text.length < 100) throw new Error('empty response');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(p + '.tmp', text); fs.renameSync(p + '.tmp', p);
      return p;
    } catch (e) {
      if (st) { addLog(`[umbra] couldn't refresh ${file} (${e.message}); using the cached copy`); return p; }
      throw new Error(`Couldn't download ${file}: ${e.message}`);
    }
  }

  /** Roblox's current Luau FFlags (what Studio and the servers run with), like the VS Code extension's fflags.sync. */
  async function robloxFlags() {
    try {
      const p = await cached(FFLAGS_URL, 'fflags.json', DAY);
      const all = JSON.parse(fs.readFileSync(p, 'utf8')).applicationSettings || {};
      const out = {};
      for (const [k, v] of Object.entries(all)) {
        const m = /^(?:FFlag|FInt|DFFlag|DFInt)(Luau\w*)$/.exec(k);
        if (m) out[m[1]] = String(v);
      }
      return out;
    } catch (e) { addLog('[umbra] ' + e.message); return {}; }
  }

  async function binary(root, customPath) {
    if (customPath && fs.existsSync(customPath)) return { path: customPath, source: 'custom', version: null };
    let info = rojo.find(root, 'luau-lsp');
    if (!info) {
      setState({ status: 'installing', detail: 'Downloading luau-lsp…' });
      info = await rojo.install('luau-lsp');
    }
    return info;
  }

  function writeTo(c, msg) {
    if (!c || !c.stdin.writable) return false;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    c.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    c.stdin.write(body);
    return true;
  }
  const write = (msg) => writeTo(child, msg);

  function onData(chunk) {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(buf.slice(0, sep).toString('ascii'));
      if (!m) { buf = buf.slice(sep + 4); continue; }
      const len = +m[1];
      if (buf.length < sep + 4 + len) return;
      const body = buf.slice(sep + 4, sep + 4 + len).toString('utf8');
      buf = buf.slice(sep + 4 + len);
      let msg; try { msg = JSON.parse(body); } catch (e) { addLog('[umbra] bad message from luau-lsp'); continue; }
      send('lsp:message', msg);
    }
  }

  /** Run a command to completion (with a time limit). */
  function runOnce(cmd, args, cwd, ms) {
    return new Promise((resolve) => {
      let out = '', done = false;
      let c;
      try { c = spawn(cmd, args, { cwd, windowsHide: true, shell: /\.cmd$/i.test(cmd), env: Object.assign({}, process.env, { NO_COLOR: '1' }) }); }
      catch (e) { resolve({ code: -1, output: e.message }); return; }
      const finish = (code) => { if (done) return; done = true; clearTimeout(t); resolve({ code, output: out }); };
      const t = setTimeout(() => { killTree(c); finish(-2); }, ms);
      c.stdout.on('data', (d) => { out += d; });
      c.stderr.on('data', (d) => { out += d; });
      c.on('error', (e) => { out += e.message; finish(-1); });
      c.on('exit', (code) => finish(code));
    });
  }

  /**
   * Keeps sourcemap.json up to date so `game.ReplicatedStorage.Packages.X` and `script.Parent` resolve
   * to files. Uses `rojo sourcemap --watch` when Rojo can read the project, and otherwise Umbra's own
   * generator (electron/sourcemap.js), rebuilt whenever files change.
   * Resolves once sourcemap.json is written, so the server starts with it.
   */
  async function startSourcemap(root, rojoPath, hint) {
    stopSourcemap();
    const project = findProject(root, hint);
    if (!project) { addLog('[umbra] no Rojo project found: instance paths (game.ReplicatedStorage…) won\'t resolve to files'); return { project: null, source: null }; }
    const smFile = path.join(root, 'sourcemap.json');
    const notify = () => {
      clearTimeout(smTimer);
      smTimer = setTimeout(() => write({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles', params: { changes: [{ uri: fileUri(smFile), type: 2 }] } }), 250);
    };
    let reason = '';
    let r = null;
    try { r = rojoPath && fs.existsSync(rojoPath) ? { path: rojoPath } : rojo.find(root, 'rojo'); } catch (e) { /* */ }
    if (r) {
      const args = ['sourcemap', project, '--include-non-scripts', '--output', 'sourcemap.json'];
      addLog('[umbra] rojo ' + args.join(' '));
      const once = await runOnce(r.path, args, root, 30000);
      if (once.code === 0 && fs.existsSync(smFile)) {
        try { sm = spawn(r.path, args.concat(['--watch']), { cwd: root, windowsHide: true, shell: /\.cmd$/i.test(r.path) }); }
        catch (e) { sm = null; }
        if (sm) {
          sm.stderr.on('data', (c) => addLog('[rojo] ' + c.toString('utf8')));
          sm.on('error', (e) => addLog('[rojo] ' + e.message));
          sm.on('exit', (code) => { if (code) addLog('[rojo] sourcemap --watch exited with code ' + code); sm = null; });
        }
        try { smWatch = fs.watch(root, (ev, name) => { if (name && String(name).toLowerCase() === 'sourcemap.json') notify(); }); } catch (e) { /* */ }
        let n = 0; try { n = countInstances(JSON.parse(fs.readFileSync(smFile, 'utf8'))); } catch (e) { /* */ }
        return { project, source: 'Rojo', instances: n };
      }
      reason = (once.output || '').replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || ('rojo exited with code ' + once.code);
      addLog('[rojo] sourcemap failed: ' + reason);
    } else reason = 'Rojo not found';
    // Umbra's own generator
    addLog('[umbra] building sourcemap.json from ' + project + ' (' + reason + ')');
    let last = null, count = 0;
    const build = () => {
      let text;
      try { const map = generateSourcemap(root, project); count = countInstances(map); text = JSON.stringify(map); }
      catch (e) { addLog('[umbra] sourcemap: ' + e.message); return false; }
      if (text === last) return true;
      last = text;
      try { fs.writeFileSync(smFile, text); } catch (e) { addLog('[umbra] could not write sourcemap.json: ' + e.message); return false; }
      return true;
    };
    if (!build()) return { project, source: null, reason };
    let timer = null;
    try {
      smWatch = fs.watch(root, { recursive: true }, (ev, name) => {
        const n = String(name || '').replace(/\\/g, '/');
        if (!n || /^sourcemap\.json$/i.test(n) || /(^|\/)(\.git|node_modules)(\/|$)/.test(n)) return;
        // only names and folders matter (not edits inside scripts), plus project / meta / model files
        clearTimeout(timer);
        timer = setTimeout(() => { const before = last; if (build() && last !== before) notify(); }, 400);
      });
    } catch (e) { /* changes need a restart then */ }
    return { project, source: 'Umbra', reason, instances: count };
  }
  function stopSourcemap() {
    if (smWatch) { try { smWatch.close(); } catch (e) { /* */ } smWatch = null; }
    if (sm) { killTree(sm); sm = null; }
  }
  function killTree(p) {
    try {
      if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
      else p.kill('SIGTERM');
    } catch (e) { try { p.kill(); } catch (e2) { /* */ } }
  }

  /**
   * opts: { root, newSolver, securityLevel, customPath, rojoPath }
   * Resolves once the process runs: { rootUri, fflags, version, project, newSolver }; the renderer then sends `initialize`.
   */
  async function start(opts) {
    stop();
    const my = ++gen;
    const root = opts.root;
    if (!root || !fs.existsSync(root)) throw new Error('Open a folder first.');
    setState({ status: 'starting', detail: 'Preparing luau-lsp…' });
    try {
      const bin = await binary(root, opts.customPath);
      if (my !== gen) return null;
      setState({ status: 'starting', detail: 'Updating Roblox type definitions…' });
      const level = /^(None|LocalUserSecurity|PluginSecurity|RobloxScriptSecurity)$/.test(opts.securityLevel || '') ? opts.securityLevel : 'PluginSecurity';
      const [defs, docs, synced] = await Promise.all([
        cached(DEFS_URL(level), `globalTypes.${level}.d.luau`, DAY),
        cached(DOCS_URL, 'api-docs.json', DAY),
        robloxFlags()
      ]);
      if (my !== gen) return null;
      const fflags = Object.assign({}, synced, { LuauSolverV2: opts.newSolver ? 'true' : 'false' });
      setState({ status: 'starting', detail: 'Mapping your Rojo project…' });
      const smap = await startSourcemap(root, opts.rojoPath, opts.projectHint);
      const project = smap.project;
      if (my !== gen) { stopSourcemap(); return null; }
      const launch = (legacy) => {
        const args = ['lsp', legacy ? `--definitions=${defs}` : `--definitions:@roblox=${defs}`, `--docs=${docs}`, '--no-flags-enabled'];
        addLog(`[umbra] ${path.basename(bin.path)} ${args.join(' ')}`);
        const c = spawn(bin.path, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        const t0 = Date.now();
        buf = Buffer.alloc(0);
        c.stdout.on('data', onData);
        c.stderr.on('data', (d) => addLog(d.toString('utf8')));
        c.on('error', (e) => { addLog('[umbra] ' + e.message); if (child === c) { child = null; setState({ status: 'error', detail: e.message }); } });
        c.on('exit', (code, signal) => {
          if (child !== c) return;
          child = null;
          // luau-lsp before 1.20 only knows --definitions=PATH
          if (!legacy && code && Date.now() - t0 < 4000 && my === gen) { addLog('[umbra] retrying with the older --definitions= syntax'); child = launch(true); send('lsp:restarted', {}); return; }
          stopSourcemap();
          setState({ status: code === 0 || signal === 'SIGTERM' ? 'stopped' : 'error', detail: code ? `luau-lsp exited with code ${code}` : '' });
          send('lsp:exit', { code, signal });
        });
        return c;
      };
      child = launch(false);
      const info = { rootUri: fileUri(root), sourcemapUri: fileUri(path.join(root, 'sourcemap.json')), fflags, version: bin.version, binSource: bin.source, project, sourcemap: smap, newSolver: !!opts.newSolver };
      setState(Object.assign({ status: 'running', detail: '' }, info));
      return info;
    } catch (e) {
      if (my === gen) { stopSourcemap(); setState({ status: 'error', detail: e.message || String(e) }); }
      throw e;
    }
  }

  function stop() {
    gen++;
    stopSourcemap();
    if (child) {
      const c = child; child = null;
      try { writeTo(c, { jsonrpc: '2.0', id: 'umbra-shutdown', method: 'shutdown' }); writeTo(c, { jsonrpc: '2.0', method: 'exit' }); } catch (e) { /* */ }
      setTimeout(() => { try { if (c.exitCode == null) killTree(c); } catch (e) { /* */ } }, 800);
      try { c.stdin.end(); } catch (e) { /* */ }
    }
    if (state.status !== 'stopped') setState({ status: 'stopped' });
  }

  return {
    start, stop, send: write, status: () => state, log: () => log.slice(),
    clearCache() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* */ } }
  };
}

module.exports = { createLuauLsp, fileUri, findProject };
