/*
 * Rojo manager (desktop app main process): finds or installs the rojo binary and runs
 * rojo / roblox-ts processes, streaming their output to the editor.
 */
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const IS_WIN = process.platform === 'win32';
const exeName = (tool) => (IS_WIN ? tool + '.exe' : tool);
const REPOS = { rojo: 'rojo-rbx/rojo', wally: 'UpliftGames/wally', pesde: 'pesde-pkg/pesde', 'luau-lsp': 'JohnnyMorganz/luau-lsp' };

function createRojoManager({ userDataDir, send, fetchImpl }) {
  const procs = new Map(); // id -> {child, kind, cmd}
  let counter = 0;
  const customPaths = {};
  const installDirOf = (tool) => path.join(userDataDir, tool);

  function candidates(projectDir, tool) {
    tool = tool || 'rojo';
    const EXE = exeName(tool);
    const home = os.homedir();
    const list = [];
    if (customPaths[tool]) list.push({ path: customPaths[tool], source: 'custom' });
    // toolchain managers (shims respect the project's rokit/aftman/foreman.toml)
    list.push({ path: path.join(home, '.rokit', 'bin', EXE), source: 'Rokit' });
    list.push({ path: path.join(home, '.aftman', 'bin', EXE), source: 'Aftman' });
    list.push({ path: path.join(home, '.foreman', 'bin', EXE), source: 'Foreman' });
    if (tool === 'pesde') list.push({ path: path.join(home, '.pesde', 'bin', EXE), source: 'pesde' });
    if (projectDir) list.push({ path: path.join(projectDir, 'node_modules', '.bin', IS_WIN ? tool + '.cmd' : tool), source: 'project' });
    // PATH
    try {
      const r = spawnSync(IS_WIN ? 'where' : 'which', [tool], { encoding: 'utf8', windowsHide: true });
      if (r.status === 0) for (const line of r.stdout.split(/\r?\n/)) if (line.trim()) list.push({ path: line.trim(), source: 'PATH' });
    } catch (e) { /* */ }
    list.push({ path: path.join(installDirOf(tool), EXE), source: 'Umbra' });
    return list;
  }

  function versionOf(p, cwd) {
    try {
      const r = spawnSync(p, ['--version'], { encoding: 'utf8', cwd: cwd || undefined, windowsHide: true, timeout: 15000, shell: /\.cmd$/i.test(p) });
      if (r.status === 0) {
        const m = /(\d+\.\d+\.\d+[^\s]*)/.exec(r.stdout + r.stderr);
        return m ? m[1] : (r.stdout || '').trim();
      }
    } catch (e) { /* */ }
    return null;
  }

  function find(projectDir, tool) {
    for (const c of candidates(projectDir, tool || 'rojo')) {
      if (!fs.existsSync(c.path)) continue;
      const v = versionOf(c.path, projectDir);
      if (v) return { path: c.path, source: c.source, version: v };
    }
    return null;
  }

  async function install(tool) {
    tool = tool || 'rojo';
    if (!REPOS[tool]) throw new Error('Unknown tool ' + tool);
    const EXE = exeName(tool);
    const installDir = installDirOf(tool);
    const Title = tool[0].toUpperCase() + tool.slice(1);
    const f = fetchImpl || globalThis.fetch;
    send('rojo:install-progress', { tool, stage: `Finding the latest ${Title} release…` });
    const rel = await f(`https://api.github.com/repos/${REPOS[tool]}/releases/latest`, { headers: { 'User-Agent': 'umbra', Accept: 'application/vnd.github+json' } });
    if (!rel.ok) throw new Error('GitHub responded ' + rel.status);
    const data = await rel.json();
    const plat = IS_WIN ? /windows|win64|win32|[-_]win\b/i : process.platform === 'darwin' ? /mac|macos|darwin/i : /linux/i;
    const arch = process.arch === 'arm64' ? /aarch64|arm64/i : /x86_64|x64|amd64/i;
    const asset = (data.assets || []).find(a => /\.zip$/i.test(a.name) && plat.test(a.name) && arch.test(a.name))
      || (data.assets || []).find(a => /\.zip$/i.test(a.name) && plat.test(a.name));
    if (!asset) throw new Error(`No ${Title} download found for this computer.`);
    send('rojo:install-progress', { tool, stage: `Downloading ${asset.name}…` });
    const res = await f(asset.browser_download_url, { headers: { 'User-Agent': 'umbra' } });
    if (!res.ok) throw new Error('Download failed (' + res.status + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(installDir, { recursive: true });
    const zipPath = path.join(installDir, asset.name);
    fs.writeFileSync(zipPath, buf);
    send('rojo:install-progress', { tool, stage: 'Extracting…' });
    const r = spawnSync('tar', ['-xf', zipPath, '-C', installDir], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0 && IS_WIN) {
      const ps = spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${installDir.replace(/'/g, "''")}'`], { encoding: 'utf8', windowsHide: true });
      if (ps.status !== 0) throw new Error('Could not extract the download: ' + (ps.stderr || r.stderr));
    } else if (r.status !== 0) throw new Error('Could not extract the download: ' + r.stderr);
    try { fs.unlinkSync(zipPath); } catch (e) { /* */ }
    let exe = path.join(installDir, EXE);
    if (!fs.existsSync(exe)) {
      // some releases put the binary in a sub-folder
      for (const d of fs.readdirSync(installDir, { withFileTypes: true })) {
        if (d.isDirectory() && fs.existsSync(path.join(installDir, d.name, EXE))) { fs.copyFileSync(path.join(installDir, d.name, EXE), exe); break; }
      }
    }
    if (!fs.existsSync(exe)) throw new Error(`${Title} was downloaded but ${EXE} was not found in it.`);
    if (!IS_WIN) fs.chmodSync(exe, 0o755);
    return { path: exe, source: 'Umbra', version: versionOf(exe) || data.tag_name };
  }

  /** Start a process. kind: 'rojo' (args passed to rojo) or 'rbxtsc' (npx rbxtsc -w). */
  function run({ kind, args, cwd, rojoPath, label }) {
    const id = ++counter;
    let cmd, argv, opts = { cwd, windowsHide: true, env: Object.assign({}, process.env, { NO_COLOR: '1', FORCE_COLOR: '0' }) };
    if (kind === 'rojo' || kind === 'wally' || kind === 'pesde') {
      if (!rojoPath || !new RegExp('^' + kind + '(\\.exe|\\.cmd)?$', 'i').test(path.basename(rojoPath))) throw new Error(`Invalid ${kind} path.`);
      cmd = rojoPath;
      argv = (args || []).map(String);
      if (/\.cmd$/i.test(rojoPath)) opts.shell = true;
    } else if (kind === 'rbxtsc') {
      cmd = IS_WIN ? 'npx.cmd' : 'npx';
      argv = ['rbxtsc', '-w'];
      opts.shell = IS_WIN;
    } else throw new Error('Unknown process kind');
    let child;
    try { child = spawn(cmd, argv, opts); }
    catch (e) { throw new Error('Could not start ' + kind + ': ' + e.message); }
    procs.set(id, { child, kind, label: label || kind });
    const out = (stream) => (chunk) => send('rojo:output', { id, stream, data: chunk.toString('utf8') });
    child.stdout.on('data', out('stdout'));
    child.stderr.on('data', out('stderr'));
    child.on('error', (e) => send('rojo:output', { id, stream: 'stderr', data: e.message + '\n' }));
    child.on('exit', (code, signal) => { procs.delete(id); send('rojo:exit', { id, code, signal }); });
    return id;
  }

  /** Run to completion and collect output (for short commands like build / plugin install). */
  function exec(opts) {
    return new Promise((resolve) => {
      let output = '';
      const id = run(opts);
      const p = procs.get(id);
      p.child.stdout.on('data', (c) => { output += c; });
      p.child.stderr.on('data', (c) => { output += c; });
      p.child.on('exit', (code) => resolve({ id, code, output }));
      p.child.on('error', (e) => resolve({ id, code: -1, output: output + e.message }));
    });
  }

  function kill(id) {
    const p = procs.get(id);
    if (!p) return false;
    if (IS_WIN) {
      // kill the whole tree (npx / shell children)
      try { spawnSync('taskkill', ['/pid', String(p.child.pid), '/T', '/F'], { windowsHide: true }); } catch (e) { p.child.kill(); }
    } else p.child.kill('SIGTERM');
    return true;
  }
  function killAll() { for (const id of Array.from(procs.keys())) kill(id); }

  return {
    find, install, run, exec, kill, killAll,
    setCustomPath(p, tool) { customPaths[tool || 'rojo'] = p || null; },
    list() { return Array.from(procs.entries()).map(([id, p]) => ({ id, kind: p.kind, label: p.label })); }
  };
}

/** Read the publish history of the Wally index with git (fast, complete). Resolves to text, or null if git is missing. */
function wallyHistory(userDataDir) {
  const { execFile } = require('child_process');
  const git = (args, cwd) => new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 300000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, missing: err && err.code === 'ENOENT', stdout: stdout || '', stderr: stderr || (err && err.message) || '' });
    });
  });
  return (async () => {
    const v = await git(['--version']);
    if (!v.ok) return null;
    const dir = path.join(userDataDir, 'wally-index.git');
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
      const c = await git(['clone', '--bare', '--filter=tree:0', '--single-branch', 'https://github.com/UpliftGames/wally-index.git', dir]);
      if (!c.ok) throw new Error('git clone failed: ' + c.stderr.trim().split('\n').pop());
    } else {
      await git(['fetch', '--filter=tree:0', 'origin', '+refs/heads/*:refs/heads/*'], dir);
    }
    const log = await git(['log', '--format=%ct%x09%s', 'HEAD'], dir);
    if (!log.ok) throw new Error('git log failed: ' + log.stderr.trim());
    return log.stdout;
  })();
}

/**
 * The pesde index (github.com/pesde-pkg/index): one TOML file per package listing every
 * version with its publish date. Shallow git clone, then return { "scope/name": text }.
 * Returns null when git isn't installed.
 */
function pesdeIndex(userDataDir) {
  const { execFile } = require('child_process');
  const git = (args, cwd) => new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 300000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || (err && err.message) || '' });
    });
  });
  return (async () => {
    const v = await git(['--version']);
    if (!v.ok) return null;
    const dir = path.join(userDataDir, 'pesde-index');
    if (!fs.existsSync(path.join(dir, '.git'))) {
      const c = await git(['clone', '--depth', '1', '--single-branch', 'https://github.com/pesde-pkg/index.git', dir]);
      if (!c.ok) throw new Error('git clone failed: ' + c.stderr.trim().split('\n').pop());
    } else {
      const f = await git(['fetch', '--depth', '1', 'origin'], dir);
      if (f.ok) await git(['reset', '--hard', 'FETCH_HEAD'], dir);
    }
    const out = {};
    const scopes = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const s of scopes) {
      if (!s.isDirectory() || s.name.startsWith('.')) continue;
      const files = await fs.promises.readdir(path.join(dir, s.name), { withFileTypes: true });
      for (const f of files) {
        if (!f.isFile() || f.name === 'scope.toml' || f.name.includes('.')) continue;
        out[s.name + '/' + f.name] = await fs.promises.readFile(path.join(dir, s.name, f.name), 'utf8');
      }
    }
    return out;
  })();
}

module.exports = { createRojoManager, wallyHistory, pesdeIndex };
