/*
 * Bridge between the editor page and the desktop app (Electron).
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function call(channel) {
  return async (...args) => {
    const r = await ipcRenderer.invoke(channel, ...args);
    if (!r || !r.ok) throw new Error(r ? r.error : 'Unknown error');
    return r.value;
  };
}

contextBridge.exposeInMainWorld('nativeFS', {
  pickFolder: call('fs:pickFolder'),
  allow: call('fs:allow'),
  stat: call('fs:stat'),
  readDir: call('fs:readDir'),
  readFile: call('fs:readFile'),
  readFileBase64: call('fs:readFileBase64'),
  writeFile: call('fs:writeFile'),
  createFile: call('fs:createFile'),
  createDir: call('fs:createDir'),
  trash: call('fs:trash'),
  rename: call('fs:rename'),
  exists: call('fs:exists'),
  saveAs: call('fs:saveAs'),
  openFile: call('fs:openFile'),
  watch: call('fs:watch'),
  watchFile: call('fs:watchFile'),
  onChanged: (cb) => ipcRenderer.on('fs:changed', (_e, x) => cb(x)),
  onFileChanged: (cb) => ipcRenderer.on('fs:fileChanged', (_e, x) => cb(x))
});

contextBridge.exposeInMainWorld('nativeApp', {
  platform: process.platform,
  setTitleBarOverlay: (o) => ipcRenderer.send('win:overlay', o),
  toggleDevTools: () => ipcRenderer.send('win:devtools'),
  setMaterial: (m) => ipcRenderer.send('win:material', m),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return null; } },
  takeOpenPath: () => ipcRenderer.invoke('app:takeOpenPath'),
  onOpenPath: (cb) => ipcRenderer.on('app:openPath', (_e, p) => cb(p)),
  info: () => ipcRenderer.invoke('app:info')
});

contextBridge.exposeInMainWorld('nativeUpdate', {
  check: call('update:check'),
  download: call('update:download'),
  cancel: call('update:cancel'),
  install: call('update:install'),
  info: call('update:info'),
  onProgress: (cb) => ipcRenderer.on('update:progress', (_e, p) => cb(p))
});

contextBridge.exposeInMainWorld('nativeLsp', {
  start: call('lsp:start'),
  stop: call('lsp:stop'),
  status: call('lsp:status'),
  log: call('lsp:log'),
  clearCache: call('lsp:clearCache'),
  send: (msg) => ipcRenderer.send('lsp:send', msg),
  onMessage: (cb) => ipcRenderer.on('lsp:message', (_e, m) => cb(m)),
  onStatus: (cb) => ipcRenderer.on('lsp:status', (_e, s) => cb(s)),
  onLog: (cb) => ipcRenderer.on('lsp:log', (_e, l) => cb(l)),
  onExit: (cb) => ipcRenderer.on('lsp:exit', (_e, x) => cb(x)),
  onRestarted: (cb) => ipcRenderer.on('lsp:restarted', () => cb())
});

contextBridge.exposeInMainWorld('nativeRojo', {
  find: call('rojo:find'),
  install: call('rojo:install'),
  run: call('rojo:run'),
  exec: call('rojo:exec'),
  kill: call('rojo:kill'),
  pickBinary: call('rojo:pickBinary'),
  pickPlace: call('rojo:pickPlace'),
  backup: call('rojo:backup'),
  restore: call('rojo:restore'),
  saveDialog: call('rojo:saveDialog'),
  onOutput: (cb) => ipcRenderer.on('rojo:output', (_e, d) => cb(d)),
  onExit: (cb) => ipcRenderer.on('rojo:exit', (_e, d) => cb(d)),
  onInstallProgress: (cb) => ipcRenderer.on('rojo:install-progress', (_e, d) => cb(d)),
  wallyHistory: call('wally:history'),
  pesdeIndex: call('pesde:index')
});

contextBridge.exposeInMainWorld('nativeGit', {
  run: call('git:run'),
  pickFolder: call('git:pickFolder'),
  onProgress: (cb) => ipcRenderer.on('git:progress', (_e, d) => cb(d))
});

contextBridge.exposeInMainWorld('nativeMCP', {
  info: call('mcp:info'),
  configure: call('mcp:configure'),
  regenerateToken: call('mcp:regenerateToken'),
  onCall: (cb) => ipcRenderer.on('mcp:call', (_e, msg) => cb(msg)),
  reply: (msg) => ipcRenderer.send('mcp:result', msg),
  onActivity: (cb) => ipcRenderer.on('mcp:activity', (_e, a) => cb(a))
});
