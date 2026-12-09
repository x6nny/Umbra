/*
 * Markdown viewer.
 *
 *  - Markdown: Open Preview (Ctrl+Shift+V): a preview tab for the .md file
 *  - Markdown: Open Preview to the Side (Ctrl+K V): a live preview next to the editor that
 *    follows your typing and scrolling
 *
 * GitHub-flavored Markdown: headings, lists, task lists, tables, fenced code (colored by the
 * editor's own highlighter and theme), block quotes and GitHub alerts ([!NOTE]…), footnotes,
 * images from the project, autolinks, emoji shortcodes and safe inline HTML (<details>, <kbd>…).
 *
 * Interactive: task-list checkboxes write [x] / [ ] back into the file, links open (web links in
 * the browser, project files in Umbra, #headings scroll), code blocks have a Copy button,
 * <details> expand, and double-clicking any block jumps to its line in the editor.
 *
 * Everything rendered goes through a sanitizer: no scripts, event handlers, iframes or
 * javascript: links, and HTML ids from the file can't clash with the app's own.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MD_EXT = /\.(md|markdown|mdown|mkd|mdx)$/i;
  const isMarkdownPath = (p) => MD_EXT.test(String(p || ''));

  // =====================================================================================
  // Parser: Markdown → HTML string (every block carries data-line = its first source line)
  // =====================================================================================
  const EMOJI = {
    smile: '😄', smiley: '😃', grin: '😁', laughing: '😆', joy: '😂', wink: '😉', blush: '😊', heart_eyes: '😍', sunglasses: '😎', thinking: '🤔',
    neutral_face: '😐', confused: '😕', cry: '😢', sob: '😭', rage: '😡', scream: '😱', sweat_smile: '😅', upside_down_face: '🙃', eyes: '👀', skull: '💀',
    '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', ok_hand: '👌', clap: '👏', wave: '👋', pray: '🙏', muscle: '💪', point_right: '👉', raised_hands: '🙌',
    heart: '❤️', broken_heart: '💔', star: '⭐', star2: '🌟', sparkles: '✨', fire: '🔥', boom: '💥', zap: '⚡', tada: '🎉', confetti_ball: '🎊', gift: '🎁', trophy: '🏆',
    rocket: '🚀', bug: '🐛', wrench: '🔧', hammer: '🔨', gear: '⚙️', lock: '🔒', unlock: '🔓', key: '🔑', bulb: '💡', memo: '📝', pencil: '📝', pencil2: '✏️', book: '📖',
    books: '📚', bookmark: '🔖', link: '🔗', package: '📦', file_folder: '📁', open_file_folder: '📂', clipboard: '📋', pushpin: '📌', calendar: '📆', chart_with_upwards_trend: '📈',
    warning: '⚠️', x: '❌', heavy_check_mark: '✔️', white_check_mark: '✅', ballot_box_with_check: '☑️', heavy_plus_sign: '➕', heavy_minus_sign: '➖', question: '❓', exclamation: '❗',
    no_entry: '⛔', construction: '🚧', rotating_light: '🚨', recycle: '♻️', arrow_right: '➡️', arrow_left: '⬅️', arrow_up: '⬆️', arrow_down: '⬇️', information_source: 'ℹ️',
    hourglass: '⌛', stopwatch: '⏱️', alarm_clock: '⏰', money_with_wings: '💸', moneybag: '💰', gem: '💎', crown: '👑', video_game: '🎮', joystick: '🕹️', game_die: '🎲',
    art: '🎨', lipstick: '💄', globe_with_meridians: '🌐', earth_americas: '🌎', computer: '💻', iphone: '📱', robot: '🤖', ghost: '👻', alien: '👽', see_no_evil: '🙈',
    coffee: '☕', pizza: '🍕', cake: '🍰', beers: '🍻', snowflake: '❄️', sunny: '☀️', cloud: '☁️', rainbow: '🌈', zzz: '💤', '100': '💯', new: '🆕', free: '🆓', up: '🆙', cool: '🆒'
  };
  const ALERTS = { note: ['Note', 'ℹ'], tip: ['Tip', '💡'], important: ['Important', '❕'], warning: ['Warning', '⚠'], caution: ['Caution', '⛔'] };

  const LIST_RE = /^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|[ \t]*$)/;
  const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const FENCE_RE = /^( {0,3})(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/;
  const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const HTML_BLOCK_RE = /^ {0,3}(?:<(?:\/?[A-Za-z][\w-]*)(?:\s|\/?>|$)|<!--)/;
  const TABLE_DELIM_RE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

  function slugger() {
    const seen = new Map();
    return (text) => {
      const base = String(text).toLowerCase().trim().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
      const n = seen.get(base) || 0;
      seen.set(base, n + 1);
      return n ? base + '-' + n : base;
    };
  }
  const normRef = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();

  /** True when a line would start a block that ends a paragraph. */
  function interrupts(t) {
    if (!t.trim()) return true;
    if (FENCE_RE.test(t) && /^ {0,3}(```|~~~)/.test(t)) return true;
    if (ATX_RE.test(t) || HR_RE.test(t) || /^ {0,3}>/.test(t)) return true;
    const m = LIST_RE.exec(t);
    if (m && m[4] && m[4].trim() && (!/\d/.test(m[2]) || /^1[.)]$/.test(m[2]))) return true;
    if (/^ {0,3}<(\/?(address|article|aside|blockquote|details|summary|div|dl|fieldset|figure|footer|form|h[1-6]|header|hr|main|nav|ol|p|pre|section|table|ul|center)\b)/i.test(t)) return true;
    return false;
  }

  function parse(src, opts) {
    opts = opts || {};
    const env = { refs: Object.create(null), fnDefs: Object.create(null), fnOrder: [], slug: slugger(), headings: [], codes: [] };
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n').map((t, i) => ({ t: t.replace(/\t/g, '    '), n: i + 1 }));
    let html = '';
    let start = 0;
    // YAML front matter
    if (lines.length && /^---\s*$/.test(lines[0].t)) {
      let end = -1;
      for (let i = 1; i < Math.min(lines.length, 300); i++) if (/^(---|\.\.\.)\s*$/.test(lines[i].t)) { end = i; break; }
      if (end > 0) {
        const body = lines.slice(1, end).map(l => l.t);
        const pairs = body.filter(l => l.trim()).map(l => /^([\w.-]+):\s*(.*)$/.exec(l));
        if (pairs.length && pairs.every(Boolean)) {
          html += `<table class="md-front" data-line="1"><tbody>${pairs.map(m => `<tr><th>${esc(m[1])}</th><td>${esc(m[2].replace(/^["']|["']$/g, ''))}</td></tr>`).join('')}</tbody></table>`;
        } else html += codeBlock(body.join('\n'), 'yaml', 1, env);
        start = end + 1;
      }
    }
    // link reference and footnote definitions (outside code fences)
    let fence = null;
    for (let i = start; i < lines.length; i++) {
      const t = lines[i].t;
      const f = FENCE_RE.exec(t);
      if (fence) { if (f && f[2][0] === fence[0] && f[2].length >= fence.length && !f[3]) fence = null; continue; }
      if (f && /^ {0,3}(```|~~~)/.test(t)) { fence = f[2]; continue; }
      let m = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/.exec(t);
      if (m) {
        const body = [{ t: m[2], n: lines[i].n }];
        lines[i].skip = true;
        let j = i + 1;
        while (j < lines.length && (/^ {4}/.test(lines[j].t) || (!lines[j].t.trim() && j + 1 < lines.length && /^ {4}/.test(lines[j + 1].t)))) {
          body.push({ t: lines[j].t.replace(/^ {4}/, ''), n: lines[j].n }); lines[j].skip = true; j++;
        }
        env.fnDefs[normRef(m[1])] = { id: m[1], lines: body };
        i = j - 1;
        continue;
      }
      m = /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/.exec(t);
      if (m && !m[1].startsWith('^')) {
        const k = normRef(m[1]);
        if (!(k in env.refs)) env.refs[k] = { href: m[2], title: m[3] || m[4] || m[5] || '' };
        lines[i].skip = true;
      }
    }
    html += blocks(lines.slice(start), env, false);
    // footnotes, in the order they were referenced
    if (env.fnOrder.length) {
      html += '<section class="md-footnotes"><hr><ol>';
      for (const k of env.fnOrder) {
        const fn = env.fnDefs[k];
        const body = blocks(fn.lines, env, true).trim();
        html += `<li data-anchor="fn-${esc(fn.id)}" data-line="${fn.lines[0].n}">${body} <a href="#fnref-${esc(fn.id)}" class="md-fn-back" title="Back to the text">↩</a></li>`;
      }
      html += '</ol></section>';
    }
    return { html, headings: env.headings, codes: env.codes };
  }

  function blocks(L, env, tight) {
    let out = '', i = 0;
    while (i < L.length) {
      const { t, n } = L[i];
      if (L[i].skip || !t.trim()) { i++; continue; }
      let m;
      // fenced code
      if ((m = FENCE_RE.exec(t)) && !(m[2][0] === '`' && m[3].includes('`'))) {
        const fence = m[2], ind = m[1].length;
        const close = new RegExp('^ {0,3}' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}[ \\t]*$');
        const body = [];
        let j = i + 1;
        while (j < L.length && !close.test(L[j].t)) { body.push(L[j].t.replace(new RegExp('^ {0,' + ind + '}'), '')); j++; }
        out += codeBlock(body.join('\n'), m[3], n, env);
        i = j + 1;
        continue;
      }
      // headings
      if ((m = ATX_RE.exec(t))) { out += heading(m[1].length, m[2] || '', n, env); i++; continue; }
      if (HR_RE.test(t)) { out += `<hr data-line="${n}">`; i++; continue; }
      // block quote / GitHub alert
      if (/^ {0,3}>/.test(t)) {
        const inner = [];
        let j = i;
        while (j < L.length) {
          const lt = L[j].t;
          if (/^ {0,3}>/.test(lt)) inner.push({ t: lt.replace(/^ {0,3}> ?/, ''), n: L[j].n });
          else if (lt.trim() && inner.length && inner[inner.length - 1].t.trim() && !interrupts(lt)) inner.push({ t: lt, n: L[j].n }); // lazy continuation
          else break;
          j++;
        }
        const am = inner.length && /^\s*\[!(note|tip|important|warning|caution)\]\s*$/i.exec(inner[0].t);
        if (am) {
          const kind = am[1].toLowerCase();
          out += `<div class="md-alert md-alert-${kind}" data-line="${n}"><p class="md-alert-title"><span class="md-alert-icon">${ALERTS[kind][1]}</span>${ALERTS[kind][0]}</p>${blocks(inner.slice(1), env, false)}</div>`;
        } else out += `<blockquote data-line="${n}">${blocks(inner, env, false)}</blockquote>`;
        i = j;
        continue;
      }
      // lists
      if ((m = LIST_RE.exec(t))) { const r = list(L, i, env); out += r.html; i = r.next; continue; }
      // raw HTML block (until a blank line); sanitized later with everything else
      if (HTML_BLOCK_RE.test(t)) {
        const raw = [];
        let j = i;
        if (/^ {0,3}<!--/.test(t)) { while (j < L.length) { raw.push(L[j].t); if (L[j].t.includes('-->')) { j++; break; } j++; } }
        else while (j < L.length && L[j].t.trim()) { raw.push(L[j].t); j++; }
        out += raw.join('\n') + '\n';
        i = j;
        continue;
      }
      // tables
      if (i + 1 < L.length && t.includes('|') && TABLE_DELIM_RE.test(L[i + 1].t) && L[i + 1].t.includes('-')) {
        const head = splitRow(t), delim = splitRow(L[i + 1].t);
        if (head.length === delim.length) {
          const align = delim.map(c => /^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+$/.test(c) ? 'left' : '');
          const cell = (tag, c, k) => `<${tag}${align[k] ? ` align="${align[k]}"` : ''}>${inline(c, env)}</${tag}>`;
          let h = `<table data-line="${n}"><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>`;
          let j = i + 2;
          while (j < L.length && L[j].t.trim() && !L[j].skip && (L[j].t.includes('|') || !interrupts(L[j].t)) && !interrupts(L[j].t.replace(/\|/g, 'x'))) {
            const cells = splitRow(L[j].t);
            h += `<tr data-line="${L[j].n}">${head.map((_, k) => cell('td', cells[k] || '', k)).join('')}</tr>`;
            j++;
          }
          out += h + '</tbody></table>';
          i = j;
          continue;
        }
      }
      // indented code
      if (/^ {4}/.test(t) && !tight) {
        const body = [];
        let j = i;
        while (j < L.length && (/^ {4}/.test(L[j].t) || !L[j].t.trim())) { body.push(L[j].t.slice(4)); j++; }
        while (body.length && !body[body.length - 1].trim()) body.pop();
        out += codeBlock(body.join('\n'), '', n, env);
        i = j;
        continue;
      }
      // paragraph (or setext heading)
      const para = [t];
      let j = i + 1, setext = 0;
      while (j < L.length && !L[j].skip) {
        const lt = L[j].t;
        if (/^ {0,3}=+[ \t]*$/.test(lt)) { setext = 1; j++; break; }
        if (/^ {0,3}-+[ \t]*$/.test(lt)) { setext = 2; j++; break; }
        if (interrupts(lt)) break;
        if (j + 1 < L.length && lt.includes('|') && TABLE_DELIM_RE.test(L[j + 1].t) && L[j + 1].t.includes('-')) break;
        para.push(lt);
        j++;
      }
      const text = para.map(x => x.replace(/^ +/, '')).join('\n').replace(/[ \t]+$/, '');
      if (setext) out += heading(setext, text, n, env);
      else out += tight ? inline(text, env) + '\n' : `<p data-line="${n}">${inline(text, env)}</p>`;
      i = j;
    }
    return out;
  }

  function splitRow(s) {
    s = s.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '', ticks = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (c === '`') ticks ^= 1;
      if (c === '|' && !ticks) { cells.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  }

  function heading(level, text, n, env) {
    const html = inline(text.trim(), env);
    const plain = html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const slug = env.slug(plain);
    env.headings.push({ level, text: plain, slug, line: n });
    return `<h${level} data-anchor="${esc(slug)}" data-line="${n}"><a class="md-anchor" href="#${esc(slug)}" title="Link to this section">#</a>${html}</h${level}>`;
  }

  function codeBlock(code, info, n, env) {
    const lang = String(info || '').trim().split(/[\s{]/)[0].toLowerCase();
    const id = env.codes.push({ code, lang }) - 1;
    return `<div class="md-code" data-line="${n}" data-code="${id}"><div class="md-code-bar"><span class="md-lang">${esc(lang)}</span><button class="md-copy" type="button" title="Copy code">Copy</button></div><pre><code>${esc(code)}</code></pre></div>`;
  }

  function list(L, start, env) {
    const first = LIST_RE.exec(L[start].t);
    const ordered = /\d/.test(first[2]);
    const kind = ordered ? first[2].slice(-1) : first[2];
    const startNum = ordered ? parseInt(first[2], 10) : 1;
    const items = [];
    let i = start, loose = false;
    while (i < L.length) {
      if (L[i].skip) { i++; continue; }
      const m = LIST_RE.exec(L[i].t);
      if (!m || HR_RE.test(L[i].t)) break;
      const isOrd = /\d/.test(m[2]);
      if (isOrd !== ordered || (ordered ? m[2].slice(-1) : m[2]) !== kind) break;
      let spaces = m[3] ? m[3].length : 1;
      let content = m[4] != null ? m[4] : '';
      if (spaces > 4) { content = ' '.repeat(spaces - 1) + content; spaces = 1; }
      const indent = m[1].length + m[2].length + spaces;
      const body = [{ t: content, n: L[i].n }];
      let j = i + 1, blank = false;
      while (j < L.length) {
        const lt = L[j].t;
        if (L[j].skip) { j++; continue; }
        if (!lt.trim()) { body.push({ t: '', n: L[j].n }); blank = true; j++; continue; }
        const ind = /^ */.exec(lt)[0].length;
        if (ind >= indent) { body.push({ t: lt.slice(indent), n: L[j].n }); blank = false; j++; continue; }
        if (blank) break;
        if (LIST_RE.test(lt) || interrupts(lt)) break;
        body.push({ t: lt.trim(), n: L[j].n }); // lazy continuation
        j++;
      }
      let trailing = 0;
      while (body.length > 1 && !body[body.length - 1].t.trim()) { body.pop(); trailing++; }
      // a blank line between two blocks of the same item makes the list loose
      for (let k = 1; k < body.length - 1; k++) {
        if (!body[k].t.trim() && body[k + 1].t.trim() && !/^\s/.test(body[k + 1].t) && !LIST_RE.test(body[k + 1].t)) loose = true;
      }
      items.push({ n: L[i].n, body });
      i = j;
      if (trailing) {
        if (i < L.length && LIST_RE.test(L[i].t)) loose = true;
        else break;
      }
    }
    let tasks = false;
    const lis = items.map(it => {
      const body = it.body.slice();
      let check = '';
      const tm = /^\[([ xX])\](?=[ \t]|$)[ \t]?/.exec(body[0].t);
      if (tm) {
        tasks = true;
        check = `<input type="checkbox" class="md-task" data-line="${it.n}"${tm[1] !== ' ' ? ' checked' : ''}> `;
        body[0] = { t: body[0].t.slice(tm[0].length), n: body[0].n };
      }
      let inner = blocks(body, env, !loose);
      if (check && loose) inner = inner.replace(/^<p data-line="\d+">/, (p) => p + check), check = '';
      return `<li data-line="${it.n}"${tm ? ' class="md-task-item"' : ''}>${check}${inner.trim()}</li>`;
    }).join('');
    const cls = tasks ? ' class="md-tasks"' : '';
    const html = ordered ? `<ol${cls}${startNum !== 1 ? ` start="${startNum}"` : ''} data-line="${L[start].n}">${lis}</ol>` : `<ul${cls} data-line="${L[start].n}">${lis}</ul>`;
    return { html, next: i };
  }

  // ---------- inline ----------
  const BR_INNER = '(?:[^\\[\\]\\\\]|\\\\.|\\[(?:[^\\[\\]\\\\]|\\\\.)*\\])*';
  const DEST = '<([^<>\\n]*)>|((?:[^\\s()\\\\]|\\\\.|\\((?:[^\\s()\\\\]|\\\\.)*\\))*)';
  const TITLE = '(?:\\s+(?:"((?:[^"\\\\]|\\\\.)*)"|\'((?:[^\'\\\\]|\\\\.)*)\'|\\(((?:[^()\\\\]|\\\\.)*)\\)))?';
  const IMG_RE = new RegExp('!\\[(' + BR_INNER + ')\\]\\(\\s*(?:' + DEST + ')' + TITLE + '\\s*\\)', 'g');
  const LINK_RE = new RegExp('\\[(' + BR_INNER + ')\\]\\(\\s*(?:' + DEST + ')' + TITLE + '\\s*\\)', 'g');
  const REF_IMG_RE = new RegExp('!\\[(' + BR_INNER + ')\\](?:\\[([^\\]]*)\\])?', 'g');
  const REF_LINK_RE = new RegExp('\\[(' + BR_INNER + ')\\](?:\\[([^\\]]*)\\])?(?![(:])', 'g');
  const unescapeMd = (s) => String(s || '').replace(/\\([!-/:-@[-`{-~])/g, '$1');

  function inline(text, env) {
    const stash = [];
    const put = (html) => '\u0001' + (stash.push(html) - 1) + '\u0002';
    let s = String(text);
    // hard breaks with a backslash, then escaped characters
    s = s.replace(/\\\n/g, () => put('<br>\n'));
    // code spans first: nothing inside them is Markdown
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (m, ticks, code) => {
      let c = code.replace(/\n/g, ' ');
      if (/^ [\s\S]* $/.test(c) && c.trim()) c = c.slice(1, -1);
      return put('<code>' + esc(c) + '</code>');
    });
    s = s.replace(/\\([!-/:-@[-`{-~])/g, (m, c) => put(esc(c)));
    // autolinks and inline HTML (sanitized later)
    s = s.replace(/<((?:https?|ftp|mailto):[^\s<>]+)>/gi, (m, u) => put(`<a href="${esc(u)}">${esc(u)}</a>`));
    s = s.replace(/<([\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/g, (m, e) => put(`<a href="mailto:${esc(e)}">${esc(e)}</a>`));
    s = s.replace(/<\/?[A-Za-z][\w-]*(?:\s+[\w:@.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|<!--[\s\S]*?-->/g, (m) => put(m));
    // images, then links
    const img = (alt, src, title) => put(`<img src="${esc(unescapeMd(src))}" alt="${esc(unescapeMd(alt).replace(/[\u0001\u0002]\d*/g, ''))}"${title ? ` title="${esc(unescapeMd(title))}"` : ''}>`);
    s = s.replace(IMG_RE, (m, alt, d1, d2, t1, t2, t3) => img(alt, d1 != null ? d1 : d2, t1 || t2 || t3));
    s = s.replace(REF_IMG_RE, (m, alt, id) => {
      const ref = env.refs[normRef(id || alt)];
      return ref ? img(alt, ref.href, ref.title) : m;
    });
    const a = (label, href, title) => put(`<a href="${esc(unescapeMd(href))}"${title ? ` title="${esc(unescapeMd(title))}"` : ''}>${restore(inline(label, env))}</a>`);
    s = s.replace(LINK_RE, (m, label, d1, d2, t1, t2, t3) => a(label, d1 != null ? d1 : d2, t1 || t2 || t3));
    // footnote references
    s = s.replace(/\[\^([^\]\s]+)\]/g, (m, id) => {
      const k = normRef(id);
      if (!env.fnDefs[k]) return m;
      let num = env.fnOrder.indexOf(k) + 1;
      if (!num) num = env.fnOrder.push(k);
      return put(`<sup class="md-fnref"><a href="#fn-${esc(env.fnDefs[k].id)}" data-anchor="fnref-${esc(env.fnDefs[k].id)}">${num}</a></sup>`);
    });
    s = s.replace(REF_LINK_RE, (m, label, id) => {
      const ref = env.refs[normRef(id || label)];
      return ref ? a(label, ref.href, ref.title) : m;
    });
    // bare URLs (GitHub autolinks)
    s = s.replace(/(^|[\s(*_~])((?:https?:\/\/|www\.)[^\s<\u0001]+)/g, (m, pre, url) => {
      let u = url, tail = '';
      while (/[.,:;!?"'*_~]$/.test(u) || (u.endsWith(')') && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length)) { tail = u.slice(-1) + tail; u = u.slice(0, -1); }
      return pre + put(`<a href="${esc(/^www\./i.test(u) ? 'http://' + u : u)}">${esc(u)}</a>`) + tail;
    });
    // the rest is text: escape it, keeping entities like &copy;
    s = s.replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    // emphasis
    s = s.replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, '<strong><em>$2</em></strong>');
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w_])__(?=\S)([\s\S]*?\S)__(?![\w_])/g, '$1<strong>$2</strong>');
    s = s.replace(/(^|[^*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\w_])/g, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[^~])~(?=[^\s~])([^~\n]*?[^\s~])~(?!~)/g, '$1<del>$2</del>');
    // emoji
    s = s.replace(/:([a-z0-9_+-]+):/g, (m, k) => EMOJI[k] || m);
    // line breaks: two trailing spaces
    s = s.replace(/ {2,}\n/g, '<br>\n');
    return restore(s);

    function restore(x) {
      for (let k = 0; k < 6 && /\u0001\d+\u0002/.test(x); k++) x = x.replace(/\u0001(\d+)\u0002/g, (m, i) => stash[+i]);
      return x;
    }
  }

  // =====================================================================================
  // Sanitizer: only safe elements and attributes reach the page
  // =====================================================================================
  const ALLOWED = new Set(('a abbr b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em ' +
    'figcaption figure font h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p picture pre q rp rt ruby s samp section small source ' +
    'span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr button').split(' '));
  const DROP = new Set('script style iframe frame frameset object embed applet form textarea select option noscript template link meta base title head svg math audio video canvas dialog portal'.split(' '));
  const ATTRS = new Set('href src srcset alt title width height align valign colspan rowspan start type checked open class lang dir media color datetime cite reversed span'.split(' '));
  const OUR_DATA = /^data-(line|code|anchor|md-src)$/;
  const SAFE_URL = /^(https?:|mailto:|#|\/|\.{0,2}\/|[^:]*$)/i;

  function sanitize(root, fromUser) {
    const walk = (el) => {
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === 8) { child.remove(); continue; }          // comments
        if (child.nodeType !== 1) continue;
        const tag = child.tagName.toLowerCase();
        if (DROP.has(tag)) { child.remove(); continue; }
        if (!ALLOWED.has(tag)) { walk(child); child.replaceWith(...Array.from(child.childNodes)); continue; }
        for (const at of Array.from(child.attributes)) {
          const name = at.name.toLowerCase();
          if (name === 'id' || name === 'name') { child.setAttribute('data-anchor', at.value); child.removeAttribute(at.name); continue; }
          if (OUR_DATA.test(name)) continue;
          if (!ATTRS.has(name)) { child.removeAttribute(at.name); continue; }
          if ((name === 'href' || name === 'src' || name === 'cite') && !SAFE_URL.test(at.value.trim().replace(/[\u0000-\u001f\s]+/g, ''))) {
            // data: images are fine in <img>; everything else (javascript:, vbscript:, file:…) goes
            if (!(name === 'src' && tag === 'img' && /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);/i.test(at.value.trim()))) child.removeAttribute(at.name);
          }
          if (name === 'srcset' && /javascript:|data:/i.test(at.value)) child.removeAttribute(at.name);
        }
        if (tag === 'input') {
          if ((child.getAttribute('type') || '').toLowerCase() !== 'checkbox') { child.remove(); continue; }
          if (!child.classList.contains('md-task')) child.disabled = true;
        }
        if (tag === 'button' && !child.classList.contains('md-copy')) { child.replaceWith(...Array.from(child.childNodes)); continue; }
        if (tag === 'img') {
          const src = child.getAttribute('src') || '';
          // project images are loaded from disk after rendering
          if (src && !/^(https?:|data:)/i.test(src)) { child.setAttribute('data-md-src', src); child.removeAttribute('src'); }
          child.setAttribute('loading', 'lazy');
          child.removeAttribute('srcset');
        }
        if (tag === 'a') child.setAttribute('rel', 'noopener noreferrer');
        walk(child);
      }
    };
    walk(root);
    return root;
  }

  /** Markdown → sanitized DocumentFragment. */
  function render(src) {
    const out = parse(src);
    const doc = new DOMParser().parseFromString('<!doctype html><body>' + out.html, 'text/html');
    sanitize(doc.body);
    const frag = document.createDocumentFragment();
    for (const n of Array.from(doc.body.childNodes)) frag.appendChild(document.importNode(n, true));
    return { frag, headings: out.headings, codes: out.codes };
  }

  // =====================================================================================
  // Viewer
  // =====================================================================================
  const LANG_ALIAS = { lua: 'luau', luau: 'luau', rbxlua: 'luau', ts: 'typescript', tsx: 'typescript', typescript: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', javascript: 'javascript',
    json: 'json', jsonc: 'json', json5: 'json', sh: 'shell', bash: 'shell', zsh: 'shell', shell: 'shell', console: 'shell', ps: 'powershell', ps1: 'powershell', powershell: 'powershell', pwsh: 'powershell',
    yml: 'yaml', yaml: 'yaml', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', xml: 'xml', rbxmx: 'xml', rbxlx: 'xml', css: 'css', scss: 'scss', less: 'less', py: 'python', python: 'python',
    rs: 'rust', rust: 'rust', cs: 'csharp', csharp: 'csharp', 'c#': 'csharp', cpp: 'cpp', 'c++': 'cpp', c: 'c', h: 'c', java: 'java', go: 'go', rb: 'ruby', ruby: 'ruby', php: 'php', sql: 'sql', kt: 'kotlin', swift: 'swift',
    toml: 'ini', ini: 'ini', cfg: 'ini', dockerfile: 'dockerfile', docker: 'dockerfile', bat: 'bat', cmd: 'bat', diff: 'plaintext', text: 'plaintext', txt: 'plaintext' };
  function monacoLang(lang) {
    if (!lang || !window.monaco || !monaco.languages || !monaco.languages.getLanguages) return null;
    const id = LANG_ALIAS[lang] || lang;
    const all = monaco.languages.getLanguages();
    const hit = all.find(l => l.id === id) || all.find(l => (l.aliases || []).some(a => a.toLowerCase() === lang)) || all.find(l => (l.extensions || []).includes('.' + lang));
    return hit ? hit.id : null;
  }

  const imageCache = new Map();   // project path -> data/blob URL
  function dirOf(p) { return p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''; }
  function joinPath(base, rel) {
    const out = rel.startsWith('/') ? [] : (base ? base.split('/') : []);
    for (const seg of rel.replace(/^\/+/, '').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop(); else out.push(seg);
    }
    return out.join('/');
  }
  const decodePath = (p) => { try { return decodeURIComponent(p); } catch (e) { return p; } };

  /**
   * One rendered view of one Markdown source. `src` describes where the text comes from:
   *   { path, model? }   (model = the open editor's model, when the file is open)
   */
  function createView(host, getSource) {
    const el = document.createElement('div');
    el.className = 'md-view';
    el.innerHTML = '<article class="md-body"></article>';
    host.appendChild(el);
    const body = el.querySelector('.md-body');
    let lastText = null, renderSeq = 0;

    async function update(force) {
      const src = getSource();
      if (!src) { body.innerHTML = '<p class="md-empty">Nothing to preview.</p>'; lastText = null; return; }
      let text;
      if (src.model && !src.model.isDisposed()) text = src.model.getValue();
      else if (src.text != null) text = src.text;
      else {
        try { const node = await CE.app.Tree.resolve(src.path); text = node ? await CE.fs.readFile(node) : null; } catch (e) { text = null; }
        if (text == null) { body.innerHTML = `<p class="md-empty">Couldn't read <b>${esc(src.path)}</b>.</p>`; lastText = null; return; }
      }
      if (!force && text === lastText) return;
      lastText = text;
      const my = ++renderSeq;
      const scroll = el.scrollTop;
      const r = render(text);
      body.replaceChildren(r.frag);
      el.scrollTop = scroll;
      view.headings = r.headings;
      view.codes = r.codes;
      decorate(r.codes, src, my);
    }

    function decorate(codes, src, my) {
      // syntax-highlighted code, in the editor's theme colors
      body.querySelectorAll('.md-code').forEach(box => {
        const c = codes[+box.dataset.code];
        const id = c && monacoLang(c.lang);
        if (!id || !monaco.editor.colorize) return;
        monaco.editor.colorize(c.code, id, { tabSize: 4 }).then(html => {
          if (my !== renderSeq || !box.isConnected) return;
          const code = box.querySelector('code');
          // colorize only produces spans around the escaped text
          const tmp = new DOMParser().parseFromString('<body>' + html, 'text/html').body;
          sanitize(tmp);
          code.replaceChildren(...Array.from(tmp.childNodes));
          code.classList.add('md-colored');
        }).catch(() => {});
      });
      // project images
      body.querySelectorAll('img[data-md-src]').forEach(async (img) => {
        const raw = img.getAttribute('data-md-src').split(/[?#]/)[0];
        const p = joinPath(dirOf(src.path), decodePath(raw));
        try {
          let url = imageCache.get(p);
          if (!url) {
            const node = await CE.app.Tree.resolve(p);
            if (!node || node.kind !== 'file') { img.classList.add('md-missing'); img.title = 'Not found: ' + p; return; }
            const data = await CE.fs.readFileBytes(node);
            const ext = (p.split('.').pop() || '').toLowerCase();
            url = typeof data === 'string' ? `data:${ext === 'svg' ? 'image/svg+xml' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext)};base64,${data}` : URL.createObjectURL(data);
            imageCache.set(p, url);
          }
          if (my === renderSeq) { img.src = url; img.dataset.path = p; }
        } catch (e) { img.classList.add('md-missing'); }
      });
    }

    // ---------- interaction ----------
    el.addEventListener('click', async (e) => {
      const copy = e.target.closest('.md-copy');
      if (copy) {
        const box = copy.closest('.md-code');
        const c = view.codes[+box.dataset.code];
        const code = c ? c.code : box.querySelector('pre').textContent.replace(/\u00a0/g, ' ');
        try { await navigator.clipboard.writeText(code); } catch (err) { CE.app.toast('Could not copy.', 'error'); return; }
        copy.textContent = 'Copied'; copy.classList.add('done');
        setTimeout(() => { copy.textContent = 'Copy'; copy.classList.remove('done'); }, 1400);
        return;
      }
      const a = e.target.closest('a[href]');
      if (a) { e.preventDefault(); openLink(a.getAttribute('href'), getSource()); return; }
      const img = e.target.closest('img[data-path]');
      if (img && (e.ctrlKey || e.metaKey)) { const node = await CE.app.Tree.resolve(img.dataset.path); if (node) CE.app.openNode(node); }
    });
    el.addEventListener('change', (e) => {
      const box = e.target.closest('input.md-task');
      if (!box) return;
      toggleTask(getSource(), +box.dataset.line, box.checked).then(ok => { if (!ok) box.checked = !box.checked; });
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('a, input, button, summary, .md-code-bar')) return;
      const block = e.target.closest('[data-line]');
      if (!block) return;
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      revealSource(getSource(), +block.dataset.line);
    });

    function scrollToAnchor(name) {
      const t = body.querySelector(`[data-anchor="${CSS.escape(name)}"]`) || body.querySelector(`[data-anchor="${CSS.escape(decodePath(name))}"]`) || body.querySelector(`[data-anchor="user-content-${CSS.escape(name)}"]`);
      if (!t) return false;
      el.scrollTo({ top: t.offsetTop - 12, behavior: 'smooth' });
      t.classList.add('md-flash'); setTimeout(() => t.classList.remove('md-flash'), 1200);
      return true;
    }

    /** Scroll so the block for `line` (1-based source line) is at the top, interpolating between blocks. */
    function scrollToLine(line) {
      const blocks = Array.from(body.querySelectorAll('[data-line]')).filter(b => b.offsetParent !== null);
      if (!blocks.length) return;
      let prev = null, next = null;
      for (const b of blocks) {
        const l = +b.dataset.line;
        if (l <= line) { if (!prev || l >= +prev.dataset.line) prev = b; }
        else if (!next || l < +next.dataset.line) next = b;
      }
      const top = (b) => b.getBoundingClientRect().top - body.getBoundingClientRect().top;
      let y = 0;
      if (prev && next) {
        const a = +prev.dataset.line, b = +next.dataset.line;
        y = top(prev) + (top(next) - top(prev)) * Math.min(1, (line - a) / Math.max(1, b - a));
      } else if (prev) y = top(prev) + Math.max(0, line - +prev.dataset.line) * 18;
      el.scrollTop = Math.max(0, y - 8);
    }

    const view = { el, body, update, scrollToAnchor, scrollToLine, headings: [], codes: [], dispose() { el.remove(); } };
    return view;
  }

  // ---------- links ----------
  async function openLink(href, src) {
    if (!href) return;
    if (href.startsWith('#')) { const v = activeView(); if (v) v.scrollToAnchor(href.slice(1)); return; }
    if (/^(https?:|mailto:)/i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
    if (/^[a-z][\w+.-]*:/i.test(href)) return;   // other schemes: ignore
    const [pathPart, hash] = href.split('#');
    const p = joinPath(dirOf(src && src.path), decodePath(pathPart.split('?')[0]));
    const node = await CE.app.Tree.resolve(p);
    if (!node) { CE.app.toast(`<b>${esc(p)}</b> doesn't exist in this folder.`, 'warn'); return; }
    if (node.kind === 'directory') { CE.app.showView && CE.app.showView('explorer'); CE.app.Tree.selected = node.path; CE.app.Tree.expanded.add(node.path); CE.app.Tree.render(); return; }
    if (isMarkdownPath(p)) { openPreview(p, { anchor: hash }); return; }
    const lm = hash && /^L(\d+)(?:-L?(\d+))?$/.exec(hash);
    CE.app.openNode(node, lm ? { reveal: { line: +lm[1], col: 1, endLine: lm[2] ? +lm[2] : +lm[1], endCol: 1 } } : {});
  }

  // ---------- task checkboxes: write back to the file ----------
  const TASK_RE = /^(\s*(?:>\s*)*(?:[-+*]|\d{1,9}[.)])[ \t]+)\[([ xX])\]/;
  async function toggleTask(src, line, checked) {
    if (!src || !src.path || !line) return false;
    const d = fileDoc(src.path);
    if (d) {
      const text = d.model.getLineContent(line);
      const m = TASK_RE.exec(text);
      if (!m) { CE.app.toast("Couldn't find that task in the file. Was it just edited?", 'warn'); return false; }
      const col = m[1].length + 2;
      const wasDirty = CE.app.isDirty(d);
      d.model.pushEditOperations([], [{ range: new monaco.Range(line, col, line, col + 1), text: checked ? 'x' : ' ' }], () => null);
      // save right away unless the file already had other unsaved edits
      if (!wasDirty && d.kind === 'file') await CE.app.saveDoc(d, { silent: true, noFormat: true });
      return true;
    }
    const node = await CE.app.Tree.resolve(src.path);
    if (!node) return false;
    const text = await CE.fs.readFile(node);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const m = TASK_RE.exec(lines[line - 1] || '');
    if (!m) { CE.app.toast("Couldn't find that task in the file.", 'warn'); return false; }
    const L = lines[line - 1];
    lines[line - 1] = L.slice(0, m[1].length + 1) + (checked ? 'x' : ' ') + L.slice(m[1].length + 2);
    await CE.fs.writeFile(node, lines.join(eol));
    CE.emit('saved', { path: src.path });
    return true;
  }

  function fileDoc(path) {
    for (const d of CE.app.docs.values()) if (d.kind === 'file' && d.path === path && d.model && !(d.node && d.node.external)) return d;
    return null;
  }

  async function revealSource(src, line) {
    if (!src || !src.path) return;
    const node = await CE.app.Tree.resolve(src.path);
    if (!node) return;
    await CE.app.openNode(node, { reveal: { line, col: 1 } });
  }

  // =====================================================================================
  // Preview tab (page "markdown", one tab per file)
  // =====================================================================================
  const ICON_PREVIEW = '<svg viewBox="0 0 16 16"><path d="M2.5 2.5h11v11h-11z" fill="none" stroke="currentColor"/><path d="M5 5.5h6M5 8h6M5 10.5h3.5" stroke="currentColor" stroke-linecap="round"/></svg>';
  let tabView = null, tabPath = null;
  const tabScroll = new Map();

  CE.pages = CE.pages || {};
  CE.pages.markdown = {
    title: 'Preview',
    icon: ICON_PREVIEW,
    transient: true,
    render(el, opts) {
      if (!tabView || !tabView.el.isConnected) { el.innerHTML = ''; tabView = createView(el, () => tabPath ? { path: tabPath, model: (fileDoc(tabPath) || {}).model } : null); tabView.el.classList.add('md-tab'); tabView.el.addEventListener('scroll', () => { if (tabPath) tabScroll.set(tabPath, tabView.el.scrollTop); }, { passive: true }); }
      const changed = tabPath !== opts.path;
      tabPath = opts.path;
      tabView.update(changed).then(() => {
        if (opts.anchor) { tabView.scrollToAnchor(opts.anchor); opts.anchor = null; }
        else if (changed) tabView.el.scrollTop = tabScroll.get(tabPath) || 0;
      });
    },
    onClose(d) { if (d && d.opts && d.opts.path) tabScroll.delete(d.opts.path); if (tabPath === (d && d.opts && d.opts.path)) tabPath = null; }
  };

  function openPreview(path, opts) {
    path = path || currentMarkdownPath();
    if (!path) { CE.app.toast('Open a Markdown (.md) file first.', 'warn'); return; }
    const name = path.split('/').pop();
    CE.app.openPage('markdown', Object.assign({ key: path, path, title: 'Preview ' + name, icon: ICON_PREVIEW }, opts || {}));
  }

  function currentMarkdownPath() {
    const d = CE.app.activeDoc();
    if (!d) return null;
    if (d.kind === 'file' && isMarkdownPath(d.path)) return d.path;
    if (d.kind === 'page' && d.page === 'markdown') return d.opts && d.opts.path;
    return null;
  }

  // =====================================================================================
  // Side-by-side preview (next to the editor, for the active .md file)
  // =====================================================================================
  let side = null, sideFor = null, sideSubs = [], sideTimer = null, syncing = false;
  const sideOn = new Set(CE.store ? CE.store.get('mdSide', []) : []);
  const saveSideSet = () => { if (CE.store) CE.store.set('mdSide', Array.from(sideOn).slice(-50)); };

  function ensureSide() {
    if (side) return side;
    const container = document.getElementById('editor-container');
    const wrap = document.createElement('div');
    wrap.id = 'md-side';
    wrap.innerHTML = `<div class="md-side-resize" title="Drag to resize"></div>
      <div class="md-side-bar"><span class="md-side-title">${ICON_PREVIEW}<span>Preview</span></span>
        <button class="md-side-btn" data-act="tab" title="Open Preview in a Tab (Ctrl+Shift+V)"><svg viewBox="0 0 16 16"><path d="M2.5 4.5h11v9h-11zM2.5 4.5V2.5h5v2" fill="none" stroke="currentColor"/></svg></button>
        <button class="md-side-btn" data-act="close" title="Close Preview"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-linecap="round"/></svg></button></div>
      <div class="md-side-host"></div>`;
    container.appendChild(wrap);
    const view = createView(wrap.querySelector('.md-side-host'), () => sideFor ? { path: sideFor.path, model: sideFor.model } : null);
    wrap.querySelector('[data-act="tab"]').onclick = () => { if (sideFor) openPreview(sideFor.path); };
    wrap.querySelector('[data-act="close"]').onclick = () => { if (sideFor) { sideOn.delete(sideFor.path); saveSideSet(); } refreshSide(); };
    // resize by dragging the left edge
    const grip = wrap.querySelector('.md-side-resize');
    grip.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      document.body.classList.add('md-resizing');
      const move = (ev) => { const ratio = Math.min(0.8, Math.max(0.2, (rect.right - ev.clientX) / rect.width)); applyWidth(ratio); };
      const up = () => { document.body.classList.remove('md-resizing'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); if (CE.store) CE.store.set('mdSideRatio', side.ratio); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
    side = { wrap, view, ratio: (CE.store && CE.store.get('mdSideRatio', 0.5)) || 0.5 };
    return side;
  }
  function applyWidth(ratio) {
    side.ratio = ratio;
    side.wrap.style.width = (ratio * 100) + '%';
    const host = document.getElementById('monaco-host');
    if (host) host.style.right = (ratio * 100) + '%';
  }

  /** Show / hide / retarget the side preview for whatever is active now. */
  function refreshSide() {
    const d = CE.app.activeDoc();
    const want = d && d.kind === 'file' && d.model && isMarkdownPath(d.path) && sideOn.has(d.path) ? d : null;
    const btn = document.getElementById('md-preview-btn');
    if (btn) { btn.classList.toggle('hidden', !(d && d.kind === 'file' && isMarkdownPath(d.path))); btn.classList.toggle('on', !!want); }
    if (want === sideFor && (!want || side.wrap.classList.contains('visible'))) return;
    sideSubs.forEach(s => s.dispose()); sideSubs = [];
    sideFor = want;
    const host = document.getElementById('monaco-host');
    if (!want) {
      if (side) side.wrap.classList.remove('visible');
      if (host) host.style.right = '';
      return;
    }
    ensureSide();
    side.wrap.classList.add('visible');
    applyWidth(side.ratio);
    side.view.update(true).then(() => syncFromEditor());
    sideSubs.push(want.model.onDidChangeContent(() => { clearTimeout(sideTimer); sideTimer = setTimeout(() => side.view.update().then(syncFromEditor), 140); }));
    if (CE.editor) sideSubs.push(CE.editor.onDidScrollChange((e) => { if (e.scrollTopChanged) syncFromEditor(); }));
  }
  function syncFromEditor() {
    if (!sideFor || !CE.editor || CE.editor.getModel() !== sideFor.model || syncing) return;
    const ed = CE.editor;
    const top = ed.getScrollTop();
    let line = 1;
    const ranges = ed.getVisibleRanges();
    if (ranges.length) {
      line = ranges[0].startLineNumber;
      const lt = ed.getTopForLineNumber(line), lh = ed.getOption ? ed.getOption(monaco.editor.EditorOption.lineHeight) : 19;
      line += Math.max(0, Math.min(1, (top - lt) / (lh || 19)));
    }
    if (top <= 1) { side.view.el.scrollTop = 0; return; }
    side.view.scrollToLine(line);
  }

  function togglePreviewSide(path) {
    const d = CE.app.activeDoc();
    path = path || (d && d.kind === 'file' && isMarkdownPath(d.path) ? d.path : null) || (d && d.kind === 'page' && d.page === 'markdown' ? d.opts.path : null);
    if (!path) { CE.app.toast('Open a Markdown (.md) file first.', 'warn'); return; }
    const doc = fileDoc(path);
    if (doc && doc.key === CE.app.activeKey && sideOn.has(path)) { sideOn.delete(path); saveSideSet(); refreshSide(); return; }
    sideOn.add(path); saveSideSet();
    if (doc && doc.key === CE.app.activeKey) { refreshSide(); return; }
    CE.app.Tree.resolve(path).then(node => node && CE.app.openNode(node)).then(() => refreshSide());
  }

  function activeView() {
    const d = CE.app.activeDoc();
    if (d && d.kind === 'page' && d.page === 'markdown') return tabView;
    if (sideFor && side) return side.view;
    return tabView;
  }

  // =====================================================================================
  // wiring
  // =====================================================================================
  function init() {
    const ed = CE.editor;
    if (ed && ed.onDidChangeModel) ed.onDidChangeModel(() => setTimeout(refreshSide, 0));
    // pages (Settings, previews…) hide the side preview too
    const origActivate = CE.app.activate;
    if (origActivate && !CE.app.__mdWrapped) {
      CE.app.__mdWrapped = true;
      const tabs = document.getElementById('tabs');
      if (tabs) new MutationObserver(() => refreshSide()).observe(tabs, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    // preview tabs follow edits made in the editor and changes on disk
    const refreshTab = (path) => {
      const d = CE.app.activeDoc();
      if (tabView && d && d.kind === 'page' && d.page === 'markdown' && (!path || path === tabPath)) tabView.update();
    };
    CE.on('saved', (x) => { imageCache.clear(); refreshTab(x && x.path); });
    CE.on('disk-changed', (paths) => {
      if ((paths || []).some(p => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p))) { imageCache.clear(); if (side && sideFor) side.view.update(true); }
      refreshTab();
    });
    if (window.monaco && monaco.editor.onDidCreateModel) {
      let t = null;
      const watch = (m) => m.onDidChangeContent(() => { if (!tabPath || !m.uri || m.uri.path !== '/' + tabPath) return; clearTimeout(t); t = setTimeout(() => refreshTab(tabPath), 160); });
      monaco.editor.getModels().forEach(watch);
      monaco.editor.onDidCreateModel(watch);
    }
    // "How .md files open" setting
    CE.on('file-opened', (d, opts) => {
      if (!d || d.kind !== 'file' || !isMarkdownPath(d.path) || (opts && opts.focus === false)) return;
      const mode = (CE.settings || {}).markdownOpen || 'editor';
      if (mode === 'preview') setTimeout(() => openPreview(d.path), 0);
      else if (mode === 'side' && !sideOn.has(d.path)) { sideOn.add(d.path); saveSideSet(); setTimeout(refreshSide, 0); }
    });
    CE.on('theme', () => { if (side && sideFor) side.view.update(true); const d = CE.app.activeDoc(); if (tabView && d && d.page === 'markdown') tabView.update(true); });
    refreshSide();
  }

  CE.Markdown = { parse, render, sanitize, openPreview, togglePreviewSide, refreshSide, isMarkdownPath, toggleTask, createView };
  if (CE.app && CE.app.cmd) init(); else CE.on('ready', init);
})();
