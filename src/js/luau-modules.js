/*
 * Cross-file module resolution for Luau intellisense.
 *
 * Turns `require(...)` into the type the ModuleScript returns, so Wally packages
 * (ReplicatedStorage.Packages.Knit, script.Parent._Index["a_b@1.0.0"]["b"], ...),
 * your own modules (script.Parent.Util) and string requires ("./Util") get completions,
 * hover and signature help.
 *
 * Instance paths are mapped to files with the Rojo project (default.project.json),
 * including the nested project files inside Wally's Packages/_Index. Without a project
 * entry, Packages / ServerPackages / DevPackages folders at the project root are still found.
 *
 * Each file uses the nearest project file above it, so a Rojo project in a subfolder of the
 * opened folder (or several projects side by side) works too.
 *
 * Everything the type engine asks for is answered synchronously from caches; anything
 * not loaded yet is fetched in the background (M.pending) and the caller retries.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const LUA_EXT = ['.luau', '.lua', '.server.luau', '.server.lua', '.client.luau', '.client.lua'];
  const INIT = ['init.luau', 'init.lua', 'init.server.luau', 'init.server.lua', 'init.client.luau', 'init.client.lua'];
  const PACKAGE_DIRS = /^((Server|Dev)?Packages|roblox_packages|roblox_server_packages)$/;
  // folders whose own project files don't start a new project (package internals)
  const NOT_PROJECT_HOME = /^((Server|Dev)?Packages|roblox_packages|roblox_server_packages|_Index|\.pesde|node_modules)$/;

  const M = CE.LuauModules = {
    gen: 0,                 // bumps whenever something finishes loading (analyses are rebuilt)
    pending: new Set(),     // in-flight loads
    dirs: new Map(),        // dir path -> Map(name -> 'file'|'directory') | null | Promise
    texts: new Map(),       // file path -> string | null | Promise
    projects: new Map(),    // project file path -> parsed json | null | Promise
    analyses: new Map()     // file path -> { text, gen, an }
  };

  const join = (a, b) => (a ? (b ? a + '/' + b : a) : b);
  function norm(p) {
    const out = [];
    for (const s of String(p || '').replace(/\\/g, '/').split('/')) {
      if (!s || s === '.') continue;
      if (s === '..') out.pop(); else out.push(s);
    }
    return out.join('/');
  }
  const dirname = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
  const basename = (p) => p.slice(p.lastIndexOf('/') + 1);

  function track(key, map, loader) {
    const p = loader().then((v) => { map.set(key, v); }, () => { map.set(key, null); }).finally(() => { M.pending.delete(p); M.gen++; });
    map.set(key, p);
    M.pending.add(p);
  }
  /** sync read of a cache: value, or undefined while loading */
  function cached(map, key, loader) {
    if (!map.has(key)) track(key, map, loader);
    const v = map.get(key);
    return v instanceof Promise ? undefined : v;
  }

  function reset() {
    M.dirs.clear(); M.texts.clear(); M.projects.clear(); M.analyses.clear();
    M.gen++;
  }
  M.reset = reset;

  // ---------------- file system ----------------
  function dir(path) {
    if (!CE.fs || !CE.fs.root) return null;
    return cached(M.dirs, path, async () => {
      const node = await CE.app.Tree.resolve(path);
      if (!node || node.kind !== 'directory') return null;
      const kids = await CE.app.Tree.list(node);
      return new Map(kids.map(k => [k.name, k.kind === 'directory' ? 'directory' : 'file']));
    });
  }
  /** 'file' | 'directory' | null (missing) | undefined (loading) */
  function kindOf(path) {
    if (!path) return 'directory';
    const d = dir(dirname(path));
    if (d === undefined) return undefined;
    return d ? (d.get(basename(path)) || null) : null;
  }
  function openDocText(path) {
    const d = Array.from(CE.app.docs.values()).find(x => x.path === path && x.model);
    return d ? d.model.getValue() : null;
  }
  function fileText(path) {
    const open = openDocText(path);
    if (open != null) return open;
    return cached(M.texts, path, async () => {
      const node = await CE.app.Tree.resolve(path);
      if (!node || node.kind === 'directory') return null;
      const text = await CE.fs.readFile(node);
      return typeof text === 'string' && text.length < 2e6 ? text : null;
    });
  }
  function projectAt(projectFile) {
    return cached(M.projects, projectFile, async () => {
      const node = await CE.app.Tree.resolve(projectFile);
      if (!node) return null;
      const text = await CE.fs.readFile(node);
      // Rojo accepts comments and trailing commas, so we do too
      try { return CE.parseJsonc ? CE.parseJsonc(text) : JSON.parse(text); } catch (e) { return null; }
    });
  }
  /** Nested Rojo project in a folder (Wally packages): its tree.$path, relative to the folder. */
  function nestedTarget(dirPath) {
    const d = dir(dirPath);
    if (d === undefined) return undefined;
    if (!d || d.get('default.project.json') !== 'file') return null;
    const p = projectAt(join(dirPath, 'default.project.json'));
    if (p === undefined) return undefined;
    const t = p && p.tree && p.tree.$path;
    return typeof t === 'string' ? norm(t) : null;
  }
  /** Follow nested project files: the folder `knit` with {"tree":{"$path":"src"}} is really knit/src */
  function enter(entry) {
    for (let n = 0; n < 4 && entry && entry.kind === 'directory'; n++) {
      const t = nestedTarget(entry.path);
      if (t === undefined) return undefined;
      if (!t) return entry;
      const target = norm(join(entry.path, t));
      const k = kindOf(target);
      if (k === undefined) return undefined;
      if (!k) return entry;
      entry = { path: target, kind: k };
    }
    return entry;
  }
  function child(entry, name) {
    entry = enter(entry);
    if (entry === undefined) return undefined;
    if (!entry || entry.kind !== 'directory') return null;
    const d = dir(entry.path);
    if (d === undefined) return undefined;
    if (!d) return null;
    if (d.get(name) === 'directory') return { path: join(entry.path, name), kind: 'directory' };
    for (const ext of LUA_EXT) if (d.get(name + ext) === 'file') return { path: join(entry.path, name + ext), kind: 'file' };
    return null;
  }
  /** The script file behind an instance location (a .lua file, or a folder's init file). */
  function moduleFile(entry) {
    entry = enter(entry);
    if (!entry) return entry;
    if (entry.kind === 'file') return /\.luau?$/.test(entry.path) ? entry.path : null;
    const d = dir(entry.path);
    if (d === undefined) return undefined;
    if (!d) return null;
    for (const n of INIT) if (d.get(n) === 'file') return join(entry.path, n);
    return null;
  }

  // ---------------- Rojo project mapping ----------------
  /** The project file in a folder listing: default.project.json, else the first *.project.json */
  function projectFileIn(d) {
    if (!d) return null;
    if (d.get('default.project.json') === 'file') return 'default.project.json';
    const names = Array.from(d.keys()).filter(n => /\.project\.json$/.test(n) && d.get(n) === 'file').sort();
    return names[0] || null;
  }
  /**
   * Nearest folder above a file with a Rojo project file (package folders don't count).
   * '' = the opened folder, null = none, undefined while loading.
   */
  function nearestProject(file) {
    if (file == null) return null;
    const segs = dirname(norm(file)).split('/').filter(Boolean);
    const cut = segs.findIndex(x => NOT_PROJECT_HOME.test(x));
    if (cut >= 0) segs.length = cut;
    for (let n = segs.length; n >= 0; n--) {
      const p = segs.slice(0, n).join('/');
      const d = dir(p);
      if (d === undefined) return undefined;
      if (projectFileIn(d)) return p;
    }
    return null;
  }
  /** The only Rojo project in the opened folder or up to two folders down (e.g. MyGame/default.project.json). */
  const SKIP_SEARCH = /^(node_modules|dist|out|build|bin|obj|(Server|Dev)?Packages|roblox_packages|roblox_server_packages)$/;
  function onlyProject() {
    const root = dir('');
    if (root === undefined) return undefined;
    if (!root) return null;
    if (projectFileIn(root)) return '';
    const found = [];
    let loading = false;
    const scan = (base, d, depth) => {
      for (const [name, kind] of d) {
        if (kind !== 'directory' || name.startsWith('.') || SKIP_SEARCH.test(name)) continue;
        const path = join(base, name);
        const sub = dir(path);
        if (sub === undefined) { loading = true; continue; }
        if (!sub) continue;
        if (projectFileIn(sub)) found.push(path);
        else if (depth < 2) scan(path, sub, depth + 1);
      }
    };
    scan('', root, 1);
    if (loading) return undefined;
    return found.length === 1 ? found[0] : null;
  }
  /**
   * Folder of the Rojo project a file belongs to. Files outside any project (or unsaved tabs)
   * use the opened folder's only project, if there is exactly one. undefined while loading.
   */
  function projectDirFor(file) {
    const n = nearestProject(file);
    if (n === undefined) return undefined;
    if (n !== null) return n;
    const only = onlyProject();
    if (only === undefined) return undefined;
    return only || '';
  }
  M.projectDirFor = projectDirFor;
  function rootTree(base) {
    const d = dir(base || '');
    if (d === undefined) return undefined;
    const f = projectFileIn(d);
    if (!f) return null;
    const p = projectAt(join(base || '', f));
    if (p === undefined) return undefined;
    return p && p.tree && typeof p.tree === 'object' ? p.tree : null;
  }
  /** At runtime the player's copies live elsewhere: map them back to where Rojo puts the files. */
  function fromRuntime(inst) {
    if (inst[0] !== 'Players' || inst[1] !== 'LocalPlayer') return inst;
    if (inst[2] === 'PlayerScripts') return ['StarterPlayer', 'StarterPlayerScripts'].concat(inst.slice(3));
    if (inst[2] === 'PlayerGui') return ['StarterGui'].concat(inst.slice(3));
    if (inst[2] === 'Character') return ['StarterPlayer', 'StarterCharacterScripts'].concat(inst.slice(3));
    return inst;
  }
  function pathEntry(path) {
    path = norm(path);
    const k = kindOf(path);
    if (k === undefined) return undefined;
    return k ? { path, kind: k } : null;
  }
  function walk(entry, names) {
    let cur = entry;
    for (const name of names) {
      if (!cur) return cur;
      cur = child(cur, name);
    }
    return cur;
  }

  /** Instance path (array of names from game, or ['@fs', ...]) -> location { path, kind }. proj = project folder. */
  function instToEntry(inst, proj, fsBase) {
    proj = proj || '';
    if (inst[0] === '@fs') return walk({ path: fsBase || '', kind: 'directory' }, inst.slice(1));
    inst = fromRuntime(inst);
    const tree = rootTree(proj);
    if (tree === undefined) return undefined;
    if (tree) {
      let node = tree, i = 0;
      while (i < inst.length && !inst[i].startsWith('$') && node[inst[i]] && typeof node[inst[i]] === 'object') { node = node[inst[i]]; i++; }
      if (typeof node.$path === 'string') {
        const base = pathEntry(join(proj, node.$path));
        if (base === undefined) return undefined;
        if (base) return walk(base, inst.slice(i));
      }
    }
    // not mapped in the project: Packages folders at the project root still work
    const pi = inst.findIndex(n => PACKAGE_DIRS.test(n));
    if (pi >= 0) {
      const base = pathEntry(join(proj, inst[pi]));
      if (base === undefined) return undefined;
      if (base) return walk(base, inst.slice(pi + 1));
    }
    return null;
  }

  /** File path -> instance path of the script (or ['@fs', ...] when the project doesn't map it) */
  function fileToInst(file) {
    let proj = nearestProject(file);
    if (proj === undefined) return undefined;
    proj = proj || '';
    let p = norm(file).replace(/(\.server|\.client)?\.luau?$/, '');
    if (/(^|\/)init$/.test(p)) p = dirname(p);
    if (proj) p = p === proj ? '' : p.slice(proj.length + 1); // paths in the project file are relative to it
    const tree = rootTree(proj);
    if (tree === undefined) return undefined;
    let best = null;
    if (tree) {
      const visit = (node, inst, depth) => {
        if (depth > 12 || !node || typeof node !== 'object') return;
        if (typeof node.$path === 'string') {
          const np = norm(node.$path).replace(/(\.server|\.client)?\.luau?$/, '').replace(/(^|\/)init$/, '');
          if ((p === np || p.startsWith(np + '/') || np === '') && (!best || np.length > best.np.length)) best = { np, inst };
        }
        for (const k of Object.keys(node)) if (!k.startsWith('$')) visit(node[k], inst.concat(k), depth + 1);
      };
      visit(tree, [], 0);
    }
    const base = best ? best.np : '';
    const inst = best ? best.inst.slice() : ['@fs'];
    const rest = (best ? p.slice(base.length) : p).split('/').filter(Boolean);
    // folders whose nested project points at a subfolder (Wally: knit/ + {"$path":"src"}) are one instance
    let cur = join(proj, base);
    for (let i = 0; i < rest.length; i++) {
      const here = join(cur, rest[i]);
      inst.push(rest[i]);
      if (i + 1 < rest.length) {
        const t = nestedTarget(here);
        if (t === undefined) return undefined;
        if (t && !t.includes('/') && rest[i + 1] === t) { cur = join(here, t); i++; continue; }
      }
      cur = here;
    }
    return inst;
  }

  function applyParts(inst, parts) {
    const out = inst.slice();
    for (const part of parts) {
      if (part === '..') { if (!out.length || (out.length === 1 && out[0] === '@fs')) return null; out.pop(); }
      else if (part[0] === '^') { const name = part.slice(1); let i = out.length - 2; while (i >= 0 && out[i] !== name) i--; if (i < 0) return null; out.length = i + 1; }
      else out.push(part);
    }
    return out;
  }

  // ---------------- .luaurc aliases (require("@Packages/Knit")) ----------------
  /** Aliases from the nearest .luaurc above the file: { aliases, dir } */
  function aliases(fromFile) {
    const segs = dirname(norm(fromFile || '')).split('/').filter(Boolean);
    for (let n = segs.length; n >= 0; n--) {
      const p = segs.slice(0, n).join('/');
      const d = dir(p);
      if (d === undefined) return undefined;
      if (!d || d.get('.luaurc') !== 'file') continue;
      const text = fileText(join(p, '.luaurc'));
      if (text === undefined) return undefined;
      let al = null;
      try { al = (CE.parseJsonc ? CE.parseJsonc(String(text || '{}')) : JSON.parse(String(text || '{}'))).aliases || null; } catch (e) { al = null; }
      if (al) return { aliases: al, dir: p };
    }
    return { aliases: {}, dir: '' };
  }

  function stringRequire(str, fromFile) {
    let base;
    if (str.startsWith('@')) {
      const slash = str.indexOf('/');
      const name = str.slice(1, slash < 0 ? undefined : slash);
      const restPath = slash < 0 ? '' : str.slice(slash + 1);
      if (name === 'self') base = join(fromFile.replace(/\/?[^/]*$/, ''), restPath);
      else if (name === 'game') return null;
      else {
        const cfg = aliases(fromFile);
        if (cfg === undefined) return undefined;
        const key = Object.keys(cfg.aliases).find(k => k.toLowerCase() === name.toLowerCase());
        if (!key) return null;
        base = join(join(cfg.dir, String(cfg.aliases[key])), restPath);
      }
    } else {
      base = join(dirname(fromFile), str);
    }
    base = norm(base);
    const parent = dirname(base), name = basename(base);
    const d = dir(parent);
    if (d === undefined) return undefined;
    if (!d) return null;
    for (const ext of ['.luau', '.lua']) if (d.get(name + ext) === 'file') return join(parent, name + ext);
    if (d.get(name) === 'directory') return moduleFile({ path: base, kind: 'directory' });
    return null;
  }

  // ---------------- public ----------------
  /** Resolve an instanceRef() result to a module file path. null = not found, undefined = still loading */
  function resolveRef(ref, fromFile) {
    if (!ref) return null;
    if (ref.str != null) return fromFile != null ? stringRequire(ref.str, fromFile) : null;
    const proj = projectDirFor(fromFile);
    if (proj === undefined) return undefined;
    const fsBase = nearestProject(fromFile);
    if (fsBase === undefined) return undefined;
    let inst;
    if (ref.root === 'script') {
      if (fromFile == null) return null;
      const self = fileToInst(fromFile);
      if (!self) return self;
      inst = applyParts(self, ref.parts);
    } else inst = applyParts([], ref.parts);
    if (!inst) return null;
    const entry = instToEntry(inst, proj, fsBase || '');
    if (!entry) return entry;
    return moduleFile(entry);
  }
  M.resolveRef = resolveRef;
  M.fileToInst = fileToInst;

  /** Children of an instance reference, for `ReplicatedStorage.Packages.` completions */
  M.childrenOf = function (ref, fromFile) {
    if (!ref || ref.str != null) return null;
    const proj = projectDirFor(fromFile);
    if (proj === undefined) return undefined;
    const fsBase = nearestProject(fromFile);
    if (fsBase === undefined) return undefined;
    let inst;
    if (ref.root === 'script') { const self = fromFile != null ? fileToInst(fromFile) : null; if (!self) return self; inst = applyParts(self, ref.parts); }
    else inst = applyParts([], ref.parts);
    if (!inst || !inst.length) return null;
    if (inst[0] !== '@fs') inst = fromRuntime(inst);
    const names = new Map();
    // explicit children in the project tree
    const tree = rootTree(proj);
    if (tree === undefined) return undefined;
    if (tree && inst[0] !== '@fs') {
      let node = tree, ok = true;
      for (const n of inst) { if (node[n] && typeof node[n] === 'object') node = node[n]; else { ok = false; break; } }
      if (ok) for (const k of Object.keys(node)) if (!k.startsWith('$')) names.set(k, 'folder');
    }
    let entry = instToEntry(inst, proj, fsBase || '');
    if (entry === undefined) return undefined;
    entry = entry && enter(entry);
    if (entry === undefined) return undefined;
    if (entry && entry.kind === 'directory') {
      const d = dir(entry.path);
      if (d === undefined) return undefined;
      if (d) for (const [name, kind] of d) {
        if (kind === 'directory') { if (!name.startsWith('.')) names.set(name, 'folder'); continue; }
        const m = /^(.+?)(\.server|\.client)?\.luau?$/.exec(name);
        if (m && m[1] !== 'init') names.set(m[1], m[2] === '.server' ? 'script' : m[2] === '.client' ? 'localscript' : 'module');
      }
    }
    return Array.from(names, ([name, kind]) => ({ name, kind }));
  };

  /** Analysis for a module file (null = missing, undefined = loading) */
  function analysisFor(path) {
    const text = fileText(path);
    if (text == null) return text;
    const c = M.analyses.get(path);
    if (c && c.text === text && c.gen === M.gen) return c.an;
    const an = CE.LuauTypes.analyze(text, null, ctxFor(path));
    M.analyses.set(path, { text, gen: M.gen, an });
    return an;
  }
  M.analysisFor = analysisFor;

  const requiring = new Set();
  const UNRESOLVED = { k: 'any', unresolvedRequire: true };
  function ctxFor(path) {
    return {
      path,
      require(an, argStart, argEnd) {
        const ref = an.instanceRef(argStart, argEnd);
        const file = resolveRef(ref, path);
        // a module we can't find (or one requiring itself): its type is unknown, not an Instance
        if (!file || requiring.has(file) || file === path) return UNRESOLVED;
        const modAn = analysisFor(file);
        if (!modAn) return UNRESOLVED;
        requiring.add(file);
        try { return modAn.moduleType(); } finally { requiring.delete(file); }
      }
    };
  }
  M.ctxFor = ctxFor;

  /**
   * Run a sync intellisense computation; if it needed files that weren't loaded yet,
   * wait for them and run it again (a few rounds, ~3s max).
   */
  M.settle = async function (fn) {
    const deadline = Date.now() + 3000;
    let r = fn();
    for (let round = 0; round < 60 && M.pending.size && Date.now() < deadline; round++) {
      const gen = M.gen;
      await Promise.race([Promise.allSettled(Array.from(M.pending)), new Promise(res => setTimeout(res, Math.max(50, deadline - Date.now())))]);
      if (M.gen === gen) break;
      r = fn();
    }
    return r;
  };

  function invalidatePath(path) {
    if (!path) return;
    M.texts.delete(path);
    M.projects.delete(path);
    M.dirs.delete(dirname(path));
    M.gen++;
  }
  M.invalidatePath = invalidatePath;

  CE.on('folder', reset);
  CE.on('saved', (d) => invalidatePath(d && d.path));
})();
