/*
 * Luau core: lexer, block/bracket diagnostics, document symbols and formatter.
 * Pure JavaScript with no Monaco dependency (also loadable from Node for tests).
 */
(function (root) {
  'use strict';

  const KEYWORDS = new Set([
    'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in',
    'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while'
  ]);
  const OPS3 = new Set(['...', '..=', '//=']);
  const OPS2 = new Set(['..', '==', '~=', '<=', '>=', '::', '->', '+=', '-=', '*=', '/=', '%=', '^=', '//']);

  const RE_ID = /[A-Za-z_][A-Za-z0-9_]*/y;
  const RE_LONG = /\[(=*)\[/y;
  const RE_NUM = /(?:0[xX][0-9a-fA-F_]*|0[bB][01_]*|[0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9_]+)?)/y;

  /**
   * Tokenize Luau source.
   * Token: { t: 'kw'|'id'|'num'|'str'|'comment'|'op', v, line, col, eline, ecol, err }
   * line/col are 0-based; (eline, ecol) is the exclusive end position.
   */
  function lex(src) {
    const toks = [];
    const n = src.length;
    let i = 0, line = 0, col = 0;

    function advanceTo(j) {
      if (j > n) j = n;
      while (i < j) {
        if (src.charCodeAt(i) === 10) { line++; col = 0; } else { col++; }
        i++;
      }
    }

    while (i < n) {
      const c = src[i];
      if (c === '\n') { i++; line++; col = 0; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { i++; col++; continue; }

      const s = i, sL = line, sC = col;
      let type = 'op', err = null;

      if (c === '-' && src[i + 1] === '-') {
        type = 'comment';
        RE_LONG.lastIndex = i + 2;
        const m = RE_LONG.exec(src);
        if (m) {
          const close = ']' + m[1] + ']';
          const e = src.indexOf(close, i + 2 + m[0].length);
          if (e < 0) { err = 'Unfinished long comment'; advanceTo(n); }
          else advanceTo(e + close.length);
        } else {
          let e = src.indexOf('\n', i);
          if (e < 0) e = n;
          advanceTo(e);
        }
      } else if (c === '[' && (src[i + 1] === '[' || src[i + 1] === '=')) {
        RE_LONG.lastIndex = i;
        const m = RE_LONG.exec(src);
        if (m) {
          type = 'str';
          const close = ']' + m[1] + ']';
          const e = src.indexOf(close, i + m[0].length);
          if (e < 0) { err = 'Unfinished long string'; advanceTo(n); }
          else advanceTo(e + close.length);
        } else {
          advanceTo(i + 1);
        }
      } else if (c === '"' || c === "'") {
        type = 'str';
        let j = i + 1, closed = false;
        while (j < n) {
          const d = src[j];
          if (d === '\\') {
            if (src[j + 1] === 'z') {
              j += 2;
              while (j < n && /\s/.test(src[j])) j++;
              continue;
            }
            if (src[j + 1] === '\r' && src[j + 2] === '\n') { j += 3; continue; }
            j += 2;
            continue;
          }
          if (d === c) { closed = true; j++; break; }
          if (d === '\n') break;
          j++;
        }
        advanceTo(j);
        if (!closed) err = 'Unfinished string';
      } else if (c === '`') {
        type = 'str';
        let j = i + 1, closed = false, depth = 0;
        while (j < n) {
          const d = src[j];
          if (depth === 0) {
            if (d === '\\') { j += 2; continue; }
            if (d === '`') { closed = true; j++; break; }
            if (d === '{') { depth = 1; j++; continue; }
            if (d === '\n') break;
            j++;
          } else {
            if (d === '{') depth++;
            else if (d === '}') depth--;
            else if (d === '"' || d === "'") {
              const q = d; j++;
              while (j < n && src[j] !== q && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
            } else if (d === '\n') break;
            j++;
          }
        }
        advanceTo(j);
        if (!closed) err = 'Unfinished string';
      } else if ((c >= '0' && c <= '9') || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
        type = 'num';
        RE_NUM.lastIndex = i;
        const m = RE_NUM.exec(src);
        advanceTo(i + Math.max(1, m ? m[0].length : 1));
      } else if (/[A-Za-z_]/.test(c)) {
        RE_ID.lastIndex = i;
        const m = RE_ID.exec(src);
        advanceTo(i + m[0].length);
        type = KEYWORDS.has(m[0]) ? 'kw' : 'id';
      } else {
        const three = src.substr(i, 3), two = src.substr(i, 2);
        if (OPS3.has(three)) advanceTo(i + 3);
        else if (OPS2.has(two)) advanceTo(i + 2);
        else advanceTo(i + 1);
      }

      toks.push({ t: type, v: src.slice(s, i), line: sL, col: sC, eline: line, ecol: col, err });
    }
    return toks;
  }

  const EXPR_PREV_OPS = new Set(['=', '(', ',', '{', '[', '==', '~=', '<', '>', '<=', '>=', '+', '-', '*',
    '/', '//', '%', '^', '..', '+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=', '#', ';']);

  /** Is an `if` keyword after token `p` the start of an if-expression (no `end`)? */
  function isExprContext(p) {
    if (!p) return false;
    if (p.t === 'op') return p.v !== ';' && EXPR_PREV_OPS.has(p.v);
    if (p.t === 'kw') return ['return', 'and', 'or', 'not', 'in', 'until'].includes(p.v);
    return false;
  }

  const OPEN_BR = { '(': ')', '[': ']', '{': '}' };
  const CLOSE_BR = { ')': '(', ']': '[', '}': '{' };

  function rangeOf(t) {
    return { line: t.line, col: t.col, eline: t.eline, ecol: t.ecol };
  }

  /** Try to work out a name for the function whose `function` keyword is sig[k]. */
  function functionName(sig, k) {
    const next = sig[k + 1];
    if (next && next.t === 'id') {
      let name = next.v, j = k + 2, method = false;
      while (sig[j] && sig[j].t === 'op' && (sig[j].v === '.' || sig[j].v === ':') && sig[j + 1] && sig[j + 1].t === 'id') {
        if (sig[j].v === ':') method = true;
        name += sig[j].v + sig[j + 1].v;
        j += 2;
      }
      return { name, kind: method ? 'method' : 'function', tok: next, isLocal: sig[k - 1] && sig[k - 1].v === 'local' };
    }
    // anonymous: `local x = function`, `a.b = function`, `{ key = function`
    const eq = sig[k - 1];
    if (eq && eq.t === 'op' && eq.v === '=') {
      let j = k - 2, parts = [];
      while (j >= 0 && sig[j].t === 'id') {
        parts.unshift(sig[j].v);
        if (sig[j - 1] && sig[j - 1].t === 'op' && (sig[j - 1].v === '.' || sig[j - 1].v === ':')) { parts.unshift(sig[j - 1].v); j -= 2; }
        else break;
      }
      if (parts.length) return { name: parts.join(''), kind: 'function', tok: sig[j] || sig[k] };
    }
    return null;
  }

  /**
   * Analyze source: returns { diagnostics, symbols, services }.
   * diagnostics: { message, severity: 'error'|'warning', line, col, eline, ecol }
   * symbols: tree of { name, kind, line, col, eline, ecol, sel: range, children }
   * services: map of local variable name -> service name (from game:GetService("X"))
   */
  function analyze(src) {
    const toks = lex(src);
    const sig = toks.filter(t => t.t !== 'comment');
    const diags = [];
    const stack = [];
    const brackets = [];
    const rootSymbols = [];
    const services = {};
    let prev = null;

    for (const t of toks) {
      if (t.err) diags.push(Object.assign({ message: t.err, severity: 'error' }, rangeOf(t)));
    }

    function currentSymbolList() {
      for (let s = stack.length - 1; s >= 0; s--) if (stack[s].sym) return stack[s].sym.children;
      return rootSymbols;
    }

    for (let k = 0; k < sig.length; k++) {
      const t = sig[k];
      if (t.t === 'kw') {
        switch (t.v) {
          case 'function': {
            const info = functionName(sig, k);
            let sym = null;
            if (info) {
              sym = { name: info.name, kind: info.kind, line: t.line, col: t.col, eline: t.eline, ecol: t.ecol,
                sel: rangeOf(info.tok), children: [] };
              if (sig[k - 1] && sig[k - 1].v === 'local') { sym.line = sig[k - 1].line; sym.col = sig[k - 1].col; }
              currentSymbolList().push(sym);
            }
            stack.push({ kind: 'function', tok: t, sym });
            break;
          }
          case 'if':
            if (!isExprContext(prev)) stack.push({ kind: 'if', tok: t });
            break;
          case 'while':
          case 'for':
            stack.push({ kind: t.v, tok: t, needDo: true });
            break;
          case 'do': {
            const top = stack[stack.length - 1];
            if (top && top.needDo) top.needDo = false;
            else stack.push({ kind: 'do', tok: t });
            break;
          }
          case 'repeat':
            stack.push({ kind: 'repeat', tok: t });
            break;
          case 'end': {
            const top = stack.pop();
            if (!top) {
              diags.push(Object.assign({ message: "'end' has no matching block to close (extra 'end'?)", severity: 'error' }, rangeOf(t)));
            } else {
              if (top.kind === 'repeat') {
                diags.push(Object.assign({ message: "'repeat' block must be closed with 'until', not 'end'", severity: 'error' }, rangeOf(t)));
              } else if (top.needDo) {
                diags.push(Object.assign({ message: `Expected 'do' after '${top.kind}'`, severity: 'error' }, rangeOf(top.tok)));
              }
              if (top.sym) { top.sym.eline = t.eline; top.sym.ecol = t.ecol; }
            }
            break;
          }
          case 'until': {
            const top = stack[stack.length - 1];
            if (top && top.kind === 'repeat') stack.pop();
            else diags.push(Object.assign({ message: "'until' without a matching 'repeat'", severity: 'error' }, rangeOf(t)));
            break;
          }
          case 'local': {
            // top-level locals and services
            const a = sig[k + 1], b = sig[k + 2];
            if (a && a.t === 'id' && b && b.v === '=') {
              const c = sig[k + 3], d = sig[k + 4], e = sig[k + 5], f = sig[k + 6], g = sig[k + 7];
              if (c && (c.v === 'game' || c.v === 'workspace') && d && d.v === ':' && e && e.v === 'GetService' && f && f.v === '(' && g && g.t === 'str') {
                services[a.v] = g.v.slice(1, -1);
              } else if (c && c.v === 'game' && d && d.v === '.' && e && e.t === 'id') {
                services[a.v] = e.v;
              }
              if (stack.length === 0 && !(c && c.v === 'function')) {
                rootSymbols.push({ name: a.v, kind: 'variable', line: t.line, col: t.col, eline: a.eline, ecol: a.ecol, sel: rangeOf(a), children: [] });
              }
            }
            break;
          }
        }
      } else if (t.t === 'id' && (t.v === 'type') && sig[k + 1] && sig[k + 1].t === 'id') {
        // `type Name =` / `export type Name<T> =`
        const isStmt = !prev || prev.t === 'kw' || (prev.t === 'id' && prev.v === 'export') || prev.v === ')' || prev.v === ';' || prev.t === 'id' || prev.t === 'str' || prev.t === 'num' || prev.v === '}' || prev.v === ']';
        const after = sig[k + 2];
        if (isStmt && after && (after.v === '=' || after.v === '<')) {
          const name = sig[k + 1];
          currentSymbolList().push({ name: name.v, kind: 'type', line: t.line, col: t.col, eline: name.eline, ecol: name.ecol, sel: rangeOf(name), children: [] });
        }
      } else if (t.t === 'op') {
        if (OPEN_BR[t.v]) brackets.push(t);
        else if (CLOSE_BR[t.v]) {
          const top = brackets[brackets.length - 1];
          if (top && top.v === CLOSE_BR[t.v]) brackets.pop();
          else diags.push(Object.assign({ message: `Unexpected '${t.v}'` + (top ? ` (expected '${OPEN_BR[top.v]}' to close '${top.v}' at line ${top.line + 1})` : ''), severity: 'error' }, rangeOf(t)));
        }
      }
      prev = t;
    }

    for (const fr of stack) {
      const closer = fr.kind === 'repeat' ? "'until'" : "'end'";
      const what = fr.needDo ? `'${fr.kind}' is missing 'do' / ${closer}` : `'${fr.kind}' at line ${fr.tok.line + 1} is never closed with ${closer}`;
      diags.push(Object.assign({ message: what, severity: 'error' }, rangeOf(fr.tok)));
      if (fr.sym) {
        const last = sig[sig.length - 1];
        fr.sym.eline = last.eline; fr.sym.ecol = last.ecol;
      }
    }
    for (const br of brackets) {
      diags.push(Object.assign({ message: `Unclosed '${br.v}' (missing '${OPEN_BR[br.v]}')`, severity: 'error' }, rangeOf(br)));
    }

    return { diagnostics: diags, symbols: rootSymbols, services, tokens: toks };
  }

  /** Re-indent Luau code. Keeps content of multi-line strings and comments untouched. */
  function format(src, unit) {
    unit = unit == null ? '\t' : unit;
    const eol = src.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
    const raw = src.split('\n').map(l => l.replace(/\r$/, ''));
    const toks = lex(raw.join('\n'));
    const preserved = new Uint8Array(raw.length);
    const keepEnd = new Uint8Array(raw.length);
    const byLine = raw.map(() => []);
    for (const t of toks) {
      if (t.eline > t.line) {
        for (let L = t.line + 1; L <= t.eline; L++) preserved[L] = 1;
        keepEnd[t.line] = 1;
      }
      if (t.t !== 'comment') byLine[t.line].push(t);
    }

    const stack = [];
    let prev = null;
    const distinct = (s) => { const set = new Set(); for (const e of s) set.add(e.line); return set.size; };

    function step(t) {
      if (t.t === 'kw') {
        switch (t.v) {
          case 'function': case 'repeat': stack.push({ kind: t.v, line: t.line }); break;
          case 'if': if (!isExprContext(prev)) stack.push({ kind: 'if', line: t.line }); break;
          case 'while': case 'for': stack.push({ kind: t.v, line: t.line, needDo: true }); break;
          case 'do': {
            const top = stack[stack.length - 1];
            if (top && top.needDo) top.needDo = false; else stack.push({ kind: 'do', line: t.line });
            break;
          }
          case 'end': {
            // pop the nearest non-bracket frame
            for (let s = stack.length - 1; s >= 0; s--) {
              if (!OPEN_BR[stack[s].kind]) { stack.splice(s); break; }
            }
            break;
          }
          case 'until': {
            for (let s = stack.length - 1; s >= 0; s--) {
              if (stack[s].kind === 'repeat') { stack.splice(s); break; }
            }
            break;
          }
        }
      } else if (t.t === 'op') {
        if (OPEN_BR[t.v]) stack.push({ kind: t.v, line: t.line });
        else if (CLOSE_BR[t.v]) {
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s].kind === CLOSE_BR[t.v]) { stack.splice(s); break; }
            if (!OPEN_BR[stack[s].kind]) break; // don't cross a block boundary
          }
        }
      }
      prev = t;
    }

    const out = [];
    for (let L = 0; L < raw.length; L++) {
      const lt = byLine[L];
      let start = 0;
      if (preserved[L]) {
        out.push(raw[L]);
      } else {
        const text = keepEnd[L] ? raw[L].replace(/^\s+/, '') : raw[L].trim();
        if (!text) {
          out.push('');
        } else {
          let mid = false;
          while (start < lt.length) {
            const t = lt[start];
            if (t.t === 'kw' && (t.v === 'end' || t.v === 'until')) { step(t); start++; continue; }
            if (t.t === 'op' && CLOSE_BR[t.v]) { step(t); start++; continue; }
            if (t.t === 'kw' && (t.v === 'else' || t.v === 'elseif') && stack.length && stack[stack.length - 1].kind === 'if') mid = true;
            break;
          }
          const level = mid ? distinct(stack.slice(0, -1)) : distinct(stack);
          out.push(unit.repeat(level) + text);
        }
      }
      for (let k = start; k < lt.length; k++) step(lt[k]);
    }
    return out.join(eol);
  }

  const api = { lex, analyze, format, KEYWORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CE = root.CE || {};
  root.CE.LuauCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
