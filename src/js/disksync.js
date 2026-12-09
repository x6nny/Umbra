/*
 * Keeps Umbra in step with the files on disk (desktop app).
 *
 * The main process watches the open folder. When files change outside Umbra (Roblox Studio
 * through Rojo two-way sync, Rojo syncback, Studio's own Script Sync, git, another editor),
 * the Explorer, search index and module IntelliSense refresh, and open tabs reload:
 *  - a tab without unsaved changes reloads in place (cursor kept, Ctrl+Z brings the old text back)
 *  - a tab with unsaved changes asks whether to load the disk version or keep yours
 */
(function () {
  'use strict';
  const N = () => window.nativeFS;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const S = {
    available: !!(window.nativeFS && window.nativeFS.watch),
    watching: null,
    reloads: 0,          // tabs reloaded from disk this session (shown in the Rojo panel)
    lastChange: 0
  };
  CE.DiskSync = S;
  const asking = new Set();   // doc keys with a conflict question open

  const parentPath = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  async function watch(root) {
    if (!S.available) return;
    S.watching = null;
    try { if (await N().watch(root ? root.abs : null)) S.watching = root ? root.abs : null; } catch (e) { /* watching is best effort */ }
  }

  /** Replace only the part of the text that differs, so the cursor and scroll position stay put. */
  function applyText(model, text) {
    const old = model.getValue();
    if (old === text) return;
    let a = 0;
    const max = Math.min(old.length, text.length);
    while (a < max && old.charCodeAt(a) === text.charCodeAt(a)) a++;
    let b = 0;
    while (b < max - a && old.charCodeAt(old.length - 1 - b) === text.charCodeAt(text.length - 1 - b)) b++;
    const s = model.getPositionAt(a), e = model.getPositionAt(old.length - b);
    if (model.pushStackElement) model.pushStackElement();
    model.pushEditOperations([], [{ range: { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column }, text: text.slice(a, text.length - b) }], () => null);
    if (model.pushStackElement) model.pushStackElement();
  }

  function markSaved(d, text) {
    d.savedText = text;
    d.savedVersion = d.model.getAlternativeVersionId();
  }

  async function reloadDoc(d) {
    const A = CE.app;
    const node = await A.Tree.resolve(d.path);
    if (!node || node.kind === 'directory') {
      if (!d.deletedNotice) { d.deletedNotice = true; A.toast(`<b>${esc(d.name)}</b> was deleted or moved on disk. Save it to keep it.`, 'warn', 6000); }
      return;
    }
    d.deletedNotice = false;
    let text;
    try { text = await CE.fs.readFile(node); } catch (e) { return; }
    if (d.model.isDisposed()) return;
    d.node = node;
    // our own save, or nothing new
    if (text === d.savedText) return;
    if (text === d.model.getValue()) { markSaved(d, text); A.renderTabs(); return; }
    if (!A.isDirty(d)) {
      applyText(d.model, text);
      markSaved(d, text);
      S.reloads++;
      A.renderTabs();
      CE.emit('reloaded', d);
      return;
    }
    // unsaved changes in Umbra and a different version on disk
    if (asking.has(d.key) || d.keptDiskText === text) return;
    asking.add(d.key);
    try {
      const choice = await A.modal({
        title: 'File changed on disk',
        message: `<b>${esc(d.path)}</b> was changed outside Umbra (for example by Roblox Studio), and you have unsaved changes to it.`,
        buttons: [{ label: 'Keep My Changes', value: 'mine' }, { label: 'Load Disk Version', value: 'disk', primary: true }]
      });
      if (d.model.isDisposed()) return;
      if (choice === 'disk') {
        applyText(d.model, text);
        markSaved(d, text);
        S.reloads++;
        CE.emit('reloaded', d);
      } else {
        // saving later overwrites the disk version; don't ask again for this same change
        d.keptDiskText = text;
      }
      A.renderTabs();
    } finally { asking.delete(d.key); }
  }

  async function onChanged(ev) {
    const A = CE.app;
    if (!A || !CE.fs || !CE.fs.root || !ev || !ev.paths || !ev.paths.length) return;
    if (S.watching && ev.root !== S.watching) return;
    S.lastChange = Date.now();
    const all = ev.paths.filter(Boolean);
    const paths = all.filter(p => !/(^|\/)sourcemap\.json$/i.test(p));   // rewritten constantly by rojo sourcemap --watch
    const dirs = new Set();
    for (const p of all) {
      dirs.add(parentPath(p));
      dirs.add(p);              // in case it is a folder whose contents changed
      A.Tree.nodes.delete(p);
      if (CE.LuauModules && CE.LuauModules.invalidatePath) CE.LuauModules.invalidatePath(p);
    }
    for (const dir of dirs) A.Tree.invalidate(dir);
    A.Index.invalidate();
    A.Tree.markDirty();
    if (!paths.length) return;
    const changed = new Set(paths);
    for (const d of Array.from(A.docs.values())) {
      if (d.kind !== 'file' || !d.model || !d.path || (d.node && d.node.external)) continue;
      if (changed.has(d.path) || Array.from(changed).some(p => d.path.startsWith(p + '/'))) await reloadDoc(d);
    }
    CE.emit('disk-changed', paths);
  }
  S.handle = onChanged;   // for tests

  function init() {
    if (!S.available) return;
    N().onChanged((ev) => { onChanged(ev).catch(e => console.warn('disk sync', e)); });
    CE.on('folder', (root) => watch(root));
    if (CE.fs && CE.fs.root) watch(CE.fs.root);
  }
  if (CE.app && CE.app.cmd) init(); else CE.on('ready', init);
})();
