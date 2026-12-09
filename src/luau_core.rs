//! Luau core, ported from the Electron app's luau-core.js: a lexer, block/bracket checks
//! (missing `end`, unclosed brackets, unfinished strings), document symbols, and the
//! re-indenting formatter. Columns count characters.

use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tok {
    Kw,
    Id,
    Num,
    Str,
    Comment,
    Op,
}

#[derive(Clone, Debug)]
pub struct Token {
    pub t: Tok,
    pub v: String,
    pub line: u32,
    pub col: u32,
    pub eline: u32,
    pub ecol: u32,
    pub err: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Range {
    pub line: u32,
    pub col: u32,
    pub eline: u32,
    pub ecol: u32,
}

#[derive(Clone, Debug)]
pub struct Diag {
    pub message: String,
    pub range: Range,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SymKind {
    Function,
    Method,
    Variable,
    Type,
}

#[derive(Clone, Debug)]
pub struct Symbol {
    pub name: String,
    pub kind: SymKind,
    pub range: Range,
    pub sel: Range,
    pub children: Vec<Symbol>,
}

pub struct Analysis {
    pub diagnostics: Vec<Diag>,
    pub symbols: Vec<Symbol>,
    /// local variable → service name, from `local X = game:GetService("X")`.
    #[allow(dead_code)]
    pub services: HashMap<String, String>,
}

pub const KEYWORDS: &[&str] = &[
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in", "local", "nil", "not", "or", "repeat", "return",
    "then", "true", "until", "while",
];
const OPS3: &[&str] = &["...", "..=", "//="];
const OPS2: &[&str] = &["..", "==", "~=", "<=", ">=", "::", "->", "+=", "-=", "*=", "/=", "%=", "^=", "//"];

fn rng(t: &Token) -> Range {
    Range { line: t.line, col: t.col, eline: t.eline, ecol: t.ecol }
}

pub fn lex(src: &str) -> Vec<Token> {
    let c: Vec<char> = src.chars().collect();
    let n = c.len();
    let mut toks = Vec::new();
    let (mut i, mut line, mut col) = (0usize, 0u32, 0u32);
    let advance_to = |i: &mut usize, line: &mut u32, col: &mut u32, j: usize| {
        let j = j.min(n);
        while *i < j {
            if c[*i] == '\n' {
                *line += 1;
                *col = 0;
            } else {
                *col += 1;
            }
            *i += 1;
        }
    };
    let find = |from: usize, pat: &[char]| -> Option<usize> { (from..=n.saturating_sub(pat.len())).find(|&k| c[k..k + pat.len()] == *pat) };
    // `[` `=`* `[` at k: returns the number of `=` and the opener length.
    let long_open = |k: usize| -> Option<(usize, usize)> {
        if c.get(k) != Some(&'[') {
            return None;
        }
        let mut j = k + 1;
        while c.get(j) == Some(&'=') {
            j += 1;
        }
        (c.get(j) == Some(&'[')).then(|| (j - k - 1, j - k + 1))
    };
    while i < n {
        let ch = c[i];
        if ch == '\n' {
            i += 1;
            line += 1;
            col = 0;
            continue;
        }
        if matches!(ch, ' ' | '\t' | '\r' | '\x0c' | '\x0b') {
            i += 1;
            col += 1;
            continue;
        }
        let (s, sl, sc) = (i, line, col);
        let mut t = Tok::Op;
        let mut err = None;
        if ch == '-' && c.get(i + 1) == Some(&'-') {
            t = Tok::Comment;
            if let Some((eq, len)) = long_open(i + 2) {
                let close: Vec<char> = std::iter::once(']').chain(std::iter::repeat_n('=', eq)).chain(std::iter::once(']')).collect();
                match find(i + 2 + len, &close) {
                    Some(e) => advance_to(&mut i, &mut line, &mut col, e + close.len()),
                    None => {
                        err = Some("Unfinished long comment");
                        advance_to(&mut i, &mut line, &mut col, n);
                    }
                }
            } else {
                let e = (i..n).find(|&k| c[k] == '\n').unwrap_or(n);
                advance_to(&mut i, &mut line, &mut col, e);
            }
        } else if ch == '[' && matches!(c.get(i + 1), Some('[') | Some('=')) {
            if let Some((eq, len)) = long_open(i) {
                t = Tok::Str;
                let close: Vec<char> = std::iter::once(']').chain(std::iter::repeat_n('=', eq)).chain(std::iter::once(']')).collect();
                match find(i + len, &close) {
                    Some(e) => advance_to(&mut i, &mut line, &mut col, e + close.len()),
                    None => {
                        err = Some("Unfinished long string");
                        advance_to(&mut i, &mut line, &mut col, n);
                    }
                }
            } else {
                let to = i + 1;
                advance_to(&mut i, &mut line, &mut col, to);
            }
        } else if ch == '"' || ch == '\'' {
            t = Tok::Str;
            let (mut j, mut closed) = (i + 1, false);
            while j < n {
                let d = c[j];
                if d == '\\' {
                    if c.get(j + 1) == Some(&'z') {
                        j += 2;
                        while j < n && c[j].is_whitespace() {
                            j += 1;
                        }
                        continue;
                    }
                    if c.get(j + 1) == Some(&'\r') && c.get(j + 2) == Some(&'\n') {
                        j += 3;
                        continue;
                    }
                    j += 2;
                    continue;
                }
                if d == ch {
                    closed = true;
                    j += 1;
                    break;
                }
                if d == '\n' {
                    break;
                }
                j += 1;
            }
            advance_to(&mut i, &mut line, &mut col, j);
            if !closed {
                err = Some("Unfinished string");
            }
        } else if ch == '`' {
            t = Tok::Str;
            let (mut j, mut closed, mut depth) = (i + 1, false, 0);
            while j < n {
                let d = c[j];
                if depth == 0 {
                    if d == '\\' {
                        j += 2;
                        continue;
                    }
                    if d == '`' {
                        closed = true;
                        j += 1;
                        break;
                    }
                    if d == '{' {
                        depth = 1;
                        j += 1;
                        continue;
                    }
                    if d == '\n' {
                        break;
                    }
                    j += 1;
                } else {
                    if d == '{' {
                        depth += 1;
                    } else if d == '}' {
                        depth -= 1;
                    } else if d == '"' || d == '\'' {
                        j += 1;
                        while j < n && c[j] != d && c[j] != '\n' {
                            if c[j] == '\\' {
                                j += 1;
                            }
                            j += 1;
                        }
                    } else if d == '\n' {
                        break;
                    }
                    j += 1;
                }
            }
            advance_to(&mut i, &mut line, &mut col, j);
            if !closed {
                err = Some("Unfinished string");
            }
        } else if ch.is_ascii_digit() || (ch == '.' && c.get(i + 1).is_some_and(|d| d.is_ascii_digit())) {
            t = Tok::Num;
            let mut j = i;
            if ch == '0' && matches!(c.get(i + 1), Some('x' | 'X' | 'b' | 'B')) {
                j += 2;
                while j < n && (c[j].is_ascii_hexdigit() || c[j] == '_') {
                    j += 1;
                }
            } else {
                while j < n && (c[j].is_ascii_digit() || c[j] == '_' || c[j] == '.') {
                    j += 1;
                }
                if j < n && (c[j] == 'e' || c[j] == 'E') {
                    j += 1;
                    if j < n && (c[j] == '+' || c[j] == '-') {
                        j += 1;
                    }
                    while j < n && (c[j].is_ascii_digit() || c[j] == '_') {
                        j += 1;
                    }
                }
            }
            let to = j.max(i + 1);
            advance_to(&mut i, &mut line, &mut col, to);
        } else if ch.is_ascii_alphabetic() || ch == '_' {
            let mut j = i;
            while j < n && (c[j].is_ascii_alphanumeric() || c[j] == '_') {
                j += 1;
            }
            let word: String = c[i..j].iter().collect();
            t = if KEYWORDS.contains(&word.as_str()) { Tok::Kw } else { Tok::Id };
            advance_to(&mut i, &mut line, &mut col, j);
        } else {
            let three: String = c[i..(i + 3).min(n)].iter().collect();
            let two: String = c[i..(i + 2).min(n)].iter().collect();
            let len = if OPS3.contains(&three.as_str()) {
                3
            } else if OPS2.contains(&two.as_str()) {
                2
            } else {
                1
            };
            let to = i + len;
            advance_to(&mut i, &mut line, &mut col, to);
        }
        toks.push(Token { t, v: c[s..i].iter().collect(), line: sl, col: sc, eline: line, ecol: col, err });
    }
    toks
}

const EXPR_PREV_OPS: &[&str] = &[
    "=", "(", ",", "{", "[", "==", "~=", "<", ">", "<=", ">=", "+", "-", "*", "/", "//", "%", "^", "..", "+=", "-=", "*=", "/=", "//=",
    "%=", "^=", "..=", "#", ";",
];

/// Is an `if` after `p` an if-expression (no `end`)?
fn is_expr_context(p: Option<&Token>) -> bool {
    match p {
        Some(p) if p.t == Tok::Op => p.v != ";" && EXPR_PREV_OPS.contains(&p.v.as_str()),
        Some(p) if p.t == Tok::Kw => matches!(p.v.as_str(), "return" | "and" | "or" | "not" | "in" | "until"),
        _ => false,
    }
}

fn open_of(close: &str) -> Option<&'static str> {
    match close {
        ")" => Some("("),
        "]" => Some("["),
        "}" => Some("{"),
        _ => None,
    }
}
fn close_of(open: &str) -> Option<&'static str> {
    match open {
        "(" => Some(")"),
        "[" => Some("]"),
        "{" => Some("}"),
        _ => None,
    }
}

struct Frame {
    kind: String,
    tok: Token,
    need_do: bool,
    /// Path to the symbol this frame opened (indices into the tree).
    sym: Option<Vec<usize>>,
}

fn function_name(sig: &[&Token], k: usize) -> Option<(String, SymKind, Token)> {
    if let Some(next) = sig.get(k + 1).filter(|t| t.t == Tok::Id) {
        let mut name = next.v.clone();
        let mut j = k + 2;
        let mut method = false;
        let mut last = *next;
        while let (Some(sep), Some(id)) = (sig.get(j), sig.get(j + 1)) {
            if sep.t == Tok::Op && (sep.v == "." || sep.v == ":") && id.t == Tok::Id {
                if sep.v == ":" {
                    method = true;
                }
                name.push_str(&sep.v);
                name.push_str(&id.v);
                last = *id;
                j += 2;
            } else {
                break;
            }
        }
        // The selection is the last part of the name (`go` in `M.go`).
        return Some((name, if method { SymKind::Method } else { SymKind::Function }, last.clone()));
    }
    // `local x = function`, `a.b = function`
    let eq = sig.get(k.checked_sub(1)?)?;
    if eq.t == Tok::Op && eq.v == "=" {
        let mut parts: Vec<String> = Vec::new();
        let mut j = k as isize - 2;
        let last = sig.get(k - 2).copied();
        while j >= 0 && sig[j as usize].t == Tok::Id {
            parts.insert(0, sig[j as usize].v.clone());
            if j >= 1 && sig[j as usize - 1].t == Tok::Op && (sig[j as usize - 1].v == "." || sig[j as usize - 1].v == ":") {
                parts.insert(0, sig[j as usize - 1].v.clone());
                j -= 2;
            } else {
                break;
            }
        }
        if !parts.is_empty() {
            return Some((parts.concat(), SymKind::Function, last.unwrap_or(sig[k]).clone()));
        }
    }
    None
}

fn symbol_at<'a>(list: &'a mut [Symbol], path: &[usize]) -> &'a mut Symbol {
    let (first, rest) = path.split_first().expect("symbol path");
    let s = &mut list[*first];
    if rest.is_empty() { s } else { symbol_at(&mut s.children, rest) }
}

pub fn analyze(src: &str) -> Analysis {
    let toks = lex(src);
    let sig: Vec<&Token> = toks.iter().filter(|t| t.t != Tok::Comment).collect();
    let mut diags = Vec::new();
    let mut stack: Vec<Frame> = Vec::new();
    let mut brackets: Vec<&Token> = Vec::new();
    let mut root: Vec<Symbol> = Vec::new();
    let mut services = HashMap::new();
    let mut prev: Option<&Token> = None;
    for t in &toks {
        if let Some(e) = t.err {
            diags.push(Diag { message: e.into(), range: rng(t) });
        }
    }
    let current_path = |stack: &Vec<Frame>| -> Option<Vec<usize>> { stack.iter().rev().find_map(|f| f.sym.clone()) };
    let push_sym = |root: &mut Vec<Symbol>, parent: Option<Vec<usize>>, sym: Symbol| -> Vec<usize> {
        match parent {
            None => {
                root.push(sym);
                vec![root.len() - 1]
            }
            Some(p) => {
                let s = symbol_at(root, &p);
                s.children.push(sym);
                let mut q = p.clone();
                q.push(s.children.len() - 1);
                q
            }
        }
    };
    for k in 0..sig.len() {
        let t = sig[k];
        match t.t {
            Tok::Kw => match t.v.as_str() {
                "function" => {
                    let mut path = None;
                    if let Some((name, kind, tok)) = function_name(&sig, k) {
                        let mut range = rng(t);
                        if k > 0 && sig[k - 1].v == "local" {
                            range.line = sig[k - 1].line;
                            range.col = sig[k - 1].col;
                        }
                        let parent = current_path(&stack);
                        path = Some(push_sym(&mut root, parent, Symbol { name, kind, range, sel: rng(&tok), children: vec![] }));
                    }
                    stack.push(Frame { kind: "function".into(), tok: t.clone(), need_do: false, sym: path });
                }
                "if" => {
                    if !is_expr_context(prev) {
                        stack.push(Frame { kind: "if".into(), tok: t.clone(), need_do: false, sym: None });
                    }
                }
                "while" | "for" => stack.push(Frame { kind: t.v.clone(), tok: t.clone(), need_do: true, sym: None }),
                "do" => match stack.last_mut() {
                    Some(top) if top.need_do => top.need_do = false,
                    _ => stack.push(Frame { kind: "do".into(), tok: t.clone(), need_do: false, sym: None }),
                },
                "repeat" => stack.push(Frame { kind: "repeat".into(), tok: t.clone(), need_do: false, sym: None }),
                "end" => match stack.pop() {
                    None => diags.push(Diag { message: "'end' has no matching block to close (extra 'end'?)".into(), range: rng(t) }),
                    Some(top) => {
                        if top.kind == "repeat" {
                            diags.push(Diag { message: "'repeat' block must be closed with 'until', not 'end'".into(), range: rng(t) });
                        } else if top.need_do {
                            diags.push(Diag { message: format!("Expected 'do' after '{}'", top.kind), range: rng(&top.tok) });
                        }
                        if let Some(p) = top.sym {
                            let s = symbol_at(&mut root, &p);
                            s.range.eline = t.eline;
                            s.range.ecol = t.ecol;
                        }
                    }
                },
                "until" => {
                    if stack.last().is_some_and(|f| f.kind == "repeat") {
                        stack.pop();
                    } else {
                        diags.push(Diag { message: "'until' without a matching 'repeat'".into(), range: rng(t) });
                    }
                }
                "local" => {
                    if let (Some(a), Some(b)) = (sig.get(k + 1), sig.get(k + 2)) {
                        if a.t == Tok::Id && b.v == "=" {
                            let g = |o: usize| sig.get(k + o).map(|t| t.v.as_str());
                            if matches!(g(3), Some("game" | "workspace"))
                                && g(4) == Some(":")
                                && g(5) == Some("GetService")
                                && g(6) == Some("(")
                            {
                                if let Some(s) = sig.get(k + 7).filter(|t| t.t == Tok::Str) {
                                    services.insert(a.v.clone(), s.v.trim_matches(['"', '\'', '`']).to_string());
                                }
                            } else if g(3) == Some("game") && g(4) == Some(".") && sig.get(k + 5).is_some_and(|t| t.t == Tok::Id) {
                                services.insert(a.v.clone(), sig[k + 5].v.clone());
                            }
                            if stack.is_empty() && g(3) != Some("function") {
                                root.push(Symbol {
                                    name: a.v.clone(),
                                    kind: SymKind::Variable,
                                    range: Range { line: t.line, col: t.col, eline: a.eline, ecol: a.ecol },
                                    sel: rng(a),
                                    children: vec![],
                                });
                            }
                        }
                    }
                }
                _ => {}
            },
            Tok::Id if t.v == "type" && sig.get(k + 1).is_some_and(|n| n.t == Tok::Id) => {
                let is_stmt = match prev {
                    None => true,
                    Some(p) => {
                        p.t == Tok::Kw
                            || p.t == Tok::Id
                            || p.t == Tok::Str
                            || p.t == Tok::Num
                            || matches!(p.v.as_str(), ")" | ";" | "}" | "]")
                    }
                };
                if is_stmt && sig.get(k + 2).is_some_and(|a| a.v == "=" || a.v == "<") {
                    let name = sig[k + 1];
                    let parent = current_path(&stack);
                    push_sym(
                        &mut root,
                        parent,
                        Symbol {
                            name: name.v.clone(),
                            kind: SymKind::Type,
                            range: Range { line: t.line, col: t.col, eline: name.eline, ecol: name.ecol },
                            sel: rng(name),
                            children: vec![],
                        },
                    );
                }
            }
            Tok::Op => {
                if close_of(&t.v).is_some() {
                    brackets.push(t);
                } else if let Some(open) = open_of(&t.v) {
                    match brackets.last() {
                        Some(top) if top.v == open => {
                            brackets.pop();
                        }
                        top => {
                            let extra = top
                                .map(|b| {
                                    format!(" (expected '{}' to close '{}' at line {})", close_of(&b.v).unwrap_or(""), b.v, b.line + 1)
                                })
                                .unwrap_or_default();
                            diags.push(Diag { message: format!("Unexpected '{}'{extra}", t.v), range: rng(t) });
                        }
                    }
                }
            }
            _ => {}
        }
        prev = Some(t);
    }
    let last = sig.last().map(|t| rng(t)).unwrap_or_default();
    for f in &stack {
        let closer = if f.kind == "repeat" { "'until'" } else { "'end'" };
        let msg = if f.need_do {
            format!("'{}' is missing 'do' / {closer}", f.kind)
        } else {
            format!("'{}' at line {} is never closed with {closer}", f.kind, f.tok.line + 1)
        };
        diags.push(Diag { message: msg, range: rng(&f.tok) });
        if let Some(p) = &f.sym {
            let s = symbol_at(&mut root, p);
            s.range.eline = last.eline;
            s.range.ecol = last.ecol;
        }
    }
    for b in brackets {
        diags.push(Diag { message: format!("Unclosed '{}' (missing '{}')", b.v, close_of(&b.v).unwrap_or("")), range: rng(b) });
    }
    Analysis { diagnostics: diags, symbols: root, services }
}

struct F {
    kind: String,
    line: u32,
    need_do: bool,
}

fn is_br(k: &str) -> bool {
    close_of(k).is_some()
}

fn step<'a>(t: &'a Token, stack: &mut Vec<F>, prev: &mut Option<&'a Token>) {
    match t.t {
        Tok::Kw => match t.v.as_str() {
            "function" | "repeat" => stack.push(F { kind: t.v.clone(), line: t.line, need_do: false }),
            "if" => {
                if !is_expr_context(*prev) {
                    stack.push(F { kind: "if".into(), line: t.line, need_do: false })
                }
            }
            "while" | "for" => stack.push(F { kind: t.v.clone(), line: t.line, need_do: true }),
            "do" => match stack.last_mut() {
                Some(top) if top.need_do => top.need_do = false,
                _ => stack.push(F { kind: "do".into(), line: t.line, need_do: false }),
            },
            "end" => {
                if let Some(s) = stack.iter().rposition(|f| !is_br(&f.kind)) {
                    stack.truncate(s);
                }
            }
            "until" => {
                if let Some(s) = stack.iter().rposition(|f| f.kind == "repeat") {
                    stack.truncate(s);
                }
            }
            _ => {}
        },
        Tok::Op => {
            if is_br(&t.v) {
                stack.push(F { kind: t.v.clone(), line: t.line, need_do: false });
            } else if let Some(open) = open_of(&t.v) {
                for s in (0..stack.len()).rev() {
                    if stack[s].kind == open {
                        stack.truncate(s);
                        break;
                    }
                    if !is_br(&stack[s].kind) {
                        break;
                    }
                }
            }
        }
        _ => {}
    }
    *prev = Some(t);
}

/// Re-indents Luau code; multi-line strings and comments are kept as they are.
pub fn format(src: &str, unit: &str) -> String {
    let eol = if src.contains("\r\n") { "\r\n" } else { "\n" };
    let raw: Vec<&str> = src.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let joined = raw.join("\n");
    let toks = lex(&joined);
    let mut preserved = vec![false; raw.len()];
    let mut keep_end = vec![false; raw.len()];
    let mut by_line: Vec<Vec<&Token>> = vec![Vec::new(); raw.len()];
    for t in &toks {
        if t.eline > t.line {
            for l in t.line + 1..=t.eline {
                if let Some(p) = preserved.get_mut(l as usize) {
                    *p = true;
                }
            }
            keep_end[t.line as usize] = true;
        }
        if t.t != Tok::Comment {
            by_line[t.line as usize].push(t);
        }
    }
    let mut stack: Vec<F> = Vec::new();
    let mut prev: Option<&Token> = None;
    let distinct = |s: &[F]| {
        let mut lines: Vec<u32> = s.iter().map(|f| f.line).collect();
        lines.dedup();
        lines.sort();
        lines.dedup();
        lines.len()
    };
    let mut out = Vec::with_capacity(raw.len());
    for l in 0..raw.len() {
        let lt = &by_line[l];
        let mut start = 0;
        if preserved[l] {
            out.push(raw[l].to_string());
        } else {
            let text = if keep_end[l] { raw[l].trim_start() } else { raw[l].trim() };
            if text.is_empty() {
                out.push(String::new());
            } else {
                let mut mid = false;
                while start < lt.len() {
                    let t = lt[start];
                    if (t.t == Tok::Kw && (t.v == "end" || t.v == "until")) || (t.t == Tok::Op && open_of(&t.v).is_some()) {
                        step(t, &mut stack, &mut prev);
                        start += 1;
                        continue;
                    }
                    if t.t == Tok::Kw && (t.v == "else" || t.v == "elseif") && stack.last().is_some_and(|f| f.kind == "if") {
                        mid = true;
                    }
                    break;
                }
                let level = if mid { distinct(&stack[..stack.len() - 1]) } else { distinct(&stack) };
                out.push(format!("{}{text}", unit.repeat(level)));
            }
        }
        for t in &lt[start..] {
            step(t, &mut stack, &mut prev);
        }
    }
    out.join(eol)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats() {
        let src = "local function f(x)\nif x then\nprint(\"a\")\nelseif y then\nfor i=1,2 do\nt = {\n1,\n}\nend\nelse\nreturn\nend\nend\nlocal s = [[\n  keep\n]]";
        let want = "local function f(x)\n\tif x then\n\t\tprint(\"a\")\n\telseif y then\n\t\tfor i=1,2 do\n\t\t\tt = {\n\t\t\t\t1,\n\t\t\t}\n\t\tend\n\telse\n\t\treturn\n\tend\nend\nlocal s = [[\n  keep\n]]";
        assert_eq!(format(src, "\t"), want);
        assert_eq!(format("local v = if a then b else c\nprint(v)", "  "), "local v = if a then b else c\nprint(v)");
    }

    #[test]
    fn diagnostics_and_symbols() {
        let a = analyze(
            "local Players = game:GetService(\"Players\")\nlocal M = {}\nfunction M.go(x)\n  if x then\n    print((1)\n  end\nend\nfunction M:stop()\nend\nexport type T = number\nreturn M",
        );
        assert_eq!(a.services.get("Players").map(String::as_str), Some("Players"));
        assert_eq!(a.diagnostics.len(), 1, "{:?}", a.diagnostics);
        assert!(a.diagnostics[0].message.starts_with("Unclosed '('"));
        let names: Vec<_> = a.symbols.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Players", "M", "M.go", "M:stop", "T"]);
        assert_eq!(a.symbols[2].range.eline, 6);
        let b = analyze("if x then\nprint(1)\n");
        assert!(b.diagnostics[0].message.contains("never closed"));
        assert!(analyze("local s = \"abc").diagnostics[0].message.contains("Unfinished string"));
    }
}
