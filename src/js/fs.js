/*
 * File system backends.
 *  - NativeFS:   desktop app (Electron) via window.nativeFS (real paths, recycle bin deletes)
 *  - BrowserFS:  Chrome/Edge File System Access API (showDirectoryPicker)
 *  - ReadOnlyFS: fallback for browsers without the API (open via <input webkitdirectory>, save = download)
 *
 * A node: { name, kind: 'file'|'directory', path (relative, '/'-separated, '' for root), ... backend data }
 */
(function () {
  'use strict';
  const CE = window.CE;

  const sortNodes = (a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) : a.kind === 'directory' ? -1 : 1);
  const join = (dir, name) => (dir ? dir + '/' + name : name);

  // ---------------- tiny IndexedDB key/value ----------------
  const idb = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        let req;
        try { req = indexedDB.open('code-editor', 1); } catch (e) { rej(e); return; }
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => { this.db = req.result; res(this.db); };
        req.onerror = () => rej(req.error);
      });
    },
    async get(key) {
      try {
        const db = await this.open();
        return await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); });
      } catch (e) { return undefined; }
    },
    async set(key, val) {
      try {
        const db = await this.open();
        await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key); tx.oncomplete = res; tx.onerror = res; });
      } catch (e) { /* ignore */ }
    }
  };
  CE.idb = idb;

  // ---------------- Native (Electron) ----------------
  class NativeFS {
    constructor() { this.kind = 'native'; this.readOnly = false; this.root = null; }
    get label() { return 'Desktop'; }
    abs(node) { return node.abs; }
    async openFolder(absPath) {
      const p = absPath || await window.nativeFS.pickFolder();
      if (!p) return null;
      const info = await window.nativeFS.stat(p);
      if (!info || !info.isDirectory) return null;
      await window.nativeFS.allow(p);
      this.root = { name: info.name, kind: 'directory', path: '', abs: p };
      try { localStorage.setItem('ce.lastFolder.native', p); } catch (e) { /* */ }
      return this.root;
    }
    async lastFolder() {
      const p = localStorage.getItem('ce.lastFolder.native');
      if (!p) return null;
      const info = await window.nativeFS.stat(p).catch(() => null);
      return info && info.isDirectory ? { name: info.name, needsPermission: false, value: p } : null;
    }
    async restore(last) { return this.openFolder(last.value); }
    async readDir(dir) {
      const list = await window.nativeFS.readDir(dir.abs);
      return list.map(e => ({ name: e.name, kind: e.isDirectory ? 'directory' : 'file', path: join(dir.path, e.name), abs: e.path })).sort(sortNodes);
    }
    async readFile(node) { return window.nativeFS.readFile(node.abs); }
    async readFileBytes(node) { return window.nativeFS.readFileBase64(node.abs); }
    async writeFile(node, text) { await window.nativeFS.writeFile(node.abs, text); }
    async createFile(dir, name) {
      const abs = await window.nativeFS.createFile(dir.abs, name);
      return { name, kind: 'file', path: join(dir.path, name), abs };
    }
    async createDir(dir, name) {
      const abs = await window.nativeFS.createDir(dir.abs, name);
      return { name, kind: 'directory', path: join(dir.path, name), abs };
    }
    async remove(node) { await window.nativeFS.trash(node.abs); }
    async rename(node, parent, newName) {
      const abs = await window.nativeFS.rename(node.abs, newName);
      return Object.assign({}, node, { name: newName, abs, path: join(parent.path, newName) });
    }
    async saveAs(text, suggestedName) {
      const abs = await window.nativeFS.saveAs(this.root ? this.root.abs : null, suggestedName, text);
      if (!abs) return null;
      const name = abs.split(/[\\/]/).pop();
      let path = name, inRoot = false;
      if (this.root) {
        const rootAbs = this.root.abs.replace(/[\\/]+$/, '');
        if (abs.toLowerCase().startsWith(rootAbs.toLowerCase() + (abs.includes('\\') ? '\\' : '/'))) {
          path = abs.slice(rootAbs.length + 1).split(/[\\/]/).join('/');
          inRoot = true;
        }
      }
      return { name, kind: 'file', path, abs, external: !inRoot };
    }
    async openFile() {
      const res = await window.nativeFS.openFile();
      if (!res) return null;
      return { node: { name: res.name, kind: 'file', path: res.name, abs: res.path, external: true }, text: res.text };
    }
    async exists(dir, name) { return window.nativeFS.exists(dir.abs, name); }
  }

  // ---------------- Browser (File System Access API) ----------------
  class BrowserFS {
    constructor() { this.kind = 'browser'; this.readOnly = false; this.root = null; }
    get label() { return 'Browser'; }
    static supported() { return typeof window.showDirectoryPicker === 'function'; }
    async openFolder() {
      const handle = await window.showDirectoryPicker({ id: 'code-editor', mode: 'readwrite' });
      return this._useRoot(handle);
    }
    async _useRoot(handle) {
      this.root = { name: handle.name, kind: 'directory', path: '', handle };
      await idb.set('lastFolder', handle);
      return this.root;
    }
    async lastFolder() {
      const h = await idb.get('lastFolder');
      if (!h || typeof h.queryPermission !== 'function') return null;
      let state = 'prompt';
      try { state = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { /* */ }
      return { name: h.name, needsPermission: state !== 'granted', value: h };
    }
    async restore(last) {
      const h = last.value;
      const state = await h.requestPermission({ mode: 'readwrite' });
      if (state !== 'granted') return null;
      return this._useRoot(h);
    }
    async readDir(dir) {
      const out = [];
      for await (const [name, handle] of dir.handle.entries()) {
        out.push({ name, kind: handle.kind, path: join(dir.path, name), handle, parentHandle: dir.handle });
      }
      return out.sort(sortNodes);
    }
    async readFile(node) { const f = await node.handle.getFile(); return f.text(); }
    async readFileBytes(node) { const f = await node.handle.getFile(); return f; }
    async writeFile(node, text) {
      if (node.handle.requestPermission) {
        const p = await node.handle.queryPermission({ mode: 'readwrite' });
        if (p !== 'granted') await node.handle.requestPermission({ mode: 'readwrite' });
      }
      const w = await node.handle.createWritable();
      await w.write(text);
      await w.close();
    }
    async exists(dir, name) {
      try { await dir.handle.getFileHandle(name); return true; } catch (e) { /* */ }
      try { await dir.handle.getDirectoryHandle(name); return true; } catch (e) { /* */ }
      return false;
    }
    async createFile(dir, name) {
      if (await this.exists(dir, name)) throw new Error(`"${name}" already exists.`);
      const handle = await dir.handle.getFileHandle(name, { create: true });
      return { name, kind: 'file', path: join(dir.path, name), handle, parentHandle: dir.handle };
    }
    async createDir(dir, name) {
      if (await this.exists(dir, name)) throw new Error(`"${name}" already exists.`);
      const handle = await dir.handle.getDirectoryHandle(name, { create: true });
      return { name, kind: 'directory', path: join(dir.path, name), handle, parentHandle: dir.handle };
    }
    async remove(node) {
      await node.parentHandle.removeEntry(node.name, { recursive: node.kind === 'directory' });
    }
    async _copy(srcHandle, destDir, name) {
      if (srcHandle.kind === 'file') {
        const f = await srcHandle.getFile();
        const nh = await destDir.getFileHandle(name, { create: true });
        const w = await nh.createWritable(); await w.write(f); await w.close();
        return nh;
      }
      const nd = await destDir.getDirectoryHandle(name, { create: true });
      for await (const [n, h] of srcHandle.entries()) await this._copy(h, nd, n);
      return nd;
    }
    async rename(node, parent, newName) {
      if (await this.exists(parent, newName)) throw new Error(`"${newName}" already exists.`);
      let handle = node.handle;
      if (typeof handle.move === 'function') {
        try { await handle.move(newName); }
        catch (e) { handle = null; }
      } else handle = null;
      if (!handle) {
        handle = await this._copy(node.handle, parent.handle, newName);
        await parent.handle.removeEntry(node.name, { recursive: node.kind === 'directory' });
      }
      return { name: newName, kind: node.kind, path: join(parent.path, newName), handle, parentHandle: parent.handle };
    }
    async saveAs(text, suggestedName) {
      const opts = { suggestedName: suggestedName || 'untitled.luau' };
      if (this.root) opts.startIn = this.root.handle;
      const handle = await window.showSaveFilePicker(opts);
      const w = await handle.createWritable(); await w.write(text); await w.close();
      let path = handle.name, inRoot = false;
      if (this.root && this.root.handle.resolve) {
        const parts = await this.root.handle.resolve(handle);
        if (parts) { path = parts.join('/'); inRoot = true; }
      }
      return { name: handle.name, kind: 'file', path, handle, external: !inRoot };
    }
    async openFile() {
      const [handle] = await window.showOpenFilePicker({ multiple: false });
      const f = await handle.getFile();
      return { node: { name: handle.name, kind: 'file', path: handle.name, handle, external: true }, text: await f.text() };
    }
  }

  // ---------------- Read-only fallback ----------------
  class ReadOnlyFS {
    constructor() { this.kind = 'readonly'; this.readOnly = true; this.root = null; this.files = new Map(); }
    get label() { return 'Read-only'; }
    openFolder() {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.webkitdirectory = true;
        input.multiple = true;
        input.onchange = () => {
          const list = Array.from(input.files || []);
          if (!list.length) return resolve(null);
          this.files.clear();
          const rootName = list[0].webkitRelativePath.split('/')[0];
          for (const f of list) {
            const rel = f.webkitRelativePath.split('/').slice(1).join('/');
            this.files.set(rel, f);
          }
          this.root = { name: rootName, kind: 'directory', path: '' };
          resolve(this.root);
        };
        input.click();
      });
    }
    async lastFolder() { return null; }
    async readDir(dir) {
      const prefix = dir.path ? dir.path + '/' : '';
      const seen = new Map();
      for (const rel of this.files.keys()) {
        if (!rel.startsWith(prefix)) continue;
        const rest = rel.slice(prefix.length);
        const name = rest.split('/')[0];
        if (!name) continue;
        const kind = rest.includes('/') ? 'directory' : 'file';
        if (!seen.has(name)) seen.set(name, { name, kind, path: prefix + name });
      }
      return Array.from(seen.values()).sort(sortNodes);
    }
    async readFile(node) { const f = this.files.get(node.path); if (!f) throw new Error('File not found'); return f.text(); }
    async readFileBytes(node) { return this.files.get(node.path); }
    async writeFile(node, text) { download(node.name, text); }
    async createFile() { throw new Error('This browser cannot create files. Use Chrome or Edge, or the desktop app.'); }
    async createDir() { throw new Error('This browser cannot create folders. Use Chrome or Edge, or the desktop app.'); }
    async remove() { throw new Error('This browser cannot delete files. Use Chrome or Edge, or the desktop app.'); }
    async rename() { throw new Error('This browser cannot rename files. Use Chrome or Edge, or the desktop app.'); }
    async exists(dir, name) { return this.files.has(join(dir.path, name)); }
    async saveAs(text, suggestedName) { download(suggestedName || 'untitled.luau', text); return null; }
    async openFile() {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.onchange = async () => {
          const f = input.files && input.files[0];
          if (!f) return resolve(null);
          resolve({ node: { name: f.name, kind: 'file', path: f.name, external: true, readOnlyFile: true }, text: await f.text() });
        };
        input.click();
      });
    }
  }

  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  CE.download = download;

  CE.createFS = function () {
    if (window.nativeFS) return new NativeFS();
    if (BrowserFS.supported()) return new BrowserFS();
    return new ReadOnlyFS();
  };
})();
