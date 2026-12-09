/*
 * Desktop app wrapper for Umbra (Electron).
 * Serves the editor from app://editor/ and gives it native file access through preload.js.
 */
const { app, BrowserWindow, protocol, net, ipcMain, dialog, shell, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const { createRojoManager, wallyHistory, pesdeIndex } = require('./rojo');
const { createLuauLsp } = require('./luau-lsp');
const { createSyncbackBackups } = require('./syncback-backup');
const { createGit } = require('./git');
const { createMcpServer } = require('./mcp-server');
const { createUpdater } = require('./updater');

const ROOT = path.join(__dirname, '..');
// Fixed settings folder (the MCP bridge reads its port/token from here)
const USER_DATA = path.join(app.getPath('appData'), 'Umbra');
// The app used to be called "Code Editor": carry its settings, themes and downloaded tools over once.
(function migrateOldSettings() {
  const old = path.join(app.getPath('appData'), 'Code Editor');
  try {
    if (fs.existsSync(USER_DATA) || !fs.existsSync(old)) return;
    try { fs.renameSync(old, USER_DATA); }
    catch (e) { fs.cpSync(old, USER_DATA, { recursive: true, errorOnExist: false }); } // old folder in use: copy instead
  } catch (e) { console.error('Could not move the old Code Editor settings:', e); }
})();
app.setPath('userData', USER_DATA);
const STATE_FILE = () => path.join(app.getPath('userData'), 'window-state.json');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }
]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

// ---------- file access helpers ----------
const ok = (value) => ({ ok: true, value });
const fail = (e) => ({ ok: false, error: (e && e.message) || String(e) });
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return ok(await fn(...args)); } catch (e) { return fail(e); }
  });
}
function cleanName(name) {
  if (typeof name !== 'string' || !name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') throw new Error('Invalid name: ' + name);
  return name;
}
const exists = (p) => fsp.access(p).then(() => true, () => false);

handle('fs:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open Folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
handle('fs:allow', async (p) => true);

// ---------- watching the open folder (changes from Roblox Studio, Rojo two-way sync, git, other programs) ----------
const WATCH_SKIP = /(^|\/)(\.git|node_modules)(\/|$)/;
let folderWatch = null, watchTimer = null;
const watchChanged = new Set();
function stopFolderWatch() { if (folderWatch) { try { folderWatch.close(); } catch (e) { /* */ } folderWatch = null; } watchChanged.clear(); }
handle('fs:watch', async (root) => {
  stopFolderWatch();
  if (!root) return false;
  try {
    folderWatch = fs.watch(root, { recursive: true }, (ev, name) => {
      if (!name) return;
      const rel = String(name).replace(/\\/g, '/');
      if (WATCH_SKIP.test(rel)) return;
      watchChanged.add(rel);
      clearTimeout(watchTimer);
      // wait for bursts (syncback, git checkout) to settle
      watchTimer = setTimeout(() => { const paths = Array.from(watchChanged); watchChanged.clear(); sendToWin('fs:changed', { root, paths }); }, 200);
    });
    folderWatch.on('error', () => stopFolderWatch());
    return true;
  } catch (e) { return false; }
});

// one extra file (the place file Studio saves, for Rojo syncback)
let placeWatch = null, placeTimer = null;
handle('fs:watchFile', async (file) => {
  if (placeWatch) { try { placeWatch.close(); } catch (e) { /* */ } placeWatch = null; }
  if (!file) return false;
  const dir = path.dirname(file), base = path.basename(file).toLowerCase();
  let last = null;
  try { last = fs.statSync(file).mtimeMs; } catch (e) { /* not saved yet */ }
  try {
    placeWatch = fs.watch(dir, (ev, name) => {
      if (!name || String(name).toLowerCase() !== base) return;
      clearTimeout(placeTimer);
      // Studio writes big files in pieces: report once the size stops changing
      const settle = (prevSize, tries) => {
        placeTimer = setTimeout(() => {
          let st; try { st = fs.statSync(file); } catch (e) { return; }
          if (st.size !== prevSize && tries < 20) return settle(st.size, tries + 1);
          if (st.mtimeMs === last) return;
          last = st.mtimeMs;
          sendToWin('fs:fileChanged', { path: file, mtimeMs: st.mtimeMs });
        }, 700);
      };
      settle(-1, 0);
    });
    placeWatch.on('error', () => { placeWatch = null; });
    return true;
  } catch (e) { return false; }
});
handle('fs:stat', async (p) => {
  try {
    const st = await fsp.stat(p);
    return { name: path.basename(p) || p, isDirectory: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs };
  } catch (e) { return null; }
});
handle('fs:readDir', async (p) => {
  const entries = await fsp.readdir(p, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    const full = path.join(p, e.name);
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = (await fsp.stat(full)).isDirectory(); } catch (err) { continue; } }
    out.push({ name: e.name, path: full, isDirectory: isDir });
  }
  return out;
});
handle('fs:readFile', async (p) => {
  const buf = await fsp.readFile(p);
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
});
handle('fs:readFileBase64', async (p) => (await fsp.readFile(p)).toString('base64'));
handle('fs:writeFile', async (p, text) => { await fsp.writeFile(p, text, 'utf8'); return true; });
handle('fs:createFile', async (dir, name) => {
  const full = path.join(dir, cleanName(name));
  await fsp.writeFile(full, '', { flag: 'wx' }).catch((e) => { throw new Error(e.code === 'EEXIST' ? `"${name}" already exists.` : e.message); });
  return full;
});
handle('fs:createDir', async (dir, name) => {
  const full = path.join(dir, cleanName(name));
  if (await exists(full)) throw new Error(`"${name}" already exists.`);
  await fsp.mkdir(full);
  return full;
});
handle('fs:trash', async (p) => { await shell.trashItem(p); return true; });
handle('fs:rename', async (p, newName) => {
  const target = path.join(path.dirname(p), cleanName(newName));
  if (target.toLowerCase() !== p.toLowerCase() && await exists(target)) throw new Error(`"${newName}" already exists.`);
  await fsp.rename(p, target);
  return target;
});
handle('fs:exists', async (dir, name) => exists(path.join(dir, name)));
handle('fs:saveAs', async (defaultDir, name, text) => {
  const r = await dialog.showSaveDialog(win, { title: 'Save As', defaultPath: path.join(defaultDir || app.getPath('documents'), name || 'untitled.luau') });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, text, 'utf8');
  return r.filePath;
});
handle('fs:openFile', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open File', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  let text = (await fsp.readFile(p)).toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { path: p, name: path.basename(p), text };
});

let currentMaterial = 'none';
ipcMain.on('win:overlay', (_e, o) => {
  if (!win || process.platform === 'darwin') return;
  try { win.setTitleBarOverlay({ color: o.color, symbolColor: o.symbolColor, height: 31 }); } catch (e) { /* not supported */ }
  if (currentMaterial === 'none' && !/^#[0-9a-f]{6}00$/i.test(o.color)) { try { win.setBackgroundColor(o.color); } catch (e) { /* */ } }
});
// Windows 11 see-through glass ("acrylic"). Falls back silently where unsupported.
ipcMain.on('win:material', (_e, m) => {
  if (!win) return;
  const material = ['acrylic', 'mica', 'tabbed', 'none'].includes(m) ? m : 'none';
  currentMaterial = material;
  try {
    if (material !== 'none') win.setBackgroundColor('#00000000');
    if (typeof win.setBackgroundMaterial === 'function') win.setBackgroundMaterial(material);
  } catch (e) { /* unsupported OS */ }
});
ipcMain.on('win:devtools', () => { if (win) win.webContents.toggleDevTools(); });

// ---------- Rojo ----------
const sendToWin = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
const rojo = createRojoManager({ userDataDir: app.getPath('userData'), send: sendToWin, fetchImpl: (url, opts) => net.fetch(url, opts) });
const lsp = createLuauLsp({ userDataDir: app.getPath('userData'), send: sendToWin, fetchImpl: (url, opts) => net.fetch(url, opts), rojo });
handle('lsp:start', async (opts) => lsp.start(opts || {}));
handle('lsp:stop', async () => { lsp.stop(); return true; });
handle('lsp:status', async () => lsp.status());
handle('lsp:log', async () => lsp.log());
handle('lsp:clearCache', async () => { lsp.stop(); lsp.clearCache(); return true; });
ipcMain.on('lsp:send', (e, msg) => { if (msg && typeof msg === 'object') lsp.send(msg); });
handle('rojo:find', async (projectDir, customPath, tool) => { rojo.setCustomPath(customPath, tool || 'rojo'); return rojo.find(projectDir, tool || 'rojo'); });
handle('rojo:install', async (tool) => rojo.install(tool || 'rojo'));
handle('wally:history', async () => wallyHistory(app.getPath('userData')));
handle('pesde:index', async () => pesdeIndex(app.getPath('userData')));

// ---------- updates (GitHub Releases) ----------
const updater = createUpdater({ root: ROOT, send: sendToWin });
handle('update:check', async () => updater.check());
handle('update:download', async () => updater.download());
handle('update:cancel', async () => updater.cancel());
handle('update:install', async () => updater.install());
handle('update:info', async () => updater.info());

// ---------- git ----------
const git = createGit({ send: sendToWin });
handle('git:run', async (opts) => git.run(opts));
handle('git:pickFolder', async (title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Choose a Folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
handle('rojo:run', async (opts) => rojo.run(opts));
handle('rojo:exec', async (opts) => rojo.exec(opts));
handle('rojo:kill', async (id) => rojo.kill(id));
handle('rojo:pickBinary', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Locate rojo', properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'rojo.exe', extensions: ['exe'] }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
const syncbackBackups = createSyncbackBackups(app.getPath('userData'));
handle('rojo:backup', async (root, paths) => syncbackBackups.backup(root, paths));
handle('rojo:restore', async (id) => syncbackBackups.restore(id));
handle('rojo:pickPlace', async (defaultPath) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the place file Studio saves', defaultPath: defaultPath || undefined, properties: ['openFile', 'promptToCreate'], filters: [
    { name: 'Roblox place or model', extensions: ['rbxl', 'rbxlx', 'rbxm', 'rbxmx'] }] });
  return r.canceled ? null : r.filePaths[0];
});
handle('rojo:saveDialog', async (defaultPath) => {
  const r = await dialog.showSaveDialog(win, { title: 'Build with Rojo', defaultPath, filters: [
    { name: 'Roblox place', extensions: ['rbxl', 'rbxlx'] }, { name: 'Roblox model', extensions: ['rbxm', 'rbxmx'] }] });
  return r.canceled ? null : r.filePath;
});

// ---------- MCP server ----------
const MCP_FILE = () => path.join(app.getPath('userData'), 'mcp.json');
let mcpCfg = { enabled: true, port: 47821, token: null };
let mcpError = null;
function saveMcpCfg() {
  try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(MCP_FILE(), JSON.stringify(mcpCfg, null, 2)); } catch (e) { /* */ }
}
function loadMcpCfg() {
  try { Object.assign(mcpCfg, JSON.parse(fs.readFileSync(MCP_FILE(), 'utf8'))); } catch (e) { /* first run */ }
  if (!mcpCfg.token) mcpCfg.token = crypto.randomBytes(24).toString('hex');
  if (!mcpCfg.port) mcpCfg.port = 47821;
  saveMcpCfg();
}
const pendingCalls = new Map();
let callCounter = 0;
function callRenderer(name, args) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) return reject(new Error('The editor window is not open.'));
    const id = ++callCounter;
    const timer = setTimeout(() => { pendingCalls.delete(id); reject(new Error('The editor took too long to respond.')); }, 120000);
    pendingCalls.set(id, { resolve, reject, timer });
    win.webContents.send('mcp:call', { id, name, args });
  });
}
ipcMain.on('mcp:result', (_e, m) => {
  const p = pendingCalls.get(m && m.id);
  if (!p) return;
  pendingCalls.delete(m.id);
  clearTimeout(p.timer);
  if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error || 'Tool failed'));
});
const mcp = createMcpServer({
  getToken: () => (mcpCfg.enabled ? mcpCfg.token : null),
  callTool: callRenderer,
  onActivity: (a) => sendToWin('mcp:activity', a)
});
async function applyMcp() {
  mcpError = null;
  try {
    if (mcpCfg.enabled) { if (!mcp.running || mcp.port !== mcpCfg.port) await mcp.start(mcpCfg.port); }
    else await mcp.stop();
  } catch (e) {
    mcpError = e.code === 'EADDRINUSE' ? `Port ${mcpCfg.port} is already in use. Pick another port.` : e.message;
  }
}
function mcpInfo() {
  return {
    enabled: !!mcpCfg.enabled, running: mcp.running, port: mcpCfg.port, error: mcpError,
    url: `http://127.0.0.1:${mcpCfg.port}/mcp`, token: mcpCfg.token,
    bridgePath: path.join(__dirname, 'mcp-bridge.js'), electronPath: process.execPath, configPath: MCP_FILE()
  };
}
handle('mcp:info', async () => mcpInfo());
handle('mcp:configure', async (opts) => {
  if (opts && typeof opts.enabled === 'boolean') mcpCfg.enabled = opts.enabled;
  if (opts && Number.isInteger(opts.port) && opts.port > 1023 && opts.port < 65536) mcpCfg.port = opts.port;
  saveMcpCfg();
  await applyMcp();
  return mcpInfo();
});
handle('mcp:regenerateToken', async () => { mcpCfg.token = crypto.randomBytes(24).toString('hex'); saveMcpCfg(); return mcpInfo(); });

// ---------- window ----------
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')); } catch (e) { return {}; }
}
function saveState() {
  if (!win) return;
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(STATE_FILE(), JSON.stringify({ bounds: b, maximized: win.isMaximized() }));
  } catch (e) { /* ignore */ }
}

function createWindow() {
  const st = loadState();
  let bounds = st.bounds;
  if (bounds) {
    const visible = screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return bounds.x < a.x + a.width && bounds.x + bounds.width > a.x && bounds.y < a.y + a.height && bounds.y + bounds.height > a.y;
    });
    if (!visible) bounds = null;
  }
  win = new BrowserWindow(Object.assign({ width: 1400, height: 880 }, bounds || {}, {
    minWidth: 640,
    minHeight: 400,
    title: 'Umbra',
    icon: path.join(ROOT, 'src', 'icon.png'),
    backgroundColor: '#141415',   // the loading screen's color, so nothing flashes before it paints
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#1d1d1f', symbolColor: '#8c8c8f', height: 31 },
    trafficLightPosition: { x: 12, y: 9 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  }));
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', saveState);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Quit Without Saving', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Unsaved changes', message: 'You have unsaved changes.', detail: 'If you quit now, your unsaved changes will be lost.'
    });
    if (choice === 0) e.preventDefault();
  });
  win.loadURL('app://editor/index.html');
}

// A folder or file passed on the command line ("Open with Umbra" in Explorer, or `Umbra.exe <path>`)
function pathFromArgv(argv, cwd) {
  const args = argv.slice(app.isPackaged ? 1 : 2).filter(a => a && !a.startsWith('-'));
  for (const a of args) {
    try { const p = path.resolve(cwd || process.cwd(), a); if (fs.existsSync(p)) return p; } catch (e) { /* not a path */ }
  }
  return null;
}
let pendingOpen = pathFromArgv(process.argv);
ipcMain.handle('app:takeOpenPath', () => { const p = pendingOpen; pendingOpen = null; return p; });
ipcMain.handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged, exe: process.execPath }));

app.on('second-instance', (_e, argv, cwd) => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  const p = pathFromArgv(argv, cwd);
  if (p && win) win.webContents.send('app:openPath', p);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadMcpCfg();
  applyMcp();
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '') p = '/index.html';
    const full = path.normalize(path.join(ROOT, p));
    if (!full.startsWith(ROOT)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(full).toString());
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { try { rojo.killAll(); } catch (e) { /* */ } try { lsp.stop(); } catch (e) { /* */ } try { git.killAll(); } catch (e) { /* */ } try { mcp.stop(); } catch (e) { /* */ } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
