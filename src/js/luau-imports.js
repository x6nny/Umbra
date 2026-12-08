/*
 * Luau auto-import: completions for services and ModuleScripts.
 *
 *   ;rep   → ReplicatedStorage   adds  local ReplicatedStorage = game:GetService("ReplicatedStorage")
 *   ;knit  → Knit                adds  local Knit = require(ReplicatedStorage.Packages.Knit)
 *                                       (and the ReplicatedStorage line if it's missing)
 *
 * Settings (Settings → Luau: Auto Import): prefix, also-without-prefix, variable name case
 * for services and modules, direct vs :WaitForChild paths, quote style, modules on/off.
 * Lines are added at the top: services in their own block, requires below them,
 * kept in alphabetical order when the existing block already is.
 */
(function () {
  'use strict';
  const CE = window.CE;

  // services people reach for most come first in the list
  const POPULAR = ['ReplicatedStorage', 'Players', 'RunService', 'UserInputService', 'TweenService', 'ServerScriptService', 'ServerStorage',
    'Workspace', 'Lighting', 'DataStoreService', 'HttpService', 'CollectionService', 'SoundService', 'MarketplaceService', 'TeleportService',
    'StarterGui', 'StarterPlayer', 'ContextActionService', 'Debris', 'PathfindingService', 'PhysicsService', 'TextChatService', 'GuiService',
    'ProximityPromptService', 'MessagingService', 'MemoryStoreService', 'BadgeService', 'ReplicatedFirst'];
  const EXTRA_SERVICES = ['AvatarEditorService', 'ContentProvider', 'GamePassService', 'KeyframeSequenceProvider', 'LogService', 'StarterPack',
    'Stats', 'Teams', 'VoiceChatService', 'ExperienceNotificationService', 'GeometryService', 'AnimationClipProvider', 'ScriptContext'];
  const CLIENT_ROOTS = new Set(['StarterPlayer', 'StarterGui', 'StarterPack', 'ReplicatedFirst']);
  const SERVER_ONLY = new Set(['ServerScriptService', 'ServerStorage']);
  const PACKAGE_HOME = { Packages: 'ReplicatedStorage', DevPackages: 'ReplicatedStorage', ServerPackages: 'ServerScriptService', roblox_packages: 'ReplicatedStorage', roblox_server_packages: 'ServerScriptService' };

  const S = () => CE.settings || {};
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // ---------------- names ----------------
  function words(name) { return String(name).match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) || [String(name)]; }
  function cased(name, style) {
    let out;
    const w = words(name);
    switch (style) {
      case 'pascal': out = w.map(x => x[0].toUpperCase() + x.slice(1)).join(''); break;
      case 'camel': out = w.map((x, i) => (i === 0 ? x.toLowerCase() : x[0].toUpperCase() + x.slice(1))).join(''); break;
      case 'snake': out = w.map(x => x.toLowerCase()).join('_'); break;
      case 'upper': out = w.map(x => x.toUpperCase()).join('_'); break;
      default: out = String(name);
    }
    out = out.replace(/[^A-Za-z0-9_]/g, '_');
    if (/^\d/.test(out)) out = '_' + out;
    return out;
  }
  const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const quote = (s) => (S().importQuotes === 'single' ? "'" + s.replace(/'/g, "\\'") + "'" : '"' + s.replace(/"/g, '\\"') + '"');

  // ---------------- what the file already has ----------------
  const SVC_RE = /^local\s+([A-Za-z_]\w*)\s*(?::\s*[\w.]+\s*)?=\s*game\s*:\s*GetService\s*\(\s*["'`]([\w]+)["'`]\s*\)/;
  const REQ_RE = /^local\s+([A-Za-z_]\w*)\s*(?::\s*[^=]+)?=\s*require\s*\((.*)\)\s*(?:::.*)?$/;
  const LOCAL_RE = /^local\s+(?:function\s+)?([A-Za-z_]\w*)/;

  function scan(model) {
    const lines = model.getLinesContent();
    const r = { lines, services: [], requires: [], svcVar: new Map(), names: new Set(), reqPaths: new Map(), headerEnd: 0 };
    // header: directives, comments and blank lines at the top
    let i = 0, inBlock = false;
    for (; i < lines.length; i++) {
      const l = lines[i].trim();
      if (inBlock) { if (/\]=*\]/.test(l)) inBlock = false; continue; }
      if (/^--\[=*\[/.test(l)) { if (!/\]=*\]/.test(l.replace(/^--\[=*\[/, ''))) inBlock = true; continue; }
      if (l === '' || l.startsWith('--')) continue;
      break;
    }
    // don't swallow the blank lines right before the first code line
    while (i > 0 && lines[i - 1].trim() === '') i--;
    r.headerEnd = i;
    for (let n = 0; n < lines.length; n++) {
      const l = lines[n];
      let m = SVC_RE.exec(l);
      if (m) { r.services.push({ ln: n, v: m[1], name: m[2] }); if (!r.svcVar.has(m[2])) r.svcVar.set(m[2], m[1]); r.names.add(m[1]); continue; }
      m = REQ_RE.exec(l);
      if (m) { r.requires.push({ ln: n, v: m[1] }); r.names.add(m[1]); r.reqPaths.set(normPath(m[2]), m[1]); continue; }
      m = LOCAL_RE.exec(l);
      if (m) r.names.add(m[1]);
    }
    return r;
  }
  /** ReplicatedStorage:WaitForChild("Packages").Knit → ReplicatedStorage.Packages.Knit */
  function normPath(s) {
    return String(s).replace(/\s+/g, '').replace(/:(?:WaitForChild|FindFirstChild)\(["'`]([^"'`]+)["'`](?:,[^)]*)?\)/g, '.$1').replace(/\[["'`]([^"'`]+)["'`]\]/g, '.$1');
  }
  /** first contiguous run of lines from a list */
  function firstRun(list) {
    if (!list.length) return null;
    const run = [list[0]];
    for (let i = 1; i < list.length && list[i].ln === run[run.length - 1].ln + 1; i++) run.push(list[i]);
    return run;
  }
  const sorted = (run, key) => run.every((x, i) => i === 0 || run[i - 1][key].toLowerCase() <= x[key].toLowerCase());

  /** Edits that add the service and/or require lines. */
  function planEdits(sc, svc, req, eol) {
    const ops = new Map(); // line index (insert before) -> text
    const put = (ln, text) => ops.set(ln, (ops.get(ln) || '') + text);
    const blank = (ln) => ln >= sc.lines.length || sc.lines[ln].trim() === '';
    const svcRun = firstRun(sc.services);
    const reqRun = firstRun(sc.requires);
    let svcEndAfter = svcRun ? svcRun[svcRun.length - 1].ln + 1 : null; // line after the service block
    if (svc) {
      const line = svc.line + eol;
      if (svcRun) {
        let at = svcEndAfter;
        if (sorted(svcRun, 'name')) { const b = svcRun.find(x => x.name.toLowerCase() > svc.name.toLowerCase()); if (b) at = b.ln; }
        put(at, line);
      } else if (reqRun) {
        put(reqRun[0].ln, line + eol);
        svcEndAfter = reqRun[0].ln;
      } else {
        const at = sc.headerEnd;
        put(at, line + (req ? '' : (blank(at) ? '' : eol)));
        svcEndAfter = at;
      }
    }
    if (req) {
      const line = req.line + eol;
      if (reqRun) {
        let at = reqRun[reqRun.length - 1].ln + 1;
        if (sorted(reqRun, 'v')) { const b = reqRun.find(x => x.v.toLowerCase() > req.v.toLowerCase()); if (b) at = b.ln; }
        put(at, line);
      } else if (svcEndAfter != null) {
        // below the services, separated by a blank line
        if (blank(svcEndAfter) && svcEndAfter < sc.lines.length) put(svcEndAfter + 1, line + (blank(svcEndAfter + 1) ? '' : eol));
        else put(svcEndAfter, (svcRun || svc ? eol : '') + line + (blank(svcEndAfter) ? '' : eol));
      } else {
        put(sc.headerEnd, line + (blank(sc.headerEnd) ? '' : eol));
      }
    }
    return Array.from(ops, ([ln, text]) => ({
      range: { startLineNumber: ln + 1, startColumn: 1, endLineNumber: ln + 1, endColumn: 1 },
      text: ln >= sc.lines.length ? (sc.lines[sc.lines.length - 1] === '' ? text : eol + text) : text
    })).map(e => (e.range.startLineNumber > sc.lines.length ? Object.assign(e, { range: { startLineNumber: sc.lines.length, startColumn: sc.lines[sc.lines.length - 1].length + 1, endLineNumber: sc.lines.length, endColumn: sc.lines[sc.lines.length - 1].length + 1 } }) : e));
  }

  // ---------------- services ----------------
  function serviceNames() {
    const API = CE.RobloxAPI;
    const all = new Set([...(API ? API.serviceNames : []), ...EXTRA_SERVICES]);
    all.delete('ServerScriptStorage');
    return Array.from(all);
  }
  function serviceLine(name, v) { return `local ${v} = game:GetService(${quote(name)})`; }
  function serviceVarFor(sc, name) {
    if (sc.svcVar.has(name)) return { v: sc.svcVar.get(name), exists: true };
    let v = cased(name, S().importServiceCase || 'pascal');
    if (sc.names.has(v)) v = v + (/_/.test(v) ? '_service' : 'Service');
    return { v, exists: false };
  }

  // ---------------- modules ----------------
  let modCache = null; // { key, list: [{ path, inst }] }
  async function moduleList() {
    const M = CE.LuauModules;
    if (!M || !CE.fs || !CE.fs.root) return [];
    const files = (await CE.app.Index.get()).filter(f => /\.luau?$/.test(f.name) && !/\.(server|client)\.luau?$/.test(f.name) && !/(^|\/)(node_modules|out|include|\.pesde)\//.test(f.path));
    const key = files.length + ':' + M.gen;
    if (modCache && modCache.files === files && modCache.key === key) return modCache.list;
    const insts = await M.settle(() => files.map(f => M.fileToInst(f.path)));
    const projs = await M.settle(() => files.map(f => M.projectDirFor(f.path)));
    const list = [];
    files.forEach((f, i) => {
      let inst = insts[i];
      if (!inst || !inst.length) return;
      if (inst[0] === '@fs') {
        // Packages folders not in the project yet: where Wally users put them
        if (PACKAGE_HOME[inst[1]] && inst.length > 2) inst = [PACKAGE_HOME[inst[1]]].concat(inst.slice(1));
        else return;
      }
      if (inst.length < 2 || inst.some(p => p === '_Index' || p === '.pesde')) return;
      list.push({ path: f.path, inst, proj: projs[i] });
    });
    modCache = { files, key: files.length + ':' + M.gen, list };
    return list;
  }
  function useWait(selfInst, filePath) {
    const mode = S().importReference || 'auto';
    if (mode === 'waitForChild') return true;
    if (mode === 'direct') return false;
    return isClient(selfInst, filePath);
  }
  function isClient(selfInst, filePath) {
    if (/\.client\.luau?$/.test(filePath || '')) return true;
    if (/\.server\.luau?$/.test(filePath || '')) return false;
    return !!(selfInst && CLIENT_ROOTS.has(selfInst[0]));
  }
  function access(base, parts, wait) {
    let s = base;
    for (const p of parts) {
      if (wait) s += `:WaitForChild(${quote(p)})`;
      else s += IDENT.test(p) ? '.' + p : `[${quote(p)}]`;
    }
    return s;
  }

  // ---------------- completion ----------------
  /** Is the cursor right after the import prefix (e.g. ";rep")? */
  function match(model, position) {
    const st = S();
    if (st.importEnabled === false) return null;
    const prefix = String(st.importPrefix == null ? ';' : st.importPrefix);
    const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
    if (prefix) {
      const m = new RegExp('(^|[^\\w' + escRe(prefix[0]) + '])' + escRe(prefix) + '([A-Za-z_]\\w*)?$').exec(line);
      if (m && (m[2] || prefix.length > 1 || /\w$/.test(line))) {
        const startCol = position.column - (prefix.length + (m[2] || '').length);
        return { prefixed: true, prefix, query: m[2] || '', range: { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: startCol, endColumn: position.column } };
      }
    }
    if (!prefix || st.importInList) {
      const m = /(^|[^\w.:])([A-Za-z_]\w*)$/.exec(line);
      if (m && m[2].length >= 2 && !/^\s*local\s+\w*$/.test(line) && !/\bfunction\s+[\w.:]*$/.test(line)) {
        return { prefixed: false, prefix: '', query: m[2], range: { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: position.column - m[2].length, endColumn: position.column } };
      }
    }
    return null;
  }

  async function items(model, position, hit) {
    const K = monaco.languages.CompletionItemKind;
    const sc = scan(model);
    const eol = model.getEOL ? model.getEOL() : '\n';
    // never edit the line the cursor is on
    const out = [];
    const docPath = (() => { const d = Array.from(CE.app.docs.values()).find(x => x.model === model); return d ? d.path : null; })();
    const M = CE.LuauModules;
    const selfInst = docPath && M ? await M.settle(() => M.fileToInst(docPath)) : null;
    const selfProj = docPath && M ? await M.settle(() => M.projectDirFor(docPath)) : '';
    const client = isClient(selfInst, docPath);
    const doc = (lines) => ({ value: '```luau\n' + lines.join('\n') + '\n```' });

    // services
    serviceNames().forEach((name) => {
      const sv = serviceVarFor(sc, name);
      const rank = POPULAR.indexOf(name);
      const lines = sv.exists ? [] : [serviceLine(name, sv.v)];
      out.push({
        label: { label: name, description: sv.exists ? 'service' : 'import service' },
        kind: K.Module,
        filterText: hit.prefix + name + (sv.v !== name ? ' ' + sv.v : ''),
        insertText: sv.v,
        range: hit.range,
        detail: sv.exists ? `Already imported as ${sv.v}` : lines[0],
        documentation: sv.exists ? undefined : doc(lines),
        additionalTextEdits: sv.exists ? [] : planEdits(sc, { name, line: lines[0] }, null, eol),
        sortText: (hit.prefixed ? '0' : '6') + (rank < 0 ? '9' + name : String(rank).padStart(3, '0')),
        __import: lines
      });
    });

    // modules
    if (S().importModules !== false && M) {
      let mods = [];
      try { mods = await moduleList(); } catch (e) { mods = []; }
      const used = new Map(); // variable name -> count, to resolve duplicates
      for (const m of mods) used.set(m.inst[m.inst.length - 1], (used.get(m.inst[m.inst.length - 1]) || 0) + 1);
      for (const m of mods) {
        if (m.path === docPath) continue;
        if (m.proj !== undefined && selfProj !== undefined && m.proj !== selfProj) continue; // another Rojo project in the folder
        if (client && SERVER_ONLY.has(m.inst[0])) continue;
        const name = m.inst[m.inst.length - 1];
        let base, parts, svcNeeded = null;
        if (selfInst && selfInst[0] !== '@fs' && m.inst.length > selfInst.length && selfInst.every((n, i) => m.inst[i] === n)) {
          // inside this script (src/server/init.server.luau + src/server/Service.luau): script.Service
          base = 'script';
          parts = m.inst.slice(selfInst.length);
        } else if (CLIENT_ROOTS.has(m.inst[0]) && m.inst[0] !== 'ReplicatedFirst') {
          // StarterPlayerScripts / StarterGui contents are copied into the player at runtime: path from `script`
          if (!selfInst || selfInst[0] !== m.inst[0]) continue;
          let c = 0;
          while (c < selfInst.length && c < m.inst.length - 1 && selfInst[c] === m.inst[c]) c++;
          base = 'script' + '.Parent'.repeat(selfInst.length - c);
          parts = m.inst.slice(c);
        } else {
          const sv = serviceVarFor(sc, m.inst[0]);
          base = sv.v;
          parts = m.inst.slice(1);
          if (!sv.exists) svcNeeded = { name: m.inst[0], line: serviceLine(m.inst[0], sv.v) };
        }
        const wait = useWait(selfInst, docPath);
        const pathExpr = access(base, parts, wait);
        const existing = sc.reqPaths.get(normPath(pathExpr)) || sc.reqPaths.get(normPath(access(base, parts, false)));
        let v = existing || cased(name, S().importModuleCase || 'keep');
        if (!existing && (sc.names.has(v) || used.get(name) > 1)) {
          const alt = cased(m.inst[m.inst.length - 2] + name.charAt(0).toUpperCase() + name.slice(1), S().importModuleCase === 'keep' ? 'pascal' : S().importModuleCase);
          if (!sc.names.has(alt)) v = alt;
        }
        const reqLine = `local ${v} = require(${pathExpr})`;
        const lines = existing ? [] : (svcNeeded ? [svcNeeded.line, reqLine] : [reqLine]);
        const where = m.inst.join('.');
        out.push({
          label: { label: name, description: existing ? 'module' : 'require' },
          kind: K.Reference,
          filterText: hit.prefix + name + (v !== name ? ' ' + v : ''),
          insertText: v,
          range: hit.range,
          detail: existing ? `Already required as ${v}` : where,
          documentation: lines.length ? doc(lines) : undefined,
          additionalTextEdits: existing ? [] : planEdits(sc, svcNeeded, { v, line: reqLine }, eol),
          sortText: (hit.prefixed ? '1' : '7') + (/Packages$/.test(m.inst[1] || '') ? '0' : '1') + name.toLowerCase(),
          __import: lines
        });
      }
    }
    return out;
  }

  /** Monaco can't apply an extra edit that touches the main one: fold such lines into the inserted text. */
  function fold(list, hit, eol) {
    for (const it of list) {
      const same = it.additionalTextEdits.filter(e => e.range.startLineNumber === hit.range.startLineNumber && hit.range.startColumn === 1);
      if (!same.length) continue;
      it.additionalTextEdits = it.additionalTextEdits.filter(e => !same.includes(e));
      const text = same.map(e => e.text).join('');
      it.insertText = text + (/\r?\n\s*\r?\n$/.test(text) ? '' : eol) + it.insertText;
    }
    return list;
  }

  async function suggestions(model, position, hit) {
    const list = await items(model, position, hit);
    return fold(list, hit, model.getEOL ? model.getEOL() : '\n');
  }

  CE.LuauImports = { match, items: suggestions, scan, planEdits, cased, normPath };
})();
