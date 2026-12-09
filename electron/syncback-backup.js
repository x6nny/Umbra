/*
 * Backups for Rojo syncback (desktop app main process).
 *
 * Before Umbra lets `rojo syncback` write Studio's version of the game into the project, it copies
 * every path syncback is about to write or remove into %APPDATA%\Umbra\syncback-backups\<id>.
 * "Undo Sync Back" puts those files back and removes the ones syncback created.
 */
const fs = require('fs');
const path = require('path');

const KEEP = 5;

function inside(root, p) {
  const rel = path.relative(root, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function createSyncbackBackups(userDataDir) {
  const base = path.join(userDataDir, 'syncback-backups');
  let seq = 0;

  /** root: project folder; paths: paths from `rojo syncback --list` (relative to root, or absolute). */
  function backup(root, paths) {
    const abs = Array.from(new Set((paths || []).map(p => path.resolve(root, String(p))))).filter(p => inside(root, p)).sort();
    // a folder that exists already covers everything under it
    const kept = [];
    for (const p of abs) {
      const parent = kept.find(k => p.startsWith(k + path.sep));
      if (parent && fs.existsSync(parent) && fs.statSync(parent).isDirectory()) continue;
      kept.push(p);
    }
    const id = new Date().toISOString().replace(/[:.]/g, '-') + '-' + String(++seq).padStart(4, '0');
    const dir = path.join(base, id);
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    const manifest = { id, root, time: Date.now(), existed: [], created: [] };
    for (const p of kept) {
      const rel = path.relative(root, p);
      if (fs.existsSync(p)) {
        fs.cpSync(p, path.join(dir, 'files', rel), { recursive: true, errorOnExist: false, force: true });
        manifest.existed.push(rel);
      } else manifest.created.push(rel);
    }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    prune();
    return { id, existed: manifest.existed.length, created: manifest.created.length };
  }

  function prune() {
    let ids = [];
    try { ids = fs.readdirSync(base).sort(); } catch (e) { return; }
    for (const old of ids.slice(0, Math.max(0, ids.length - KEEP))) {
      try { fs.rmSync(path.join(base, old), { recursive: true, force: true }); } catch (e) { /* */ }
    }
  }

  function restore(id) {
    if (!/^[\w-]+$/.test(String(id))) throw new Error('Bad backup id');
    const dir = path.join(base, id);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const root = manifest.root;
    // remove what syncback created (deepest first), then put the old files back
    for (const rel of manifest.created.slice().sort((a, b) => b.length - a.length)) {
      const p = path.resolve(root, rel);
      if (inside(root, p)) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* */ } }
    }
    for (const rel of manifest.existed) {
      const p = path.resolve(root, rel);
      if (!inside(root, p)) continue;
      try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* */ }
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.cpSync(path.join(dir, 'files', rel), p, { recursive: true, force: true });
    }
    return { restored: manifest.existed.length, removed: manifest.created.length };
  }

  return { backup, restore, dir: base };
}

module.exports = { createSyncbackBackups };
