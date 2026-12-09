/*
 * Rojo-compatible sourcemap.json generator (desktop app main process).
 *
 * luau-lsp maps instance paths (game.ReplicatedStorage.Packages.Scribe) to files through
 * sourcemap.json. Rojo normally writes it (`rojo sourcemap`), but when Rojo is missing, too old for
 * the project file (comments / trailing commas need Rojo 7.6.1+) or fails, Umbra builds the same
 * file itself from the project, using Rojo's default sync rules:
 *   folder → Folder (init.luau / init.server.luau / init.client.luau turn it into that script)
 *   folder with default.project.json → that project (Wally packages in Packages/_Index)
 *   X.server.luau → Script, X.client.luau → LocalScript, X.luau / X.lua → ModuleScript
 *   X.model.json → its ClassName, X.json → ModuleScript, X.txt → StringValue, X.csv → LocalizationTable
 *   X.rbxmx → class of its first item, X.rbxm → Instance
 */
const fs = require('fs');
const path = require('path');

/** JSON with comments and trailing commas (what Rojo accepts). */
function parseJsonc(text) {
  let out = '', i = 0, inStr = false;
  const s = String(text).replace(/^﻿/, '');
  while (i < s.length) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += s[i + 1] || ''; i += 2; continue; }
      if (c === '"') inStr = false;
      i++; continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

const SERVICES = new Set(['Workspace', 'Players', 'Lighting', 'ReplicatedFirst', 'ReplicatedStorage', 'ServerScriptService', 'ServerStorage',
  'StarterGui', 'StarterPack', 'StarterPlayer', 'Teams', 'SoundService', 'Chat', 'TextChatService', 'LocalizationService', 'TestService',
  'MaterialService', 'VoiceChatService', 'HttpService', 'RunService', 'CollectionService', 'TweenService', 'UserInputService']);
const STARTER_PLAYER = { StarterPlayerScripts: 'StarterPlayerScripts', StarterCharacterScripts: 'StarterCharacterScripts' };
const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
const SCRIPT_RE = /^(.*?)(?:\.(server|client|local|legacy|plugin))?\.(luau|lua)$/i;

function generateSourcemap(root, projectRel, opts) {
  opts = opts || {};
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');
  let budget = opts.maxEntries || 200000;
  let legacy = true;

  function scriptClass(kind) {
    switch ((kind || '').toLowerCase()) {
      case 'server': case 'legacy': case 'plugin': return 'Script';
      // "emitLegacyScripts": false → *.client.luau is a Script with RunContext = Client
      case 'client': return legacy ? 'LocalScript' : 'Script';
      case 'local': return 'LocalScript';
      default: return 'ModuleScript';
    }
  }

  function modelClass(file) {
    try {
      if (/\.model\.jsonc?$/i.test(file)) { const j = parseJsonc(fs.readFileSync(file, 'utf8')); return j.className || j.ClassName || 'Folder'; }
      if (/\.rbxmx$/i.test(file)) {
        const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(4096); const n = fs.readSync(fd, buf, 0, 4096, 0); fs.closeSync(fd);
        const m = /<Item\s+class="([^"]+)"/.exec(buf.slice(0, n).toString('utf8'));
        return m ? m[1] : 'Instance';
      }
    } catch (e) { /* */ }
    return 'Instance';
  }

  /** Instance for a file or folder on disk (null when Rojo would ignore it). */
  function fromPath(abs, name) {
    if (--budget < 0) return null;
    let st; try { st = fs.statSync(abs); } catch (e) { return null; }
    if (st.isDirectory()) {
      name = name || path.basename(abs);
      const proj = ['default.project.json', 'default.project.jsonc'].map(f => path.join(abs, f)).find(f => fs.existsSync(f));
      if (proj) {
        const node = fromProject(proj, name);
        if (node) return node;
      }
      let names; try { names = fs.readdirSync(abs); } catch (e) { names = []; }
      const inst = { name, className: 'Folder', children: [] };
      const init = names.find(n => /^init(\.(server|client|local|legacy|plugin))?\.(luau|lua)$/i.test(n));
      if (init) {
        const m = SCRIPT_RE.exec(init);
        inst.className = scriptClass(m[2]);
        inst.filePaths = [rel(path.join(abs, init))];
      } else {
        const meta = names.find(n => /^init\.meta\.jsonc?$/i.test(n));
        if (meta) { try { const j = parseJsonc(fs.readFileSync(path.join(abs, meta), 'utf8')); if (j.className) inst.className = j.className; } catch (e) { /* */ } }
      }
      for (const n of names.sort()) {
        if (SKIP.has(n) || n === init || /^init\.meta\.jsonc?$/i.test(n) || /\.meta\.jsonc?$/i.test(n) || /^default\.project\.jsonc?$/i.test(n)) continue;
        const child = fromPath(path.join(abs, n), null);
        if (child) inst.children.push(child);
      }
      if (!inst.children.length) delete inst.children;
      return inst;
    }
    const base = path.basename(abs);
    let m;
    if ((m = SCRIPT_RE.exec(base))) return { name: name || m[1], className: scriptClass(m[2]), filePaths: [rel(abs)] };
    if ((m = /^(.*)\.model\.jsonc?$/i.exec(base))) return { name: name || m[1], className: modelClass(abs), filePaths: [rel(abs)] };
    if ((m = /^(.*)\.project\.jsonc?$/i.exec(base))) return fromProject(abs, name || m[1]);
    if ((m = /^(.*)\.jsonc?$/i.exec(base))) return { name: name || m[1], className: 'ModuleScript', filePaths: [rel(abs)] };
    if ((m = /^(.*)\.txt$/i.exec(base))) return { name: name || m[1], className: 'StringValue', filePaths: [rel(abs)] };
    if ((m = /^(.*)\.csv$/i.exec(base))) return { name: name || m[1], className: 'LocalizationTable', filePaths: [rel(abs)] };
    if ((m = /^(.*)\.(rbxmx|rbxm)$/i.exec(base))) return { name: name || m[1], className: modelClass(abs), filePaths: [rel(abs)] };
    return null;
  }

  function fromNode(node, name, dir, parentClass) {
    if (!node || typeof node !== 'object') return null;
    let inst = null;
    if (typeof node.$path === 'string' || (node.$path && node.$path.optional)) {
      const p = typeof node.$path === 'string' ? node.$path : node.$path.optional;
      inst = fromPath(path.resolve(dir, p), name);
      if (!inst && typeof node.$path !== 'string') return null;   // optional path that doesn't exist
    }
    if (!inst) {
      let cls = node.$className;
      if (!cls) cls = SERVICES.has(name) ? name : (parentClass === 'StarterPlayer' && STARTER_PLAYER[name]) ? name : 'Folder';
      inst = { name, className: cls };
    } else if (node.$className) inst.className = node.$className;
    const kids = Object.keys(node).filter(k => !k.startsWith('$'));
    if (kids.length) {
      inst.children = inst.children || [];
      for (const k of kids) {
        const c = fromNode(node[k], k, dir, inst.className);
        if (!c) continue;
        const i = inst.children.findIndex(x => x.name === k);
        if (i >= 0) inst.children[i] = c; else inst.children.push(c);
      }
    }
    return inst;
  }

  function fromProject(file, name, strict) {
    let j; try { j = parseJsonc(fs.readFileSync(file, 'utf8')); } catch (e) { if (strict) throw new Error(`${rel(file)}: ${e.message}`); return null; }
    if (!j || !j.tree) return null;
    const inst = fromNode(j.tree, name || j.name || path.basename(path.dirname(file)), path.dirname(file), null);
    if (inst) inst.filePaths = [rel(file)].concat(inst.filePaths || []);
    return inst;
  }

  try { const j = parseJsonc(fs.readFileSync(path.resolve(root, projectRel), 'utf8')); legacy = j.emitLegacyScripts !== false; } catch (e) { /* reported below */ }
  const top = fromProject(path.resolve(root, projectRel), null, true);
  if (!top) throw new Error('The project file has no "tree".');
  return top;
}

/** Count instances (for the status line). */
function countInstances(node) { let n = 1; for (const c of node.children || []) n += countInstances(c); return n; }

module.exports = { generateSourcemap, parseJsonc, countInstances };
