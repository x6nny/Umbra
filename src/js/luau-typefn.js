/*
 * Luau user-defined type functions (`type function Name(T) ... end`).
 *
 * Packages like Scribe build their public types with type functions: Luau code that the
 * type checker runs on type objects. To give completions for those types, this file has:
 *   - a parser for the Luau used inside type functions (type annotations are skipped),
 *   - a small interpreter with a step budget (Lua values, closures, the usual libraries),
 *   - the `types` library and type objects (tables, functions, unions, singletons, ...),
 *   - conversion between type objects and the type engine's types (luau-types.js).
 *
 * Pure JavaScript (no Monaco), testable from Node.
 */
(function (root) {
  'use strict';
  const CE = root.CE = root.CE || {};

  class LuaError extends Error {}
  const fail = (msg) => { throw new LuaError(msg); };

  // =====================================================================
  // Parser
  // =====================================================================
  const BINARY = {
    or: [1, 1], and: [2, 2],
    '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
    '..': [5, 4], // right associative
    '+': [6, 6], '-': [6, 6],
    '*': [7, 7], '/': [7, 7], '//': [7, 7], '%': [7, 7],
    '^': [10, 9] // right associative, above unary
  };
  const UNARY_PRI = 8;
  const COMPOUND = new Set(['+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=']);

  function Parser(toks, i) { this.t = toks; this.i = i || 0; }
  Parser.prototype = {
    peek(o) { return this.t[this.i + (o || 0)]; },
    is(v, o) { const x = this.peek(o); return !!x && x.t !== 'str' && x.v === v; },
    isKw(v, o) { const x = this.peek(o); return !!x && (x.t === 'kw' || x.t === 'id') && x.v === v; },
    next() { return this.t[this.i++]; },
    eat(v) { if (this.is(v)) { this.i++; return true; } return false; },
    expect(v) { if (!this.eat(v)) { const x = this.peek(); fail(`expected '${v}' near '${x ? x.v : 'end of file'}' (line ${x ? x.line + 1 : '?'})`); } },
    name() { const x = this.next(); if (!x || x.t !== 'id') fail(`expected a name near '${x ? x.v : 'end of file'}'`); return x.v; },

    // ---------- types (skipped: the interpreter does not need them) ----------
    skipType() {
      this.eat('|'); this.eat('&');
      this.skipSimpleType();
      while (this.is('|') || this.is('&')) { this.i++; this.skipSimpleType(); }
    },
    skipBalanced(open, close) {
      let d = 0;
      do {
        const x = this.next();
        if (!x) return;
        if (x.t !== 'str') { if (x.v === open) d++; else if (x.v === close) d--; }
      } while (d > 0);
    },
    skipSimpleType() {
      const x = this.peek();
      if (!x) return;
      if (x.v === '<' && x.t === 'op') { this.skipBalanced('<', '>'); return this.skipSimpleType(); } // <T>(a: T) -> T
      if (x.v === '(' && x.t === 'op') {
        this.skipBalanced('(', ')');
        if (this.eat('->')) this.skipType();
      } else if (x.v === '{' && x.t === 'op') this.skipBalanced('{', '}');
      else if (x.v === '...' && x.t === 'op') { this.i++; if (this.peek() && (this.peek().t === 'id' || this.is('(') || this.is('{'))) this.skipSimpleType(); }
      else if (x.t === 'str' || x.t === 'num') this.i++;
      else if (x.t === 'kw') this.i++; // nil, true, false, function
      else if (x.t === 'id') {
        this.i++;
        if (x.v === 'typeof' && this.is('(')) this.skipBalanced('(', ')');
        else {
          while (this.is('.') && this.peek(1) && this.peek(1).t === 'id') this.i += 2;
          if (this.is('<')) this.skipBalanced('<', '>');
        }
      } else this.i++;
      while (this.is('?')) this.i++;
    },
    skipTypePack() { // return types: T, (A, B), ...T
      this.skipType();
      while (this.is(',')) { this.i++; this.skipType(); }
    },

    // ---------- statements ----------
    block(...enders) {
      const body = [];
      for (;;) {
        const x = this.peek();
        if (!x) break;
        if ((x.t === 'kw' || x.t === 'id') && enders.includes(x.v) && x.t !== 'str') break;
        if (this.eat(';')) continue;
        const s = this.statement();
        body.push(s);
        if (s.k === 'Return') { this.eat(';'); break; }
      }
      return body;
    },
    statement() {
      const x = this.peek();
      const line = x.line;
      const s = this.statement1();
      s.line = line;
      return s;
    },
    statement1() {
      const x = this.peek();
      if (x.t === 'kw') {
        switch (x.v) {
          case 'local': {
            this.i++;
            if (this.isKw('function')) { this.i++; const name = this.name(); return { k: 'LocalFunction', name, fn: this.funcBody(name) }; }
            const names = [];
            do {
              names.push(this.name());
              if (this.is('<')) this.skipBalanced('<', '>'); // <const>
              if (this.eat(':')) this.skipType();
            } while (this.eat(','));
            const exprs = this.eat('=') ? this.exprList() : [];
            return { k: 'Local', names, exprs };
          }
          case 'function': {
            this.i++;
            let target = { k: 'Name', name: this.name() }, method = null;
            while (this.is('.') || this.is(':')) {
              const sep = this.next().v, n = this.name();
              if (sep === ':') { method = n; break; }
              target = { k: 'Index', obj: target, key: { k: 'String', v: n } };
            }
            if (method) return { k: 'Assign', targets: [{ k: 'Index', obj: target, key: { k: 'String', v: method } }], exprs: [this.funcBody(method, true)] };
            return { k: 'Assign', targets: [target], exprs: [this.funcBody(target.k === 'Name' ? target.name : '?')] };
          }
          case 'return': {
            this.i++;
            const p = this.peek();
            if (!p || this.is(';') || (p.t === 'kw' && ['end', 'else', 'elseif', 'until'].includes(p.v))) return { k: 'Return', exprs: [] };
            return { k: 'Return', exprs: this.exprList() };
          }
          case 'break': this.i++; return { k: 'Break' };
          case 'do': { this.i++; const body = this.block('end'); this.expect('end'); return { k: 'Do', body }; }
          case 'while': {
            this.i++;
            const cond = this.expr(); this.expect('do');
            const body = this.block('end'); this.expect('end');
            return { k: 'While', cond, body };
          }
          case 'repeat': {
            this.i++;
            const body = this.block('until'); this.expect('until');
            return { k: 'Repeat', body, cond: this.expr() };
          }
          case 'if': {
            this.i++;
            const clauses = [];
            let cond = this.expr(); this.expect('then');
            clauses.push({ cond, body: this.block('elseif', 'else', 'end') });
            let els = null;
            for (;;) {
              if (this.eat('elseif')) { cond = this.expr(); this.expect('then'); clauses.push({ cond, body: this.block('elseif', 'else', 'end') }); }
              else if (this.eat('else')) { els = this.block('end'); this.expect('end'); break; }
              else { this.expect('end'); break; }
            }
            return { k: 'If', clauses, els };
          }
          case 'for': {
            this.i++;
            const first = this.name();
            if (this.eat(':')) this.skipType();
            if (this.eat('=')) {
              const start = this.expr(); this.expect(',');
              const limit = this.expr();
              const step = this.eat(',') ? this.expr() : null;
              this.expect('do');
              const body = this.block('end'); this.expect('end');
              return { k: 'NumFor', name: first, start, limit, step, body };
            }
            const names = [first];
            while (this.eat(',')) { names.push(this.name()); if (this.eat(':')) this.skipType(); }
            this.expect('in');
            const exprs = this.exprList();
            this.expect('do');
            const body = this.block('end'); this.expect('end');
            return { k: 'GenFor', names, exprs, body };
          }
        }
      }
      if (x.t === 'id') {
        if (x.v === 'continue' && !this.isAssignOrCallAhead()) { this.i++; return { k: 'Continue' }; }
        if (x.v === 'type' && this.peek(1) && (this.peek(1).t === 'id' || this.isKw('function', 1)) && !this.isAssignOrCallAhead()) {
          fail('type declarations are not allowed inside type functions');
        }
      }
      // assignment or call
      const e = this.suffixedExpr();
      if (this.is('=') || this.is(',')) {
        const targets = [e];
        while (this.eat(',')) targets.push(this.suffixedExpr());
        this.expect('=');
        for (const t of targets) if (t.k !== 'Name' && t.k !== 'Index') fail('cannot assign to this expression');
        return { k: 'Assign', targets, exprs: this.exprList() };
      }
      if (this.peek() && this.peek().t === 'op' && COMPOUND.has(this.peek().v)) {
        const op = this.next().v.slice(0, -1);
        return { k: 'Compound', target: e, op, expr: this.expr() };
      }
      if (e.k !== 'Call' && e.k !== 'Method') fail(`unexpected '${x.v}' (line ${x.line + 1})`);
      return { k: 'ExprStat', e };
    },
    isAssignOrCallAhead() {
      const n = this.peek(1);
      return !!n && n.t === 'op' && (n.v === '=' || n.v === '(' || n.v === '.' || n.v === ':' || n.v === '[' || COMPOUND.has(n.v));
    },

    funcBody(name, isMethod) {
      if (this.is('<')) this.skipBalanced('<', '>');
      this.expect('(');
      const params = isMethod ? ['self'] : [];
      let vararg = false;
      while (!this.is(')')) {
        if (this.eat('...')) { vararg = true; if (this.eat(':')) this.skipType(); break; }
        params.push(this.name());
        if (this.eat(':')) this.skipType();
        if (!this.eat(',')) break;
      }
      this.expect(')');
      if (this.eat(':')) this.skipTypePack();
      const body = this.block('end');
      this.expect('end');
      return { k: 'Function', name: name || 'anonymous', params, vararg, body };
    },

    // ---------- expressions ----------
    exprList() {
      const out = [this.expr()];
      while (this.eat(',')) out.push(this.expr());
      return out;
    },
    expr(limit) {
      limit = limit || 0;
      let left;
      const x = this.peek();
      if (x && ((x.t === 'kw' && x.v === 'not') || (x.t === 'op' && (x.v === '-' || x.v === '#')))) {
        this.i++;
        left = { k: 'Unop', op: x.v, e: this.expr(UNARY_PRI) };
      } else left = this.simpleExpr();
      while (this.is('::')) { this.i++; this.skipType(); }
      for (;;) {
        const o = this.peek();
        if (!o || o.t === 'str') break;
        const pri = (o.t === 'op' || o.t === 'kw') ? BINARY[o.v] : null;
        if (!pri || pri[0] <= limit) break;
        this.i++;
        const right = this.expr(pri[1]);
        left = { k: 'Binop', op: o.v, a: left, b: right };
      }
      return left;
    },
    simpleExpr() {
      const x = this.peek();
      if (!x) fail('unexpected end of file');
      if (x.t === 'num') { this.i++; return { k: 'Number', v: parseNumber(x.v) }; }
      if (x.t === 'str') { this.i++; return parseStringToken(x.v); }
      if (x.t === 'kw') {
        if (x.v === 'nil') { this.i++; return { k: 'Nil' }; }
        if (x.v === 'true') { this.i++; return { k: 'True' }; }
        if (x.v === 'false') { this.i++; return { k: 'False' }; }
        if (x.v === 'function') { this.i++; return this.funcBody('anonymous'); }
        if (x.v === 'if') {
          this.i++;
          const clauses = [];
          let cond = this.expr(); this.expect('then');
          clauses.push({ cond, e: this.expr() });
          while (this.eat('elseif')) { cond = this.expr(); this.expect('then'); clauses.push({ cond, e: this.expr() }); }
          this.expect('else');
          return { k: 'IfExpr', clauses, els: this.expr() };
        }
      }
      if (x.t === 'op' && x.v === '...') { this.i++; return { k: 'Vararg' }; }
      if (x.t === 'op' && x.v === '{') return this.tableCtor();
      return this.suffixedExpr();
    },
    primaryExpr() {
      const x = this.peek();
      if (!x) fail('unexpected end of file');
      if (x.t === 'id') { this.i++; return { k: 'Name', name: x.v }; }
      if (x.t === 'op' && x.v === '(') {
        this.i++;
        const e = this.expr();
        if (this.eat('::')) this.skipType();
        this.expect(')');
        return { k: 'Paren', e };
      }
      fail(`unexpected '${x.v}' (line ${x.line + 1})`);
    },
    suffixedExpr() {
      let e = this.primaryExpr();
      for (;;) {
        const x = this.peek();
        if (!x) break;
        if (x.t === 'str') { this.i++; e = { k: 'Call', fn: e, args: [parseStringToken(x.v)] }; continue; }
        if (x.t !== 'op') break;
        if (x.v === '.') { this.i++; e = { k: 'Index', obj: e, key: { k: 'String', v: this.nameOrKw() } }; }
        else if (x.v === '[') { this.i++; const key = this.expr(); this.expect(']'); e = { k: 'Index', obj: e, key }; }
        else if (x.v === ':' && this.peek(1) && (this.peek(1).t === 'id' || this.peek(1).t === 'kw') && this.looksLikeMethodCall()) {
          this.i++;
          const name = this.nameOrKw();
          e = { k: 'Method', obj: e, name, args: this.callArgs() };
        }
        else if (x.v === '(' || x.v === '{') e = { k: 'Call', fn: e, args: this.callArgs() };
        else if (x.v === '::') { this.i++; this.skipType(); }
        else break;
      }
      return e;
    },
    looksLikeMethodCall() {
      const a = this.peek(2);
      return !!a && (a.t === 'str' || (a.t === 'op' && (a.v === '(' || a.v === '{')));
    },
    nameOrKw() { const x = this.next(); if (!x || (x.t !== 'id' && x.t !== 'kw')) fail('expected a name'); return x.v; },
    callArgs() {
      const x = this.peek();
      if (x.t === 'str') { this.i++; return [parseStringToken(x.v)]; }
      if (x.v === '{') return [this.tableCtor()];
      this.expect('(');
      if (this.eat(')')) return [];
      const args = this.exprList();
      this.expect(')');
      return args;
    },
    tableCtor() {
      this.expect('{');
      const items = [];
      while (!this.is('}')) {
        if (this.is('[')) {
          this.i++; const key = this.expr(); this.expect(']'); this.expect('=');
          items.push({ key, value: this.expr() });
        } else if (this.peek().t === 'id' && this.is('=', 1)) {
          const key = { k: 'String', v: this.next().v }; this.i++;
          items.push({ key, value: this.expr() });
        } else items.push({ value: this.expr() });
        if (!this.eat(',') && !this.eat(';')) break;
      }
      this.expect('}');
      return { k: 'Table', items };
    }
  };

  function parseNumber(s) {
    s = s.replace(/_/g, '');
    if (/^0x/i.test(s)) return parseInt(s, 16);
    if (/^0b/i.test(s)) return parseInt(s.slice(2), 2);
    return Number(s);
  }
  function unescapeLua(body) {
    return body.replace(/\\(?:(\d{1,3})|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|z\s*|([\s\S]))/g, (m, dec, hex, uni, ch) => {
      if (dec) return String.fromCharCode(parseInt(dec, 10));
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      if (uni) return String.fromCodePoint(parseInt(uni, 16));
      if (ch == null) return '';
      return { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\n': '\n' }[ch] != null ? { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\n': '\n' }[ch] : ch;
    });
  }
  function parseStringToken(raw) {
    if (raw[0] === '[') { const m = /^\[(=*)\[\n?([\s\S]*)\]\1\]$/.exec(raw); return { k: 'String', v: m ? m[2] : raw }; }
    if (raw[0] === '`') return parseInterp(raw.slice(1, -1));
    return { k: 'String', v: unescapeLua(raw.slice(1, -1)) };
  }
  function parseInterp(body) {
    const parts = [];
    let lit = '', i = 0;
    while (i < body.length) {
      const c = body[i];
      if (c === '\\') { lit += body.slice(i, i + 2); i += 2; continue; }
      if (c === '{') {
        let d = 1, j = i + 1;
        while (j < body.length && d > 0) { if (body[j] === '{') d++; else if (body[j] === '}') d--; if (d > 0) j++; }
        if (lit) { parts.push({ k: 'String', v: unescapeLua(lit) }); lit = ''; }
        const toks = CE.LuauCore.lex(body.slice(i + 1, j)).filter(t => t.t !== 'comment');
        const p = new Parser(toks, 0);
        parts.push(p.expr());
        i = j + 1;
        continue;
      }
      lit += c; i++;
    }
    if (lit) parts.push({ k: 'String', v: unescapeLua(lit) });
    return { k: 'Interp', parts };
  }

  // =====================================================================
  // Values
  // =====================================================================
  class LuaTable {
    constructor() { this.hash = new Map(); this.mt = null; }
    get(k) { if (typeof k === 'number' && Number.isInteger(k)) k = +k; const v = this.hash.get(k); return v; }
    set(k, v) {
      if (k === undefined || k === null) fail('table index is nil');
      if (typeof k === 'number' && Number.isNaN(k)) fail('table index is NaN');
      if (v === undefined || v === null) this.hash.delete(k); else this.hash.set(k, v);
    }
    length() { let n = 0; while (this.hash.has(n + 1)) n++; return n; }
    *entries() {
      const n = this.length();
      for (let i = 1; i <= n; i++) yield [i, this.hash.get(i)];
      for (const [k, v] of this.hash) if (!(typeof k === 'number' && Number.isInteger(k) && k >= 1 && k <= n)) yield [k, v];
    }
  }
  class LuaFunction { constructor(node, scope, interp) { this.node = node; this.scope = scope; this.interp = interp; } }
  const isFn = (f) => f instanceof LuaFunction || typeof f === 'function';
  const truthy = (v) => v !== undefined && v !== null && v !== false;
  const arrOf = (tbl) => { const out = []; if (!(tbl instanceof LuaTable)) return out; const n = tbl.length(); for (let i = 1; i <= n; i++) out.push(tbl.get(i)); return out; };
  const tableOf = (list) => { const t = new LuaTable(); list.forEach((v, i) => t.set(i + 1, v)); return t; };

  function luaType(v) {
    if (v === undefined || v === null) return 'nil';
    if (typeof v === 'boolean') return 'boolean';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'string') return 'string';
    if (v instanceof LuaTable) return 'table';
    if (isFn(v)) return 'function';
    if (v instanceof TypeObj) return 'userdata';
    return 'userdata';
  }
  function numToStr(n) {
    if (Number.isInteger(n)) return String(n);
    if (n === Infinity) return 'inf';
    if (n === -Infinity) return '-inf';
    if (Number.isNaN(n)) return 'nan';
    return String(Number(n.toPrecision(14)));
  }
  function tostr(v) {
    if (v === undefined || v === null) return 'nil';
    if (typeof v === 'number') return numToStr(v);
    if (typeof v === 'boolean' || typeof v === 'string') return String(v);
    if (v instanceof TypeObj) return v.render(0);
    if (v instanceof LuaTable) return 'table: 0x' + (v.__id || (v.__id = (++tableIds).toString(16).padStart(8, '0')));
    if (isFn(v)) return 'function: builtin';
    return String(v);
  }
  let tableIds = 0;

  // =====================================================================
  // Type objects
  // =====================================================================
  let toIds = 0;
  class TypeObj {
    constructor(tag) { this.tag = tag; this.id = ++toIds; }
    ensure() { if (this.loader) { const l = this.loader; this.loader = null; l(this); } return this; }
    render(depth) {
      this.ensure();
      if (depth > 3) return '...';
      switch (this.tag) {
        case 'singleton': return typeof this.value === 'string' ? JSON.stringify(this.value) : String(this.value);
        case 'negation': return '~' + this.inner.render(depth + 1);
        case 'union': return this.components.map(c => c.render(depth + 1)).join(' | ');
        case 'intersection': return this.components.map(c => c.render(depth + 1)).join(' & ');
        case 'class': return this.className;
        case 'generic': return this.genericName || 'T';
        case 'function': {
          const ps = this.params.head.map(p => p.render(depth + 1));
          if (this.params.tail) ps.push('...' + this.params.tail.render(depth + 1));
          const rs = this.returns.head.map(p => p.render(depth + 1));
          if (this.returns.tail) rs.push('...' + this.returns.tail.render(depth + 1));
          return '(' + ps.join(', ') + ') -> ' + (rs.length === 1 ? rs[0] : '(' + rs.join(', ') + ')');
        }
        case 'table': {
          const parts = [];
          for (const p of this.props.values()) {
            const t = p.read || p.write;
            parts.push((p.read && !p.write ? 'read ' : !p.read && p.write ? 'write ' : '') + p.key.value + ': ' + t.render(depth + 1));
            if (parts.length > 30) { parts.push('...'); break; }
          }
          if (this.idx) parts.push('[' + this.idx.index.render(depth + 1) + ']: ' + this.idx.readresult.render(depth + 1));
          return '{ ' + parts.join(', ') + ' }';
        }
        default: return this.tag;
      }
    }
  }
  const prim = (tag) => { const t = new TypeObj(tag); t.frozen = true; return t; };
  const P = {
    any: prim('any'), unknown: prim('unknown'), never: prim('never'), boolean: prim('boolean'), number: prim('number'),
    string: prim('string'), thread: prim('thread'), buffer: prim('buffer'), nil: prim('nil')
  };
  function singleton(v) {
    if (v === undefined || v === null) return P.nil;
    if (typeof v !== 'string' && typeof v !== 'boolean') fail('types.singleton: expected a string or boolean');
    const t = new TypeObj('singleton'); t.value = v; return t;
  }
  function newTable(props, idx, mt) {
    const t = new TypeObj('table');
    t.props = new Map(); t.idx = idx || null; t.mt = mt || null;
    if (props) for (const [k, v] of props) t.props.set(k.key, Object.assign({ key: k.singleton }, v));
    return t;
  }
  function propKey(k) {
    if (!(k instanceof TypeObj)) fail('property keys must be types');
    k.ensure();
    if (k.tag !== 'singleton' || typeof k.value !== 'string') fail('property keys must be string singleton types');
    return k.value;
  }
  function newFunction(params, returns, generics) {
    const t = new TypeObj('function');
    t.params = params || { head: [], tail: null };
    t.returns = returns || { head: [], tail: null };
    t.generics = generics || [];
    t.paramNames = [];
    return t;
  }
  function components(tag, list) {
    const flat = [];
    for (const x of list) {
      if (!(x instanceof TypeObj)) fail(`types.${tag === 'union' ? 'unionof' : 'intersectionof'}: expected types`);
      x.ensure();
      if (x.tag === tag) flat.push(...x.components); else flat.push(x);
    }
    if (flat.length === 1) return flat[0];
    const t = new TypeObj(tag); t.components = flat; return t;
  }
  function copyType(t) {
    t.ensure();
    if (t.frozen) return t;
    const c = new TypeObj(t.tag);
    switch (t.tag) {
      case 'singleton': c.value = t.value; break;
      case 'negation': c.inner = t.inner; break;
      case 'union': case 'intersection': c.components = t.components.slice(); break;
      case 'table': c.props = new Map(Array.from(t.props, ([k, v]) => [k, Object.assign({}, v)])); c.idx = t.idx ? Object.assign({}, t.idx) : null; c.mt = t.mt; break;
      case 'function': c.params = { head: t.params.head.slice(), tail: t.params.tail }; c.returns = { head: t.returns.head.slice(), tail: t.returns.tail }; c.generics = t.generics.slice(); c.paramNames = t.paramNames.slice(); break;
      case 'class': c.className = t.className; c.engine = t.engine; break;
      case 'generic': c.genericName = t.genericName; c.isPack = t.isPack; break;
    }
    return c;
  }

  /** Syntactic equality of two type objects (what `==` does on types). */
  function typeEq(a, b, seen) {
    if (a === b) return true;
    if (!(a instanceof TypeObj) || !(b instanceof TypeObj)) return false;
    a.ensure(); b.ensure();
    if (a.tag !== b.tag) return false;
    seen = seen || new Set();
    const key = a.id < b.id ? a.id + ':' + b.id : b.id + ':' + a.id;
    if (seen.has(key)) return true;
    seen.add(key);
    switch (a.tag) {
      case 'singleton': return a.value === b.value;
      case 'negation': return typeEq(a.inner, b.inner, seen);
      case 'union': case 'intersection': return a.components.length === b.components.length && a.components.every((c, i) => typeEq(c, b.components[i], seen));
      case 'class': return a.className === b.className;
      case 'generic': return a.genericName === b.genericName;
      case 'function': {
        const packEq = (x, y) => x.head.length === y.head.length && x.head.every((c, i) => typeEq(c, y.head[i], seen)) && (!x.tail === !y.tail) && (!x.tail || typeEq(x.tail, y.tail, seen));
        return packEq(a.params, b.params) && packEq(a.returns, b.returns);
      }
      case 'table': {
        if (a.props.size !== b.props.size) return false;
        for (const [k, p] of a.props) {
          const q = b.props.get(k);
          if (!q || !(!p.read === !q.read) || !(!p.write === !q.write)) return false;
          if (p.read && !typeEq(p.read, q.read, seen)) return false;
          if (p.write && !typeEq(p.write, q.write, seen)) return false;
        }
        if (!a.idx !== !b.idx) return false;
        if (a.idx && !(typeEq(a.idx.index, b.idx.index, seen) && typeEq(a.idx.readresult, b.idx.readresult, seen) && typeEq(a.idx.writeresult, b.idx.writeresult, seen))) return false;
        if (!a.mt !== !b.mt) return false;
        return !a.mt || typeEq(a.mt, b.mt, seen);
      }
      default: return true;
    }
  }

  // methods on type objects: t:method(...)
  const TMETHODS = {
    is(t, tag) {
      tag = String(tag);
      if (tag === 'boolean' || tag === 'string') return t.tag === tag;
      return t.tag === tag;
    },
    value(t) { if (t.tag !== 'singleton') fail('value: not a singleton type'); return t.value; },
    inner(t) { if (t.tag !== 'negation') fail('inner: not a negation type'); return t.inner; },
    components(t) { if (t.tag !== 'union' && t.tag !== 'intersection') fail('components: not a union or intersection'); return tableOf(t.components); },
    properties(t) {
      const out = new LuaTable();
      if (t.tag !== 'table') return out;
      for (const p of t.props.values()) {
        const e = new LuaTable();
        if (p.read) e.set('read', p.read);
        if (p.write) e.set('write', p.write);
        out.set(p.key, e);
      }
      return out;
    },
    readproperty(t, k) { if (t.tag !== 'table') return undefined; const p = t.props.get(propKey(k)); return p ? p.read || undefined : undefined; },
    writeproperty(t, k) { if (t.tag !== 'table') return undefined; const p = t.props.get(propKey(k)); return p ? p.write || undefined : undefined; },
    setproperty(t, k, v) { mutTable(t); const key = propKey(k); if (v == null) t.props.delete(key); else t.props.set(key, { key: k, read: v, write: v }); },
    setreadproperty(t, k, v) { mutTable(t); const key = propKey(k); const p = t.props.get(key) || { key: k, read: null, write: null }; p.read = v || null; if (!p.read && !p.write) t.props.delete(key); else t.props.set(key, p); },
    setwriteproperty(t, k, v) { mutTable(t); const key = propKey(k); const p = t.props.get(key) || { key: k, read: null, write: null }; p.write = v || null; if (!p.read && !p.write) t.props.delete(key); else t.props.set(key, p); },
    indexer(t) {
      if (t.tag !== 'table' || !t.idx) return undefined;
      const e = new LuaTable(); e.set('index', t.idx.index); e.set('readresult', t.idx.readresult); e.set('writeresult', t.idx.writeresult); return e;
    },
    readindexer(t) { if (t.tag !== 'table' || !t.idx) return undefined; const e = new LuaTable(); e.set('index', t.idx.index); e.set('result', t.idx.readresult); return e; },
    writeindexer(t) { if (t.tag !== 'table' || !t.idx) return undefined; const e = new LuaTable(); e.set('index', t.idx.index); e.set('result', t.idx.writeresult); return e; },
    setindexer(t, index, result) { mutTable(t); t.idx = index ? { index, readresult: result, writeresult: result } : null; },
    setreadindexer(t, index, result) { mutTable(t); t.idx = { index, readresult: result, writeresult: (t.idx && t.idx.writeresult) || result }; },
    setwriteindexer(t, index, result) { mutTable(t); t.idx = { index, readresult: (t.idx && t.idx.readresult) || result, writeresult: result }; },
    metatable(t) { return t.tag === 'table' ? t.mt || undefined : undefined; },
    setmetatable(t, mt) { mutTable(t); t.mt = mt || null; },
    parameters(t) { if (t.tag !== 'function') fail('parameters: not a function type'); const e = new LuaTable(); e.set('head', tableOf(t.params.head)); if (t.params.tail) e.set('tail', t.params.tail); return e; },
    returns(t) { if (t.tag !== 'function') fail('returns: not a function type'); const e = new LuaTable(); e.set('head', tableOf(t.returns.head)); if (t.returns.tail) e.set('tail', t.returns.tail); return e; },
    setparameters(t, head, tail) { if (t.tag !== 'function') fail('setparameters: not a function type'); t.params = { head: arrOf(head), tail: tail || null }; },
    setreturns(t, head, tail) { if (t.tag !== 'function') fail('setreturns: not a function type'); t.returns = { head: arrOf(head), tail: tail || null }; },
    generics(t) { return tableOf(t.tag === 'function' ? t.generics : []); },
    setgenerics(t, list) { if (t.tag === 'function') t.generics = arrOf(list); },
    name(t) { return t.tag === 'generic' ? t.genericName : t.tag === 'class' ? t.className : undefined; },
    ispack(t) { return t.tag === 'generic' ? !!t.isPack : false; },
    readparent(t) { return undefined; },
    writeparent(t) { return undefined; }
  };
  function mutTable(t) { if (t.tag !== 'table') fail('expected a table type'); if (t.frozen) fail('cannot modify a built-in type'); }

  function packArg(v) {
    // { head = {..}, tail = t } for newfunction
    if (!(v instanceof LuaTable)) return { head: [], tail: null };
    return { head: arrOf(v.get('head')), tail: v.get('tail') || null };
  }
  const TYPES = {
    any: P.any, unknown: P.unknown, never: P.never, boolean: P.boolean, number: P.number, string: P.string, thread: P.thread, buffer: P.buffer,
    singleton: (v) => singleton(v),
    negationof: (t) => { const n = new TypeObj('negation'); n.inner = t; return n; },
    unionof: (...ts) => components('union', ts),
    intersectionof: (...ts) => components('intersection', ts),
    optional: (t) => components('union', [t, P.nil]),
    newtable: (props, indexer, mt) => {
      const list = [];
      if (props instanceof LuaTable) for (const [k, v] of props.entries()) {
        const key = propKey(k);
        if (v instanceof TypeObj) list.push([{ key, singleton: k }, { read: v, write: v }]);
        else if (v instanceof LuaTable) list.push([{ key, singleton: k }, { read: v.get('read') || null, write: v.get('write') || null }]);
      }
      let idx = null;
      if (indexer instanceof LuaTable) idx = { index: indexer.get('index'), readresult: indexer.get('readresult'), writeresult: indexer.get('writeresult') || indexer.get('readresult') };
      return newTable(list, idx, mt || null);
    },
    newfunction: (params, returns, generics) => newFunction(packArg(params), packArg(returns), arrOf(generics)),
    copy: (t) => copyType(t),
    generic: (name, isPack) => { const g = new TypeObj('generic'); g.genericName = String(name || 'T'); g.isPack = !!isPack; return g; }
  };

  // =====================================================================
  // Interpreter
  // =====================================================================
  const BREAK = { k: 'break' }, CONTINUE = { k: 'continue' };

  class Scope {
    constructor(parent) { this.vars = new Map(); this.parent = parent; }
    lookup(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s; return null; }
  }

  function Interp(globals, budget) {
    this.globals = globals;
    this.steps = 0;
    this.budget = budget || 4e6;
    this.depth = 0;
  }
  Interp.prototype = {
    tick() { if (++this.steps > this.budget) fail('type function ran too long'); },

    call(f, args) {
      if (typeof f === 'function') { const r = f(...args); return Array.isArray(r) ? r : (r === undefined ? [] : [r]); }
      if (f instanceof LuaFunction) {
        if (++this.depth > 180) { this.depth--; fail('stack overflow'); }
        try {
          const n = f.node;
          const scope = new Scope(f.scope);
          n.params.forEach((p, i) => scope.vars.set(p, args[i]));
          if (n.vararg) scope.varargs = args.slice(n.params.length);
          const r = this.execBlock(n.body, scope);
          return r && r.k === 'return' ? r.values : [];
        } finally { this.depth--; }
      }
      if (f instanceof LuaTable && f.mt) { const c = f.mt.get('__call'); if (c) return this.call(c, [f, ...args]); }
      fail('attempt to call a ' + luaType(f) + ' value');
    },

    execBlock(body, scope) {
      for (const s of body) {
        const r = this.exec(s, scope);
        if (r) return r;
      }
      return null;
    },

    exec(s, scope) {
      this.tick();
      switch (s.k) {
        case 'Local': {
          const vals = this.evalList(s.exprs, scope);
          s.names.forEach((n, i) => scope.vars.set(n, vals[i]));
          return null;
        }
        case 'LocalFunction': {
          scope.vars.set(s.name, undefined);
          scope.vars.set(s.name, new LuaFunction(s.fn, scope, this));
          return null;
        }
        case 'Assign': {
          const vals = this.evalList(s.exprs, scope);
          s.targets.forEach((t, i) => this.assign(t, vals[i], scope));
          return null;
        }
        case 'Compound': {
          const cur = this.eval(s.target, scope);
          this.assign(s.target, this.arith(s.op, cur, this.eval(s.expr, scope)), scope);
          return null;
        }
        case 'ExprStat': this.evalMulti(s.e, scope); return null;
        case 'Do': return this.execBlock(s.body, new Scope(scope));
        case 'While': {
          while (truthy(this.eval(s.cond, scope))) {
            this.tick();
            const r = this.execBlock(s.body, new Scope(scope));
            if (r === BREAK) break;
            if (r && r !== CONTINUE) return r;
          }
          return null;
        }
        case 'Repeat': {
          for (;;) {
            this.tick();
            const inner = new Scope(scope);
            const r = this.execBlock(s.body, inner);
            if (r === BREAK) break;
            if (r && r !== CONTINUE) return r;
            if (truthy(this.eval(s.cond, inner))) break;
          }
          return null;
        }
        case 'If': {
          for (const c of s.clauses) if (truthy(this.eval(c.cond, scope))) return this.execBlock(c.body, new Scope(scope));
          if (s.els) return this.execBlock(s.els, new Scope(scope));
          return null;
        }
        case 'NumFor': {
          const a = this.num(this.eval(s.start, scope)), b = this.num(this.eval(s.limit, scope));
          const st = s.step ? this.num(this.eval(s.step, scope)) : 1;
          if (st === 0) fail("'for' step is zero");
          for (let i = a; st > 0 ? i <= b : i >= b; i += st) {
            this.tick();
            const inner = new Scope(scope); inner.vars.set(s.name, i);
            const r = this.execBlock(s.body, inner);
            if (r === BREAK) break;
            if (r && r !== CONTINUE) return r;
          }
          return null;
        }
        case 'GenFor': {
          let [f, st, ctl] = this.evalList(s.exprs, scope);
          let iter;
          if (f instanceof LuaTable && !(f.mt && f.mt.get('__call'))) iter = f.entries(); // generalized iteration
          else if (f instanceof TypeObj) fail('attempt to iterate over a type');
          if (iter) {
            for (const [k, v] of iter) {
              this.tick();
              const inner = new Scope(scope);
              s.names.forEach((n, i) => inner.vars.set(n, i === 0 ? k : i === 1 ? v : undefined));
              const r = this.execBlock(s.body, inner);
              if (r === BREAK) break;
              if (r && r !== CONTINUE) return r;
            }
            return null;
          }
          for (;;) {
            this.tick();
            const vals = this.call(f, [st, ctl]);
            if (vals[0] === undefined || vals[0] === null) break;
            ctl = vals[0];
            const inner = new Scope(scope);
            s.names.forEach((n, i) => inner.vars.set(n, vals[i]));
            const r = this.execBlock(s.body, inner);
            if (r === BREAK) break;
            if (r && r !== CONTINUE) return r;
          }
          return null;
        }
        case 'Return': return { k: 'return', values: this.evalList(s.exprs, scope) };
        case 'Break': return BREAK;
        case 'Continue': return CONTINUE;
      }
      fail('unknown statement');
    },

    assign(t, v, scope) {
      if (t.k === 'Name') {
        const s = scope.lookup(t.name);
        if (s) s.vars.set(t.name, v); else this.globals.vars.set(t.name, v);
        return;
      }
      const obj = this.eval(t.obj, scope), key = this.eval(t.key, scope);
      if (obj instanceof LuaTable) {
        if (obj.frozen) fail('attempt to modify a readonly table');
        if (obj.mt && obj.get(key) === undefined) { const ni = obj.mt.get('__newindex'); if (ni) { if (isFn(ni)) this.call(ni, [obj, key, v]); else ni.set(key, v); return; } }
        obj.set(key, v);
        return;
      }
      fail('attempt to index a ' + luaType(obj) + ' value');
    },

    evalList(exprs, scope) {
      const out = [];
      exprs.forEach((e, i) => {
        if (i === exprs.length - 1 && (e.k === 'Call' || e.k === 'Method' || e.k === 'Vararg')) out.push(...this.evalMulti(e, scope));
        else out.push(this.eval(e, scope));
      });
      return out;
    },
    evalMulti(e, scope) {
      if (e.k === 'Call') {
        const f = this.eval(e.fn, scope);
        if (f === undefined) fail(`attempt to call a nil value${e.fn.k === 'Name' ? " (global '" + e.fn.name + "')" : e.fn.k === 'Index' && e.fn.key.k === 'String' ? " (field '" + e.fn.key.v + "')" : ''}`);
        return this.call(f, this.evalList(e.args, scope));
      }
      if (e.k === 'Method') {
        const obj = this.eval(e.obj, scope);
        const args = this.evalList(e.args, scope);
        if (obj instanceof TypeObj) {
          obj.ensure();
          const m = TMETHODS[e.name];
          if (!m) fail(`type has no method '${e.name}'`);
          const r = m(obj, ...args);
          return r === undefined ? [] : [r];
        }
        if (typeof obj === 'string') {
          const m = STRING[e.name];
          if (!m) fail(`string has no method '${e.name}'`);
          const r = m(obj, ...args);
          return Array.isArray(r) ? r : [r];
        }
        const f = this.index(obj, e.name);
        if (f === undefined) fail(`attempt to call a nil value (method '${e.name}')`);
        return this.call(f, [obj, ...args]);
      }
      if (e.k === 'Vararg') { for (let s = scope; s; s = s.parent) if (s.varargs) return s.varargs; return []; }
      return [this.eval(e, scope)];
    },

    index(obj, key) {
      if (obj instanceof LuaTable) {
        const v = obj.get(key);
        if (v !== undefined || !obj.mt) return v;
        const ix = obj.mt.get('__index');
        if (!ix) return undefined;
        return isFn(ix) ? this.call(ix, [obj, key])[0] : this.index(ix, key);
      }
      if (obj instanceof TypeObj) {
        obj.ensure();
        if (key === 'tag') return obj.tag;
        if (TMETHODS[key]) return (self, ...a) => TMETHODS[key](self.ensure(), ...a);
        return undefined;
      }
      if (typeof obj === 'string') return STRING[key];
      fail('attempt to index a ' + luaType(obj) + ' value' + (typeof key === 'string' ? ` (field '${key}')` : ''));
    },

    num(v) {
      if (typeof v === 'number') return v;
      if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
      fail('attempt to perform arithmetic on a ' + luaType(v) + ' value');
    },
    arith(op, a, b) {
      if (op === '..') {
        const ok = (x) => typeof x === 'string' || typeof x === 'number';
        if (!ok(a) || !ok(b)) fail('attempt to concatenate a ' + luaType(ok(a) ? b : a) + ' value');
        return tostr(a) + tostr(b);
      }
      const x = this.num(a), y = this.num(b);
      switch (op) {
        case '+': return x + y;
        case '-': return x - y;
        case '*': return x * y;
        case '/': return x / y;
        case '//': return Math.floor(x / y);
        case '%': return x - Math.floor(x / y) * y;
        case '^': return Math.pow(x, y);
      }
      fail('bad operator ' + op);
    },
    eq(a, b) {
      if (a instanceof TypeObj && b instanceof TypeObj) return typeEq(a, b);
      if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
      return a === b;
    },
    lt(a, b) {
      if (typeof a === 'number' && typeof b === 'number') return a < b;
      if (typeof a === 'string' && typeof b === 'string') return a < b;
      fail('attempt to compare ' + luaType(a) + ' with ' + luaType(b));
    },

    eval(e, scope) {
      switch (e.k) {
        case 'Nil': return undefined;
        case 'True': return true;
        case 'False': return false;
        case 'Number': return e.v;
        case 'String': return e.v;
        case 'Vararg': return this.evalMulti(e, scope)[0];
        case 'Function': return new LuaFunction(e, scope, this);
        case 'Paren': return this.eval(e.e, scope);
        case 'Name': {
          const s = scope.lookup(e.name);
          if (s) return s.vars.get(e.name);
          return this.globals.get(e.name);
        }
        case 'Index': return this.index(this.eval(e.obj, scope), this.eval(e.key, scope));
        case 'Call': case 'Method': return this.evalMulti(e, scope)[0];
        case 'Table': {
          const t = new LuaTable();
          let n = 1;
          e.items.forEach((it, i) => {
            if (it.key) { t.set(this.eval(it.key, scope), this.eval(it.value, scope)); return; }
            if (i === e.items.length - 1 && (it.value.k === 'Call' || it.value.k === 'Method' || it.value.k === 'Vararg')) {
              for (const v of this.evalMulti(it.value, scope)) t.set(n++, v);
            } else t.set(n++, this.eval(it.value, scope));
          });
          return t;
        }
        case 'Interp': return e.parts.map(p => (p.k === 'String' ? p.v : tostr(this.eval(p, scope)))).join('');
        case 'IfExpr': {
          for (const c of e.clauses) if (truthy(this.eval(c.cond, scope))) return this.eval(c.e, scope);
          return this.eval(e.els, scope);
        }
        case 'Unop': {
          const v = this.eval(e.e, scope);
          if (e.op === 'not') return !truthy(v);
          if (e.op === '-') return -this.num(v);
          if (e.op === '#') {
            if (typeof v === 'string') return v.length;
            if (v instanceof LuaTable) return v.length();
            fail('attempt to get length of a ' + luaType(v) + ' value');
          }
          break;
        }
        case 'Binop': {
          const op = e.op;
          if (op === 'and') { const a = this.eval(e.a, scope); return truthy(a) ? this.eval(e.b, scope) : a; }
          if (op === 'or') { const a = this.eval(e.a, scope); return truthy(a) ? a : this.eval(e.b, scope); }
          const a = this.eval(e.a, scope), b = this.eval(e.b, scope);
          switch (op) {
            case '==': return this.eq(a, b);
            case '~=': return !this.eq(a, b);
            case '<': return this.lt(a, b);
            case '>': return this.lt(b, a);
            case '<=': return !this.lt(b, a);
            case '>=': return !this.lt(a, b);
            default: return this.arith(op, a, b);
          }
        }
      }
      fail('cannot evaluate ' + e.k);
    }
  };

  // =====================================================================
  // Standard library (the parts type functions use)
  // =====================================================================
  /** Lua pattern -> JS RegExp (no %b / %f) */
  function luaPattern(p) {
    let out = '', i = 0;
    const cls = (c) => ({ a: 'A-Za-z', d: '0-9', l: 'a-z', s: '\\s', u: 'A-Z', w: 'A-Za-z0-9', x: '0-9A-Fa-f', p: '!-\\/:-@\\[-`{-~', c: '\\x00-\\x1f' })[c];
    while (i < p.length) {
      const c = p[i];
      if (c === '%') {
        const n = p[++i];
        if (n === 'b' || n === 'f') fail('pattern item %' + n + ' is not supported here');
        const k = cls(n.toLowerCase());
        if (k) out += n === n.toLowerCase() ? '[' + k + ']' : '[^' + k + ']';
        else out += '\\' + n;
        i++;
      } else if (c === '[') {
        let j = i + 1, body = '';
        if (p[j] === '^') { body += '^'; j++; }
        while (j < p.length && (p[j] !== ']' || j === i + 1)) {
          if (p[j] === '%') { const k = cls(p[j + 1].toLowerCase()); body += k ? (p[j + 1] === p[j + 1].toLowerCase() ? k : '') : '\\' + p[j + 1]; j += 2; }
          else { body += /[\\\]]/.test(p[j]) ? '\\' + p[j] : p[j]; j++; }
        }
        out += '[' + body + ']'; i = j + 1;
      } else if (c === '-') { out += '*?'; i++; }
      else if (c === '.') { out += '[\\s\\S]'; i++; }
      else if ('\\/{}|'.includes(c)) { out += '\\' + c; i++; }
      else { out += c; i++; }
    }
    return out;
  }
  const STRING = {
    len: (s) => String(s).length,
    sub: (s, i, j) => {
      s = String(s); const n = s.length;
      i = i == null ? 1 : i; j = j == null ? -1 : j;
      if (i < 0) i = Math.max(n + i + 1, 1); else if (i === 0) i = 1;
      if (j < 0) j = n + j + 1; else if (j > n) j = n;
      return i > j ? '' : s.slice(i - 1, j);
    },
    lower: (s) => String(s).toLowerCase(),
    upper: (s) => String(s).toUpperCase(),
    rep: (s, n, sep) => { const out = []; for (let i = 0; i < n; i++) out.push(s); return out.join(sep || ''); },
    reverse: (s) => String(s).split('').reverse().join(''),
    byte: (s, i, j) => { s = String(s); i = i || 1; j = j || i; const out = []; for (let k = i; k <= j; k++) out.push(s.charCodeAt(k - 1)); return out; },
    char: (...c) => String.fromCharCode(...c),
    split: (s, sep) => tableOf(String(s).split(sep == null ? ',' : sep)),
    find: (s, pat, init, plain) => {
      s = String(s); init = init == null ? 1 : init < 0 ? Math.max(s.length + init + 1, 1) : init;
      if (plain || !/[\^$*+?.()[\]%-]/.test(pat)) { const k = s.indexOf(pat, init - 1); return k < 0 ? [undefined] : [k + 1, k + pat.length]; }
      const re = new RegExp(luaPattern(pat), 'g'); re.lastIndex = init - 1;
      const m = re.exec(s);
      return m ? [m.index + 1, m.index + m[0].length, ...m.slice(1)] : [undefined];
    },
    match: (s, pat, init) => {
      s = String(s); const re = new RegExp(luaPattern(pat), 'g'); re.lastIndex = (init || 1) - 1;
      const m = re.exec(s);
      if (!m) return [undefined];
      return m.length > 1 ? m.slice(1) : [m[0]];
    },
    gmatch: (s, pat) => {
      const re = new RegExp(luaPattern(pat), 'g'); s = String(s);
      return () => { const m = re.exec(s); if (!m) return [undefined]; if (m[0] === '') re.lastIndex++; return m.length > 1 ? m.slice(1) : [m[0]]; };
    },
    gsub: (s, pat, repl, max) => {
      const re = new RegExp(luaPattern(pat), 'g'); let count = 0;
      const out = String(s).replace(re, (...m) => {
        if (max != null && count >= max) return m[0];
        count++;
        const caps = m.slice(1, -2);
        if (typeof repl === 'string') return repl.replace(/%(\d)/g, (x, d) => (d === '0' ? m[0] : caps[d - 1] || ''));
        if (repl instanceof LuaTable) { const v = repl.get(caps[0] != null ? caps[0] : m[0]); return truthy(v) ? tostr(v) : m[0]; }
        return m[0];
      });
      return [out, count];
    },
    format: (fmt, ...args) => {
      let i = 0;
      return String(fmt).replace(/%([-+ #0]*\d*(?:\.\d+)?)([sdiqfgxXc%])/g, (m, flags, c) => {
        if (c === '%') return '%';
        const v = args[i++];
        switch (c) {
          case 's': return tostr(v);
          case 'd': case 'i': return String(Math.trunc(Number(v)));
          case 'q': return JSON.stringify(String(v));
          case 'f': { const p = /\.(\d+)/.exec(flags); return Number(v).toFixed(p ? +p[1] : 6); }
          case 'g': return numToStr(Number(v));
          case 'x': return Math.trunc(Number(v)).toString(16);
          case 'X': return Math.trunc(Number(v)).toString(16).toUpperCase();
          case 'c': return String.fromCharCode(Number(v));
        }
        return m;
      });
    }
  };

  function makeGlobals(interpRef) {
    const G = new Scope(null);
    const get = (name) => G.vars.get(name);
    G.get = (name) => { if (G.vars.has(name)) return G.vars.get(name); return G.resolveGlobal ? G.resolveGlobal(name) : undefined; };
    const nextFn = (t, k) => {
      if (!(t instanceof LuaTable)) fail('bad argument to next (table expected)');
      let found = k === undefined || k === null;
      for (const [kk, vv] of t.entries()) {
        if (found) return [kk, vv];
        if (kk === k) found = true;
      }
      return [undefined];
    };
    const lib = (o) => { const t = new LuaTable(); for (const k in o) t.set(k, o[k]); t.frozen = true; return t; };
    const vars = {
      types: lib(TYPES),
      print: () => [],
      warn: () => [],
      error: (msg) => { throw new LuaError(typeof msg === 'string' ? msg : tostr(msg)); },
      assert: (v, msg, ...rest) => { if (!truthy(v)) throw new LuaError(msg == null ? 'assertion failed!' : tostr(msg)); return [v, msg, ...rest]; },
      type: (v) => luaType(v),
      typeof: (v) => (v instanceof TypeObj ? 'type' : luaType(v)),
      tostring: (v) => tostr(v),
      tonumber: (v, base) => { if (typeof v === 'number') return v; if (typeof v !== 'string') return undefined; const n = base ? parseInt(v, base) : Number(v.trim()); return Number.isNaN(n) || v.trim() === '' ? undefined : n; },
      next: nextFn,
      pairs: (t) => [nextFn, t, undefined],
      ipairs: (t) => [(tt, i) => { const v = tt.get(i + 1); return v === undefined ? [undefined] : [i + 1, v]; }, t, 0],
      select: (n, ...a) => (n === '#' ? a.length : n < 0 ? a.slice(a.length + n) : a.slice(n - 1)),
      rawget: (t, k) => t.get(k),
      rawset: (t, k, v) => { t.set(k, v); return t; },
      rawequal: (a, b) => a === b,
      rawlen: (t) => (typeof t === 'string' ? t.length : t.length()),
      setmetatable: (t, mt) => { t.mt = mt || null; return t; },
      getmetatable: (t) => (t instanceof LuaTable ? t.mt || undefined : undefined),
      unpack: (t, i, j) => { const a = arrOf(t); return a.slice((i || 1) - 1, j == null ? a.length : j); },
      pcall: (f, ...a) => { try { return [true, ...interpRef.it.call(f, a)]; } catch (e) { if (e instanceof LuaError) return [false, e.message]; throw e; } },
      string: lib(STRING),
      table: lib({
        insert: (t, a, b) => { if (b === undefined) t.set(t.length() + 1, a); else { const n = t.length(); for (let k = n; k >= a; k--) t.set(k + 1, t.get(k)); t.set(a, b); } return []; },
        remove: (t, pos) => { const n = t.length(); if (n === 0) return [undefined]; pos = pos == null ? n : pos; const v = t.get(pos); for (let k = pos; k < n; k++) t.set(k, t.get(k + 1)); t.set(n, undefined); return [v]; },
        concat: (t, sep, i, j) => { const a = arrOf(t).slice((i || 1) - 1, j == null ? undefined : j); return a.map(tostr).join(sep || ''); },
        unpack: (t, i, j) => { const a = arrOf(t); return a.slice((i || 1) - 1, j == null ? a.length : j); },
        sort: (t, cmp) => {
          const a = arrOf(t);
          a.sort((x, y) => {
            if (cmp) return truthy(interpRef.it.call(cmp, [x, y])[0]) ? -1 : truthy(interpRef.it.call(cmp, [y, x])[0]) ? 1 : 0;
            return x < y ? -1 : x > y ? 1 : 0;
          });
          a.forEach((v, i) => t.set(i + 1, v));
          return [];
        },
        find: (t, v, init) => { const a = arrOf(t); for (let i = (init || 1) - 1; i < a.length; i++) if (interpRef.it.eq(a[i], v)) return i + 1; return undefined; },
        clone: (t) => { const c = new LuaTable(); for (const [k, v] of t.entries()) c.set(k, v); c.mt = t.mt; return c; },
        create: (n, v) => { const t = new LuaTable(); for (let i = 1; i <= n; i++) t.set(i, v); return t; },
        freeze: (t) => { t.frozen = true; return t; },
        isfrozen: (t) => !!t.frozen,
        clear: (t) => { t.hash.clear(); return []; },
        maxn: (t) => { let m = 0; for (const k of t.hash.keys()) if (typeof k === 'number' && k > m) m = k; return m; },
        move: (a1, f, e, t, a2) => { a2 = a2 || a1; for (let i = f; i <= e; i++) a2.set(t + i - f, a1.get(i)); return a2; }
      }),
      math: lib({
        floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sqrt: Math.sqrt, exp: Math.exp, log: (x, b) => (b ? Math.log(x) / Math.log(b) : Math.log(x)),
        max: (...a) => Math.max(...a), min: (...a) => Math.min(...a), huge: Infinity, pi: Math.PI,
        fmod: (a, b) => a % b, modf: (x) => [Math.trunc(x), x - Math.trunc(x)], sign: Math.sign,
        clamp: (x, a, b) => Math.min(Math.max(x, a), b), round: (x) => Math.round(x), random: () => 0.5
      })
    };
    for (const k in vars) G.vars.set(k, vars[k]);
    return G;
  }

  // =====================================================================
  // Bridge to the type engine (luau-types.js)
  // =====================================================================
  const T = {
    ANY: { k: 'any' }, NIL: { k: 'prim', name: 'nil' }
  };

  /** Type engine type -> type object. `an` is the Analysis that owns the type. */
  function toTO(an, t, ctx) {
    ctx = ctx || { cache: new Map(), depth: 0 };
    if (!t) return P.any;
    if (ctx.depth > 40) return P.any;
    if (t.k === 'mod') return toTO(t.an, t.t, ctx);
    if (ctx.cache.has(t)) return ctx.cache.get(t);
    let r;
    try {
      ctx.depth++;
      const rt = (t.k === 'ref' || t.k === 'typeof' || t.k === 'inter') ? an.resolve(t) : t;
      if (rt !== t) { r = toTO(an, rt, ctx); ctx.cache.set(t, r); return r; }
      switch (t.k) {
        case 'any': return P.any;
        case 'prim':
          if (t.lit !== undefined) return singleton(t.lit);
          if (t.name === 'nil') return P.nil;
          return P[t.name] || P.any;
        case 'class': {
          const c = new TypeObj('class'); c.className = t.name; c.engine = t; c.frozen = true;
          r = c; break;
        }
        case 'enumitem': { const c = new TypeObj('class'); c.className = t.enum ? 'Enum.' + t.enum : 'EnumItem'; c.engine = t; c.frozen = true; r = c; break; }
        case 'union': r = components('union', t.types.map(x => toTO(an, x, ctx))); break;
        case 'tuple': r = t.types.length ? toTO(an, t.types[0], ctx) : P.nil; break;
        case 'array': {
          const elem = t.elem;
          r = newTable([], null, null);
          r.loader = (o) => { const e = toTO(an, elem, ctx); o.idx = { index: P.number, readresult: e, writeresult: e }; };
          break;
        }
        case 'map': {
          r = newTable([], null, null);
          r.loader = (o) => { const v = toTO(an, t.value, ctx); o.idx = { index: toTO(an, t.key, ctx), readresult: v, writeresult: v }; };
          break;
        }
        case 'table': case 'object': {
          r = newTable([], null, null);
          r.loader = (o) => {
            for (const [name, f] of an.fieldsOf(t)) {
              if (name === '__index') continue;
              let ft;
              try { ft = toTO(an, an.fieldType(f), ctx); } catch (e) { ft = P.any; }
              o.props.set(name, { key: singleton(name), read: ft, write: ft });
            }
            if (t.k === 'table' && t.indexer) {
              const v = toTO(an, t.indexer.value, ctx);
              o.idx = { index: toTO(an, t.indexer.key, ctx), readresult: v, writeresult: v };
            }
          };
          break;
        }
        case 'fn': {
          r = newFunction({ head: [], tail: null }, { head: [], tail: null }, []);
          r.loader = (o) => {
            for (const p of t.params || []) {
              if (p.rest || /^\.\.\./.test(p.name || '')) { o.params.tail = toTO(an, p.type, ctx); continue; }
              o.params.head.push(toTO(an, p.type, ctx));
              o.paramNames.push(p.name || '');
            }
            let ret;
            try { ret = an.fnReturn(t); } catch (e) { ret = T.ANY; }
            if (ret && ret.k === 'tuple') o.returns.head = ret.types.map(x => toTO(an, x, ctx));
            else if (ret && !(ret.k === 'prim' && ret.name === 'nil' && t.ret == null && !t.retLazy)) o.returns.head = [toTO(an, ret, ctx)];
          };
          break;
        }
        default: return P.any;
      }
      ctx.cache.set(t, r);
      return r;
    } finally { ctx.depth--; }
  }

  /** Type object -> plain type engine type (no tokens; safe to use from any Analysis). */
  function fromTO(o, cache) {
    cache = cache || new Map();
    if (!(o instanceof TypeObj)) return T.ANY;
    o.ensure();
    if (cache.has(o)) return cache.get(o);
    switch (o.tag) {
      case 'nil': return T.NIL;
      case 'boolean': case 'number': case 'string': case 'thread': case 'buffer': return { k: 'prim', name: o.tag };
      case 'singleton': return typeof o.value === 'string' ? { k: 'prim', name: 'string', lit: o.value } : { k: 'prim', name: 'boolean', lit: o.value };
      case 'class': return o.engine || { k: 'class', name: o.className };
      case 'union': {
        const r = { k: 'union', types: [] }; cache.set(o, r);
        r.types = o.components.map(c => fromTO(c, cache)); return r;
      }
      case 'intersection': {
        // merge table parts so members of each show up
        const parts = o.components.map(c => fromTO(c, cache));
        const tables = parts.filter(p => p.k === 'table');
        if (tables.length > 1) { const fields = new Map(); for (const p of tables) for (const [k, v] of p.fields) if (!fields.has(k)) fields.set(k, v); return { k: 'table', fields, indexer: (tables.find(p => p.indexer) || {}).indexer }; }
        return tables[0] || parts[0] || T.ANY;
      }
      case 'table': {
        const r = { k: 'table', fields: new Map(), fromTypeFn: true };
        cache.set(o, r);
        for (const p of o.props.values()) {
          const t = p.read || p.write;
          if (!t) continue;
          const ft = fromTO(t, cache);
          const isFnField = ft.k === 'fn';
          r.fields.set(p.key.value, { type: ft, method: isFnField && t.tag === 'function' && t.params.head.length > 0 && t.paramNames[0] === 'self' });
        }
        if (o.idx) r.indexer = { key: fromTO(o.idx.index, cache), value: fromTO(o.idx.readresult, cache) };
        // __index on the metatable adds members (e.g. methods behind a metatable)
        if (o.mt) { o.mt.ensure(); const ix = o.mt.tag === 'table' && o.mt.props.get('__index'); if (ix && (ix.read || ix.write)) { const it = fromTO(ix.read || ix.write, cache); if (it.k === 'table') for (const [k, v] of it.fields) if (!r.fields.has(k)) r.fields.set(k, v); } }
        return r;
      }
      case 'function': {
        const r = { k: 'fn', params: [], ret: T.ANY };
        cache.set(o, r);
        o.params.head.forEach((p, i) => r.params.push({ name: o.paramNames[i] || 'arg' + (i + 1), type: fromTO(p, cache) }));
        if (o.params.tail) r.params.push({ name: '...', type: fromTO(o.params.tail, cache), rest: true });
        const rets = o.returns.head.map(x => fromTO(x, cache));
        if (o.returns.tail) rets.push(fromTO(o.returns.tail, cache));
        r.ret = rets.length === 1 ? rets[0] : rets.length === 0 ? { k: 'tuple', types: [] } : { k: 'tuple', types: rets };
        return r;
      }
      default: return T.ANY;
    }
  }

  // =====================================================================
  // Running a type function
  // =====================================================================
  const astCache = new WeakMap(); // analysis -> Map(name -> fn node)

  function astFor(an, name) {
    let m = astCache.get(an);
    if (!m) { m = new Map(); astCache.set(an, m); }
    if (m.has(name)) return m.get(name);
    const info = an.typeFns.get(name);
    let node = null;
    try {
      const p = new Parser(an.toks, info.fnTok + 1); // just after the `function` keyword
      p.name();
      node = p.funcBody(name);
    } catch (e) { node = { error: e.message }; }
    m.set(name, node);
    return node;
  }

  let running = 0;
  /**
   * Evaluate `name<args>` where name is a type function in `an`. args are type engine types
   * (in `an`). Returns a type engine type, or null if it failed.
   */
  function evaluate(an, name, args) {
    if (running > 30) return null;
    running++;
    try {
      const node = astFor(an, name);
      if (!node || node.error) { if (node) debug(name, node.error); return null; }
      const ctx = { cache: new Map(), depth: 0 };
      const toArgs = args.map(a => toTO(an, a, ctx));
      const holder = {};
      const G = makeGlobals(holder);
      const it = new Interp(G);
      holder.it = it;
      G.resolveGlobal = (n) => globalFor(an, n, it, ctx);
      const fn = new LuaFunction(node, G, it);
      const out = it.call(fn, toArgs);
      const r = out[0];
      if (!(r instanceof TypeObj)) { debug(name, 'did not return a type'); return null; }
      return fromTO(r);
    } catch (e) {
      debug(name, e && e.message);
      return null;
    } finally { running--; }
  }
  function debug(name, msg) { if (CE.LuauTypeFn.debug) console.warn('[type function ' + name + ']', msg); CE.LuauTypeFn.lastError = name + ': ' + msg; }

  /** Names a type function can see: other type functions and type aliases of the module. */
  function globalFor(an, n, it, ctx) {
    if (an.typeFns.has(n)) {
      const node = astFor(an, n);
      if (!node || node.error) fail(`type function '${n}' could not be read: ${node && node.error}`);
      const f = new LuaFunction(node, it.globals, it);
      it.globals.vars.set(n, f);
      return f;
    }
    if (an.aliases.has(n)) {
      const al = an.aliases.get(n);
      if (al.params && al.params.length) {
        // generic alias used like a function: Alias(A, B)
        const f = (...args) => {
          const engineArgs = args.map(a => (a instanceof TypeObj ? fromTO(a) : T.ANY));
          const t = an.resolve({ k: 'ref', name: n, args: engineArgs.map(x => ({ k: 'lit-engine', t: x })) });
          return toTO(an, t, ctx);
        };
        it.globals.vars.set(n, f);
        return f;
      }
      const v = toTO(an, an.resolve({ k: 'ref', name: n }), ctx);
      it.globals.vars.set(n, v);
      return v;
    }
    return undefined;
  }

  CE.LuauTypeFn = { evaluate, toTO, fromTO, Parser, Interp, makeGlobals, TypeObj, LuaFunction, types: TYPES, LuaTable, LuaError, typeEq, debug: false, lastError: null };
})(typeof window !== 'undefined' ? window : globalThis);
