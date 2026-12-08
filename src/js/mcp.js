/*
 * MCP tools (editor side). The desktop app's MCP server forwards tool calls here.
 * Also renders the "AI (MCP)" settings panel and the status-bar indicator.
 */
(function () {
  'use strict';
  const CE = window.CE;
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const M = { available: !!window.nativeMCP, info: null, client: null, lastActivity: 0, calls: 0 };
  CE.MCP = M;

  // ---------------- path helpers ----------------
  function requireRoot() {
    if (!CE.fs || !CE.fs.root) throw new Error('No folder is open in Umbra. Ask the user to open their project folder (File → Open Folder).');
  }
  function norm(p) {
    requireRoot();
    let s = String(p == null ? '' : p).replace(/\\/g, '/').trim();
    const rootAbs = (CE.fs.root.abs || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^[a-zA-Z]:\//.test(s) || (s.startsWith('/') && rootAbs && s.toLowerCase().startsWith(rootAbs.toLowerCase()))) {
      if (rootAbs && (s.toLowerCase() === rootAbs.toLowerCase())) return '';
      if (rootAbs && s.toLowerCase().startsWith(rootAbs.toLowerCase() + '/')) s = s.slice(rootAbs.length + 1);
      else throw new Error(`"${p}" is outside the open folder (${CE.fs.root.name}).`);
    }
    s = s.replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
    if (s === '.') s = '';
    if (s.split('/').some(seg => seg === '..')) throw new Error('Paths may not contain "..".');
    return s;
  }
  const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const baseOf = (p) => p.split('/').pop();

  async function resolve(path, mustExist) {
    const T = CE.app.Tree;
    let n = await T.resolve(path);
    if (!n) {
      // files may have been created outside the editor: drop cached listings along the way and retry
      const parts = path.split('/');
      for (let i = 0; i < parts.length; i++) T.invalidate(parts.slice(0, i).join('/'));
      for (const k of Array.from(T.nodes.keys())) if (path.startsWith(k + '/') || k === path) T.nodes.delete(k);
      n = await T.resolve(path);
    }
    if (!n && mustExist) throw new Error(`"${path}" was not found in ${CE.fs.root.name}.`);
    return n;
  }
  async function ensureDir(path) {
    if (!path) return CE.fs.root;
    let dir = CE.fs.root, cur = '';
    for (const seg of path.split('/')) {
      cur = cur ? cur + '/' + seg : seg;
      let n = await resolve(cur, false);
      if (!n) { n = await CE.fs.createDir(dir, seg); CE.app.Tree.invalidate(dir.path); CE.app.Tree.nodes.set(n.path, n); }
      else if (n.kind !== 'directory') throw new Error(`"${cur}" is a file, not a folder.`);
      dir = n;
    }
    return dir;
  }
  function openDoc(path) {
    for (const d of CE.app.docs.values()) if (d.model && d.path === path && !(d.node && d.node.external)) return d;
    return null;
  }
  async function readText(path) {
    const d = openDoc(path);
    if (d) return d.model.getValue();
    const n = await resolve(path, true);
    if (n.kind !== 'file') throw new Error(`"${path}" is a folder.`);
    return CE.fs.readFile(n);
  }
  function refreshTree(...paths) {
    for (const p of paths) CE.app.Tree.invalidate(p);
    CE.app.Index.invalidate();
    CE.app.Tree.render();
  }
  function notify(verb, path) {
    const who = (M.client && (M.client.title || M.client.name)) || 'AI';
    CE.toast(`${esc(who)} ${verb} <b>${esc(path)}</b>`, '', 2500);
  }
  function guardWritable() {
    if (CE.fs.readOnly) throw new Error('The editor opened this folder read-only (browser without folder access). Use the desktop app.');
  }

  async function writeText(path, content) {
    guardWritable();
    const d = openDoc(path);
    if (d) {
      d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: content }], () => null);
      const ok = await CE.app.saveDoc(d, { silent: true, noFormat: true });
      if (!ok) throw new Error('Could not save ' + path);
      return { created: false };
    }
    let n = await resolve(path, false);
    let created = false;
    if (!n) {
      const dir = await ensureDir(parentOf(path));
      n = await CE.fs.createFile(dir, baseOf(path));
      created = true;
      refreshTree(dir.path);
    } else if (n.kind !== 'file') throw new Error(`"${path}" is a folder.`);
    await CE.fs.writeFile(n, content);
    return { created };
  }

  // ---------------- tools ----------------
  const SKIP = new Set(['node_modules', '.git', '_Index']);
  function globToRe(g) {
    return new RegExp('(^|/)' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '§').replace(/\*/g, '[^/]*').replace(/§/g, '.*').replace(/\?/g, '[^/]') + '$', 'i');
  }

  const tools = {
    async get_workspace() {
      if (!CE.fs || !CE.fs.root) return { folderOpen: false, message: 'No folder is open. Ask the user to open their project folder.' };
      const files = await CE.app.Index.get();
      const R = CE.Rojo;
      const ad = CE.app.activeDoc();
      return {
        folderOpen: true, name: CE.fs.root.name, path: CE.fs.root.abs || null,
        fileCount: files.length,
        projectType: { rojoProjects: R ? R.projects : [], robloxTs: R ? R.isRbxts : false, robloxTsTypes: CE.rbxtsState ? CE.rbxtsState.mode : null },
        openTabs: CE.app.tabOrder.map(k => CE.app.docs.get(k)).filter(d => d && (d.path || d.kind === 'untitled')).map(d => ({ path: d.path || d.name, unsaved: CE.app.isDirty(d) })),
        activeFile: ad ? (ad.path || ad.name) : null,
        rojo: R ? R.status() : null,
        conventions: 'Rojo: *.server.luau = Script, *.client.luau = LocalScript, *.luau = ModuleScript, init.luau turns its folder into that script.'
      };
    },

    async list_files({ path, pattern, recursive }) {
      const base = norm(path || '');
      const dir = await resolve(base, true);
      if (dir.kind !== 'directory') throw new Error(`"${base}" is a file.`);
      const out = [];
      const re = pattern ? (/[*?]/.test(pattern) ? globToRe(pattern.replace(/\\/g, '/')) : null) : null;
      const walk = async (d, depth) => {
        const kids = await CE.app.Tree.list(d);
        for (const k of kids) {
          if (out.length >= 3000) return;
          const match = !pattern || (re ? re.test(k.path) : k.path.toLowerCase().includes(String(pattern).toLowerCase()));
          if (k.kind === 'directory') {
            if (!pattern) out.push(k.path + '/');
            if (recursive !== false && !SKIP.has(k.name)) await walk(k, depth + 1);
          } else if (match) out.push(k.path);
        }
      };
      await walk(dir, 0);
      return out.length ? out.join('\n') + (out.length >= 3000 ? '\n… (truncated at 3000 entries)' : '') : '(no files)';
    },

    async read_file({ path, start_line, end_line }) {
      const p = norm(path);
      const ext = CE.app.extOf(p);
      if (CE.app.BINARY_EXT.has(ext) || CE.app.IMAGE_EXT.has(ext)) throw new Error(`"${p}" is a binary file.`);
      const text = await readText(p);
      const lines = text.split(/\r?\n/);
      const s = Math.max(1, start_line || 1), e = Math.min(lines.length, end_line || lines.length);
      const width = String(e).length;
      const body = lines.slice(s - 1, e).map((l, i) => String(s + i).padStart(width, ' ') + '\t' + l).join('\n');
      const d = openDoc(p);
      return `${p} (${lines.length} lines${d && CE.app.isDirty(d) ? ', has unsaved changes in the editor' : ''}${s > 1 || e < lines.length ? `, showing ${s}-${e}` : ''}) — each line is prefixed with its number and a tab:\n${body}`;
    },

    async write_file({ path, content }) {
      const p = norm(path);
      if (!p) throw new Error('A file path is required.');
      const r = await writeText(p, String(content));
      notify(r.created ? 'created' : 'wrote', p);
      return `${r.created ? 'Created' : 'Wrote'} ${p} (${String(content).split('\n').length} lines).`;
    },

    async edit_file({ path, old_text, new_text, replace_all }) {
      const p = norm(path);
      guardWritable();
      const text = await readText(p);
      let find = String(old_text);
      if (!find) throw new Error('old_text is empty.');
      let count = text.split(find).length - 1;
      if (count === 0 && text.includes('\r\n')) { const alt = find.replace(/\r?\n/g, '\r\n'); if (text.includes(alt)) { find = alt; count = text.split(find).length - 1; } }
      if (count === 0) {
        const loose = text.replace(/[ \t]+/g, ' ').includes(find.replace(/[ \t]+/g, ' '));
        throw new Error(`old_text was not found in ${p}.` + (loose ? ' It matches if spaces/tabs are ignored — copy the exact indentation from read_file (tabs vs spaces).' : ' Read the file again to get the current text.'));
      }
      if (count > 1 && !replace_all) throw new Error(`old_text appears ${count} times in ${p}. Add more surrounding context so it is unique, or set replace_all.`);
      const replacement = String(new_text);
      const d = openDoc(p);
      const firstLine = text.slice(0, text.indexOf(find)).split('\n').length;
      if (d) {
        const m = d.model;
        const edits = [];
        let from = 0, idx;
        while ((idx = text.indexOf(find, from)) >= 0) {
          const a = m.getPositionAt(idx), b = m.getPositionAt(idx + find.length);
          edits.push({ range: new CE.monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: replacement });
          from = idx + find.length;
          if (!replace_all) break;
        }
        m.pushEditOperations([], edits, () => null);
        const ok = await CE.app.saveDoc(d, { silent: true, noFormat: true });
        if (!ok) throw new Error('Could not save ' + p);
      } else {
        const out = replace_all ? text.split(find).join(replacement) : text.replace(find, () => replacement);
        await writeText(p, out);
      }
      notify('edited', p);
      return `Edited ${p}: replaced ${replace_all ? count : 1} occurrence${(replace_all ? count : 1) === 1 ? '' : 's'} (first at line ${firstLine}).`;
    },

    async delete_path({ path }) {
      const p = norm(path);
      if (!p) throw new Error('Refusing to delete the whole project folder.');
      guardWritable();
      const n = await resolve(p, true);
      await CE.fs.remove(n);
      for (const d of Array.from(CE.app.docs.values())) {
        if (d.path && (d.path === p || d.path.startsWith(p + '/')) && !(d.node && d.node.external)) await CE.app.closeDoc(d.key, { force: true });
      }
      for (const k of Array.from(CE.app.Tree.nodes.keys())) if (k === p || k.startsWith(p + '/')) CE.app.Tree.nodes.delete(k);
      refreshTree(parentOf(p));
      notify('deleted', p);
      return `Deleted ${p}${CE.fs.kind === 'native' ? ' (moved to the Recycle Bin)' : ''}.`;
    },

    async rename_path({ path, new_name }) {
      const p = norm(path);
      guardWritable();
      if (!new_name || /[\\/:*?"<>|]/.test(new_name)) throw new Error('new_name must be a plain file or folder name.');
      const n = await resolve(p, true);
      const parent = (await resolve(parentOf(p), true));
      const renamed = await CE.fs.rename(n, parent, new_name);
      await CE.app.onPathRenamed(n, renamed);
      CE.app.Tree.nodes.delete(p);
      refreshTree(parent.path);
      notify('renamed', p + ' → ' + new_name);
      return `Renamed ${p} to ${renamed.path}.`;
    },

    async search({ query, regex, case_sensitive, include, max_results }) {
      requireRoot();
      let re;
      try { re = new RegExp(regex ? query : String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g' + (case_sensitive ? '' : 'i')); }
      catch (e) { throw new Error('Invalid regular expression: ' + e.message); }
      const inc = String(include || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const max = Math.min(2000, max_results || 200);
      const files = await CE.app.Index.get();
      const out = [];
      let fileHits = 0;
      for (const f of files) {
        if (out.length >= max) break;
        if (CE.app.BINARY_EXT.has(CE.app.extOf(f.name)) || CE.app.IMAGE_EXT.has(CE.app.extOf(f.name))) continue;
        if (inc.length && !inc.some(i => f.path.toLowerCase().includes(i))) continue;
        let text;
        try { text = await readText(f.path); } catch (e) { continue; }
        if (text.length > 3e6 || text.indexOf('\u0000') >= 0) continue;
        const lines = text.split(/\r?\n/);
        let hit = false;
        for (let i = 0; i < lines.length && out.length < max; i++) {
          re.lastIndex = 0;
          if (re.test(lines[i])) { out.push(`${f.path}:${i + 1}: ${lines[i].trim().slice(0, 240)}`); hit = true; }
        }
        if (hit) fileHits++;
      }
      return out.length ? `${out.length}${out.length >= max ? '+' : ''} matches in ${fileHits} files:\n` + out.join('\n') : 'No matches.';
    },

    async get_diagnostics({ path }) {
      requireRoot();
      const monaco = CE.monaco;
      const want = path ? norm(path) : null;
      const results = [];
      const seen = new Set();
      const sev = (s) => (s >= 8 ? 'error' : s >= 4 ? 'warning' : 'info');
      for (const m of monaco.editor.getModelMarkers({})) {
        if (m.severity < 4) continue;
        const uri = m.resource.toString();
        if (!uri.startsWith('file:///')) continue;
        const p = decodeURIComponent(uri.slice(8));
        if (want && p !== want) continue;
        seen.add(p);
        results.push({ path: p, line: m.startLineNumber, column: m.startColumn, severity: sev(m.severity), message: m.message, source: m.source || m.owner });
      }
      // Luau files that are not open: check them directly
      const files = want ? [{ path: want, name: baseOf(want) }] : (await CE.app.Index.get()).filter(f => /\.luau?$/i.test(f.name)).slice(0, 800);
      for (const f of files) {
        if (seen.has(f.path) || !/\.luau?$/i.test(f.name) || openDoc(f.path)) continue;
        let text;
        try { text = await readText(f.path); } catch (e) { continue; }
        for (const d of CE.LuauCore.analyze(text).diagnostics) results.push({ path: f.path, line: d.line + 1, column: d.col + 1, severity: d.severity, message: d.message, source: 'luau' });
      }
      results.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
      if (!results.length) return want ? `No problems in ${want}.` : 'No problems found.';
      return results.map(r => `${r.path}:${r.line}:${r.column} ${r.severity}: ${r.message}${r.source ? ' [' + r.source + ']' : ''}`).join('\n');
    },

    async get_type_info({ path, line, column }) {
      const p = norm(path);
      if (!/\.luau?$/i.test(p)) throw new Error('Type info is available for .lua / .luau files.');
      const text = await readText(p);
      const a = CE.LuauTypes.analyze(text);
      const h = a.hoverAt(line - 1, column - 1);
      if (!h) return 'No type information at that position.';
      return h.text + (h.doc ? '\n' + h.doc : '');
    },

    async get_editor_state() {
      const ad = CE.app.activeDoc();
      const ed = CE.editor;
      const state = {
        activeFile: ad ? (ad.path || ad.name) : null,
        openTabs: CE.app.tabOrder.map(k => CE.app.docs.get(k)).filter(Boolean).map(d => ({ path: d.path || d.name, kind: d.kind, unsaved: CE.app.isDirty(d) }))
      };
      if (ad && ad.model && ed.getModel() === ad.model) {
        const pos = ed.getPosition(), sel = ed.getSelection();
        state.language = ad.model.getLanguageId();
        state.cursor = { line: pos.lineNumber, column: pos.column };
        if (sel && !sel.isEmpty()) {
          state.selection = { startLine: sel.startLineNumber, startColumn: sel.startColumn, endLine: sel.endLineNumber, endColumn: sel.endColumn };
          state.selectedText = ad.model.getValueInRange(sel).slice(0, 20000);
        }
        state.unsaved = CE.app.isDirty(ad);
      }
      return state;
    },

    async open_in_editor({ path, line, column }) {
      const p = norm(path);
      const n = await resolve(p, true);
      await CE.app.openNode(n, line ? { reveal: { line, col: column || 1 } } : {});
      return `Opened ${p}${line ? ' at line ' + line : ''}.`;
    },

    async format_file({ path }) {
      const p = norm(path);
      guardWritable();
      let d = openDoc(p);
      if (!d && /\.luau?$/i.test(p)) {
        const text = await readText(p);
        const out = CE.LuauCore.format(text, CE.settings.insertSpaces ? ' '.repeat(+CE.settings.tabSize) : '\t');
        if (out !== text) await writeText(p, out);
        return out === text ? `${p} was already formatted.` : `Formatted ${p}.`;
      }
      if (!d) { await CE.app.openNode(await resolve(p, true)); d = openDoc(p); }
      if (!d) throw new Error('Could not open ' + p);
      if (CE.app.activeKey !== d.key) CE.app.activate(d.key, false);
      await CE.app.formatModel(d.model);
      await CE.app.saveDoc(d, { silent: true, noFormat: true });
      notify('formatted', p);
      return `Formatted ${p}.`;
    },

    async rojo_status() { requireRoot(); await CE.Rojo.refresh(); return CE.Rojo.status(); },
    async git_status() { requireRoot(); return CE.Git.api.status(); },
    async git_diff({ path, staged }) { requireRoot(); return CE.Git.api.diff(path ? norm(path) : null, !!staged); },
    async git_log({ max_count }) { requireRoot(); return CE.Git.api.log(max_count); },
    async git_commit({ message, stage_all }) { requireRoot(); return CE.Git.api.commit(message, !!stage_all); },
    async rojo_serve({ project, port }) { requireRoot(); return CE.Rojo.start({ project, port }); },
    async rojo_stop() { return CE.Rojo.stop(); },
    async rojo_build({ output, project }) {
      const out = norm(output);
      if (!/\.(rbxl|rbxlx|rbxm|rbxmx)$/i.test(out)) throw new Error('output must end in .rbxl, .rbxlx, .rbxm or .rbxmx');
      const dir = parentOf(out);
      if (dir) await ensureDir(dir);
      const abs = CE.fs.root.abs.replace(/[\\/]+$/, '') + '/' + out;
      const log = await CE.Rojo.build(CE.fs.root.abs.includes('\\') ? abs.replace(/\//g, '\\') : abs, project ? norm(project) : null);
      return `Built ${out}.\n${log}`;
    },
    async rojo_get_logs({ max_lines }) {
      const n = Math.min(1000, max_lines || 100);
      const lines = CE.Rojo.logs.slice(-n).map(l => l.t);
      return lines.length ? lines.join('\n') : '(no output yet)';
    }
  };
  M.tools = tools;

  async function handleCall({ id, name, args }) {
    M.calls++;
    M.lastActivity = Date.now();
    pulse();
    try {
      const fn = tools[name];
      if (!fn) throw new Error('Unknown tool ' + name);
      const result = await fn(args || {});
      window.nativeMCP.reply({ id, ok: true, result });
    } catch (e) {
      window.nativeMCP.reply({ id, ok: false, error: (e && e.message) || String(e) });
    }
  }

  // ---------------- status bar ----------------
  let pulseTimer = null;
  function pulse() {
    const el = document.getElementById('sb-mcp');
    if (!el) return;
    el.classList.add('active');
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => el.classList.remove('active'), 1500);
    renderStatus();
  }
  function renderStatus() {
    const el = document.getElementById('sb-mcp');
    if (!el) return;
    if (!M.available || !M.info || !M.info.enabled) { el.innerHTML = ''; return; }
    const ok = M.info.running;
    el.innerHTML = `<span class="dot" style="background:${ok ? (M.client ? '#3fb950' : '#8a8a8a') : '#f14c4c'}"></span>MCP${M.client ? ' · ' + esc(M.client.title || M.client.name || 'connected') : ''}`;
    el.title = ok ? (M.client ? `${M.client.title || M.client.name} is connected (${M.calls} tool calls this session)` : `MCP server running on ${M.info.url} — waiting for an AI app to connect`) : ('MCP server not running: ' + (M.info.error || ''));
  }

  // ---------------- settings panel ----------------
  function claudeCodeCmd(i) { return `claude mcp add --transport http umbra ${i.url} --header "Authorization: Bearer ${i.token}"`; }
  function claudeDesktopJson(i) {
    return JSON.stringify({ mcpServers: { 'umbra': { command: i.electronPath, args: [i.bridgePath], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2);
  }
  async function renderSettings(container) {
    if (!M.available) {
      container.innerHTML = `<div class="mcp-box"><b>The MCP server runs in the desktop app.</b><p class="muted">Open the editor with <b>Start Umbra.bat</b>, then come back here to connect Claude.</p></div>`;
      return;
    }
    try { M.info = await window.nativeMCP.info(); } catch (e) { container.textContent = 'Could not read MCP status: ' + e.message; return; }
    const i = M.info;
    const code = (id, text) => `<div class="mcp-code"><pre id="${id}">${esc(text)}</pre><button class="btn tiny" data-copy="${id}">Copy</button></div>`;
    container.innerHTML = `<div class="mcp-box">
      <div class="mcp-top">
        <div><div class="t">MCP Server</div><div class="d">Lets AI apps like Claude Code and Claude Desktop read and edit files in your open project, see errors and types, open files for you, and run Rojo.</div></div>
        <button class="switch${i.enabled ? ' on' : ''}" id="mcp-enabled" role="switch" aria-checked="${i.enabled}"></button>
      </div>
      <div class="mcp-status ${i.running ? 'ok' : i.enabled ? 'bad' : ''}">${i.running ? `● Running at <code>${esc(i.url)}</code> (only reachable from this computer)` : i.enabled ? '● Not running: ' + esc(i.error || 'starting…') : '○ Turned off'}${M.client ? ` · connected: <b>${esc(M.client.title || M.client.name)}</b>` : ''}</div>
      <div class="mcp-row"><label>Port</label><input class="field" id="mcp-port" type="number" min="1024" max="65535" value="${i.port}" style="width:100px"><button class="btn" id="mcp-port-save">Apply</button></div>
      ${i.enabled ? `
      <h4>Claude Code</h4>
      <p class="muted">Run this once in a terminal:</p>
      ${code('mcp-cc', claudeCodeCmd(i))}
      <h4>Claude Desktop</h4>
      <p class="muted">In Claude Desktop open <b>Settings → Developer → Edit Config</b>, add this to <code>claude_desktop_config.json</code> (merge the <code>"umbra"</code> entry into any existing <code>mcpServers</code>), save, and restart Claude Desktop:</p>
      ${code('mcp-cd', claudeDesktopJson(i))}
      <h4>Other apps (Cursor, VS Code, …)</h4>
      <p class="muted">Use a Streamable HTTP server with this URL and header:</p>
      ${code('mcp-other', `URL:    ${i.url}\nHeader: Authorization: Bearer ${i.token}`)}
      <div class="mcp-row"><button class="btn" id="mcp-newtoken">New Token</button><span class="muted small">Replaces the token; apps you already connected will need the new command.</span></div>
      <details class="mcp-tools"><summary>What AI apps can do (${Object.keys(tools).length} tools)</summary><ul>
        <li>See the open project, tabs and what you have selected</li><li>List, read, search, create, edit, rename and delete files (deletes go to the Recycle Bin)</li>
        <li>Get errors (Luau checks, roblox-ts type errors) and Luau type info</li><li>Open files in the editor, format files</li>
        <li>Start/stop Rojo, build place files, read Rojo / roblox-ts output</li></ul>
        <p class="muted small">Edits to files you have open show up immediately and can be undone with Ctrl+Z. A notification appears for each change.</p></details>` : ''}
    </div>`;
    container.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => {
      const t = container.querySelector('#' + b.dataset.copy).textContent;
      navigator.clipboard.writeText(t).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); });
    });
    container.querySelector('#mcp-enabled').onclick = async () => { M.info = await window.nativeMCP.configure({ enabled: !i.enabled }); renderStatus(); renderSettings(container); };
    container.querySelector('#mcp-port-save').onclick = async () => {
      const port = +container.querySelector('#mcp-port').value;
      if (!(port > 1023 && port < 65536)) { CE.toast('Pick a port between 1024 and 65535.', 'error'); return; }
      M.info = await window.nativeMCP.configure({ port });
      renderStatus(); renderSettings(container);
      if (M.info.running) CE.toast('MCP server moved to port ' + port + '. Update the setup command in your AI app.', '', 6000);
    };
    const nt = container.querySelector('#mcp-newtoken');
    if (nt) nt.onclick = async () => {
      const ok = await CE.modal({ title: 'Create a new MCP token?', message: 'Apps you already connected will stop working until you give them the new setup command.', buttons: [{ label: 'Cancel', value: false }, { label: 'New Token', value: true, primary: true }] });
      if (!ok) return;
      M.info = await window.nativeMCP.regenerateToken();
      renderSettings(container);
    };
  }
  CE.renderMcpSettings = renderSettings;

  // ---------------- wiring ----------------
  CE.on('ready', async () => {
    const sb = document.getElementById('sb-mcp');
    if (sb) sb.onclick = () => { CE.runCommand('settings.open'); setTimeout(() => { const el = document.getElementById('mcp-settings'); if (el) el.scrollIntoView({ block: 'start' }); }, 50); };
    CE.app.cmd('mcp.settings', 'Connect AI Apps (MCP Settings)', null, () => sb && sb.onclick(), { category: 'AI' });
    if (!M.available) return;
    window.nativeMCP.onCall(handleCall);
    window.nativeMCP.onActivity((a) => {
      if (a.type === 'connect') { M.client = a.client || { name: 'AI app' }; renderStatus(); }
    });
    try { M.info = await window.nativeMCP.info(); } catch (e) { /* */ }
    renderStatus();
  });
})();
