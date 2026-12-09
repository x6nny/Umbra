/*
 * Luau language support for Monaco.
 */
(function () {
  'use strict';
  const CE = window.CE;

  CE.registerLuau = function (monaco) {
    const API = CE.RobloxAPI;
    const Core = CE.LuauCore;
    const K = monaco.languages.CompletionItemKind;
    const SNIPPET = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;

    monaco.languages.register({ id: 'luau', extensions: ['.luau', '.lua'], aliases: ['Luau', 'luau', 'Roblox Lua'] });

    monaco.languages.setLanguageConfiguration('luau', {
      comments: { lineComment: '--', blockComment: ['--[[', ']]'] },
      brackets: [['{', '}'], ['[', ']'], ['(', ')']],
      autoClosingPairs: [
        { open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string'] }, { open: "'", close: "'", notIn: ['string', 'comment'] },
        { open: '`', close: '`', notIn: ['string', 'comment'] }
      ],
      surroundingPairs: [
        { open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' },
        { open: '"', close: '"' }, { open: "'", close: "'" }, { open: '`', close: '`' }
      ],
      indentationRules: {
        increaseIndentPattern: /^((?!(--)).)*((\b(else|function|then|do|repeat)\b((?!\b(end|until)\b).)*)|(\{\s*)|(\(\s*))$/,
        decreaseIndentPattern: /^\s*((\b(elseif|else|end|until)\b)|(\})|(\)))/
      },
      folding: { markers: { start: /^\s*--\s*#?region\b/, end: /^\s*--\s*#?endregion\b/ } },
      wordPattern: /(-?\d*\.\d\w*)|([^\`\~\!\@\#\%\^\&\*\(\)\-\=\+\[\{\]\}\\\|\;\:\'\"\,\.\<\>\/\?\s]+)/g
    });

    const builtins = new Set([
      ...Object.keys(API.globals), ...Object.keys(API.libs), ...Object.keys(API.datatypes),
      'Enum', 'Instance', 'Faces', 'Axes', 'Region3int16', 'Vector3int16', 'Vector2int16', 'PathWaypoint', 'Content', 'CatalogSearchParams'
    ]);
    builtins.delete('self');

    monaco.languages.setMonarchTokensProvider('luau', {
      defaultToken: '',
      tokenPostfix: '.luau',
      controlKeywords: ['if', 'then', 'else', 'elseif', 'end', 'for', 'in', 'while', 'do', 'repeat', 'until', 'return', 'break', 'continue'],
      keywords: ['local', 'function', 'and', 'or', 'not', 'export', 'self'],
      constants: ['true', 'false', 'nil'],
      builtins: Array.from(builtins),
      types: ['number', 'boolean', 'any', 'never', 'unknown', 'thread', 'userdata', 'buffer'],
      brackets: [
        { open: '{', close: '}', token: 'delimiter.curly' },
        { open: '[', close: ']', token: 'delimiter.square' },
        { open: '(', close: ')', token: 'delimiter.parenthesis' }
      ],
      tokenizer: {
        root: [
          { include: '@whitespace' },
          [/(function)(\s+)([a-zA-Z_]\w*(?:[.:][a-zA-Z_]\w*)*)/, ['keyword', 'white', 'function.declaration']],
          [/(export)(\s+)(type)(\s+)([a-zA-Z_]\w*)/, ['keyword', 'white', 'keyword', 'white', 'type']],
          [/(type)(\s+)([a-zA-Z_]\w*)(?=\s*[=<])/, ['keyword', 'white', 'type']],
          [/(::)(\s*)([a-zA-Z_]\w*)/, ['operator', 'white', 'type']],
          [/(->)(\s*)([a-zA-Z_]\w*)/, ['operator', 'white', 'type']],
          [/(:)(\s*)([a-zA-Z_]\w*)\b(?!\s*[(\"'{`])/, ['delimiter', 'white', 'type']],
          [/(:)(\s*)([a-zA-Z_]\w*)/, ['delimiter', 'white', 'function.call']],
          [/\.\.\.|\.\.=?/, 'operator'],
          [/(\.)([a-zA-Z_]\w*)(?=\s*[(\"'{`])/, ['delimiter', 'function.call']],
          [/(\.)([a-zA-Z_]\w*)/, ['delimiter', 'property']],
          [/[a-zA-Z_]\w*(?=\s*[(\"'{`])/, {
            cases: { '@controlKeywords': 'keyword.control', '@keywords': 'keyword', '@constants': 'constant', '@builtins': 'variable.predefined', '@default': 'function.call' }
          }],
          [/[a-zA-Z_]\w*/, {
            cases: { '@controlKeywords': 'keyword.control', '@keywords': 'keyword', '@constants': 'constant', '@builtins': 'variable.predefined', '@types': 'type', '@default': 'identifier' }
          }],
          [/0[xX][0-9a-fA-F_]+/, 'number.hex'],
          [/0[bB][01_]+/, 'number'],
          [/\d[\d_]*(\.[\d_]*)?([eE][-+]?\d+)?/, 'number'],
          [/\.\d[\d_]*([eE][-+]?\d+)?/, 'number'],
          [/[{}()\[\]]/, '@brackets'],
          [/[<>=~]=|[+\-*\/%^]=|\/\/=?|[+\-*\/%^#<>=]/, 'operator'],
          [/[;,.:]/, 'delimiter'],
          [/"/, 'string', '@dstring'],
          [/'/, 'string', '@sstring'],
          [/`/, 'string', '@istring'],
          [/\[\[/, 'string', '@lstring0'],
          [/\[(=+)\[/, { token: 'string', next: '@lstringN.$1' }]
        ],
        whitespace: [
          [/[ \t\r\n]+/, ''],
          [/--\[\[/, 'comment', '@lcomment0'],
          [/--\[(=+)\[/, { token: 'comment', next: '@lcommentN.$1' }],
          [/--.*$/, 'comment']
        ],
        lcomment0: [[/[^\]]+/, 'comment'], [/\]\]/, 'comment', '@pop'], [/\]/, 'comment']],
        lcommentN: [[/[^\]]+/, 'comment'], [/\](=+)\]/, { cases: { '$1==$S2': { token: 'comment', next: '@pop' }, '@default': 'comment' } }], [/\]/, 'comment']],
        lstring0: [[/[^\]]+/, 'string'], [/\]\]/, 'string', '@pop'], [/\]/, 'string']],
        lstringN: [[/[^\]]+/, 'string'], [/\](=+)\]/, { cases: { '$1==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }], [/\]/, 'string']],
        dstring: [
          [/[^\\"]+$/, 'string', '@pop'],
          [/[^\\"]+/, 'string'],
          [/\\(?:[abfnrtvz\\"'\n]|x[0-9a-fA-F]{2}|\d{1,3}|u\{[0-9a-fA-F]+\})/, 'string.escape'],
          [/\\./, 'string.escape.invalid'],
          [/"/, 'string', '@pop']
        ],
        sstring: [
          [/[^\\']+$/, 'string', '@pop'],
          [/[^\\']+/, 'string'],
          [/\\(?:[abfnrtvz\\"'\n]|x[0-9a-fA-F]{2}|\d{1,3}|u\{[0-9a-fA-F]+\})/, 'string.escape'],
          [/\\./, 'string.escape.invalid'],
          [/'/, 'string', '@pop']
        ],
        istring: [
          [/[^\\`{]+/, 'string'],
          [/\\./, 'string.escape'],
          [/\{/, { token: 'delimiter.bracket', next: '@istringExpr' }],
          [/`/, 'string', '@pop']
        ],
        istringExpr: [
          [/\}/, { token: 'delimiter.bracket', next: '@pop' }],
          { include: '@root' }
        ]
      }
    });

    // ---------------- analysis cache ----------------
    const cache = new WeakMap();
    function analysis(model) {
      const v = model.getVersionId();
      const c = cache.get(model);
      if (c && c.v === v) return c.r;
      let r;
      try { r = Core.analyze(model.getValue()); } catch (e) { r = { diagnostics: [], symbols: [], services: {}, tokens: [] }; }
      cache.set(model, { v, r });
      return r;
    }
    CE.luauAnalysis = analysis;

    const typeCache = new WeakMap();
    function pathOf(model) {
      const d = CE.app && Array.from(CE.app.docs.values()).find(x => x.model === model);
      return d ? d.path : null;
    }
    function typesFor(model) {
      if (!CE.LuauTypes) return null;
      const v = model.getVersionId();
      const g = CE.LuauModules ? CE.LuauModules.gen : 0;
      const c = typeCache.get(model);
      if (c && c.v === v && c.g === g) return c.a;
      let a = null;
      try { a = CE.LuauTypes.analyze(model.getValue(), analysis(model).tokens, CE.LuauModules ? CE.LuauModules.ctxFor(pathOf(model)) : null); } catch (e) { console.warn('luau types', e); a = null; }
      typeCache.set(model, { v, g, a });
      return a;
    }
    /** Run a provider; if it needed module files that weren't loaded yet, wait for them and run again. */
    function withModules(fn) {
      const r = fn();
      const M = CE.LuauModules;
      if (!M || !M.pending.size) return r;
      return M.settle(fn);
    }
    const MOD_KIND = { module: K.Module, folder: K.Folder, script: K.File, localscript: K.File };
    function childItems(kids, range) {
      return kids.map(c => ({ label: c.name, kind: MOD_KIND[c.kind] || K.Module, insertText: c.name, range, detail: c.kind === 'folder' ? 'Folder' : c.kind === 'module' ? 'ModuleScript' : c.kind === 'script' ? 'Script' : 'LocalScript', sortText: (c.name.startsWith('_') ? '1' : '0') + c.name }));
    }
    CE.luauTypes = typesFor;

    const MEMBER_KIND = { prop: K.Property, field: K.Field, method: K.Method, fn: K.Function, event: K.Event, enum: K.Enum, enummember: K.EnumMember, service: K.Module };
    function memberItems(mems, range) {
      return mems.map((m, i) => {
        const item = {
          label: m.name,
          kind: MEMBER_KIND[m.kind] || K.Property,
          detail: m.detail,
          documentation: m.doc ? { value: m.doc } : undefined,
          range,
          sortText: (m.deprecated ? 'z' : '') + (m.kind === 'enummember' ? String(i).padStart(4, '0') : String(m.depth || 0)) + (m.name[0] === '_' ? '~' : '') + m.name
        };
        if (m.deprecated) item.tags = [(monaco.languages.CompletionItemTag || {}).Deprecated || 1];
        if (m.kind === 'method' || m.kind === 'fn') {
          const hasParams = m.params && m.params.length > 0;
          item.insertText = hasParams ? `${m.name}($0)` : `${m.name}()`;
          item.insertTextRules = SNIPPET;
          if (hasParams) item.command = { id: 'editor.action.triggerParameterHints', title: '' };
        } else item.insertText = m.name;
        return item;
      });
    }
    const TYPE_KIND = { keyword: K.Keyword, alias: K.Interface, class: K.Class, enum: K.Enum };
    function typeItems(ta, range) {
      const seen = new Set();
      const out = [];
      for (const t of ta.typeNames()) {
        if (seen.has(t.name)) continue;
        seen.add(t.name);
        out.push({ label: t.name, kind: TYPE_KIND[t.kind] || K.Class, detail: t.detail || '', insertText: t.name, range,
          sortText: (t.kind === 'alias' ? '0' : t.kind === 'keyword' ? '1' : t.kind === 'class' && t.detail !== 'Roblox type' && t.detail !== 'Roblox datatype' ? '0' : '2') + t.name });
      }
      out.push({ label: '{ }', kind: K.Snippet, detail: 'Table type', insertText: '{ ${1:field}: ${2:any} }', insertTextRules: SNIPPET, range, sortText: '3' });
      out.push({ label: '{T}', kind: K.Snippet, detail: 'Array type', insertText: '{ ${1:any} }', insertTextRules: SNIPPET, range, sortText: '3' });
      return out;
    }
    const TYPE_TRIGGER = new Set([':', '::', '->', '|', '&', '{', ',', '(', '<', ';', '=', '?', '[']);

    // ---------------- completion helpers ----------------
    const KEYWORDS = ['and', 'break', 'continue', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in',
      'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'type', 'export', 'typeof'];

    const S = (label, body, doc) => ({ label, body: Array.isArray(body) ? body.join('\n') : body, doc });
    const SNIPPETS = [
      S('local', 'local ${1:name} = ${0}', 'Local variable'),
      S('function', ['function ${1:name}(${2})', '\t$0', 'end'], 'Function'),
      S('lfunction', ['local function ${1:name}(${2})', '\t$0', 'end'], 'Local function'),
      S('method', ['function ${1:Class}:${2:Method}(${3})', '\t$0', 'end'], 'Method'),
      S('if', ['if ${1:condition} then', '\t$0', 'end'], 'If statement'),
      S('ifelse', ['if ${1:condition} then', '\t$2', 'else', '\t$0', 'end'], 'If / else'),
      S('elseif', ['elseif ${1:condition} then', '\t$0'], 'Elseif'),
      S('fori', ['for ${1:i} = ${2:1}, ${3:10} do', '\t$0', 'end'], 'Numeric for loop'),
      S('forp', ['for ${1:key}, ${2:value} in pairs(${3:t}) do', '\t$0', 'end'], 'pairs loop'),
      S('fori-pairs', ['for ${1:i}, ${2:v} in ipairs(${3:t}) do', '\t$0', 'end'], 'ipairs loop'),
      S('for', ['for ${1:_}, ${2:v} in ${3:t} do', '\t$0', 'end'], 'Generalized iteration'),
      S('while', ['while ${1:true} do', '\t$0', 'end'], 'While loop'),
      S('repeat', ['repeat', '\t$0', 'until ${1:condition}'], 'Repeat until'),
      S('do', ['do', '\t$0', 'end'], 'Do block'),
      S('pcall', ['local ${1:success}, ${2:result} = pcall(function()', '\t$0', 'end)'], 'Protected call'),
      S('service', 'local ${1:Players} = game:GetService("${1:Players}")', 'Get a service'),
      S('services', ['local Players = game:GetService("Players")', 'local ReplicatedStorage = game:GetService("ReplicatedStorage")', 'local RunService = game:GetService("RunService")', '$0'], 'Common services'),
      S('connect', ['${1:signal}:Connect(function(${2})', '\t$0', 'end)'], 'Connect to an event'),
      S('once', ['${1:signal}:Once(function(${2})', '\t$0', 'end)'], 'Connect once'),
      S('playeradded', ['Players.PlayerAdded:Connect(function(player)', '\t$0', 'end)'], 'Player joined'),
      S('characteradded', ['player.CharacterAdded:Connect(function(character)', '\tlocal humanoid = character:WaitForChild("Humanoid")', '\t$0', 'end)'], 'Character spawned'),
      S('touched', ['${1:part}.Touched:Connect(function(hit)', '\tlocal humanoid = hit.Parent and hit.Parent:FindFirstChildOfClass("Humanoid")', '\tif humanoid then', '\t\t$0', '\tend', 'end)'], 'Touched handler'),
      S('onserverevent', ['${1:remote}.OnServerEvent:Connect(function(player, ${2:...})', '\t$0', 'end)'], 'RemoteEvent server handler'),
      S('onclientevent', ['${1:remote}.OnClientEvent:Connect(function(${2:...})', '\t$0', 'end)'], 'RemoteEvent client handler'),
      S('module', ['local ${1:Module} = {}', '', '$0', '', 'return ${1:Module}'], 'ModuleScript template'),
      S('class', ['local ${1:Class} = {}', '${1:Class}.__index = ${1:Class}', '', 'export type ${1:Class} = typeof(setmetatable({} :: {', '\t${2:value}: ${3:number},', '}, ${1:Class}))', '',
        'function ${1:Class}.new(${2:value}: ${3:number}): ${1:Class}', '\tlocal self = setmetatable({}, ${1:Class})', '\tself.${2:value} = ${2:value}', '\treturn self', 'end', '',
        'function ${1:Class}:Destroy()', '\t$0', 'end', '', 'return ${1:Class}'], 'Typed OOP class (metatables)'),
      S('typedef', ['type ${1:Name} = {', '\t${2:field}: ${3:string},', '}'], 'Type alias'),
      S('tween', ['local tween = TweenService:Create(${1:instance}, TweenInfo.new(${2:1}, Enum.EasingStyle.${3:Quad}, Enum.EasingDirection.${4:Out}), {', '\t${5:Transparency} = ${6:1},', '})', 'tween:Play()'], 'Create and play a tween'),
      S('spawn', ['task.spawn(function()', '\t$0', 'end)'], 'task.spawn'),
      S('delay', ['task.delay(${1:1}, function()', '\t$0', 'end)'], 'task.delay'),
      S('heartbeat', ['RunService.Heartbeat:Connect(function(dt)', '\t$0', 'end)'], 'Per-frame loop'),
      S('raycast', ['local params = RaycastParams.new()', 'params.FilterType = Enum.RaycastFilterType.Exclude', 'params.FilterDescendantsInstances = { ${1:character} }', 'local result = workspace:Raycast(${2:origin}, ${3:direction}, params)', 'if result then', '\t$0', 'end'], 'Raycast with params'),
      S('debounce', ['local debounce = false', '${1:part}.Touched:Connect(function(hit)', '\tif debounce then return end', '\tdebounce = true', '\t$0', '\ttask.wait(${2:1})', '\tdebounce = false', 'end)'], 'Debounced handler'),
      S('datastore', ['local DataStoreService = game:GetService("DataStoreService")', 'local store = DataStoreService:GetDataStore("${1:PlayerData}")', '',
        'local function load(player: Player)', '\tlocal success, data = pcall(function()', '\t\treturn store:GetAsync(tostring(player.UserId))', '\tend)', '\tif success then', '\t\treturn data', '\tend', '\twarn("Failed to load data for", player.Name, data)', '\treturn nil', 'end', '',
        'local function save(player: Player, data)', '\tlocal success, err = pcall(function()', '\t\tstore:SetAsync(tostring(player.UserId), data)', '\tend)', '\tif not success then', '\t\twarn("Failed to save data for", player.Name, err)', '\tend', 'end$0'], 'DataStore load/save'),
      S('leaderstats', ['Players.PlayerAdded:Connect(function(player)', '\tlocal leaderstats = Instance.new("Folder")', '\tleaderstats.Name = "leaderstats"', '\tleaderstats.Parent = player', '',
        '\tlocal ${1:Coins} = Instance.new("IntValue")', '\t${1:Coins}.Name = "${1:Coins}"', '\t${1:Coins}.Value = ${2:0}', '\t${1:Coins}.Parent = leaderstats', 'end)'], 'Leaderstats setup'),
      S('instance', ['local ${1:part} = Instance.new("${2:Part}")', '${1:part}.Name = "${3:$2}"', '$0', '${1:part}.Parent = ${4:workspace}'], 'Create an Instance'),
      S('region', ['--#region ${1:Name}', '$0', '--#endregion'], 'Foldable region'),
      S('strict', '--!strict', 'Enable strict type checking'),
      S('nonstrict', '--!nonstrict', 'Non-strict type checking'),
      S('native', '--!native', 'Native code generation')
    ];

    const kindOf = (e) => e.kind === 'fn' ? K.Function : e.kind === 'method' ? K.Method : e.kind === 'event' ? K.Event : K.Property;

    function entryItem(e, range, opts) {
      const item = {
        label: e.name,
        kind: kindOf(e),
        detail: API.display(e),
        documentation: e.doc ? { value: e.doc } : undefined,
        range,
        sortText: (opts && opts.sort ? opts.sort : '1') + e.name
      };
      if (e.kind === 'fn' || e.kind === 'method') {
        const hasParams = e.params && e.params.length && !(e.params.length === 1 && e.params[0] === '');
        item.insertText = hasParams ? `${e.name}($0)` : `${e.name}()`;
        item.insertTextRules = SNIPPET;
        if (hasParams) item.command = { id: 'editor.action.triggerParameterHints', title: '' };
      } else {
        item.insertText = e.name;
      }
      return item;
    }

    function itemsFrom(map, range, filter, opts) {
      const out = [];
      for (const k in map) {
        const e = map[k];
        if (!filter || filter(e)) out.push(entryItem(e, range, opts));
      }
      return out;
    }

    const forDot = (e) => e.kind !== 'method';
    const forColon = (e) => e.kind === 'method';
    const SIGNAL = API.commonMethods;
    const SIGNAL_METHODS = { Connect: SIGNAL.Connect, Once: SIGNAL.Once, Wait: SIGNAL.Wait, ConnectParallel: SIGNAL.ConnectParallel };

    let allEvents = new Set();
    const collectEvents = () => {
      const set = new Set();
      for (const s in API.services) for (const k in API.services[s]) if (API.services[s][k].kind === 'event') set.add(k);
      for (const k in API.instance) if (API.instance[k].kind === 'event') set.add(k);
      for (const k in API.common) if (API.common[k].kind === 'event') set.add(k);
      set.add('Event');
      allEvents = set;
    };
    collectEvents();
    CE.on('roblox-api', collectEvents); // the full API dump arrived (roblox-dump.js)

    function serviceOf(name, services) {
      if (services[name]) return services[name];
      if (API.services[name]) return name;
      if (name === 'workspace' || name === 'Workspace') return 'Workspace';
      return null;
    }

    /** Members for a receiver chain like "game.Players" or "Players" given separator. */
    function membersFor(chain, sep, services, range) {
      const parts = chain.split(/\s*[.:]\s*/).filter(Boolean);
      const last = parts[parts.length - 1];
      const dedupe = (arr) => { const seen = new Set(); return arr.filter(i => !seen.has(i.label) && seen.add(i.label)); };
      const filter = sep === ':' ? forColon : forDot;

      if (parts.length === 1) {
        const p = parts[0];
        if (p === 'Enum' && sep === '.') {
          return Object.keys(API.enums).sort().map(n => ({ label: n, kind: K.Enum, insertText: n, range, detail: 'Enum.' + n }));
        }
        if (API.libs[p]) {
          if (sep === '.') return itemsFrom(API.libs[p], range);
          return [];
        }
        if (p === 'string' && sep === ':') return [];
        if (API.datatypes[p] && sep === '.') return itemsFrom(API.datatypes[p], range);
        if (p === 'game') {
          if (sep === '.') {
            return dedupe([
              ...API.serviceNames.map(n => ({ label: n, kind: K.Module, insertText: n, range, detail: 'game.' + n + ' (service)', sortText: '0' + n })),
              ...itemsFrom(API.dataModel, range, forDot), ...itemsFrom(API.instance, range, forDot, { sort: '2' })
            ]);
          }
          return dedupe([...itemsFrom(API.dataModel, range, forColon, { sort: '0' }), ...itemsFrom(API.instance, range, forColon, { sort: '2' })]);
        }
        const svc = serviceOf(p, services);
        if (svc && API.services[svc]) {
          return dedupe([...itemsFrom(API.services[svc], range, filter, { sort: '0' }), ...itemsFrom(API.instance, range, filter, { sort: '2' })]);
        }
      }
      if (parts.length === 2 && parts[0] === 'Enum' && sep === '.' && API.enums[parts[1]]) {
        return API.enums[parts[1]].map((n, i) => ({ label: n, kind: K.EnumMember, insertText: n, range, detail: `Enum.${parts[1]}.${n}`, sortText: String(i).padStart(4, '0') }));
      }
      if (parts.length === 2 && parts[0] === 'game' && API.services[parts[1]]) {
        return dedupe([...itemsFrom(API.services[parts[1]], range, filter, { sort: '0' }), ...itemsFrom(API.instance, range, filter, { sort: '2' })]);
      }
      if (sep === ':' && allEvents.has(last)) {
        return itemsFrom(SIGNAL_METHODS, range, null, { sort: '0' });
      }
      if (sep === ':') {
        const strMethods = Object.values(API.libs.string).map(e => Object.assign({}, e, { kind: 'method', owner: 'string' }));
        return dedupe([
          ...itemsFrom(API.instance, range, forColon, { sort: '1' }),
          ...itemsFrom(API.commonMethods, range, null, { sort: '2' }),
          ...strMethods.map(e => entryItem(e, range, { sort: '3' }))
        ]);
      }
      return dedupe([...itemsFrom(API.common, range, null, { sort: '1' }), ...itemsFrom(API.instance, range, forDot, { sort: '2' })]);
    }

    function stringItems(list, kind, range, detail) {
      return list.map(n => ({ label: n, kind, insertText: n, range, detail }));
    }

    monaco.languages.registerCompletionItemProvider('luau', {
      triggerCharacters: ['.', ':', '"', "'"],
      provideCompletionItems(model, position, context) {
        // auto-import: ";rep" → ReplicatedStorage (adds the GetService / require line)
        const I = CE.LuauImports;
        const hit = I && !inCommentOrString(model, position) ? I.match(model, position) : null;
        if (hit && hit.prefixed) return I.items(model, position, hit).then(s => ({ suggestions: s }));
        const builtin = () => withModules(() => this.provideCompletionSync(model, position));
        // luau-lsp answers when it's running; the built-in engine covers for it if it errors or times out
        const LSP = CE.LuauLsp;
        // …and when luau-lsp has nothing (e.g. a package it can't type, or Scribe's typed tree on the old solver)
        const r = LSP && LSP.serves(model) ? LSP.completion(model, position, context).then(x => (x && x.suggestions.length ? x : builtin()), () => builtin()) : builtin();
        if (!hit) return r;
        return Promise.resolve(r).then(async (res) => {
          const extra = await I.items(model, position, hit);
          const have = new Set(res.suggestions.map(x => (typeof x.label === 'string' ? x.label : x.label.label)));
          // things that are already imported are in the normal list anyway
          return { suggestions: res.suggestions.concat(extra.filter(e => e.additionalTextEdits.length || !have.has(e.insertText))) };
        });
      },
      resolveCompletionItem(item) { return item && item.__lsp && CE.LuauLsp ? CE.LuauLsp.resolveCompletion(item) : item; },
      provideCompletionSync(model, position) {
        const word = model.getWordUntilPosition(position);
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
        const lineText = model.getLineContent(position.lineNumber);
        const before = lineText.slice(0, word.startColumn - 1);

        // inside comments: nothing
        const toks = analysis(model).tokens;
        const offset = model.getOffsetAt(position);
        for (const t of toks) {
          if (t.t !== 'comment' && t.t !== 'str') continue;
          const s = model.getOffsetAt({ lineNumber: t.line + 1, column: t.col + 1 });
          const e = model.getOffsetAt({ lineNumber: t.eline + 1, column: t.ecol + 1 });
          if (offset > s && offset < e + (t.err ? 1 : 0)) {
            if (t.t === 'comment') return { suggestions: [] };
            // in a string: service / class names
            if (/GetService\(\s*["']$/.test(before) || /FindService\(\s*["']$/.test(before)) {
              return { suggestions: stringItems(API.serviceNames, K.Module, range, 'Service') };
            }
            if (/(Instance\.new|IsA|OfClass|WhichIsA|FindFirstChildOfClass|FindFirstAncestorOfClass)\(\s*["']$/.test(before)) {
              return { suggestions: stringItems(API.classes, K.Class, range, 'Class') };
            }
            return { suggestions: [] };
          }
          if (s > offset) break;
        }

        const ta = typesFor(model);
        if (ta) {
          try {
            const k = ta.tokenBefore(position.lineNumber - 1, word.startColumn - 1);
            const tk = ta.toks[k];
            if (tk && tk.t === 'op') {
              // `local x: Enum.` in a type → enum names
              if (tk.v === '.' && ta.toks[k - 1] && ta.toks[k - 1].v === 'Enum' && ta.isTypePosition(k - 2)) {
                return { suggestions: Object.keys(API.enums).sort().map(n => ({ label: n, kind: K.Enum, insertText: n, range, detail: 'Enum.' + n })) };
              }
              if (TYPE_TRIGGER.has(tk.v) && ta.isTypePosition(k)) return { suggestions: typeItems(ta, range) };
              // `local p: Promise.` → types exported by a required module
              if (tk.v === '.' && ta.toks[k - 1] && ta.toks[k - 1].t === 'id' && ta.isTypePosition(k - 2)) {
                const d = ta.lookup(ta.toks[k - 1].v, k);
                const mt = d && ta.declType(d);
                if (mt && mt.k === 'mod') return { suggestions: mt.an.exportedTypes().map(n => ({ label: n, kind: K.Interface, insertText: n, range, detail: 'export type ' + n })) };
              }
              if (tk.v === '.' || tk.v === ':') {
                const start = ta.chainStart(k - 1);
                if (start <= k - 1) {
                  // instance paths: ReplicatedStorage.Packages. → Knit, Promise, ...
                  let kids = null;
                  if (tk.v === '.' && CE.LuauModules) {
                    const ref = ta.instanceRef(start, k);
                    if (ref && ref.str == null) kids = CE.LuauModules.childrenOf(ref, ta.ctx && ta.ctx.path);
                  }
                  const t = ta.infer(start, k);
                  let mems = ta.membersOf(t, tk.v);
                  // a module's value we can't type (unresolved require, or a type too complex to evaluate):
                  // show nothing rather than the old name-based guess (which listed Part members)
                  if (!(kids && kids.length) && !(mems && mems.length)) {
                    const root = ta.toks[start];
                    const decl = root && root.t === 'id' ? ta.lookup(root.v, start) : null;
                    const fromRequire = decl && decl.expr != null && ta.v(decl.expr) === 'require';
                    if ((t && (t.unresolvedRequire || t.k === 'mod')) || fromRequire) return { suggestions: [] };
                  }
                  if (kids && kids.length) {
                    if (!mems) mems = ta.membersOf({ k: 'class', name: 'Instance' }, '.') || [];
                    const names = new Set(kids.map(c => c.name));
                    return { suggestions: childItems(kids, range).concat(memberItems(mems.filter(m => !names.has(m.name)), range).map(it => Object.assign(it, { sortText: '2' + it.sortText }))) };
                  }
                  if (mems) return { suggestions: memberItems(mems, range) };
                }
              }
            }
          } catch (e) { console.warn('luau completion', e); }
        }

        const services = analysis(model).services;

        // GetService("X"). / GetService("X"):
        let m = /GetService\(\s*["'](\w+)["']\s*\)\s*([.:])\s*$/.exec(before);
        if (m) return { suggestions: membersFor(m[1], m[2], services, range) };

        m = /([A-Za-z_]\w*(?:\s*[.:]\s*[A-Za-z_]\w*)*)\s*([.:])\s*$/.exec(before);
        if (m && !/\.\.\s*$/.test(before)) {
          return { suggestions: membersFor(m[1], m[2], services, range) };
        }
        if (/[.:]\s*$/.test(before) && !/\.\.\s*$/.test(before)) {
          // e.g. `foo().` or `x[1].`
          const sep = before.trim().slice(-1);
          return { suggestions: membersFor('?', sep, services, range) };
        }

        const suggestions = [];
        const seen = new Set();
        const add = (it) => { if (!seen.has(it.label)) { seen.add(it.label); suggestions.push(it); } };

        for (const sn of SNIPPETS) {
          suggestions.push({ label: sn.label, kind: K.Snippet, insertText: sn.body, insertTextRules: SNIPPET, documentation: { value: '```luau\n' + sn.body.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d/g, '') + '\n```' }, detail: sn.doc, range, sortText: '9' + sn.label });
        }
        for (const k of KEYWORDS) add({ label: k, kind: K.Keyword, insertText: k, range, sortText: '5' + k });
        for (const e of Object.values(API.globals)) add(entryItem(e, range, { sort: '3' }));
        for (const lib of Object.keys(API.libs)) add({ label: lib, kind: K.Module, insertText: lib, range, detail: lib + ' library', sortText: '3' + lib });
        for (const dt of Object.keys(API.datatypes)) add({ label: dt, kind: K.Class, insertText: dt, range, detail: 'Roblox datatype', sortText: '3' + dt });
        add({ label: 'Enum', kind: K.Enum, insertText: 'Enum', range, sortText: '3Enum' });
        for (const v in services) add({ label: v, kind: K.Module, insertText: v, range, detail: services[v] + ' (service)', sortText: '1' + v });

        // identifiers from the document
        const curWord = word.word;
        for (const t of toks) {
          if (t.t === 'id' && t.v !== curWord && t.v.length > 1) add({ label: t.v, kind: K.Variable, insertText: t.v, range, sortText: '2' + t.v });
        }
        return { suggestions };
      }
    });

    // ---------------- hover / signature ----------------
    function lookup(chain, services) {
      const parts = chain.split(/[.:]/);
      const sep = chain.includes(':') ? ':' : '.';
      const last = parts[parts.length - 1];
      if (parts.length === 1) {
        if (API.globals[last]) return API.globals[last];
        if (API.libs[last]) return { kind: 'prop', name: last, sig: ': library', doc: `The \`${last}\` library.`, owner: null };
        if (API.datatypes[last]) return { kind: 'prop', name: last, sig: ': datatype', doc: `Roblox \`${last}\` datatype.`, owner: null };
        if (services[last]) return { kind: 'prop', name: last, sig: ': ' + services[last], doc: `The **${services[last]}** service.`, owner: null };
        if (API.services[last]) return { kind: 'prop', name: last, sig: ': ' + last, doc: `The **${last}** service.`, owner: null };
        return null;
      }
      const base = parts[parts.length - 2];
      if (API.libs[base] && API.libs[base][last]) return API.libs[base][last];
      if (API.datatypes[base] && API.datatypes[base][last]) return API.datatypes[base][last];
      if (parts[0] === 'Enum') {
        if (parts.length === 2 && API.enums[last]) return { kind: 'prop', name: 'Enum.' + last, sig: ': Enum', doc: ((API.enumDocs && API.enumDocs[last]) ? API.enumDocs[last] + '\n\n' : '') + API.enums[last].length + ' items: ' + API.enums[last].slice(0, 12).join(', ') + (API.enums[last].length > 12 ? ', …' : ''), owner: null };
        if (parts.length === 3) return { kind: 'prop', name: chain, sig: ': EnumItem', doc: '', owner: null };
      }
      if (base === 'game') {
        if (API.dataModel[last]) return API.dataModel[last];
        if (API.services[last]) return { kind: 'prop', name: last, sig: ': ' + last, doc: `The **${last}** service.`, owner: 'game' };
      }
      const svc = serviceOf(base, services) || (parts.length >= 2 && API.services[base] ? base : null);
      if (svc && API.services[svc] && API.services[svc][last]) return API.services[svc][last];
      if (sep === ':' && allEvents.has(base) && SIGNAL_METHODS[last]) return SIGNAL_METHODS[last];
      if (API.instance[last]) return API.instance[last];
      if (sep === ':' && API.commonMethods[last]) return API.commonMethods[last];
      if (API.common[last]) return API.common[last];
      if (sep === ':' && API.libs.string[last]) return API.libs.string[last];
      for (const s in API.services) if (API.services[s][last]) return API.services[s][last];
      return null;
    }

    function inCommentOrString(model, position) {
      const toks = analysis(model).tokens;
      const off = model.getOffsetAt(position);
      for (const t of toks) {
        if (t.t !== 'comment' && t.t !== 'str') continue;
        const s = model.getOffsetAt({ lineNumber: t.line + 1, column: t.col + 1 });
        const e = model.getOffsetAt({ lineNumber: t.eline + 1, column: t.ecol + 1 });
        if (off >= s && off < e) return t.t;
        if (s > off) break;
      }
      return null;
    }

    monaco.languages.registerHoverProvider('luau', {
      provideHover(model, position) {
        const LSP = CE.LuauLsp;
        if (LSP && LSP.serves(model)) {
          const builtin = () => withModules(() => this.provideHoverSync(model, position));
          return LSP.hover(model, position).then(async (h) => {
            // luau-lsp couldn't type it ("any" / error type): Umbra's own engine may know more
            const text = h ? h.contents.map(c => c.value).join('\n') : '';
            if (h && !/:\s*(any|\*error-type\*|unknown)\s*(\n|```|$)/.test(text)) return h;
            const b = await builtin();
            return b || h;
          }, builtin);
        }
        return withModules(() => this.provideHoverSync(model, position));
      },
      provideHoverSync(model, position) {
        const w = model.getWordAtPosition(position);
        if (!w) return null;
        const kind = inCommentOrString(model, position);
        const line = model.getLineContent(position.lineNumber);
        if (kind === 'str') {
          if (API.services[w.word] && /GetService\(\s*["']\w*$/.test(line.slice(0, w.startColumn - 1))) {
            return { contents: [{ value: `**${w.word}** service` }] };
          }
          return null;
        }
        if (kind === 'comment') return null;
        const ta = typesFor(model);
        if (ta) {
          try {
            const h = ta.hoverAt(position.lineNumber - 1, w.startColumn - 1);
            if (h && h.text) {
              return {
                range: new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn),
                contents: [{ value: '```luau\n' + h.text + '\n```' }, ...(h.doc ? [{ value: h.doc }] : [])]
              };
            }
          } catch (e) { console.warn('luau hover', e); }
        }
        const upto = line.slice(0, w.endColumn - 1);
        const m = /([A-Za-z_]\w*(?:\s*[.:]\s*[A-Za-z_]\w*)*)$/.exec(upto);
        const chain = m ? m[1].replace(/\s+/g, '') : w.word;
        const e = lookup(chain, analysis(model).services);
        if (!e) {
          if (KEYWORDS.includes(w.word)) return null;
          return null;
        }
        return {
          range: new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn),
          contents: [{ value: '```luau\n' + API.display(e) + '\n```' }, ...(e.doc ? [{ value: e.doc }] : [])]
        };
      }
    });

    monaco.languages.registerSignatureHelpProvider('luau', {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp(model, position, token, context) {
        const LSP = CE.LuauLsp;
        if (LSP && LSP.serves(model)) return LSP.signature(model, position, context).then(x => x || withModules(() => this.provideSignatureSync(model, position)), () => withModules(() => this.provideSignatureSync(model, position)));
        return withModules(() => this.provideSignatureSync(model, position));
      },
      provideSignatureSync(model, position) {
        const ta = typesFor(model);
        if (ta) {
          try {
            const k = ta.tokenBefore(position.lineNumber - 1, position.column - 1);
            let depth = 0, commas = 0, j = k;
            for (; j >= 0 && j > k - 500; j--) {
              const t = ta.toks[j];
              const v = t.t === 'str' ? null : t.v;
              if (v === ')' || v === ']' || v === '}') depth++;
              else if (v === '(' || v === '[' || v === '{') { if (depth === 0) break; depth--; }
              else if (v === ',' && depth === 0) commas++;
              else if (depth === 0 && t.t === 'kw' && ['end', 'then', 'do', 'local', 'return'].includes(v)) { j = -1; break; }
            }
            if (j >= 0 && ta.v(j) === '(') {
              const info = ta.calleeAt(j);
              if (info) {
                let label = info.name + '(';
                const params = info.params.map((p, n) => {
                  const startOff = label.length;
                  label += p + (n < info.params.length - 1 ? ', ' : '');
                  return { label: [startOff, startOff + p.length] };
                });
                label += ')' + (info.ret || '');
                let active = commas;
                const lastP = info.params[info.params.length - 1] || '';
                if (active >= info.params.length && lastP.startsWith('...')) active = info.params.length - 1;
                return {
                  value: { signatures: [{ label, documentation: info.doc ? { value: info.doc } : undefined, parameters: params }], activeSignature: 0, activeParameter: active },
                  dispose() {}
                };
              }
            }
          } catch (e) { console.warn('luau signature', e); }
        }
        const startLine = Math.max(1, position.lineNumber - 15);
        const text = model.getValueInRange({ startLineNumber: startLine, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
        let depth = 0, commas = 0, i = text.length - 1, inStr = null;
        for (; i >= 0; i--) {
          const c = text[i];
          if (inStr) { if (c === inStr && text[i - 1] !== '\\') inStr = null; continue; }
          if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
          if (c === ')' || c === '}' || c === ']') depth++;
          else if (c === '(' || c === '{' || c === '[') {
            if (depth === 0) { if (c === '(') break; else return null; }
            depth--;
          } else if (c === ',' && depth === 0) commas++;
          else if (c === '\n' && depth === 0 && /\b(end|then|do)\s*$/.test(text.slice(0, i))) return null;
        }
        if (i < 0) return null;
        const m = /([A-Za-z_]\w*(?:\s*[.:]\s*[A-Za-z_]\w*)*)\s*$/.exec(text.slice(0, i));
        if (!m) return null;
        const e = lookup(m[1].replace(/\s+/g, ''), analysis(model).services);
        if (!e || !e.params) return null;
        const label = API.display(e);
        let active = commas;
        const lastP = e.params[e.params.length - 1] || '';
        if (active >= e.params.length && lastP.startsWith('...')) active = e.params.length - 1;
        return {
          value: {
            signatures: [{ label, documentation: e.doc ? { value: e.doc } : undefined, parameters: e.params.map(p => ({ label: p })) }],
            activeSignature: 0,
            activeParameter: active
          },
          dispose() {}
        };
      }
    });

    // Color3 swatches and their picker: src/js/colorpicker.js

    // ---------------- symbols / formatting ----------------
    const SK = monaco.languages.SymbolKind;
    function toSymbols(list) {
      return list.map(s => ({
        name: s.name,
        detail: s.kind === 'variable' ? 'local' : '',
        kind: s.kind === 'method' ? SK.Method : s.kind === 'function' ? SK.Function : s.kind === 'type' ? SK.Interface : SK.Variable,
        range: new monaco.Range(s.line + 1, s.col + 1, s.eline + 1, s.ecol + 1),
        selectionRange: new monaco.Range(s.sel.line + 1, s.sel.col + 1, s.sel.eline + 1, s.sel.ecol + 1),
        tags: [],
        children: toSymbols(s.children || [])
      }));
    }
    // Go to Definition (F12 / Ctrl+Click): luau-lsp only
    if (monaco.languages.registerDefinitionProvider) monaco.languages.registerDefinitionProvider('luau', {
      provideDefinition(model, position) {
        const LSP = CE.LuauLsp;
        return LSP && LSP.serves(model) ? LSP.definition(model, position).catch(() => null) : null;
      }
    });

    monaco.languages.registerDocumentSymbolProvider('luau', {
      displayName: 'Luau',
      provideDocumentSymbols(model) { return toSymbols(analysis(model).symbols); }
    });

    monaco.languages.registerDocumentFormattingEditProvider('luau', {
      displayName: 'Luau Indenter',
      provideDocumentFormattingEdits(model, options) {
        const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
        const text = model.getValue();
        const out = Core.format(text, unit);
        if (out === text) return [];
        return [{ range: model.getFullModelRange(), text: out }];
      }
    });

    // ---------------- diagnostics ----------------
    const timers = new WeakMap();
    CE.luauValidate = function (model, enabled) {
      if (!model || model.isDisposed() || model.getLanguageId() !== 'luau') return;
      // luau-lsp reports syntax errors itself (marker owner 'luau-lsp')
      if (!enabled || (CE.LuauLsp && CE.LuauLsp.serves(model))) { monaco.editor.setModelMarkers(model, 'luau', []); return; }
      const r = analysis(model);
      monaco.editor.setModelMarkers(model, 'luau', r.diagnostics.map(d => ({
        severity: d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
        message: d.message,
        startLineNumber: d.line + 1, startColumn: d.col + 1,
        endLineNumber: d.eline + 1, endColumn: Math.max(d.ecol + 1, d.col + 2),
        source: 'luau'
      })));
    };
    CE.luauScheduleValidate = function (model, enabled) {
      clearTimeout(timers.get(model));
      timers.set(model, setTimeout(() => CE.luauValidate(model, enabled), 350));
    };
  };
})();
