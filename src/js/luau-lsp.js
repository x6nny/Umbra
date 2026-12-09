/*
 * luau-lsp client: when Settings → Languages → "Luau: Language Engine" is luau-lsp (or the
 * new type solver is on), Luau completion, hover, signature help, go-to-definition and type
 * errors come from the official Luau language server instead of Umbra's built-in engine.
 *
 * The desktop app's main process (electron/luau-lsp.js) downloads and runs the server; this file
 * speaks the Language Server Protocol to it. The built-in providers in luau.js ask
 * CE.LuauLsp.serves(model) first and fall back to the built-in engine whenever the server is
 * not running, is still starting, or doesn't answer in time.
 */
(function () {
  'use strict';
  const N = () => window.nativeLsp;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TIMEOUT = { 'textDocument/completion': 4000, 'completionItem/resolve': 2500, 'textDocument/hover': 3000, 'textDocument/signatureHelp': 2500, 'textDocument/definition': 5000, initialize: 60000 };

  const L = {
    available: !!window.nativeLsp,
    status: 'off',        // off | starting | installing | ready | error | stopped
    detail: '',
    info: null,           // what the main process reported on start (version, project, newSolver…)
    progress: '',
    capabilities: null,
    log: []
  };
  CE.LuauLsp = L;

  let seq = 0, session = 0, root = null, rootUri = null;
  const pending = new Map();      // id -> {resolve, reject, timer}
  const docs = new Map();         // uri -> {model, version, timer, subs}
  const diags = new Map();        // normalized uri -> lsp diagnostics
  let restartTimer = null, crashes = 0;

  const S = () => CE.settings || {};
  L.wanted = () => L.available && (S().luauEngine === 'luau-lsp' || !!S().luauNewSolver);
  L.ready = () => L.status === 'ready';

  // ---------- URIs ----------
  // VS Code style (the form luau-lsp is tested with): file:///c%3A/Users/me/a.luau
  function fileUri(abs) {
    let p = String(abs).replace(/\\/g, '/');
    let drive = '';
    const m = /^([A-Za-z]):(.*)$/.exec(p);
    if (m) { drive = '/' + m[1].toLowerCase() + '%3A'; p = m[2]; }
    if (!p.startsWith('/')) p = '/' + p;
    return 'file://' + drive + p.split('/').map(encodeURIComponent).join('/');
  }
  /** Comparable form of any file URI the server sends back. */
  function normUri(u) {
    let p;
    try { p = decodeURIComponent(String(u).replace(/^file:\/\//i, '')); } catch (e) { p = String(u); }
    p = p.replace(/\\/g, '/').replace(/^\/?([A-Za-z]):/, (_, d) => '/' + d.toLowerCase() + ':');
    return /^\/[a-z]:/.test(p) ? p.toLowerCase() : p;
  }
  const rootAbs = () => (CE.fs && CE.fs.root && CE.fs.root.abs) ? CE.fs.root.abs.replace(/[\\/]+$/, '') : null;
  /** Only real project files go to the server (not untitled or external files). */
  function uriOfModel(model) {
    if (!root || !model || model.isDisposed() || model.getLanguageId() !== 'luau' || model.uri.scheme !== 'file') return null;
    return fileUri(root + model.uri.path);
  }
  /** Server URI -> project-relative path (null for files outside the open folder). */
  function plain(u) {
    let p;
    try { p = decodeURIComponent(String(u).replace(/^file:\/\//i, '')); } catch (e) { p = String(u); }
    p = p.replace(/\\/g, '/').replace(/^\/?([A-Za-z]):/, (_, d) => '/' + d.toLowerCase() + ':');
    return p.replace(/\/+$/, '');
  }
  function relPath(uri) {
    if (!root) return null;
    const p = plain(uri), r = plain(fileUri(root));
    const win = /^\/[a-z]:/.test(r);
    if (!(win ? p.toLowerCase() : p).startsWith((win ? r.toLowerCase() : r) + '/')) return null;
    return p.slice(r.length + 1);
  }
  L.fileUri = fileUri;

  // ---------- JSON-RPC ----------
  function sendRaw(msg) { if (N()) N().send(msg); }
  function notify(method, params) { sendRaw({ jsonrpc: '2.0', method, params }); }
  function request(method, params) {
    const id = ++seq;
    const my = session;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        if (method !== 'initialize') sendRaw({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } });
        reject(new Error(method + ' timed out'));
      }, TIMEOUT[method] || 5000);
      pending.set(id, { resolve: (v) => { if (my === session) resolve(v); else reject(new Error('restarted')); }, reject, timer });
      sendRaw({ jsonrpc: '2.0', id, method, params });
    });
  }
  L.request = request;

  function config() {
    return {
      'luau-lsp': {
        platform: { type: 'roblox' },
        types: { roblox: true, roblox_security_level: 'PluginSecurity' },
        sourcemap: { enabled: true, autogenerate: false, rojoProjectFile: (L.info && L.info.project) || 'default.project.json', sourcemapFile: 'sourcemap.json', includeNonScripts: true },
        diagnostics: { includeDependents: true, workspace: false, strictDatamodelTypes: false },
        completion: { enabled: true, autocompleteEnd: false, addParentheses: true, addTabstopAfterParentheses: true, fillCallArguments: true, suggestImports: false, imports: { enabled: false }, showPropertiesOnMethodCall: false, enableFragmentAutocomplete: false },
        hover: { enabled: true, showTableKinds: false, multilineFunctionDefinitions: false, strictDatamodelTypes: true, includeStringLength: true },
        signatureHelp: { enabled: true },
        inlayHints: { parameterNames: 'none', variableTypes: false, parameterTypes: false, functionReturnTypes: false },
        require: { mode: 'relativeToFile', directoryAliases: {}, fileAliases: {} },
        index: { enabled: true, maxFiles: 10000 },
        ignoreGlobs: ['**/_Index/**'],
        fflags: { enableByDefault: false, enableNewSolver: !!S().luauNewSolver, sync: true, override: {} }
      }
    };
  }
  function configFor(section) {
    if (!section) return config();
    let v = config();
    for (const k of String(section).split('.')) { v = v && typeof v === 'object' ? v[k] : undefined; }
    return v === undefined ? null : v;
  }

  function onServerRequest(msg) {
    let result = null, error = null;
    switch (msg.method) {
      case 'workspace/configuration': result = ((msg.params && msg.params.items) || []).map(it => configFor(it.section)); break;
      case 'workspace/workspaceFolders': result = rootUri ? [{ uri: rootUri, name: (CE.fs.root && CE.fs.root.name) || 'workspace' }] : null; break;
      case 'client/registerCapability': case 'client/unregisterCapability': case 'window/workDoneProgress/create': case 'window/showMessageRequest': result = null; break;
      case 'workspace/applyEdit': result = { applied: false }; break;
      case 'workspace/diagnostic/refresh': case 'workspace/semanticTokens/refresh': case 'workspace/inlayHint/refresh': result = null; break;
      default: error = { code: -32601, message: 'Unhandled method ' + msg.method };
    }
    sendRaw(error ? { jsonrpc: '2.0', id: msg.id, error } : { jsonrpc: '2.0', id: msg.id, result });
  }

  function onMessage(msg) {
    if (!msg) return;
    if (msg.id != null && msg.method) return onServerRequest(msg);
    if (msg.id != null) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id); clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'luau-lsp error')); else p.resolve(msg.result);
      return;
    }
    switch (msg.method) {
      case 'textDocument/publishDiagnostics': {
        const uri = msg.params.uri;
        diags.set(normUri(uri), msg.params.diagnostics || []);
        const d = findDoc(uri);
        if (d) applyDiagnostics(d.model, msg.params.diagnostics || []);
        break;
      }
      case 'window/logMessage': addLog(msg.params.message); break;
      case 'window/showMessage':
        addLog(msg.params.message);
        if (msg.params.type === 1 && CE.toast) CE.toast('luau-lsp: ' + esc(msg.params.message), 'error', 7000);
        break;
      case '$/progress': {
        const v = msg.params && msg.params.value;
        if (!v) break;
        if (v.kind === 'end') L.progress = '';
        else L.progress = [v.title, v.message, v.percentage != null ? v.percentage + '%' : ''].filter(Boolean).join(' ');
        render();
        break;
      }
    }
  }

  function addLog(line) {
    for (const l of String(line).split(/\r?\n/)) if (l.trim()) L.log.push(l);
    while (L.log.length > 800) L.log.shift();
  }

  // ---------- documents ----------
  function findDoc(uri) {
    const n = normUri(uri);
    for (const [u, d] of docs) if (normUri(u) === n) return d;
    return null;
  }
  function openModel(model) {
    if (!L.ready()) return;
    const uri = uriOfModel(model);
    if (!uri || docs.has(uri)) return;
    const d = { uri, model, version: 1, timer: null };
    docs.set(uri, d);
    d.subs = [
      model.onDidChangeContent(() => { clearTimeout(d.timer); d.timer = setTimeout(() => flush(d), 180); }),
      model.onDidChangeLanguage ? model.onDidChangeLanguage(() => { closeModel(model); openModel(model); }) : null
    ].filter(Boolean);
    d.sent = model.getVersionId();
    notify('textDocument/didOpen', { textDocument: { uri, languageId: 'luau', version: d.version, text: model.getValue() } });
    // built-in syntax checks would duplicate the server's errors
    try { monaco.editor.setModelMarkers(model, 'luau', []); } catch (e) { /* */ }
    const known = diags.get(normUri(uri));
    if (known) applyDiagnostics(model, known);
  }
  function flush(d) {
    clearTimeout(d.timer); d.timer = null;
    if (d.model.isDisposed() || d.sent === d.model.getVersionId()) return;
    d.sent = d.model.getVersionId();
    notify('textDocument/didChange', { textDocument: { uri: d.uri, version: ++d.version }, contentChanges: [{ text: d.model.getValue() }] });
  }
  function closeModel(model) {
    for (const [uri, d] of docs) {
      if (d.model !== model) continue;
      clearTimeout(d.timer);
      (d.subs || []).forEach(s => s.dispose());
      docs.delete(uri);
      if (L.ready()) notify('textDocument/didClose', { textDocument: { uri } });
      try { if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'luau-lsp', []); } catch (e) { /* */ }
    }
  }
  function syncFor(model) {
    if (!L.ready()) return null;
    let uri = uriOfModel(model);
    if (!uri) return null;
    if (!docs.has(uri)) openModel(model);
    const d = docs.get(uri);
    if (d) flush(d);
    return d;
  }
  /** True when the language server should answer for this model (luau.js checks this first). */
  L.serves = (model) => L.ready() && !!uriOfModel(model);

  // ---------- diagnostics ----------
  function applyDiagnostics(model, list) {
    if (!model || model.isDisposed()) return;
    const sev = monaco.MarkerSeverity || { Error: 8, Warning: 4, Info: 2, Hint: 1 };
    const SEV = { 1: sev.Error, 2: sev.Warning, 3: sev.Info, 4: sev.Hint };
    monaco.editor.setModelMarkers(model, 'luau-lsp', list.map(d => ({
      severity: SEV[d.severity] || sev.Error,
      message: d.message,
      code: d.code != null ? String(d.code) : undefined,
      source: d.source || 'luau-lsp',
      startLineNumber: d.range.start.line + 1, startColumn: d.range.start.character + 1,
      endLineNumber: d.range.end.line + 1, endColumn: Math.max(d.range.end.character + 1, d.range.start.line === d.range.end.line ? d.range.start.character + 2 : 1),
      tags: d.tags
    })));
  }

  // ---------- conversions ----------
  const pos = (p) => ({ line: p.lineNumber - 1, character: p.column - 1 });
  const range = (r) => r && ({ startLineNumber: r.start.line + 1, startColumn: r.start.character + 1, endLineNumber: r.end.line + 1, endColumn: r.end.character + 1 });
  function md(x) {
    if (x == null) return '';
    if (typeof x === 'string') return x;
    if (Array.isArray(x)) return x.map(md).filter(Boolean).join('\n\n');
    if (x.language != null) return '```' + (x.language || 'luau') + '\n' + x.value + '\n```';
    if (x.kind === 'plaintext') return String(x.value).replace(/[\\`*_{}[\]()#+\-.!<>]/g, '\\$&');
    return x.value || '';
  }
  const KIND = ['Text', 'Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];

  function toItem(it, model, position, wordRange) {
    const K = monaco.languages.CompletionItemKind;
    const te = it.textEdit;
    let r = wordRange;
    if (te && te.range) r = range(te.range);
    else if (te && te.insert) r = { insert: range(te.insert), replace: range(te.replace) };
    const item = {
      label: it.labelDetails ? { label: it.label, detail: it.labelDetails.detail, description: it.labelDetails.description } : it.label,
      kind: K[KIND[it.kind] || 'Text'] != null ? K[KIND[it.kind] || 'Text'] : K.Text,
      detail: it.detail,
      documentation: it.documentation ? { value: md(it.documentation) } : undefined,
      insertText: te ? te.newText : (it.insertText != null ? it.insertText : it.label),
      range: r,
      sortText: it.sortText, filterText: it.filterText, preselect: it.preselect,
      commitCharacters: it.commitCharacters
    };
    if (it.insertTextFormat === 2) item.insertTextRules = (monaco.languages.CompletionItemInsertTextRule || {}).InsertAsSnippet || 4;
    if (it.deprecated || (it.tags && it.tags.includes(1))) item.tags = [(monaco.languages.CompletionItemTag || {}).Deprecated || 1];
    if (it.additionalTextEdits && it.additionalTextEdits.length) item.additionalTextEdits = it.additionalTextEdits.map(e => ({ range: range(e.range), text: e.newText }));
    if (it.command && it.command.command === 'editor.action.triggerParameterHints') item.command = { id: 'editor.action.triggerParameterHints', title: '' };
    if (it.command && it.command.command === 'editor.action.triggerSuggest') item.command = { id: 'editor.action.triggerSuggest', title: '' };
    item.__lsp = { raw: it, session };
    return item;
  }

  L.completion = async function (model, position, context) {
    const d = syncFor(model);
    if (!d) return null;
    const trig = context && context.triggerKind === 1 && context.triggerCharacter;
    const res = await request('textDocument/completion', {
      textDocument: { uri: d.uri }, position: pos(position),
      context: trig ? { triggerKind: 2, triggerCharacter: context.triggerCharacter } : { triggerKind: context && context.triggerKind === 2 ? 3 : 1 }
    });
    if (!res) return null;
    const list = Array.isArray(res) ? res : (res.items || []);
    const w = model.getWordUntilPosition(position);
    const wordRange = { startLineNumber: position.lineNumber, startColumn: w.startColumn, endLineNumber: position.lineNumber, endColumn: w.endColumn };
    return { suggestions: list.map(it => toItem(it, model, position, wordRange)), incomplete: !Array.isArray(res) && !!res.isIncomplete };
  };
  L.resolveCompletion = async function (item) {
    const meta = item && item.__lsp;
    if (!meta || meta.session !== session || !L.ready() || !(L.capabilities && L.capabilities.completionProvider && L.capabilities.completionProvider.resolveProvider)) return item;
    try {
      const r = await request('completionItem/resolve', meta.raw);
      if (r) {
        if (r.documentation) item.documentation = { value: md(r.documentation) };
        if (r.detail) item.detail = r.detail;
        if (r.additionalTextEdits && r.additionalTextEdits.length) item.additionalTextEdits = r.additionalTextEdits.map(e => ({ range: range(e.range), text: e.newText }));
      }
    } catch (e) { /* keep what we have */ }
    return item;
  };
  L.hover = async function (model, position) {
    const d = syncFor(model);
    if (!d) return null;
    const r = await request('textDocument/hover', { textDocument: { uri: d.uri }, position: pos(position) });
    if (!r || !r.contents) return null;
    const value = md(r.contents);
    if (!value.trim()) return null;
    return { contents: [{ value }], range: range(r.range) };
  };
  L.signature = async function (model, position, context) {
    const d = syncFor(model);
    if (!d) return null;
    const ctx = context ? {
      triggerKind: context.triggerKind === 2 ? 2 : context.triggerKind === 3 ? 3 : 1,
      triggerCharacter: context.triggerCharacter, isRetrigger: !!context.isRetrigger
    } : { triggerKind: 1, isRetrigger: false };
    const r = await request('textDocument/signatureHelp', { textDocument: { uri: d.uri }, position: pos(position), context: ctx });
    if (!r || !r.signatures || !r.signatures.length) return null;
    return {
      value: {
        signatures: r.signatures.map(s => ({
          label: s.label,
          documentation: s.documentation ? { value: md(s.documentation) } : undefined,
          parameters: (s.parameters || []).map(p => ({ label: p.label, documentation: p.documentation ? { value: md(p.documentation) } : undefined })),
          activeParameter: s.activeParameter
        })),
        activeSignature: r.activeSignature || 0,
        activeParameter: r.activeParameter || 0
      },
      dispose() {}
    };
  };
  L.definition = async function (model, position) {
    const d = syncFor(model);
    if (!d) return null;
    let r = await request('textDocument/definition', { textDocument: { uri: d.uri }, position: pos(position) });
    if (!r) return null;
    if (!Array.isArray(r)) r = [r];
    const out = [];
    for (const loc of r) {
      const uri = loc.targetUri || loc.uri;
      const rg = range(loc.targetSelectionRange || loc.targetRange || loc.range);
      const rel = relPath(uri);
      if (rel == null || !rg) continue;
      out.push({ uri: monaco.Uri.file('/' + rel), range: rg });
    }
    return out;
  };

  // ---------- lifecycle ----------
  function setStatus(status, detail) {
    L.status = status;
    if (detail !== undefined) L.detail = detail;
    render();
    CE.emit && CE.emit('luau-lsp', L.status);
  }

  async function start() {
    clearTimeout(restartTimer);
    const my = ++session;
    reset();
    root = rootAbs();
    if (!L.wanted()) { if (L.status !== 'off') { try { await N().stop(); } catch (e) { /* */ } } setStatus('off', ''); afterStop(); return; }
    if (!root) { setStatus('stopped', 'Open a folder to start luau-lsp.'); return; }
    rootUri = fileUri(root);
    setStatus('starting', 'Starting luau-lsp…');
    let info;
    try {
      info = await N().start({ root, newSolver: !!S().luauNewSolver, customPath: S().luauLspPath || null, rojoPath: S().rojoPath || null, projectHint: projectOfActive() });
    } catch (e) {
      if (my === session) { setStatus('error', (e && e.message) || String(e)); afterStop(); }
      return;
    }
    if (my !== session || !info) return;
    L.info = info;
    rootUri = info.rootUri || rootUri;
    try {
      const res = await request('initialize', {
        processId: null,
        clientInfo: { name: 'Umbra' },
        locale: 'en-us',
        rootPath: root,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: (CE.fs.root && CE.fs.root.name) || 'workspace' }],
        capabilities: {
          workspace: { configuration: true, workspaceFolders: true, didChangeConfiguration: { dynamicRegistration: true }, didChangeWatchedFiles: { dynamicRegistration: true } },
          window: { workDoneProgress: true },
          textDocument: {
            synchronization: { dynamicRegistration: false, didSave: true, willSave: false },
            completion: {
              contextSupport: true,
              completionItem: { snippetSupport: true, commitCharactersSupport: true, documentationFormat: ['markdown', 'plaintext'], deprecatedSupport: true, preselectSupport: true, tagSupport: { valueSet: [1] }, insertReplaceSupport: true, labelDetailsSupport: true, resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] } },
              completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => i + 1) }
            },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            signatureHelp: { contextSupport: true, signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
            definition: { linkSupport: true },
            publishDiagnostics: { relatedInformation: false, versionSupport: false, tagSupport: { valueSet: [1, 2] } }
          }
        },
        initializationOptions: { fflags: info.fflags || {} }
      });
      if (my !== session) return;
      L.capabilities = (res && res.capabilities) || {};
      L.serverInfo = res && res.serverInfo;
      notify('initialized', {});
      notify('workspace/didChangeConfiguration', { settings: config() });
      crashes = 0;
      setStatus('ready', '');
      for (const m of monaco.editor.getModels()) openModel(m);
    } catch (e) {
      if (my !== session) return;
      setStatus('error', 'luau-lsp did not start: ' + ((e && e.message) || e));
      try { await N().stop(); } catch (e2) { /* */ }
      afterStop();
    }
  }
  L.start = start;
  L.restart = () => start();

  function reset() {
    for (const p of pending.values()) { clearTimeout(p.timer); try { p.reject(new Error('restarted')); } catch (e) { /* */ } }
    pending.clear();
    for (const d of docs.values()) { clearTimeout(d.timer); (d.subs || []).forEach(s => s.dispose()); try { if (!d.model.isDisposed()) monaco.editor.setModelMarkers(d.model, 'luau-lsp', []); } catch (e) { /* */ } }
    docs.clear(); diags.clear();
    L.capabilities = null; L.progress = '';
  }
  /** Back to the built-in engine: restore its syntax checks. */
  function afterStop() {
    if (!CE.app || !CE.luauValidate) return;
    for (const d of CE.app.docs.values()) if (d.model && !d.model.isDisposed()) CE.luauValidate(d.model, S().luauDiagnostics);
  }
  async function stop() {
    session++;
    reset();
    try { if (N()) await N().stop(); } catch (e) { /* */ }
    setStatus(L.wanted() ? 'stopped' : 'off', '');
    afterStop();
  }
  L.stop = stop;

  /** Project folder ('' = the open folder) of the file being edited, when it's inside a Rojo project. */
  function projectOfActive() {
    const d = CE.app && CE.app.activeDoc && CE.app.activeDoc();
    if (!d || !d.path || !CE.LuauModules || !CE.LuauModules.projectDirFor) return null;
    const h = CE.LuauModules.projectDirFor(d.path);
    return typeof h === 'string' ? h : null;
  }
  /** Folder of the project luau-lsp was started with. */
  function runningProjectDir() {
    const p = L.info && L.info.project;
    if (!p) return null;
    return p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  }

  // ---------- UI ----------
  function label() {
    const solver = S().luauNewSolver ? 'New Solver' : '';
    switch (L.status) {
      case 'ready': return { cls: 'ready', text: 'luau-lsp' + (solver ? ' · ' + solver : ''), tip: 'luau-lsp ' + ((L.info && L.info.version) || '') + ' is running' + (solver ? ' with the new type solver' : '') + (L.progress ? ' (' + L.progress + ')' : '') + '. Click for settings.' };
      case 'starting': case 'installing': return { cls: 'starting', text: 'luau-lsp…', tip: L.detail || 'Starting luau-lsp…' };
      case 'error': return { cls: 'error', text: 'luau-lsp', tip: (L.detail || 'luau-lsp stopped') + ' — using the built-in engine. Click for details.' };
      case 'stopped': return { cls: '', text: 'luau-lsp', tip: L.detail || 'luau-lsp is not running — using the built-in engine.' };
      default: return null;
    }
  }
  function render() {
    const sb = document.getElementById('sb-lsp');
    if (sb) {
      const l = label();
      sb.classList.toggle('hidden', !l);
      if (l) {
        sb.innerHTML = `<span class="lsp-dot ${l.cls}"></span>${esc(l.text)}${L.progress && L.status === 'ready' ? ' <span class="muted">' + esc(L.progress) + '</span>' : ''}`;
        sb.title = l.tip;
      }
    }
    const el = document.getElementById('luau-lsp-settings');
    if (el) renderPanel(el);
  }

  function renderPanel(el) {
    if (!L.available) {
      el.innerHTML = `<div class="lsp-panel"><span class="lsp-dot"></span><span>luau-lsp runs in the Umbra desktop app. Here, Luau uses the built-in engine.</span></div>`;
      return;
    }
    const st = {
      off: 'Off — Luau uses Umbra\'s built-in engine. Pick luau-lsp above, or turn on the new type solver, to use it.',
      starting: esc(L.detail || 'Starting…'), installing: esc(L.detail || 'Downloading luau-lsp…'),
      ready: `Running${L.info && L.info.version ? ' <b>' + esc(L.info.version) + '</b>' : ''}${L.info && L.info.binSource ? ' <span class="muted">(' + esc(L.info.binSource) + ')</span>' : ''} · ${S().luauNewSolver ? 'new type solver' : 'old type solver'}` +
        `<br><span class="muted">${L.info && L.info.project ? 'Rojo project: ' + esc(L.info.project) + smText() : 'No Rojo project found: instance paths won\'t map to files'}${L.progress ? ' · ' + esc(L.progress) : ''}</span>`,
      error: `<b>Not running:</b> ${esc(L.detail)}<br><span class="muted">Luau is using the built-in engine until this is fixed.</span>`,
      stopped: esc(L.detail || 'Stopped.')
    }[L.status] || '';
    const on = L.wanted();
    el.innerHTML = `<div class="lsp-panel"><span class="lsp-dot ${L.status === 'ready' ? 'ready' : L.status === 'error' ? 'error' : (L.status === 'starting' || L.status === 'installing') ? 'starting' : ''}"></span>
      <span>${st}</span>
      ${on ? `<button class="btn" data-lsp="restart">Restart</button>` : ''}
      <button class="btn" data-lsp="log">Log</button></div>`;
    el.querySelectorAll('[data-lsp]').forEach(b => {
      b.onclick = () => {
        if (b.dataset.lsp === 'restart') start();
        else showLog();
      };
    });
  }
  CE.renderLuauLspSettings = renderPanel;
  function smText() {
    const m = L.info && L.info.sourcemap;
    if (!m || !m.source) return ' · <span style="color:#f85149">no sourcemap</span>' + (m && m.reason ? ' (' + esc(m.reason) + ')' : '');
    return ` · sourcemap from ${m.source === 'Rojo' ? 'Rojo' : 'Umbra'}${m.instances ? ' (' + m.instances + ' instances)' : ''}` +
      (m.source === 'Umbra' && m.reason ? `<br><span title="${esc(m.reason)}">Rojo couldn't make it (${esc(m.reason.length > 90 ? m.reason.slice(0, 90) + '…' : m.reason)}), so Umbra builds it and keeps it up to date.</span>` : '');
  }

  async function showLog() {
    let main = [];
    try { main = await N().log(); } catch (e) { /* */ }
    const text = main.concat(L.log.length ? ['', '— server messages —'] : [], L.log).slice(-500).join('\n') || 'Nothing logged yet.';
    CE.app.modal({ title: 'luau-lsp log', message: `<pre class="lsp-log">${esc(text)}</pre>`, buttons: [{ label: 'Close', value: true, primary: true }] });
  }

  // ---------- wiring ----------
  function scheduleStart(ms) { clearTimeout(restartTimer); restartTimer = setTimeout(start, ms || 0); }

  function init() {
    if (!L.available) { render(); return; }
    N().onMessage(onMessage);
    N().onLog(addLog);
    N().onStatus((s) => {
      if (s.status === 'installing' || (s.status === 'starting' && L.status !== 'ready')) setStatus(s.status, s.detail);
    });
    N().onRestarted(() => { session++; reset(); scheduleStart(50); });
    N().onExit((x) => {
      if (L.status !== 'ready' && L.status !== 'starting') return;
      session++; reset();
      setStatus('error', 'luau-lsp stopped unexpectedly' + (x && x.code != null ? ' (code ' + x.code + ')' : ''));
      afterStop();
      // restart after a crash, but don't loop forever
      if (L.wanted() && ++crashes <= 3) scheduleStart(1500 * crashes);
    });

    const ed = monaco.editor;
    ed.onDidCreateModel((m) => setTimeout(() => openModel(m), 0));
    if (ed.onWillDisposeModel) ed.onWillDisposeModel(closeModel);
    CE.on('saved', (d) => { if (L.ready() && d && d.model) { const u = uriOfModel(d.model); if (u && docs.has(u)) notify('textDocument/didSave', { textDocument: { uri: u } }); } });
    CE.on('folder', () => scheduleStart(300));
    // files changed outside Umbra (Studio, Rojo syncback, git): let the server re-read the ones that aren't open
    CE.on('disk-changed', (paths) => {
      if (!L.ready() || !root) return;
      const changes = (paths || []).filter(p => /\.(luau|lua)$/i.test(p) || /(^|\/)\.luaurc$/.test(p)).map(p => ({ uri: fileUri(root + '/' + p), type: 2 })).filter(c => !docs.has(c.uri));
      if (changes.length) notify('workspace/didChangeWatchedFiles', { changes });
    });
    CE.on('settings', (key) => {
      if (key === 'luauNewSolver') {
        // the new solver needs luau-lsp
        if (S().luauNewSolver && S().luauEngine !== 'luau-lsp') { CE.setSetting('luauEngine', 'luau-lsp'); syncSelect('luauEngine'); return; }
        scheduleStart(150);
      } else if (key === 'luauEngine') {
        if (S().luauEngine !== 'luau-lsp' && S().luauNewSolver) { CE.setSetting('luauNewSolver', false); syncSelect('luauNewSolver'); return; }
        if (L.wanted()) scheduleStart(150); else stop();
      } else if (key === 'luauLspPath' || key === 'rojoPath') { if (L.wanted()) scheduleStart(300); }
      else if (key === 'luauDiagnostics' && L.ready()) {
        // the server's errors replace the built-in syntax checks
        for (const d of docs.values()) try { monaco.editor.setModelMarkers(d.model, 'luau', []); } catch (e) { /* */ }
      }
    });
    // Go to Definition into another file opens it in a tab
    if (ed.registerEditorOpener) {
      ed.registerEditorOpener({
        openCodeEditor(source, resource, selectionOrPosition) {
          if (!resource || resource.scheme !== 'file' || !CE.app) return false;
          const path = resource.path.replace(/^\//, '');
          const s = selectionOrPosition;
          const line = s ? (s.startLineNumber || s.lineNumber) : 1, col = s ? (s.startColumn || s.column) : 1;
          (async () => {
            const node = await CE.app.Tree.resolve(path);
            if (node) await CE.app.openNode(node, { reveal: { line, col } });
          })();
          return true;
        }
      });
    }
    CE.app.cmd('luau.restartServer', 'Luau: Restart Language Server', null, () => {
      if (!L.wanted()) return CE.toast && CE.toast('luau-lsp is off. Turn it on in Settings → Languages.', '');
      start();
    }, { category: 'Luau' });
    CE.app.cmd('luau.showServerLog', 'Luau: Show Language Server Log', null, showLog, { category: 'Luau' });
    CE.app.cmd('luau.toggleNewSolver', 'Luau: Toggle New Type Solver', null, () => CE.setSetting('luauNewSolver', !S().luauNewSolver), { category: 'Luau' });
    // several projects in one folder: luau-lsp follows the one you're working in
    if (CE.editor && CE.editor.onDidChangeModel) CE.editor.onDidChangeModel(() => {
      if (!L.ready() || !L.info) return;
      const want = projectOfActive(), have = runningProjectDir();
      if (want != null && have != null && want !== have) { addLog('[umbra] switching luau-lsp to the project in ' + (want || 'the open folder')); scheduleStart(600); }
    });
    const sb = document.getElementById('sb-lsp');
    if (sb) sb.onclick = () => (L.status === 'error' ? showLog() : CE.app.openPage('settings'));
    render();
    if (L.wanted() && rootAbs()) scheduleStart(500);
  }
  function syncSelect(key) {
    document.querySelectorAll(`[data-key="${key}"]`).forEach(el => {
      if (el.classList.contains('switch')) { el.classList.toggle('on', !!S()[key]); el.setAttribute('aria-checked', String(!!S()[key])); }
      else if (el.type === 'checkbox') el.checked = !!S()[key]; else el.value = S()[key];
    });
  }

  if (CE.app && CE.app.cmd) init(); else CE.on('ready', init);
})();
