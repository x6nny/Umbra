/*
 * Luau type engine (lightweight): understands type annotations, `::` casts, `type` aliases,
 * table/array/function types, infers types from expressions (GetService, Instance.new,
 * WaitForChild("Class"), constructors, table literals, setmetatable OOP, self, loops),
 * and knows Roblox classes with inheritance. Used for completions, hover and signature help.
 * Pure JavaScript (no Monaco) so it can be tested from Node.
 */
(function (root) {
  'use strict';
  const CE = root.CE = root.CE || {};

  // =====================================================================
  // Type helpers
  // =====================================================================
  const ANY = { k: 'any' };
  const prim = (name) => ({ k: 'prim', name });
  const NUM = prim('number'), STR = prim('string'), BOOL = prim('boolean'), NIL = prim('nil');
  const PRIMS = {
    number: NUM, string: STR, boolean: BOOL, nil: NIL, undefined: NIL, void: NIL, any: ANY, unknown: ANY, never: ANY,
    thread: prim('thread'), buffer: prim('buffer'), userdata: prim('userdata'), vector: prim('vector'), object: ANY, table: { k: 'table', fields: new Map() },
    function: { k: 'fn', params: [], ret: ANY }, symbol: ANY, bigint: NUM
  };
  const cls = (name, extra) => Object.assign({ k: 'class', name }, extra || {});
  const arr = (elem) => ({ k: 'array', elem: elem || ANY });

  function stripNil(t) {
    if (!t) return ANY;
    if (t.k === 'union') {
      const rest = t.types.filter(x => !(x.k === 'prim' && x.name === 'nil'));
      if (rest.length === 1) return rest[0];
      return rest.length ? Object.assign({}, t, { types: rest }) : NIL;
    }
    return t;
  }

  /**
   * Types that come from another file (a required ModuleScript) keep a reference to that
   * file's Analysis, because their fields/functions point at that file's tokens.
   */
  function wrapMod(an, t) {
    if (!t || !an) return t || ANY;
    switch (t.k) {
      case 'fn': case 'table': case 'object': return { k: 'mod', an, t };
      case 'array': return { k: 'array', elem: wrapMod(an, t.elem) };
      case 'map': return { k: 'map', key: wrapMod(an, t.key), value: wrapMod(an, t.value) };
      case 'union': case 'tuple': case 'inter': return Object.assign({}, t, { types: t.types.map(x => wrapMod(an, x)) });
      case 'ref': case 'typeof': return wrapMod(an, an.resolve(t));
      default: return t;
    }
  }
  const unmod = (t) => (t && t.k === 'mod' ? t.t : t);

  /** Replace generic parameter names (refs) with types: env Map(name -> type) */
  function subst(t, env) {
    if (!t || !env || !env.size) return t;
    switch (t.k) {
      case 'ref':
        if (!t.args && env.has(t.name)) return env.get(t.name);
        return t.args ? Object.assign({}, t, { args: t.args.map(a => subst(a, env)) }) : t;
      case 'union': case 'inter': case 'tuple': return Object.assign({}, t, { types: t.types.map(x => subst(x, env)) });
      case 'array': return { k: 'array', elem: subst(t.elem, env) };
      case 'map': return { k: 'map', key: subst(t.key, env), value: subst(t.value, env) };
      case 'fn': return Object.assign({}, t, { params: (t.params || []).map(p => Object.assign({}, p, { type: subst(p.type, env) })), ret: t.ret ? subst(t.ret, env) : t.ret });
      case 'table': {
        const fields = new Map();
        for (const [k, f] of t.fields) fields.set(k, f.type ? Object.assign({}, f, { type: subst(f.type, env) }) : f);
        const out = Object.assign({}, t, { fields });
        if (t.indexer) out.indexer = { key: subst(t.indexer.key, env), value: subst(t.indexer.value, env) };
        return out;
      }
      default: return t;
    }
  }
  /** Short structural key of a type, for caching generic instantiations and type function results. */
  let sigIds = 0;
  function sigOf(t, d) {
    d = d || 0;
    if (!t) return '?';
    if (d > 6) return '~';
    switch (t.k) {
      case 'mod': return 'm' + (t.an.__sid || (t.an.__sid = ++sigIds)) + ':' + sigOf(t.t, d + 1);
      case 'lit-engine': return sigOf(t.t, d);
      case 'prim': return t.name + (t.lit !== undefined ? '=' + t.lit : '');
      case 'class': return 'c:' + t.name;
      case 'ref': return 'r:' + t.name + (t.args ? '<' + t.args.map(a => sigOf(a, d + 1)).join(',') + '>' : '');
      case 'union': case 'inter': case 'tuple': return t.k + '(' + t.types.map(x => sigOf(x, d + 1)).join(',') + ')';
      case 'array': return '{' + sigOf(t.elem, d + 1) + '}';
      case 'map': return '{[' + sigOf(t.key, d + 1) + ']:' + sigOf(t.value, d + 1) + '}';
      case 'table': {
        if (t.__sig) return t.__sig;
        const parts = [];
        for (const [k, f] of t.fields) parts.push(k + ':' + (f.type ? sigOf(f.type, d + 1) : f.expr != null ? '@' + f.expr : f.func ? 'fn' : '?'));
        const s = 't' + (t.owner ? '#' + t.owner : '') + '{' + parts.join(',') + (t.indexer ? ',[' + sigOf(t.indexer.key, d + 1) + ']:' + sigOf(t.indexer.value, d + 1) : '') + '}';
        if (t.fromTypeFn) t.__sig = s;
        return s;
      }
      case 'object': return 'o:' + t.of;
      case 'fn': return 'f' + (t.retLazy ? '@' + t.retLazy.start : '(' + (t.params || []).map(p => sigOf(p.type, d + 1)).join(',') + ')->' + sigOf(t.ret, d + 1));
      case 'typeof': return 'typeof@' + t.start;
      default: return t.k;
    }
  }
  const unLit = (a) => (a && a.k === 'lit-engine' ? a.t : a);

  // =====================================================================
  // Type parser (Luau syntax, plus the TypeScript-ish syntax of the class database)
  // =====================================================================
  const lex = (s) => CE.LuauCore.lex(s).filter(t => t.t !== 'comment');

  function TypeParser(toks, pos) { this.t = toks; this.i = pos || 0; }
  TypeParser.prototype = {
    peek(o) { return this.t[this.i + (o || 0)]; },
    is(v, o) { const x = this.peek(o); return !!x && x.v === v && x.t !== 'str'; },
    next() { return this.t[this.i++]; },
    eat(v) { if (this.is(v)) { this.i++; return true; } return false; },
    arrow() {
      if (this.is('->')) { this.i++; return true; }
      if (this.is('=') && this.is('>', 1)) { this.i += 2; return true; }
      return false;
    },
    type() {
      this.eat('|'); this.eat('&');
      let first = this.inter();
      if (!this.is('|')) return first;
      const types = [first];
      while (this.eat('|')) types.push(this.inter());
      return { k: 'union', types };
    },
    inter() {
      let a = this.postfix();
      while (this.is('&')) {
        this.i++;
        const b = this.postfix();
        a = { k: 'inter', types: [a, b] };
      }
      return a;
    },
    postfix() {
      let t = this.primary();
      for (;;) {
        if (this.is('?')) { this.i++; t = { k: 'union', types: [t, NIL] }; continue; }
        if (this.is('[') && this.is(']', 1)) { this.i += 2; t = arr(t); continue; }
        if (this.is('[') && t.k === 'ref' && /^(Instances|Services|CreatableInstances|CheckableTypes)$/.test(t.name)) {
          let d = 0; do { const x = this.next(); if (!x) break; if (x.v === '[') d++; else if (x.v === ']') d--; } while (d > 0);
          t = cls('Instance');
          continue;
        }
        return t;
      }
    },
    params(close) {
      // list of `name: type` or `type`, with `...` and optional `?`
      const ps = [];
      while (this.peek() && !this.is(close)) {
        let name = null, optional = false, rest = false;
        if (this.is('...')) { this.i++; rest = true; }
        if (this.peek() && this.peek().t === 'id' && (this.is(':', 1) || (this.is('?', 1) && this.is(':', 2)))) {
          name = this.next().v;
          if (this.eat('?')) optional = true;
          this.eat(':');
        } else if (this.peek() && this.peek().t === 'kw' && this.is(':', 1)) { name = this.next().v; this.eat(':'); }
        const type = (this.is(',') || this.is(close)) ? ANY : this.type();
        ps.push({ name: (rest ? '...' : '') + (name || ''), type, optional, rest });
        if (!this.eat(',')) break;
      }
      this.eat(close);
      return ps;
    },
    primary() {
      const x = this.peek();
      if (!x) return ANY;
      if (x.t === 'str') { this.i++; return { k: 'prim', name: 'string', lit: x.v.replace(/^[`'"]|[`'"]$/g, '') }; }
      if (x.t === 'num') { this.i++; return NUM; }
      if (x.v === '(') {
        this.i++;
        const ps = this.params(')');
        if (this.arrow()) return { k: 'fn', params: ps, ret: this.type() };
        if (ps.length === 1 && !ps[0].name) return ps[0].type;
        return { k: 'tuple', types: ps.map(p => p.type) };
      }
      if (x.v === '<') { // generic function type: <T>(a: T) -> T
        let d = 0; do { const y = this.next(); if (!y) break; if (y.v === '<') d++; else if (y.v === '>') d--; } while (d > 0);
        return this.primary();
      }
      if (x.v === '{') { this.i++; return this.tableType(); }
      if (x.v === '[') { // TS tuple
        this.i++;
        const types = [];
        while (this.peek() && !this.is(']')) { types.push(this.type()); if (!this.eat(',')) break; }
        this.eat(']');
        return { k: 'tuple', types };
      }
      if (x.t === 'kw') {
        this.i++;
        if (x.v === 'nil') return NIL;
        if (x.v === 'true' || x.v === 'false') return { k: 'prim', name: 'boolean', lit: x.v === 'true' };
        if (x.v === 'function') return PRIMS.function;
        return ANY;
      }
      if (x.t === 'id') {
        this.i++;
        if (x.v === 'typeof' && this.is('(')) {
          const start = this.i + 1;
          let d = 0; do { const y = this.next(); if (!y) break; if (y.v === '(') d++; else if (y.v === ')') d--; } while (d > 0);
          return { k: 'typeof', toks: this.t, start, end: this.i - 1 };
        }
        if (x.v === 'keyof') { this.primary(); return STR; }
        if (x.v === 'readonly' && this.peek() && this.peek().t === 'id') return this.primary();
        let name = x.v;
        while (this.is('.') && this.peek(1) && this.peek(1).t === 'id') { this.i++; name += '.' + this.next().v; }
        let args = null;
        if (this.is('<')) {
          this.i++;
          args = [];
          while (this.peek() && !this.is('>')) { args.push(this.type()); if (!this.eat(',')) break; }
          this.eat('>');
        }
        if (PRIMS[name]) return PRIMS[name];
        if (name === 'Array' || name === 'ReadonlyArray') return arr(args && args[0]);
        if (name === 'Map' || name === 'ReadonlyMap' || name === 'Record') return { k: 'map', key: (args && args[0]) || ANY, value: (args && args[1]) || ANY };
        if (name === 'Set' || name === 'ReadonlySet') return { k: 'map', key: (args && args[0]) || ANY, value: BOOL };
        if (name === 'LuaTuple') return args && args[0] && args[0].k === 'tuple' ? args[0] : ANY;
        if (/^(Partial|Readonly|Required|NonNullable)$/.test(name)) return (args && args[0]) || ANY;
        if (/^(Parameters|ReturnType|Omit|Pick|Exclude|Extract)$/.test(name)) return ANY;
        if (name === 'this') return { k: 'this' };
        if (name === 'RBXScriptSignal') return cls('RBXScriptSignal', { sig: args && args[0] });
        if (name.startsWith('Enum.')) return name === 'Enum.EnumItem' ? { k: 'enumitem', enum: null } : { k: 'enumitem', enum: name.slice(5) };
        return { k: 'ref', name, args };
      }
      this.i++;
      return ANY;
    },
    tableType() {
      const fields = new Map();
      let indexer = null, arrayElem = null;
      while (this.peek() && !this.is('}')) {
        if (this.peek().t === 'id' && (this.peek().v === 'read' || this.peek().v === 'write' || this.peek().v === 'readonly') && this.peek(1) && (this.peek(1).t === 'id' || this.peek(1).t === 'kw' || (this.peek(1).v === '[' && this.peek(1).t === 'op'))) this.i++;
        const a = this.peek();
        if (a.v === '[') {
          this.i++;
          const key = a && this.peek() && this.peek().t === 'str' ? (this.next(), STR) : this.type();
          this.eat(']');
          this.eat(':');
          indexer = { key, value: this.type() };
        } else if ((a.t === 'id' || a.t === 'kw') && (this.is(':', 1) || (this.is('?', 1) && this.is(':', 2)))) {
          this.i++;
          const optional = this.eat('?');
          this.eat(':');
          const tp = this.type();
          fields.set(a.v, { type: optional ? { k: 'union', types: [tp, NIL] } : tp });
        } else if (a.t === 'id' && this.is('(', 1)) { // TS method `name(a: T): R`
          this.i += 2;
          const ps = this.params(')');
          const ret = this.eat(':') ? this.type() : ANY;
          fields.set(a.v, { type: { k: 'fn', params: ps, ret }, method: true });
        } else {
          arrayElem = this.type();
        }
        if (!this.eat(',') && !this.eat(';')) break;
      }
      this.eat('}');
      if (arrayElem && !fields.size && !indexer) return arr(arrayElem);
      const t = { k: 'table', fields };
      if (indexer) t.indexer = indexer;
      return t;
    }
  };
  const parseTypeString = (s) => new TypeParser(lex(s), 0).type();

  // =====================================================================
  // Class database (built lazily from the roblox-ts typings + the API docs)
  // =====================================================================
  let DB = null;
  const RBXTS_ONLY = new Set(['add', 'sub', 'mul', 'div', 'idiv']);

  function splitTop(body) {
    const out = [];
    let depth = 0, cur = '';
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === '=' && body[i + 1] === '>') { cur += '=>'; i++; continue; }
      if (c === '(' || c === '{' || c === '<' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === '>' || c === ']') depth--;
      if ((c === ';' || c === '\n') && depth <= 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  /** Convert a TypeScript type string into a Luau-style display string. */
  function tsToLuauText(s) {
    let r = s.trim();
    r = r.replace(/LuaTuple<\[(.*)\]>/g, '($1)');
    for (let i = 0; i < 4; i++) r = r.replace(/(?:Readonly)?Array<([^<>]*)>/g, '{$1}');
    r = r.replace(/(?:Readonly)?Map<([^,<>]+),\s*([^<>]+)>/g, '{[$1]: $2}');
    r = r.replace(/Record<([^,<>]+),\s*([^<>]+)>/g, '{[$1]: $2}');
    r = r.replace(/(\w+(?:\.\w+)?)\s*\|\s*undefined/g, '$1?');
    r = r.replace(/\bInstances\[T\]|\bServices\[T\]|\bCreatableInstances\[T\]/g, 'Instance');
    r = r.replace(/=>/g, '->').replace(/\bvoid\b/g, '()').replace(/\bundefined\b/g, 'nil').replace(/\bunknown\b/g, 'any');
    r = r.replace(/\bthis\b/g, 'Instance');
    return r;
  }

  function buildDB() {
    const API = CE.RobloxAPI;
    const classes = new Map();
    const getClass = (name) => { if (!classes.has(name)) classes.set(name, { name, ext: [], members: new Map() }); return classes.get(name); };
    const src = CE.rbxtsCoreDts || '';
    const re = /interface\s+([A-Za-z_]\w*)(?:<[^>{]*>)?(?:\s+extends\s+([^{]+))?\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const name = m[1];
      if (/Constructor$/.test(name) || ['Array', 'ReadonlyArray', 'String', 'CheckableTypes', 'Services', 'Instances', 'CreatableInstances'].includes(name)) continue;
      // body by brace matching
      let i = re.lastIndex, depth = 1;
      const start = i;
      while (i < src.length && depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
      const body = src.slice(start, i - 1);
      const c = getClass(name);
      if (m[2]) c.ext = m[2].split(',').map(x => x.trim().replace(/<.*$/, '')).filter(x => x && !x.startsWith('Omit'));
      for (const raw of splitTop(body)) {
        const line = raw.replace(/^readonly\s+/, '');
        const nm = /^([A-Za-z_]\w*)(\?)?/.exec(line);
        if (!nm) continue;
        const mname = nm[1];
        if (RBXTS_ONLY.has(mname)) continue;
        let rest = line.slice(nm[0].length).trim();
        if (rest.startsWith('<')) { let d = 0, j = 0; do { if (rest[j] === '<') d++; else if (rest[j] === '>' && rest[j - 1] !== '=') d--; j++; } while (d > 0 && j < rest.length); rest = rest.slice(j).trim(); }
        if (rest.startsWith('(')) {
          let d = 0, j = 0; do { if (rest[j] === '(') d++; else if (rest[j] === ')') d--; j++; } while (d > 0 && j < rest.length);
          const paramsText = rest.slice(1, j - 1);
          if (/"/.test(paramsText)) continue; // roblox-ts literal overloads (e.g. WaitForChild(name: "PlayerGui"))
          const retText = rest.slice(j).replace(/^\s*:\s*/, '');
          const p = new TypeParser(lex(paramsText + ')'), 0);
          const params = p.params(')');
          let ret;
          if (/^[A-Za-z_]\w*\s+is\s+/.test(retText)) ret = BOOL; else ret = parseTypeString(retText || 'void');
          if (c.members.has(mname)) continue; // keep first overload
          c.members.set(mname, {
            name: mname, kind: 'method', params, ret,
            sig: '(' + params.map(x => x.name.replace(/^\.\.\./, '...') + (x.name ? ': ' : '') + tsToLuauText(typeTextOf(paramsText, x)) + (x.optional ? '?' : '')).join(', ') + ')' + (retText && retText !== 'void' ? ': ' + tsToLuauText(retText) : ''),
            doc: ''
          });
        } else if (rest.startsWith(':')) {
          const tt = rest.slice(1).trim();
          const type = parseTypeString(tt);
          const isEvent = type.k === 'class' && type.name === 'RBXScriptSignal';
          const member = { name: mname, kind: isEvent ? 'event' : 'prop', type, sig: ': ' + tsToLuauText(tt), doc: '' };
          if (isEvent && type.sig && type.sig.k === 'fn') {
            member.params = type.sig.params;
            member.sig = '(' + type.sig.params.map(p => p.name + ': ' + typeToString(p.type)).join(', ') + ')';
          }
          c.members.set(mname, member);
        }
      }
    }
    // Docs & extra members from the API reference
    const mergeDsl = (cname, entries) => {
      const c = getClass(cname);
      if (!c.ext.length && cname !== 'Instance') c.ext = ['Instance'];
      for (const k in entries) {
        const e = entries[k];
        const ex = c.members.get(k);
        if (ex) { if (!ex.doc) ex.doc = e.doc; continue; }
        c.members.set(k, dslMember(e));
      }
    };
    for (const s in API.services) mergeDsl(s, API.services[s]);
    mergeDsl('Instance', API.instance);
    mergeDsl('DataModel', API.dataModel);
    const inst = getClass('Instance'); inst.ext = [];
    for (const cn of API.classes) if (!classes.has(cn)) getClass(cn).ext = ['Instance'];
    // signal docs
    for (const k of ['Connect', 'Once', 'Wait', 'ConnectParallel']) {
      const sigc = classes.get('RBXScriptSignal');
      if (sigc && sigc.members.get(k) && API.commonMethods[k]) sigc.members.get(k).doc = API.commonMethods[k].doc;
    }
    // EnumItem
    const ei = getClass('EnumItem');
    ei.members.set('Name', { name: 'Name', kind: 'prop', type: STR, sig: ': string', doc: 'Name of the enum item.' });
    ei.members.set('Value', { name: 'Value', kind: 'prop', type: NUM, sig: ': number', doc: 'Numeric value of the enum item.' });
    ei.members.set('EnumType', { name: 'EnumType', kind: 'prop', type: ANY, sig: ': Enum', doc: 'The enum this item belongs to.' });
    ei.members.set('IsA', { name: 'IsA', kind: 'method', params: [{ name: 'enumName', type: STR }], ret: BOOL, sig: '(enumName: string): boolean', doc: '' });
    // Common children by name
    const children = {
      Player: { PlayerGui: 'PlayerGui', Backpack: 'Backpack', PlayerScripts: 'PlayerScripts', StarterGear: 'StarterGear', leaderstats: 'Folder' },
      Model: { Humanoid: 'Humanoid', HumanoidRootPart: 'BasePart', Head: 'BasePart', Torso: 'BasePart', UpperTorso: 'BasePart', LowerTorso: 'BasePart', Animate: 'LocalScript' },
      Humanoid: { Animator: 'Animator' }
    };
    return { classes, children };
  }
  function typeTextOf(paramsText, p) {
    // find the textual type of a parameter from the raw TS text (for display)
    const parts = splitParamsText(paramsText);
    const raw = parts.find(x => x.replace(/^\.\.\./, '').replace(/\?$/, '').split(':')[0].trim().replace(/\?$/, '') === p.name.replace(/^\.\.\./, ''));
    if (!raw) return typeToString(p.type);
    const idx = raw.indexOf(':');
    return idx >= 0 ? raw.slice(idx + 1).trim() : 'any';
  }
  function splitParamsText(s) {
    const out = []; let d = 0, cur = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '=' && s[i + 1] === '>') { cur += '=>'; i++; continue; }
      if ('(<{['.includes(c)) d++; else if (')>}]'.includes(c)) d--;
      if (c === ',' && d === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function dslMember(e) {
    const kind = e.kind === 'fn' ? 'method' : e.kind;
    const member = { name: e.name, kind, doc: e.doc, sig: e.sig };
    if (kind === 'prop') {
      member.type = parseTypeString(e.sig.replace(/^:\s*/, ''));
    } else if (kind === 'event') {
      member.type = cls('RBXScriptSignal');
      member.params = (e.params || []).map(p => ({ name: p.split(':')[0].trim(), type: parseTypeString(p.split(':').slice(1).join(':') || 'any') }));
    } else {
      const pm = /^\((.*)\)(?:\s*->\s*(.*))?$/.exec(e.sig);
      member.params = (e.params || []).map(p => { const nm = p.split(':')[0].trim(); return { name: nm.replace(/\?$/, ''), type: parseTypeString(p.split(':').slice(1).join(':') || 'any'), optional: /\?\s*$/.test(p) || /\?$/.test(nm) }; });
      member.ret = pm && pm[2] ? parseTypeString(pm[2]) : NIL;
    }
    return member;
  }
  function db() { if (!DB) { DB = buildDB(); if (DUMP) mergeDump(DB, DUMP); } return DB; }

  // ---------------- the live Roblox API dump (roblox-dump.js) ----------------
  let DUMP = null;
  /** Roblox API dump type -> engine type */
  function dumpType(vt) {
    if (!vt) return ANY;
    let name = String(vt.Name || '');
    const nullable = /\?$/.test(name);
    name = name.replace(/\?$/, '');
    let t;
    switch (vt.Category) {
      case 'Primitive':
        t = name === 'bool' ? BOOL : name === 'string' ? STR : (name === 'void' || name === 'null') ? NIL : /^(int|int64|float|double|number)$/.test(name) ? NUM : ANY;
        break;
      case 'Class': t = cls(name); break;
      case 'Enum': t = { k: 'enumitem', enum: name }; break;
      case 'Group': case 'DataType': default:
        if (/^(Content|ContentId|ProtectedString|BinaryString|SharedString|QDir|QFont)$/.test(name)) t = STR;
        else if (name === 'Array' || name === 'Objects') t = arr(name === 'Objects' ? cls('Instance') : ANY);
        else if (name === 'Dictionary' || name === 'Map') t = { k: 'map', key: STR, value: ANY };
        else if (name === 'Tuple' || name === 'Variant' || name === 'any') t = ANY;
        else if (name === 'Function') t = PRIMS.function;
        else if (name === 'CoordinateFrame') t = cls('CFrame');
        else if (name === 'int64' || name === 'double' || name === 'float' || name === 'int') t = NUM;
        else if (name === 'bool') t = BOOL;
        else t = name ? cls(name) : ANY;
    }
    return nullable ? { k: 'union', types: [t, NIL] } : t;
  }
  function dumpTypeText(vt) {
    if (!vt) return 'any';
    const name = String(vt.Name || 'any');
    if (vt.Category === 'Primitive') return ({ bool: 'boolean', int: 'number', int64: 'number', float: 'number', double: 'number', void: '()', null: 'nil' })[name] || name;
    if (vt.Category === 'Enum') return 'Enum.' + name;
    if (name === 'Array') return '{any}';
    if (name === 'Dictionary' || name === 'Map') return '{[string]: any}';
    if (name === 'Objects') return '{Instance}';
    if (name === 'Tuple' || name === 'Variant') return 'any';
    if (name === 'Function') return '(...any) -> ...any';
    return name;
  }
  const hasTag = (x, tag) => Array.isArray(x && x.Tags) && x.Tags.some(t => t === tag || (t && t.PreferredDescriptor !== undefined && tag === 'Deprecated'));
  function securityOk(m) {
    const s = m.Security;
    if (!s) return true;
    if (typeof s === 'string') return s === 'None';
    return (s.Read || 'None') === 'None';
  }
  function mergeDump(D, dump) {
    const docs = dump.docs || {};
    const docOf = (key) => { const d = docs[key]; return d && typeof d.documentation === 'string' ? d.documentation : ''; };
    for (const c of dump.classes || []) {
      if (!c || !c.Name) continue;
      let cl = D.classes.get(c.Name);
      if (!cl) { cl = { name: c.Name, ext: [], members: new Map() }; D.classes.set(c.Name, cl); }
      const sup = c.Superclass && c.Superclass !== '<<<ROOT>>>' && c.Superclass !== 'Object' ? c.Superclass : null;
      if (sup && (!cl.ext.length || (cl.ext.length === 1 && cl.ext[0] === 'Instance' && sup !== 'Instance'))) cl.ext = [sup];
      if (c.Name === 'Instance') cl.ext = [];
      if (!cl.doc) cl.doc = docOf('@roblox/globaltype/' + c.Name);
      cl.deprecated = hasTag(c, 'Deprecated');
      for (const m of c.Members || []) {
        if (!m || !m.Name || hasTag(m, 'Hidden') || hasTag(m, 'NotScriptable') || !securityOk(m)) continue;
        const doc = docOf('@roblox/globaltype/' + c.Name + '.' + m.Name);
        const deprecated = hasTag(m, 'Deprecated');
        const ex = cl.members.get(m.Name);
        if (ex) { if (!ex.doc) ex.doc = doc; if (deprecated) ex.deprecated = true; continue; }
        const params = (m.Parameters || []).map(p => ({ name: p.Name, type: dumpType(p.Type), optional: p.Default !== undefined || /\?$/.test((p.Type && p.Type.Name) || '') }));
        const ptext = (m.Parameters || []).map(p => p.Name + ': ' + dumpTypeText(p.Type) + (p.Default !== undefined ? '?' : '')).join(', ');
        if (m.MemberType === 'Property') {
          cl.members.set(m.Name, { name: m.Name, kind: 'prop', type: dumpType(m.ValueType), sig: ': ' + dumpTypeText(m.ValueType), doc, deprecated, readOnly: hasTag(m, 'ReadOnly') });
        } else if (m.MemberType === 'Function') {
          const ret = m.ReturnType ? (Array.isArray(m.ReturnType) ? { k: 'tuple', types: m.ReturnType.map(dumpType) } : dumpType(m.ReturnType)) : NIL;
          const rtext = m.ReturnType && !Array.isArray(m.ReturnType) && m.ReturnType.Name !== 'void' ? ': ' + dumpTypeText(m.ReturnType) : '';
          cl.members.set(m.Name, { name: m.Name, kind: 'method', params, ret, sig: '(' + ptext + ')' + rtext, doc, deprecated, yields: hasTag(m, 'Yields') });
        } else if (m.MemberType === 'Event') {
          cl.members.set(m.Name, { name: m.Name, kind: 'event', type: cls('RBXScriptSignal'), params, sig: '(' + ptext + ')', doc, deprecated });
        } else if (m.MemberType === 'Callback') {
          const ret = m.ReturnType ? dumpType(m.ReturnType) : ANY;
          cl.members.set(m.Name, { name: m.Name, kind: 'prop', type: { k: 'fn', params, ret }, sig: ': (' + ptext + ') -> ' + dumpTypeText(m.ReturnType), doc, deprecated });
        }
      }
    }
  }
  /** Use a Roblox API dump ({ classes, docs }) for classes and members (called by roblox-dump.js). */
  function setDump(d) {
    DUMP = d;
    if (DB) mergeDump(DB, d);
  }

  function classChain(name) {
    const out = [];
    const seen = new Set();
    const visit = (n) => {
      if (!n || seen.has(n)) return;
      seen.add(n);
      const c = db().classes.get(n);
      if (!c) return;
      out.push(c);
      for (const e of c.ext) visit(e);
    };
    visit(name);
    return out;
  }
  function classMember(name, member) {
    for (const c of classChain(name)) if (c.members.has(member)) return c.members.get(member);
    return null;
  }
  const isClass = (name) => db().classes.has(name);

  // =====================================================================
  // Type to string
  // =====================================================================
  function typeToString(t, depth, fr) {
    depth = depth || 0;
    if (!t) return 'any';
    switch (t.k) {
      case 'any': return 'any';
      case 'prim': return t.lit !== undefined ? (typeof t.lit === 'string' ? JSON.stringify(t.lit) : String(t.lit)) : t.name;
      case 'class': return t.name;
      case 'ref': return t.name;
      case 'enumitem': return t.enum ? 'Enum.' + t.enum : 'EnumItem';
      case 'enum': return 'Enum.' + t.name;
      case 'enumroot': return 'Enums';
      case 'lib': return t.name;
      case 'static': return 'typeof(' + t.name + ')';
      case 'object': return t.of;
      case 'array': return '{' + typeToString(t.elem, depth + 1, fr) + '}';
      case 'map': return '{[' + typeToString(t.key, depth + 1, fr) + ']: ' + typeToString(t.value, depth + 1, fr) + '}';
      case 'tuple': return '(' + t.types.map(x => typeToString(x, depth + 1, fr)).join(', ') + ')';
      case 'union': {
        const nonNil = t.types.filter(x => !(x.k === 'prim' && x.name === 'nil'));
        if (nonNil.length === 1 && nonNil.length < t.types.length) { const s = typeToString(nonNil[0], depth + 1, fr); return (/[ |]/.test(s) ? '(' + s + ')' : s) + '?'; }
        return t.types.map(x => typeToString(x, depth + 1, fr)).join(' | ');
      }
      case 'inter': return t.types.map(x => typeToString(x, depth + 1, fr)).join(' & ');
      case 'fn': return '(' + (t.params || []).map(p => (p.name ? p.name + ': ' : '') + typeToString(p.type, depth + 1, fr)).join(', ') + ') -> ' + (t.ret ? typeToString(t.ret, depth + 1, fr) : t.retLazy && fr && fr.ret ? typeToString(fr.ret(t), depth + 1, fr) : 'any');
      case 'table': {
        if (depth > 1) return '{...}';
        const parts = [];
        for (const [k, f] of t.fields) { parts.push(k + ': ' + (f.type ? typeToString(f.type, depth + 1, fr) : fr ? typeToString(fr(f), depth + 1, fr) : 'any')); if (parts.length > 6) { parts.push('...'); break; } }
        if (t.indexer) parts.unshift('[' + typeToString(t.indexer.key, depth + 1, fr) + ']: ' + typeToString(t.indexer.value, depth + 1, fr));
        return '{ ' + parts.join(', ') + (parts.length ? ' }' : '}');
      }
      case 'typeof': return 'typeof(...)';
      case 'mod': return t.an.str(t.t, depth);
      default: return 'any';
    }
  }

  // =====================================================================
  // Document analysis (environment)
  // =====================================================================
  const STMT_KW = new Set(['local', 'return', 'for', 'while', 'repeat', 'until', 'do', 'end', 'break', 'if', 'then', 'else', 'elseif', 'function']);
  const OPEN = { '(': ')', '[': ']', '{': '}' };
  const CLOSE = { ')': '(', ']': '[', '}': '{' };

  function Analysis(src, tokens, ctx) {
    this.src = src;
    this.ctx = ctx || null;      // { path, require(analysis, argStart, argEnd) } for cross-file requires
    this.toks = (tokens || CE.LuauCore.lex(src)).filter(t => t.t !== 'comment');
    this.decls = new Map();      // name -> [decl]
    this.aliases = new Map();    // name -> {start, pos, params: [{name, def}]}
    this.typeFns = new Map();    // name -> {fnTok, pos}: `type function Name(...)`
    this.funcs = [];             // {start (function kw idx), bodyStart, bodyEnd, name, owner, method, params, retAt}
    this.tableMembers = new Map(); // tableName -> Map(field -> {expr, fn, method})
    this.selfFields = new Map();   // tableName -> Map(field -> {expr})
    this.indexAlias = new Map();   // Class -> 'Class.prototype' for `Class.__index = Class.prototype`
    this.memo = new Map();
    this.build();
  }

  Analysis.prototype = {
    tok(i) { return this.toks[i]; },
    v(i) { const t = this.toks[i]; return t ? (t.t === 'str' ? null : t.v) : null; },

    /** index of matching close bracket for open at i */
    matchBracket(i) {
      const open = this.v(i), close = OPEN[open];
      let d = 0;
      for (let k = i; k < this.toks.length; k++) {
        const v = this.v(k);
        if (v === open) d++;
        else if (v === close) { d--; if (d === 0) return k; }
      }
      return this.toks.length - 1;
    },
    /** index of matching `end` for a block keyword at i (function/do/if/while/for) */
    matchEnd(i) {
      let d = 0, pendingDo = 0;
      for (let k = i; k < this.toks.length; k++) {
        const t = this.toks[k];
        if (t.t !== 'kw') continue;
        const v = t.v;
        if (v === 'function' || v === 'repeat') d++;
        else if (v === 'if') { if (!this.isExprIf(k)) d++; }
        else if (v === 'while' || v === 'for') { d++; pendingDo++; }
        else if (v === 'do') { if (pendingDo > 0) pendingDo--; else d++; }
        else if (v === 'end' || v === 'until') { d--; if (d === 0) return k; }
      }
      return this.toks.length - 1;
    },
    isExprIf(k) {
      const p = this.toks[k - 1];
      if (!p) return false;
      if (p.t === 'op') return ['=', '(', ',', '{', '[', '==', '~=', '<', '>', '<=', '>=', '+', '-', '*', '/', '//', '%', '^', '..', '+=', '-=', '*=', '/=', '..=', '#'].includes(p.v);
      if (p.t === 'kw') return ['return', 'and', 'or', 'not', 'in'].includes(p.v);
      return false;
    },
    /** End (exclusive) of the expression starting at i */
    exprEnd(i) {
      let depth = 0, prevValue = false, ifDepth = 0;
      for (let k = i; k < this.toks.length; k++) {
        const t = this.toks[k], v = t.t === 'str' ? null : t.v;
        if (v && OPEN[v]) { depth++; prevValue = false; continue; }
        if (v && CLOSE[v]) { if (depth === 0) return k; depth--; prevValue = true; continue; }
        if (depth > 0) continue;
        if (v === ',' || v === ';') return k;
        if (t.t === 'kw') {
          if (v === 'function') { if (prevValue) return k; k = this.matchEnd(k); prevValue = true; continue; }
          if (v === 'if' && !prevValue) { ifDepth++; continue; }
          if (ifDepth > 0 && (v === 'then' || v === 'elseif')) { prevValue = false; continue; }
          if (ifDepth > 0 && v === 'else') { ifDepth--; prevValue = false; continue; }
          if (v === 'and' || v === 'or' || v === 'not') { prevValue = false; continue; }
          if (v === 'nil' || v === 'true' || v === 'false') { if (prevValue) return k; prevValue = true; continue; }
          return k;
        }
        if (t.t === 'id' || t.t === 'num') { if (prevValue) return k; prevValue = true; continue; }
        if (t.t === 'str') { prevValue = true; continue; }
        if (v === '...') { if (prevValue) return k; prevValue = true; continue; }
        if (v === '=' || v === '+=' || v === '-=' || v === '*=' || v === '/=' || v === '..=') return k;
        prevValue = false;
      }
      return this.toks.length;
    },
    /** Find end (exclusive) of a type starting at i */
    typeEnd(i) {
      const p = new TypeParser(this.toks, i);
      p.type();
      return p.i;
    },

    addDecl(d) {
      if (!this.decls.has(d.name)) this.decls.set(d.name, []);
      this.decls.get(d.name).push(d);
    },

    build() {
      const T = this.toks;
      // functions first (for scopes)
      for (let i = 0; i < T.length; i++) {
        if (T[i].t !== 'kw' || T[i].v !== 'function') continue;
        let j = i + 1, name = null, owner = null, method = false;
        if (T[j] && T[j].t === 'id') {
          const parts = [T[j].v]; j++;
          while ((this.v(j) === '.' || this.v(j) === ':') && T[j + 1] && T[j + 1].t === 'id') { if (this.v(j) === ':') method = true; parts.push(T[j + 1].v); j += 2; }
          name = parts.join('.');
          if (parts.length > 1) owner = parts.slice(0, -1).join('.');
        }
        let generics = null;
        if (this.v(j) === '<') {
          generics = [];
          let d = 0;
          do { if (this.v(j) === '<') d++; else if (this.v(j) === '>') d--; else if (d === 1 && T[j].t === 'id' && (this.v(j - 1) === '<' || this.v(j - 1) === ',')) generics.push(T[j].v); j++; } while (d > 0 && j < T.length);
        }
        if (this.v(j) !== '(') continue;
        const pClose = this.matchBracket(j);
        const params = [];
        let k = j + 1;
        while (k < pClose) {
          const t = T[k];
          if (t.t === 'id' || t.v === '...') {
            const p = { name: t.v, idx: k, ann: null };
            if (this.v(k + 1) === ':') { p.ann = k + 2; k = this.typeEnd(k + 2); }
            else k++;
            params.push(p);
          } else k++;
          if (this.v(k) === ',') k++;
        }
        let retAt = null, bodyStart = pClose + 1;
        if (this.v(pClose + 1) === ':') { retAt = pClose + 2; bodyStart = this.typeEnd(pClose + 2); }
        const bodyEnd = this.matchEnd(i);
        const isLocal = T[i - 1] && T[i - 1].v === 'local';
        let anonName = null;
        if (!name && this.v(i - 1) === '=') {
          // local x = function / X.y = function
          let a = i - 2; const parts = [];
          while (a >= 0 && T[a].t === 'id') { parts.unshift(T[a].v); if (this.v(a - 1) === '.' || this.v(a - 1) === ':') a -= 2; else break; }
          if (parts.length) { anonName = parts.join('.'); if (parts.length > 1) owner = parts.slice(0, -1).join('.'); }
        }
        const f = { start: i, bodyStart, bodyEnd, name: name || anonName, owner, method, params, retAt, isLocal, generics };
        this.funcs.push(f);
      }
      const scopeOf = (idx) => {
        let best = null;
        for (const f of this.funcs) if (idx > f.bodyStart - 1 && idx < f.bodyEnd && (!best || f.bodyStart > best.bodyStart)) best = f;
        return best ? [best.bodyStart, best.bodyEnd] : null;
      };
      for (const f of this.funcs) {
        const scope = [f.bodyStart, f.bodyEnd];
        for (const p of f.params) this.addDecl({ name: p.name, pos: p.idx, scope, ann: p.ann, param: true, fn: f });
        if (f.method && f.owner) this.addDecl({ name: 'self', pos: f.bodyStart, scope, selfOf: f.owner });
        if (f.name && !f.owner) {
          this.addDecl({ name: f.name, pos: f.isLocal ? f.start : f.start, scope: f.isLocal ? scopeOf(f.start) : null, func: f });
        }
        if (f.owner) {
          const tm = this.tableMembers.get(f.owner) || new Map();
          tm.set(f.name.split('.').pop(), { func: f, method: f.method });
          this.tableMembers.set(f.owner, tm);
        }
      }

      const metas = [];
      for (let i = 0; i < T.length; i++) {
        const t = T[i];
        if (t.t === 'id' && t.v === 'setmetatable' && this.v(i + 1) === '(' && T[i + 2] && T[i + 2].t === 'id' && this.v(i + 3) === ',' &&
            T[i + 4] && T[i + 4].t === 'id' && this.v(i + 5) === ')' && !['=', 'return', '(', ',', 'local', '.', ':'].includes(this.v(i - 1))) {
          // statement form: setmetatable(self, Class)  → self is an object of Class
          metas.push({ name: T[i + 2].v, mt: T[i + 4].v, at: i });
        }
        if (t.t === 'kw' && t.v === 'local' && T[i + 1] && T[i + 1].t === 'id') {
          // local a: T, b = e1, e2
          const names = [];
          let k = i + 1;
          while (T[k] && T[k].t === 'id') {
            const d = { name: T[k].v, pos: k, ann: null };
            k++;
            if (this.v(k) === '<') { while (T[k] && this.v(k) !== '>') k++; k++; } // attributes like <const>
            if (this.v(k) === ':') { d.ann = k + 1; k = this.typeEnd(k + 1); }
            names.push(d);
            if (this.v(k) === ',') k++; else break;
          }
          const exprs = [];
          if (this.v(k) === '=') {
            let e = k + 1;
            for (;;) {
              const end = this.exprEnd(e);
              exprs.push([e, end]);
              if (this.v(end) === ',') e = end + 1; else break;
            }
          }
          const scope = scopeOf(i);
          names.forEach((d, n) => {
            d.scope = scope;
            if (exprs[n]) { d.expr = exprs[n][0]; d.exprEnd = exprs[n][1]; }
            else if (exprs.length && n >= exprs.length) { d.exprMulti = exprs[exprs.length - 1][0]; d.multiIndex = n - exprs.length + 1; }
            this.addDecl(d);
          });
        } else if (t.t === 'kw' && t.v === 'for') {
          const loopEnd = this.matchEnd(i);
          let doIdx = i + 1; while (doIdx < loopEnd && this.v(doIdx) !== 'do') doIdx++;
          const scope = [i, loopEnd];
          if (T[i + 1] && T[i + 1].t === 'id' && this.v(i + 2) === '=') {
            this.addDecl({ name: T[i + 1].v, pos: i + 1, scope, type: NUM });
          } else {
            const vars = []; let k = i + 1;
            while (T[k] && T[k].t === 'id') { const d = { name: T[k].v, pos: k, scope, ann: null }; k++; if (this.v(k) === ':') { d.ann = k + 1; k = this.typeEnd(k + 1); } vars.push(d); if (this.v(k) === ',') k++; else break; }
            if (this.v(k) === 'in') vars.forEach((d, n) => { d.iter = k + 1; d.iterIndex = n; this.addDecl(d); });
          }
        } else if (t.t === 'id' && t.v === 'type' && T[i + 1] && T[i + 1].t === 'kw' && T[i + 1].v === 'function' && T[i + 2] && T[i + 2].t === 'id' && this.v(i - 1) !== '.') {
          this.typeFns.set(T[i + 2].v, { fnTok: i + 1, pos: i });
        } else if (t.t === 'id' && t.v === 'type' && T[i + 1] && T[i + 1].t === 'id' && (this.v(i + 2) === '=' || this.v(i + 2) === '<')) {
          let k = i + 2;
          let params = null;
          if (this.v(k) === '<') {
            // type Name<T, S = any, U... = ...> = ...
            params = [];
            k++;
            while (T[k] && this.v(k) !== '>') {
              if (T[k].t !== 'id') { k++; continue; }
              const prm = { name: T[k].v, def: null };
              k++;
              if (this.v(k) === '...') k++;
              if (this.v(k) === '=') { prm.def = k + 1; k = this.typeEnd(k + 1); }
              params.push(prm);
              if (this.v(k) === ',') k++;
            }
            k++;
          }
          if (this.v(k) === '=') this.aliases.set(T[i + 1].v, { start: k + 1, pos: i, params });
        } else if (t.t === 'id' && this.v(i + 1) === '.' && T[i + 2] && T[i + 2].t === 'id' && this.v(i + 3) === '=' && (this.v(i - 1) !== '.' && this.v(i - 1) !== ':')) {
          // X.field = expr   /   self.field = expr
          const owner = t.v, field = T[i + 2].v;
          if (owner === 'self') {
            const f = this.funcs.filter(fn => i > fn.bodyStart && i < fn.bodyEnd && fn.owner).sort((a, b) => b.bodyStart - a.bodyStart)[0];
            const selfOwner = f ? f.owner : null;
            const localSelf = this.lookup('self', i);
            const ownerName = (localSelf && localSelf.selfOf) || selfOwner;
            if (ownerName) {
              const sf = this.selfFields.get(ownerName) || new Map();
              if (!sf.has(field)) sf.set(field, { expr: i + 4 });
              this.selfFields.set(ownerName, sf);
            }
          } else if (field === '__index') {
            // Class.__index = Class.prototype
            let j = i + 4; const parts = [];
            while (T[j] && T[j].t === 'id') { parts.push(T[j].v); if (this.v(j + 1) === '.' && T[j + 2] && T[j + 2].t === 'id') j += 2; else break; }
            if (parts.length && this.v(j + 1) !== '(' && parts.join('.') !== owner) this.indexAlias.set(owner, parts.join('.'));
          } else {
            const tm = this.tableMembers.get(owner) || new Map();
            if (!tm.has(field)) tm.set(field, { expr: i + 4 });
            this.tableMembers.set(owner, tm);
          }
        }
      }
      this.applyMetas(metas);
    },

    applyMetas(metas) {
      for (const m of metas) { const d = this.lookup(m.name, m.at); if (d && !d.ann && !d.param) d.metatable = m.mt; }
    },

    lookup(name, at) {
      const list = this.decls.get(name);
      if (!list) return null;
      let best = null;
      for (const d of list) {
        if (d.pos >= at && !d.func) continue;
        if (d.scope && (at < d.scope[0] || at > d.scope[1])) continue;
        if (!best || d.pos > best.pos || (best.scope && d.scope && d.scope[0] > best.scope[0] && d.pos >= best.pos)) best = d;
      }
      if (!best) {
        // function declared later in the file (top-level)
        for (const d of list) if (d.func && !d.scope) return d;
      }
      return best;
    },

    // ---------------- type resolution ----------------
    resolve(t, guard) {
      guard = guard || 0;
      if (!t || guard > 12) return ANY;
      if (t.k === 'mod') return t;
      if (t.k === 'ref' && t.name.includes('.') && !this.aliases.has(t.name)) {
        // Module.TypeName where Module = require(...)
        const dot = t.name.indexOf('.');
        const d = this.lookup(t.name.slice(0, dot), this.toks.length);
        const mt = d ? this.declType(d, guard + 1) : null;
        if (mt && mt.k === 'mod') {
          const args = t.args ? t.args.map(a => ({ k: 'lit-engine', t: wrapMod(this, this.resolve(unLit(a), guard + 1)) })) : t.args;
          return wrapMod(mt.an, mt.an.resolve({ k: 'ref', name: t.name.slice(dot + 1), args }, guard + 1));
        }
      }
      if (t.k === 'lit-engine') return t.t;
      if (t.k === 'ref') {
        const al = this.aliases.get(t.name);
        if (al && al.params && al.params.length) return this.instantiate(t, al, guard);
        if (al) {
          const key = 'alias:' + t.name;
          if (this.memo.has(key)) return this.memo.get(key) || ANY;
          this.memo.set(key, null);
          const p = new TypeParser(this.toks, al.start);
          const r = this.resolve(p.type(), guard + 1);
          this.memo.set(key, r);
          return r;
        }
        if (this.typeFns.has(t.name)) return this.runTypeFn(t, guard);
        if ((t.name === 'index' || t.name === 'rawget') && t.args && t.args.length === 2) {
          // built-in type function index<T, "Key">
          const base = this.resolve(unLit(t.args[0]), guard + 1), key = this.resolve(unLit(t.args[1]), guard + 1);
          if (key.k === 'prim' && typeof key.lit === 'string') return this.resolve(this.member(base, key.lit, '.', guard + 1), guard + 1);
          return ANY;
        }
        if (isClass(t.name)) return cls(t.name);
        if (CE.RobloxAPI.datatypes[t.name]) return cls(t.name);
        // OOP class name used as a type (e.g. Shop where Shop = {} with __index)
        if (this.tableMembers.has(t.name) || this.selfFields.has(t.name)) return { k: 'object', of: t.name };
        return ANY;
      }
      if (t.k === 'typeof') return this.infer(t.start, t.end, guard + 1);
      if (t.k === 'union') {
        const types = t.types.map(x => this.resolve(x, guard + 1));
        return { k: 'union', types };
      }
      if (t.k === 'inter') {
        const parts = t.types.map(x => this.resolve(x, guard + 1));
        const fields = new Map();
        for (const p of parts) if (p.k === 'table') for (const [k, v] of p.fields) fields.set(k, v);
        if (fields.size) return { k: 'table', fields };
        return parts[0];
      }
      return t;
    },
    parseTypeAt(idx) { return new TypeParser(this.toks, idx).type(); },

    /** Generic alias with arguments: type Box<T, S = any> = { value: T } */
    instantiate(t, al, guard) {
      const args = t.args || [];
      const key = 'alias:' + t.name + '<' + args.map(a => sigOf(a)).join(',') + '>';
      if (this.memo.has(key)) return this.memo.get(key) || ANY;
      this.memo.set(key, null);
      const env = new Map();
      al.params.forEach((p, i) => {
        let a = unLit(args[i]);
        if (!a && p.def != null) a = subst(this.parseTypeAt(p.def), env); // defaults can use earlier parameters
        env.set(p.name, a || ANY);
      });
      let r = ANY;
      try { r = this.resolve(subst(new TypeParser(this.toks, al.start).type(), env), guard + 1); } catch (e) { r = ANY; }
      this.memo.set(key, r);
      return r;
    },

    /** `type function Name(...)`: run it (luau-typefn.js) on the resolved arguments. */
    runTypeFn(t, guard) {
      const args = (t.args || []).map(a => this.resolve(unLit(a), guard + 1));
      const key = 'tf:' + t.name + '<' + args.map(a => sigOf(a)).join(',') + '>';
      if (this.memo.has(key)) return this.memo.get(key) || ANY;
      this.memo.set(key, null);
      let r = null;
      try { r = CE.LuauTypeFn ? CE.LuauTypeFn.evaluate(this, t.name, args) : null; } catch (e) { r = null; }
      this.memo.set(key, r || ANY);
      return r || ANY;
    },

    /** Types of call arguments between [start, end), wrapped so other files can read them. */
    argTypes(start, end, guard) {
      const out = [];
      let d = 0, s = start;
      for (let k = start; k <= end; k++) {
        const v = k < end ? this.v(k) : ',';
        if (k < end && this.toks[k].t === 'kw' && v === 'function') { k = this.matchEnd(k); continue; }
        if (v && OPEN[v]) d++;
        else if (v && CLOSE[v]) d--;
        else if (d === 0 && v === ',') { if (k > s) out.push(wrapMod(this, this.infer(s, k, guard))); s = k + 1; }
      }
      return out;
    },

    /** Bind a generic function's type parameters from the call's argument types. */
    unify(raw, arg, env, gens, d) {
      if (!raw || !arg || d > 8) return;
      if (raw.k === 'ref' && !raw.args && gens.has(raw.name)) { if (!env.has(raw.name)) env.set(raw.name, arg); return; }
      if (raw.k === 'ref' && this.aliases.has(raw.name)) {
        const al = this.aliases.get(raw.name);
        let body = new TypeParser(this.toks, al.start).type();
        if (al.params && al.params.length) {
          const aenv = new Map();
          al.params.forEach((p, i) => { const a = raw.args && raw.args[i]; if (a) aenv.set(p.name, a); });
          body = subst(body, aenv);
        }
        this.unify(body, arg, env, gens, d + 1);
        return;
      }
      if (raw.k === 'union') { for (const x of raw.types) if (!(x.k === 'prim' && x.name === 'nil')) this.unify(x, arg, env, gens, d + 1); return; }
      const an2 = arg.k === 'mod' ? arg.an : this;
      let at = stripNil(an2.resolve(arg.k === 'mod' ? arg.t : arg));
      if (at.k === 'mod') { this.unify(raw, at, env, gens, d + 1); return; }
      if (raw.k === 'table' && (at.k === 'table' || at.k === 'object')) {
        const fields = an2.fieldsOf(at);
        for (const [name, rf] of raw.fields) {
          const af = fields.get(name);
          if (af && rf.type) this.unify(rf.type, wrapMod(an2, an2.fieldType(af)), env, gens, d + 1);
        }
        if (raw.indexer && at.indexer) {
          this.unify(raw.indexer.key, wrapMod(an2, at.indexer.key), env, gens, d + 1);
          this.unify(raw.indexer.value, wrapMod(an2, at.indexer.value), env, gens, d + 1);
        }
      } else if (raw.k === 'array' && at.k === 'array') this.unify(raw.elem, wrapMod(an2, at.elem), env, gens, d + 1);
      else if (raw.k === 'map' && at.k === 'map') { this.unify(raw.key, wrapMod(an2, at.key), env, gens, d + 1); this.unify(raw.value, wrapMod(an2, at.value), env, gens, d + 1); }
    },
    genericReturn(f, args, guard) {
      const gens = new Set(f.generics);
      const env = new Map();
      const params = f.params.filter(p => !(f.method && p.name === 'self'));
      params.forEach((p, i) => { if (p.ann != null && args[i]) this.unify(this.parseTypeAt(p.ann), args[i], env, gens, 0); });
      if (!env.size) return null;
      for (const g of gens) if (!env.has(g)) env.set(g, ANY);
      return this.resolve(subst(this.parseTypeAt(f.retAt), env), guard);
    },

    declType(d, guard) {
      if (!d) return ANY;
      if (d.type) return d.type;
      const key = d;
      if (this.memo.has(key)) return this.memo.get(key) || ANY;
      this.memo.set(key, null);
      let t = ANY;
      try {
        if (d.ann != null) t = this.resolve(this.parseTypeAt(d.ann), guard);
        else if (d.selfOf) t = { k: 'object', of: d.selfOf };
        else if (d.func) t = this.funcType(d.func, guard);
        else if (d.expr != null) {
          t = this.infer(d.expr, d.exprEnd, guard);
          if (d.metatable) t = { k: 'object', of: d.metatable, base: t.k === 'table' ? t : null };
          else if (t.k === 'table' && !t.owner) t = Object.assign({}, t, { owner: d.name });
        } else if (d.exprMulti != null) {
          const r = this.infer(d.exprMulti, this.exprEnd(d.exprMulti), guard);
          t = r.k === 'tuple' ? (r.types[d.multiIndex] || ANY) : ANY;
        } else if (d.iter != null) {
          t = this.iterType(d.iter, d.iterIndex, guard);
        }
      } catch (e) { t = ANY; }
      this.memo.set(key, t);
      return t;
    },

    funcType(f, guard) {
      const params = f.params.filter(p => !(f.method && p.name === 'self')).map(p => ({ name: p.name, type: p.ann != null ? this.resolve(this.parseTypeAt(p.ann), guard) : ANY }));
      return { k: 'fn', params, retLazy: f, method: f.method, owner: f.owner };
    },
    fnReturn(fnType, guard, argsThunk) {
      if (fnType.k === 'mod') return wrapMod(fnType.an, fnType.an.fnReturn(fnType.t, guard, argsThunk));
      if (fnType.ret) return this.resolve(fnType.ret, guard);
      const f = fnType.retLazy;
      if (!f) return ANY;
      if (argsThunk && f.generics && f.generics.length && f.retAt != null) {
        let g = null;
        try { g = this.genericReturn(f, argsThunk(), guard); } catch (e) { g = null; }
        if (g) return g;
      }
      const key = 'ret:' + f.start;
      if (this.memo.has(key)) return this.memo.get(key) || ANY;
      this.memo.set(key, null);
      let r = ANY;
      if (f.retAt != null) r = this.resolve(this.parseTypeAt(f.retAt), guard);
      else {
        // first `return expr` directly in this function
        for (let k = f.bodyStart; k < f.bodyEnd; k++) {
          const t = this.toks[k];
          if (t.t === 'kw' && t.v === 'function') { k = this.matchEnd(k); continue; }
          if (t.t === 'kw' && t.v === 'return') {
            const end = this.exprEnd(k + 1);
            if (end > k + 1) { r = this.infer(k + 1, end, (guard || 0) + 1); if (r.k !== 'any') break; }
          }
        }
      }
      this.memo.set(key, r);
      return r;
    },

    iterType(start, index, guard) {
      const end = this.exprEnd(start);
      const T = this.toks;
      let src = null;
      if (T[start] && T[start].t === 'id' && (T[start].v === 'pairs' || T[start].v === 'ipairs') && this.v(start + 1) === '(') {
        const close = this.matchBracket(start + 1);
        src = stripNil(this.infer(start + 2, close, guard));
        if (T[start].v === 'ipairs') return index === 0 ? NUM : (src.k === 'array' ? src.elem : src.k === 'table' && src.indexer ? src.indexer.value : ANY);
      } else src = stripNil(this.infer(start, end, guard));
      if (!src) return ANY;
      if (src.k === 'mod') return src.t.k === 'table' && src.t.indexer ? wrapMod(src.an, index === 0 ? src.t.indexer.key : src.t.indexer.value) : ANY;
      if (src.k === 'array') return index === 0 ? NUM : src.elem;
      if (src.k === 'map') return index === 0 ? src.key : src.value;
      if (src.k === 'table' && src.indexer) return index === 0 ? src.indexer.key : src.indexer.value;
      return ANY;
    },

    /** Infer the type of the expression between token indexes [start, end). */
    infer(start, end, guard) {
      guard = (guard || 0) + 1;
      if (guard > 25 || start == null || start >= (end == null ? this.toks.length : end)) return ANY;
      if (end == null) end = this.exprEnd(start);
      // find top-level `::` cast or binary operators
      let depth = 0;
      for (let k = start; k < end; k++) {
        const v = this.v(k);
        if (v && OPEN[v]) depth++;
        else if (v && CLOSE[v]) depth--;
        else if (depth === 0 && this.toks[k].t === 'kw' && v === 'function') { k = this.matchEnd(k); }
        else if (depth === 0 && v === '::') {
          return this.resolve(this.parseTypeAt(k + 1), guard);
        }
      }
      // binary operators at top level (lowest precedence first)
      const top = this.topOps(start, end);
      if (top.or != null) { const a = stripNil(this.infer(start, top.or, guard)); return a.k !== 'any' && !(a.k === 'prim' && a.name === 'nil') ? a : this.infer(top.or + 1, end, guard); }
      if (top.and != null) return this.infer(top.and + 1, end, guard);
      if (top.cmp) return BOOL;
      if (top.concat) return STR;
      if (top.arith) return NUM;
      return this.infer1(start, end, guard);
    },
    topOps(start, end) {
      const r = { or: null, and: null, cmp: false, concat: false, arith: false };
      let depth = 0, prevValue = false, ifd = 0;
      for (let k = start; k < end; k++) {
        const t = this.toks[k], v = t.t === 'str' ? null : t.v;
        if (v && OPEN[v]) { depth++; continue; }
        if (v && CLOSE[v]) { depth--; prevValue = true; continue; }
        if (depth) continue;
        if (t.t === 'kw' && v === 'function') { k = this.matchEnd(k); prevValue = true; continue; }
        if (t.t === 'kw' && v === 'if') { ifd++; continue; }
        if (ifd) { if (v === 'else') ifd--; continue; }
        if (v === 'or' && r.or == null) r.or = k;
        else if (v === 'and' && r.and == null) r.and = k;
        else if (['==', '~=', '<', '>', '<=', '>='].includes(v)) r.cmp = true;
        else if (v === '..') r.concat = true;
        else if (prevValue && ['+', '-', '*', '/', '//', '%', '^'].includes(v)) r.arith = true;
        prevValue = t.t === 'id' || t.t === 'num' || t.t === 'str' || v === 'nil' || v === 'true' || v === 'false';
      }
      if (r.or != null) r.and = null;
      return r;
    },

    /** primary expression with suffixes */
    infer1(start, end, guard) {
      const T = this.toks;
      const t = T[start];
      if (!t) return ANY;
      if (t.t === 'str') return STR;
      if (t.t === 'num') return NUM;
      if (t.t === 'kw') {
        if (t.v === 'nil') return NIL;
        if (t.v === 'true' || t.v === 'false') return BOOL;
        if (t.v === 'not') return BOOL;
        if (t.v === 'function') {
          const f = this.funcs.find(fn => fn.start === start);
          return f ? this.funcType(f, guard) : PRIMS.function;
        }
        if (t.v === 'if') {
          let k = start + 1; while (k < end && this.v(k) !== 'then') k++;
          let e = k + 1, d = 0;
          for (; e < end; e++) { const v = this.v(e); if (v && OPEN[v]) d++; else if (v && CLOSE[v]) d--; else if (!d && (v === 'else' || v === 'elseif')) break; }
          return this.infer(k + 1, e, guard);
        }
        return ANY;
      }
      if (t.v === '#') return NUM;
      if (t.v === '-') return NUM;
      if (t.v === '...') return ANY;
      let cur, k = start;
      if (t.v === '(') {
        const close = this.matchBracket(start);
        cur = this.infer(start + 1, close, guard);
        if (cur.k === 'tuple') cur = cur.types[0] || ANY;
        k = close + 1;
      } else if (t.v === '{') {
        const close = this.matchBracket(start);
        cur = this.tableCtor(start, close, guard);
        k = close + 1;
      } else if (t.t === 'id') {
        cur = this.identType(t.v, start, guard);
        k = start + 1;
      } else return ANY;
      return this.suffixes(cur, k, end, guard, start);
    },

    identType(name, at, guard) {
      const d = this.lookup(name, at);
      if (d) return this.declType(d, guard);
      const API = CE.RobloxAPI;
      if (name === 'game') return cls('DataModel');
      if (name === 'workspace' || name === 'Workspace') return cls('Workspace');
      if (name === 'script') return cls('LuaSourceContainer');
      if (name === 'Enum') return { k: 'enumroot' };
      if (API.libs[name]) return { k: 'lib', name };
      if (API.datatypes[name]) return { k: 'static', name };
      if (name === 'shared' || name === '_G') return ANY;
      if (API.globals[name] && API.globals[name].kind === 'fn') return { k: 'global', name };
      return ANY;
    },

    tableCtor(open, close, guard) {
      const fields = new Map();
      let k = open + 1, elems = [];
      while (k < close) {
        if (this.toks[k].t === 'id' && this.v(k + 1) === '=' ) {
          const e = this.exprEnd(k + 2);
          const name = this.toks[k].v;
          const exprStart = k + 2, exprEnd = Math.min(e, close);
          fields.set(name, { expr: exprStart, exprEnd, func: this.toks[exprStart] && this.toks[exprStart].v === 'function' && this.toks[exprStart].t === 'kw' });
          k = exprEnd;
        } else if (this.v(k) === '[') {
          const c = this.matchBracket(k);
          k = this.exprEnd(c + 2);
        } else {
          const e = Math.min(this.exprEnd(k), close);
          if (e > k) elems.push([k, e]);
          k = e;
        }
        if (this.v(k) === ',' || this.v(k) === ';') k++;
        else if (k < close && this.exprEnd(k) === k) k++;
      }
      if (!fields.size && elems.length) return arr(this.infer(elems[0][0], elems[0][1], guard));
      return { k: 'table', fields };
    },

    /** Apply `.x`, `:m(...)`, `(...)`, `[...]` suffixes */
    suffixes(cur, k, end, guard, baseStart) {
      const T = this.toks;
      const baseTok = T[baseStart];
      let pathName = baseTok && baseTok.t === 'id' ? baseTok.v : null;
      while (k < end) {
        const v = this.v(k);
        if (v === '.' && T[k + 1] && (T[k + 1].t === 'id' || T[k + 1].t === 'kw')) {
          const name = T[k + 1].v;
          cur = this.member(cur, name, '.', guard);
          pathName = pathName ? pathName + '.' + name : null;
          k += 2;
        } else if (v === ':' && T[k + 1] && T[k + 1].t === 'id') {
          const name = T[k + 1].v;
          let argStart = k + 2, argEnd = k + 2, next;
          if (this.v(k + 2) === '(') { argEnd = this.matchBracket(k + 2); argStart = k + 3; next = argEnd + 1; }
          else if (T[k + 2] && T[k + 2].t === 'str') { argStart = k + 2; argEnd = k + 3; next = k + 3; }
          else if (this.v(k + 2) === '{') { argEnd = this.matchBracket(k + 2) + 1; next = argEnd; }
          else return ANY;
          cur = this.methodCall(cur, name, argStart, argEnd, guard);
          pathName = null;
          k = next;
        } else if (v === '(' || (T[k] && T[k].t === 'str') || v === '{') {
          let argStart, argEnd, next;
          if (v === '(') { argEnd = this.matchBracket(k); argStart = k + 1; next = argEnd + 1; }
          else if (v === '{') { argStart = k; argEnd = this.matchBracket(k) + 1; next = argEnd; }
          else { argStart = k; argEnd = k + 1; next = k + 1; }
          cur = this.call(cur, pathName, argStart, argEnd, guard);
          pathName = null;
          k = next;
        } else if (v === '[') {
          const c = this.matchBracket(k);
          cur = stripNil(cur);
          if (cur.k === 'array') cur = cur.elem;
          else if (cur.k === 'map') cur = cur.value;
          else if (cur.k === 'table' && cur.indexer) cur = cur.indexer.value;
          else if (cur.k === 'mod' && cur.t.k === 'table' && cur.t.indexer) cur = wrapMod(cur.an, cur.t.indexer.value);
          else if (cur.k === 'table' && T[k + 1] && T[k + 1].t === 'str' && this.v(k + 2) === ']') { const f = this.fieldsOf(cur).get(T[k + 1].v.slice(1, -1)); cur = f ? this.fieldType(f, guard) : ANY; }
          else cur = ANY;
          pathName = null;
          k = c + 1;
        } else break;
        if (cur.k === 'any' && k < end) return ANY;
      }
      return cur;
    },

    firstStringArg(argStart, argEnd) {
      const t = this.toks[argStart];
      if (t && t.t === 'str' && argStart < argEnd) return t.v.replace(/^[`'"]|[`'"]$/g, '');
      return null;
    },

    methodCall(recv, name, argStart, argEnd, guard) {
      recv = stripNil(recv);
      const s = this.firstStringArg(argStart, argEnd);
      if ((name === 'GetService' || name === 'FindService') && s) return isClass(s) ? cls(s) : cls('Instance');
      if (/^(FindFirstChildOfClass|FindFirstChildWhichIsA|FindFirstAncestorOfClass|FindFirstAncestorWhichIsA)$/.test(name) && s) {
        const r = isClass(s) ? cls(s) : cls('Instance');
        return { k: 'union', types: [r, NIL] };
      }
      if ((name === 'WaitForChild' || name === 'FindFirstChild' || name === 'FindFirstDescendant') && s) {
        let r = null;
        if (recv.k === 'class') {
          const kids = db().children;
          for (const c of classChain(recv.name)) if (kids[c.name] && kids[c.name][s]) { r = cls(kids[c.name][s]); break; }
          if (!r && recv.name === 'Model' && kids.Model[s]) r = cls(kids.Model[s]);
        }
        if (!r && (isClass(s) && s !== 'Instance')) r = cls(s);
        if (!r) r = cls('Instance');
        return name === 'WaitForChild' ? r : { k: 'union', types: [r, NIL] };
      }
      if (name === 'Clone' && recv.k !== 'any') return recv;
      if (recv.k === 'prim' && recv.name === 'string') {
        const e = CE.RobloxAPI.libs.string[name];
        return e ? this.apiRet(e) : ANY;
      }
      const m = this.member(recv, name, ':', guard);
      return this.callResult(m, guard, () => this.argTypes(argStart, argEnd, guard));
    },

    call(fnT, pathName, argStart, argEnd, guard) {
      const s = this.firstStringArg(argStart, argEnd);
      if (pathName === 'Instance.new' && s) return isClass(s) ? cls(s) : cls('Instance');
      if (pathName === 'setmetatable') {
        // setmetatable(tbl, Mt) -> object of Mt
        let d = 0, comma = -1;
        for (let k = argStart; k < argEnd; k++) { const v = this.v(k); if (v && OPEN[v]) d++; else if (v && CLOSE[v]) d--; else if (!d && v === ',') { comma = k; break; } }
        if (comma > 0 && this.toks[comma + 1] && this.toks[comma + 1].t === 'id') {
          const mtName = this.toks[comma + 1].v;
          const first = this.infer(argStart, comma, guard);
          return { k: 'object', of: mtName, base: first.k === 'table' ? first : null };
        }
        return this.infer(argStart, comma > 0 ? comma : argEnd, guard);
      }
      if (pathName === 'require') {
        if (!this.ctx || !this.ctx.require) return ANY;
        try { return this.ctx.require(this, argStart, argEnd) || ANY; } catch (e) { return ANY; }
      }
      if (pathName === 'typeof' || pathName === 'type' || pathName === 'tostring') return STR;
      if (pathName === 'tonumber') return { k: 'union', types: [NUM, NIL] };
      if (pathName === 'pcall' || pathName === 'xpcall') return BOOL;
      if (pathName === 'table.clone' || pathName === 'table.freeze') return this.infer(argStart, this.exprEnd(argStart), guard);
      if (pathName === 'table.unpack' || pathName === 'unpack') { const a = stripNil(this.infer(argStart, this.exprEnd(argStart), guard)); return a.k === 'array' ? a.elem : ANY; }
      if (fnT.k === 'global') {
        const e = CE.RobloxAPI.globals[fnT.name];
        return e ? this.apiRet(e) : ANY;
      }
      return this.callResult(fnT, guard, () => this.argTypes(argStart, argEnd, guard));
    },

    callResult(m, guard, argsThunk) {
      if (!m) return ANY;
      m = stripNil(m);
      if (m.k === 'mod') return wrapMod(m.an, m.an.callResult(m.t, guard, argsThunk));
      if (m.k === 'fn') {
        const r = this.fnReturn(m, guard, argsThunk);
        return r.k === 'tuple' ? (r.types[0] || ANY) : r;
      }
      if (m.k === 'member') {
        if (m.m.ret) { const r = this.resolve(m.m.ret, guard); return r.k === 'tuple' ? (r.types[0] || ANY) : r; }
        return ANY;
      }
      if (m.k === 'apifn') return this.apiRet(m.e);
      return ANY;
    },
    apiRet(e) {
      const mm = /->\s*(.*)$/.exec(e.sig || '');
      if (!mm) return ANY;
      let txt = mm[1].trim();
      if (/^T\b|^V\b|^K\b|^\.\.\./.test(txt)) return ANY;
      const r = this.resolve(parseTypeString(txt));
      return r.k === 'tuple' ? (r.types[0] || ANY) : r;
    },

    /** Type of a member access. Returns a "callable" wrapper for methods. */
    member(recv, name, sep, guard) {
      recv = stripNil(this.resolve(recv, guard));
      if (recv.k === 'mod') return wrapMod(recv.an, recv.an.member(recv.t, name, sep, guard));
      const API = CE.RobloxAPI;
      switch (recv.k) {
        case 'enumroot': return API.enums[name] ? { k: 'enum', name } : ANY;
        case 'enum': return { k: 'enumitem', enum: recv.name };
        case 'enumitem': { const m = classMember('EnumItem', name); return m ? (m.kind === 'method' ? { k: 'member', m } : m.type) : ANY; }
        case 'lib': { const e = API.libs[recv.name] && API.libs[recv.name][name]; if (!e) return ANY; return e.kind === 'fn' ? { k: 'apifn', e } : this.resolve(parseTypeString(e.sig.replace(/^:\s*/, ''))); }
        case 'static': {
          const e = API.datatypes[recv.name] && API.datatypes[recv.name][name];
          if (!e) return ANY;
          return e.kind === 'fn' ? { k: 'apifn', e } : this.resolve(parseTypeString(e.sig.replace(/^:\s*/, '')));
        }
        case 'class': {
          if (recv.name === 'DataModel' && sep === '.' && API.services[name]) return cls(name);
          const m = classMember(recv.name, name);
          if (!m) return ANY;
          if (m.kind === 'method') return { k: 'member', m };
          if (m.kind === 'event') return cls('RBXScriptSignal', { eventParams: m.params });
          return this.resolve(m.type, guard);
        }
        case 'table': case 'object': {
          const f = this.fieldsOf(recv).get(name);
          return f ? this.fieldType(f, guard) : ANY;
        }
        case 'map': return recv.value;
        default: return ANY;
      }
    },

    fieldType(f, guard) {
      if (f.type) return this.resolve(f.type, guard);
      if (f.func) {
        const fn = typeof f.func === 'object' ? f.func : this.funcs.find(x => x.start === f.expr);
        return fn ? this.funcType(fn, guard) : PRIMS.function;
      }
      if (f.expr != null) {
        const key = f;
        if (this.memo.has(key)) return this.memo.get(key) || ANY;
        this.memo.set(key, null);
        const r = this.infer(f.expr, f.exprEnd != null ? f.exprEnd : this.exprEnd(f.expr), guard);
        this.memo.set(key, r);
        return r;
      }
      return ANY;
    },

    /** All fields of a table/object type (Map name -> field) */
    fieldsOf(t) {
      const out = new Map();
      if (t.k === 'table') {
        for (const [k, v] of t.fields) out.set(k, v);
        if (t.owner && this.tableMembers.has(t.owner)) for (const [k, v] of this.tableMembers.get(t.owner)) if (!out.has(k)) out.set(k, v);
      } else if (t.k === 'object') {
        if (t.base) for (const [k, v] of t.base.fields) out.set(k, v);
        const sf = this.selfFields.get(t.of);
        if (sf) for (const [k, v] of sf) if (!out.has(k)) out.set(k, v);
        // fields declared in the class table constructor and functions
        const d = this.lookup(t.of, this.toks.length);
        if (d && d.expr != null && this.v(d.expr) === '{') {
          const ctor = this.tableCtor(d.expr, this.matchBracket(d.expr));
          if (ctor.fields) for (const [k, v] of ctor.fields) if (!out.has(k) && k !== '__index') out.set(k, v);
        }
        const tm = this.tableMembers.get(t.of);
        if (tm) for (const [k, v] of tm) if (!out.has(k)) out.set(k, v);
        const ia = this.indexAlias.get(t.of);
        const itm = ia && this.tableMembers.get(ia);
        if (itm) for (const [k, v] of itm) if (!out.has(k)) out.set(k, v);
        // an exported type of the same name can describe fields
        const al = this.aliases.get(t.of);
        if (al) {
          const at = this.resolve({ k: 'ref', name: t.of });
          if (at.k === 'table') for (const [k, v] of at.fields) if (!out.has(k)) out.set(k, v);
        }
      }
      return out;
    },

    str(t, depth) {
      // module tables (local M = {} ... function M.x() ... return M): show their members
      if (t && t.k === 'table' && t.owner && !depth && this.tableMembers.has(t.owner)) t = { k: 'table', fields: this.fieldsOf(t) };
      const fr = (f) => this.fieldType(f);
      fr.ret = (fnT) => this.fnReturn(fnT);
      return typeToString(t, depth || 0, fr);
    },

    /** The value a ModuleScript returns (its last top-level `return`). */
    moduleType() {
      if (this.memo.has('module')) return this.memo.get('module') || ANY;
      this.memo.set('module', null);
      let r = ANY, at = -1;
      for (let k = 0; k < this.toks.length; k++) {
        const t = this.toks[k];
        if (t.t === 'kw' && t.v === 'function') { k = this.matchEnd(k); continue; }
        if (t.t === 'kw' && t.v === 'return') at = k;
      }
      if (at >= 0) { try { r = wrapMod(this, this.infer(at + 1, this.exprEnd(at + 1))); } catch (e) { r = ANY; } }
      this.memo.set('module', r);
      return r;
    },

    /** Exported type names of this module (for `Module.` in type annotations). */
    exportedTypes() {
      const out = [];
      for (const [name, al] of this.aliases) if (this.v(al.pos - 1) === 'export') out.push(name);
      for (const [name, tf] of this.typeFns) if (this.v(tf.pos - 1) === 'export') out.push(name);
      return out;
    },

    /**
     * Instance reference of an expression like script.Parent.Foo, ReplicatedStorage.Packages.Knit,
     * game:GetService("X"):WaitForChild("Y"), x._Index["a@1"]["b"] or a string require.
     * Returns { root: 'script'|'game', parts: [...] } ('..' = Parent, '^Name' = FindFirstAncestor), { str }, or null.
     */
    instanceRef(start, end, guard) {
      guard = (guard || 0) + 1;
      if (guard > 10 || start == null) return null;
      const T = this.toks;
      if (end == null) end = this.exprEnd(start);
      while (this.v(start) === '(' && this.matchBracket(start) === end - 1) { start++; end--; }
      const t = T[start];
      if (!t) return null;
      if (t.t === 'str' && end === start + 1) return { str: t.v.replace(/^[`'"]|[`'"]$/g, '') };
      let r, k = start + 1;
      const from = (b) => (b && !b.str ? { root: b.root, parts: b.parts.slice() } : null);
      if (t.v === '(' && t.t === 'op') {
        // (script.Parent :: Instance).Parent
        const c = this.matchBracket(start);
        r = from(this.instanceRef(start + 1, c, guard));
        k = c + 1;
      } else if (t.t !== 'id') return null;
      else if (t.v === 'script') r = { root: 'script', parts: [] };
      else if (t.v === 'game') r = { root: 'game', parts: [] };
      else if (t.v === 'workspace' || t.v === 'Workspace') r = { root: 'game', parts: ['Workspace'] };
      else {
        const tm = this.tableMembers.get(t.v);
        const f = this.v(k) === '.' && T[k + 1] && tm && tm.get(T[k + 1].v);
        if (f && f.expr != null) {
          // Module.Util = script.Parent.Parent ... require(Module.Util.Promise)
          r = from(this.instanceRef(f.expr, this.exprEnd(f.expr), guard));
          k += 2;
        } else {
          const d = this.lookup(t.v, start);
          if (!d || d.expr == null) return null;
          r = from(this.instanceRef(d.expr, d.exprEnd, guard));
        }
      }
      if (!r) return null;
      while (k < end) {
        const v = this.v(k);
        if (v === '.' && T[k + 1] && T[k + 1].t === 'id') { r.parts.push(T[k + 1].v === 'Parent' ? '..' : T[k + 1].v); k += 2; }
        else if (v === ':' && T[k + 1] && T[k + 1].t === 'id') {
          const name = T[k + 1].v;
          let s = null, next;
          if (this.v(k + 2) === '(') { const c = this.matchBracket(k + 2); s = this.firstStringArg(k + 3, c); next = c + 1; }
          else if (T[k + 2] && T[k + 2].t === 'str') { s = this.firstStringArg(k + 2, k + 3); next = k + 3; }
          else return null;
          if (!s) return null;
          if (/^(WaitForChild|FindFirstChild|GetService|FindService)$/.test(name)) r.parts.push(s);
          else if (name === 'FindFirstAncestor') r.parts.push('^' + s);
          else return null;
          k = next;
        } else if (v === '[') {
          const c = this.matchBracket(k);
          const s = c === k + 2 ? this.firstStringArg(k + 1, c) : null;
          if (!s) return null;
          r.parts.push(s);
          k = c + 1;
        } else if (v === '::') break;
        else return null;
      }
      return r;
    },

    // ---------------- public helpers ----------------
    /** Members of a type for completion: [{name, kind, detail, doc, params}] */
    membersOf(type, sep) {
      const t = stripNil(this.resolve(type));
      if (t.k === 'mod') return t.an.membersOf(t.t, sep);
      const API = CE.RobloxAPI;
      const out = [];
      const add = (name, kind, detail, doc, extra) => out.push(Object.assign({ name, kind, detail, doc: doc || '' }, extra || {}));
      const wantMethod = sep === ':';
      switch (t.k) {
        case 'class': {
          const seen = new Set();
          if (t.name === 'DataModel' && sep === '.') for (const s of API.serviceNames) { add(s, 'service', 'game.' + s, `The **${s}** service.`); seen.add(s); }
          classChain(t.name).forEach((c, depth) => {
            for (const m of c.members.values()) {
              if (seen.has(m.name)) continue;
              const isM = m.kind === 'method';
              if (wantMethod !== isM) continue;
              seen.add(m.name);
              add(m.name, m.kind, (isM ? c.name + ':' : c.name + '.') + m.name + (m.kind === 'event' ? ': RBXScriptSignal' + m.sig : m.sig), m.doc, { depth, params: m.params, owner: c.name, deprecated: !!m.deprecated });
            }
          });
          return out;
        }
        case 'enumroot': if (!wantMethod) for (const n of Object.keys(API.enums).sort()) add(n, 'enum', 'Enum.' + n, (API.enumDocs && API.enumDocs[n]) || ''); return out;
        case 'enum': if (!wantMethod) API.enums[t.name].forEach(n => add(n, 'enummember', `Enum.${t.name}.${n}`)); if (!wantMethod) add('GetEnumItems', 'method', `Enum.${t.name}:GetEnumItems()`); else add('GetEnumItems', 'method', `Enum.${t.name}:GetEnumItems(): {EnumItem}`); return out;
        case 'enumitem': for (const m of db().classes.get('EnumItem').members.values()) if ((m.kind === 'method') === wantMethod) add(m.name, m.kind, 'EnumItem.' + m.name + m.sig, m.doc); return out;
        case 'lib': if (!wantMethod) for (const e of Object.values(API.libs[t.name] || {})) add(e.name, e.kind === 'fn' ? 'fn' : 'prop', API.display(e), e.doc, { params: e.params, api: e }); return out;
        case 'static': if (!wantMethod) for (const e of Object.values(API.datatypes[t.name] || {})) add(e.name, e.kind === 'fn' ? 'fn' : 'prop', API.display(e), e.doc, { params: e.params, api: e }); return out;
        case 'prim':
          if (t.name === 'string' && wantMethod) for (const e of Object.values(API.libs.string)) add(e.name, 'method', 'string:' + e.name + e.sig.replace(/^\(s: string,?\s*/, '('), e.doc, { params: (e.params || []).slice(1), api: e });
          return out;
        case 'table': case 'object': {
          for (const [name, f] of this.fieldsOf(t)) {
            if (name === '__index') continue;
            const ft = this.fieldType(f);
            const isFn = ft.k === 'fn';
            const isMethod = isFn && (f.method || (f.func && typeof f.func === 'object' && f.func.method));
            if (wantMethod && !isMethod) continue;
            const label = this.str(ft);
            add(name, isMethod ? 'method' : isFn ? 'fn' : 'field', isFn ? name + label.replace(/ -> any$/, '') : name + ': ' + label, '', { params: isFn ? ft.params : null });
          }
          return out;
        }
        case 'map': return out;
        default: return null; // unknown: caller falls back to heuristics
      }
    },

    /** Locate the token index of the last significant token ending at or before (line, col) (0-based). */
    tokenBefore(line, col) {
      let lo = 0, hi = this.toks.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const t = this.toks[mid];
        if (t.eline < line || (t.eline === line && t.ecol <= col)) { ans = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return ans;
    },
    tokenAt(line, col) {
      let lo = 0, hi = this.toks.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const t = this.toks[mid];
        if (t.line < line || (t.line === line && t.col <= col)) { ans = mid; lo = mid + 1; } else hi = mid - 1;
      }
      const t = this.toks[ans];
      if (t && (t.eline > line || (t.eline === line && t.ecol >= col))) return ans;
      return -1;
    },

    /** Start index of the postfix expression ending at token `endIdx` */
    chainStart(endIdx) {
      let k = endIdx;
      for (;;) {
        const t = this.toks[k];
        if (!t) return k + 1;
        const v = t.t === 'str' ? null : t.v;
        if (v && CLOSE[v]) {
          let d = 0, j = k;
          for (; j >= 0; j--) { const w = this.v(j); if (w === v) d++; else if (w === CLOSE[v]) { d--; if (d === 0) break; } }
          if (j < 0) return k + 1;
          if (v === ')' || v === ']' || v === '}') {
            const before = this.toks[j - 1];
            if (before && (before.t === 'id' || ((before.t === 'op') && CLOSE[before.v]) || before.t === 'str') && !(before.t === 'kw')) { k = j - 1; continue; }
            if (before && before.t === 'kw') return j;
            if (v === ')' && (!before || before.t === 'op')) return j; // parenthesized expression
            return j;
          }
          return j;
        }
        if (t.t === 'str') {
          const before = this.toks[k - 1];
          if (before && (before.t === 'id' || (before.t === 'op' && CLOSE[before.v]))) { k--; continue; }
          return k;
        }
        if (t.t === 'id' || (t.t === 'kw' && (v === 'nil' || v === 'true' || v === 'false'))) {
          const before = this.toks[k - 1];
          if (before && (before.v === '.' || before.v === ':') && before.t === 'op') { k -= 2; continue; }
          return k;
        }
        return k + 1;
      }
    },

    /** Is the cursor (after token idx) in a type annotation position? */
    isTypePosition(idx) {
      const T = this.toks;
      let depth = 0;
      for (let k = idx; k >= 0 && k > idx - 200; k--) {
        const t = T[k], v = t.t === 'str' ? null : t.v;
        if (v && CLOSE[v]) { depth++; continue; }
        if (v && OPEN[v]) { if (depth > 0) { depth--; continue; } if (v === '(' && this.isParamList(k)) return true; continue; }
        if (v === '<' || v === '>' ) continue;
        if (depth > 0) continue;
        if (v === '::' || v === '->') return true;
        if (v === ':') {
          const p = T[k - 1];
          if (!p) return false;
          if (p.v === ')' && p.t === 'op') { // return type of function?
            let d = 0, j = k - 1;
            for (; j >= 0; j--) { if (this.v(j) === ')') d++; else if (this.v(j) === '(') { d--; if (d === 0) break; } }
            return j >= 0 && this.isParamList(j);
          }
          if (p.t !== 'id' && p.t !== 'kw') return false;
          const pp = T[k - 2];
          if (!pp) return false;
          if (pp.v === 'local' || pp.v === 'for') return true;
          if (pp.v === ',' || pp.v === '(') {
            // local list / param list / for list
            for (let j = k - 2; j >= 0 && j > k - 60; j--) {
              const w = this.v(j);
              if (w === 'local' || w === 'for') return true;
              if (w === '(') return this.isParamList(j);
              if (w === '=' || w === ')' || (T[j].t === 'kw' && w !== 'local')) return false;
            }
            return false;
          }
          if (pp.v === '{' || pp.v === ';' || (pp.v === ',' )) return this.isTypePosition(k - 3);
          return false;
        }
        if (v === '=') {
          // type alias: type X = ... / type X<T> = ...
          let j = k - 1;
          if (this.v(j) === '>') { while (j >= 0 && this.v(j) !== '<') j--; j--; }
          return !!(T[j] && T[j].t === 'id' && T[j - 1] && T[j - 1].v === 'type');
        }
        if (t.t === 'kw' && v !== 'nil' && v !== 'true' && v !== 'false') return false;
        if (v === ';') return false;
      }
      return false;
    },
    isParamList(openIdx) {
      const b = this.toks[openIdx - 1];
      if (!b) return false;
      if (b.t === 'kw' && b.v === 'function') return true;
      if (b.v === '>') { let j = openIdx - 1; while (j >= 0 && this.v(j) !== '<') j--; return this.isParamList(j); }
      if (b.t === 'id') {
        let j = openIdx - 1;
        while (this.toks[j] && this.toks[j].t === 'id' && (this.v(j - 1) === '.' || this.v(j - 1) === ':')) j -= 2;
        const f = this.toks[j - 1];
        return !!(f && f.t === 'kw' && f.v === 'function');
      }
      return false;
    },

    /** Type names usable in annotations */
    typeNames() {
      const API = CE.RobloxAPI;
      const out = [];
      for (const p of ['number', 'string', 'boolean', 'any', 'unknown', 'never', 'nil', 'thread', 'buffer', 'vector', 'userdata', 'typeof']) out.push({ name: p, kind: 'keyword' });
      for (const [name] of this.aliases) out.push({ name, kind: 'alias', detail: 'type ' + name });
      for (const name of this.tableMembers.keys()) if (!/[.]/.test(name) && !this.aliases.has(name) && this.lookup(name, this.toks.length)) out.push({ name, kind: 'class', detail: 'class (metatable)' });
      for (const name of db().classes.keys()) if (!/^(RBXScriptConnection|RBXScriptSignal|EnumItem|PVInstance|GuiBase2d|TextObject|ImageObject|LayerCollector|ServiceProvider|JointInstance)$/.test(name) || true) out.push({ name, kind: 'class', detail: 'Roblox type' });
      for (const name of Object.keys(API.datatypes)) if (!db().classes.has(name)) out.push({ name, kind: 'class', detail: 'Roblox datatype' });
      out.push({ name: 'Enum', kind: 'enum' });
      return out;
    },

    /** Info about the identifier or member at a position, for hover */
    hoverAt(line, col) {
      const i = this.tokenAt(line, col);
      const t = this.toks[i];
      if (!t || t.t !== 'id') return null;
      const prev = this.toks[i - 1];
      if (prev && (prev.v === '.' || prev.v === ':') && prev.t === 'op') {
        const start = this.chainStart(i - 2);
        const recv = this.infer(start, i - 1);
        const r = stripNil(this.resolve(recv));
        const mems = this.membersOf(r, prev.v) || [];
        const m = mems.find(x => x.name === t.v) || (this.membersOf(r, prev.v === ':' ? '.' : ':') || []).find(x => x.name === t.v);
        if (m) return { text: m.detail, doc: m.doc };
        return null;
      }
      const d = this.lookup(t.v, i + 1);
      if (d) {
        const ty = this.declType(d);
        if (d.func) return { text: (d.func.isLocal ? 'local ' : '') + 'function ' + t.v + this.str(ty).replace(/ -> any$/, ''), doc: '' };
        return { text: (d.param ? '(parameter) ' : 'local ') + t.v + ': ' + this.str(ty), doc: '' };
      }
      if (this.aliases.has(t.v)) return { text: 'type ' + t.v + ' = ' + this.str(this.resolve({ k: 'ref', name: t.v })), doc: '' };
      return null;
    },

    /** Callee info for signature help: given the index of the '(' token.
     *  Returns { name, params: [label], ret, doc } */
    calleeAt(openIdx) {
      const end = openIdx - 1;
      const T = this.toks;
      const last = T[end];
      if (!last || last.t !== 'id') return null;
      const prev = T[end - 1];
      const fromFn = (name, ft, doc) => {
        const an = ft.k === 'mod' ? ft.an : this;
        const f = unmod(ft);
        return {
          name,
          params: (f.params || []).map(p => (p.name ? p.name + (p.optional ? '?' : '') + ': ' : '') + an.str(p.type)),
          ret: ' -> ' + an.str(an.fnReturn(f)),
          doc: doc || ''
        };
      };
      const isFn = (ft) => ft && unmod(ft).k === 'fn';
      if (prev && prev.t === 'op' && (prev.v === ':' || prev.v === '.')) {
        const start = this.chainStart(end - 2);
        const recv = stripNil(this.resolve(this.infer(start, end - 1)));
        if (recv.k === 'class') {
          const m = classMember(recv.name, last.v);
          if (m && m.kind === 'method') {
            return {
              name: recv.name + prev.v + last.v,
              params: (m.params || []).map(p => (p.name ? p.name + (p.optional ? '?' : '') + ': ' : '') + this.str(p.type)),
              ret: m.ret && !(m.ret.k === 'prim' && m.ret.name === 'nil') ? ': ' + this.str(m.ret) : '',
              doc: m.doc
            };
          }
          return null;
        }
        if (recv.k === 'table' || recv.k === 'object' || recv.k === 'mod') {
          const ft = this.member(recv, last.v, prev.v);
          if (isFn(ft)) return fromFn(last.v, ft);
        }
        return null;
      }
      const d = this.lookup(last.v, end);
      if (d) {
        const ft = this.declType(d);
        if (isFn(ft)) return fromFn(last.v, ft);
      }
      return null;
    }
  };

  CE.LuauTypes = {
    analyze(src, tokens, ctx) { return new Analysis(src, tokens, ctx); },
    wrapMod,
    ANY,
    typeToString,
    parseTypeString,
    classMember,
    classChain,
    db,
    setDump,
    dumpType,
    stripNil
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = CE.LuauTypes;
})(typeof window !== 'undefined' ? window : globalThis);
