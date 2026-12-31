/* Lightweight Markdown → HTML renderer with basic code highlighting.
 * No external dependencies. Deliberately escapes all raw HTML for safety.
 */
(function (global) {
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[c]);
  }

  // -------------------------------------------------------------------------
  // Code highlighting
  // -------------------------------------------------------------------------

  const KEYWORDS = new Set(
    (
      'def return if else elif for while in import from as class try except finally with lambda print ' +
      'None True False and or not is pass break continue yield global nonlocal raise del assert async await ' +
      'function const let var new typeof instanceof null undefined true false this static public private ' +
      'protected void int float double string bool char byte long short struct enum interface type func ' +
      'package switch case default throw catch go defer chan map range select fn impl trait mut pub use mod ' +
      'crate unsafe where match when val object extends implements super final synchronized volatile transient ' +
      'native sealed record abstract boolean override virtual template typename namespace using sizeof ' +
      'do end then begin module require export else if unless until loop where with'
    ).split(/\s+/)
  );

  const HASH_LANGS = new Set([
    'py', 'python', 'sh', 'bash', 'zsh', 'shell', 'console', 'yaml', 'yml', 'rb', 'ruby', 'toml', 'r',
    'perl', 'pl', 'dockerfile', 'makefile', 'make', 'conf', 'ini', 'dotenv', 'env', 'powershell', 'ps1',
  ]);
  const HTML_LANGS = new Set(['html', 'xml', 'svg', 'vue', 'markdown', 'md', 'xhtml']);
  const DASH_LANGS = new Set(['sql', 'lua', 'hs', 'haskell', 'elm', 'ada']);

  const TOKEN_RE = /(\/\/[^\n]*|#[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|(\s+)|([\s\S])/g;

  function highlightCode(code, lang) {
    const l = String(lang || '').toLowerCase();
    const hashOk = HASH_LANGS.has(l) || l === '';
    const htmlOk = HTML_LANGS.has(l);
    const dashOk = DASH_LANGS.has(l);
    const re = new RegExp(TOKEN_RE.source, 'g');
    let out = '';
    let m;
    while ((m = re.exec(code)) !== null) {
      if (m[1] !== undefined) {
        const tok = m[1];
        let isComment = true;
        if (tok.startsWith('#')) isComment = HASH_LANGS.has(l); // don't treat CSS #fff / md headings as comments
        if (tok.startsWith('--')) isComment = dashOk;
        if (tok.startsWith('<!--')) isComment = htmlOk;
        if (tok.startsWith('//')) isComment = !htmlOk;
        out += isComment ? `<span class="hl-com">${escapeHtml(tok)}</span>` : escapeHtml(tok);
      } else if (m[2] !== undefined) {
        out += `<span class="hl-str">${escapeHtml(m[2])}</span>`;
      } else if (m[3] !== undefined) {
        out += `<span class="hl-num">${escapeHtml(m[3])}</span>`;
      } else if (m[4] !== undefined) {
        const word = m[4];
        if (KEYWORDS.has(word)) {
          out += `<span class="hl-kw">${escapeHtml(word)}</span>`;
        } else if (code[re.lastIndex] === '(') {
          out += `<span class="hl-fn">${escapeHtml(word)}</span>`;
        } else {
          out += escapeHtml(word);
        }
      } else if (m[5] !== undefined) {
        out += m[5];
      } else {
        out += escapeHtml(m[6]);
      }
    }
    return out;
  }

  const COPY_SVG =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

  function codeBlockHtml(code, lang) {
    const label = lang ? escapeHtml(lang) : 'text';
    return (
      `<div class="codeblock">` +
      `<div class="codeblock-head">` +
      `<span class="codeblock-lang">${label}</span>` +
      `<div class="codeblock-actions">` +
      `<button class="act-btn code-copy" type="button" data-action="copy-code" title="复制代码" aria-label="复制代码">${COPY_SVG}</button>` +
      `</div></div>` +
      `<pre><code class="lang-${escapeHtml(lang || 'text')}">${highlightCode(code, lang)}</code></pre>` +
      `</div>`
    );
  }

  // -------------------------------------------------------------------------
  // Inline formatting
  // -------------------------------------------------------------------------

  const SAFE_ENTITY = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
    copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026',
    mdash: '\u2014', ndash: '\u2013', laquo: '\u00ab', raquo: '\u00bb',
    lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
    bull: '\u2022', middot: '\u00b7', times: '\u00d7', divide: '\u00f7',
    plusmn: '\u00b1', deg: '\u00b0', euro: '\u20ac', pound: '\u00a3',
    yen: '\u00a5', cent: '\u00a2', sect: '\u00a7', para: '\u00b6',
    larr: '\u2190', rarr: '\u2192', uarr: '\u2191', darr: '\u2193',
    harr: '\u2194', check: '\u2713', cross: '\u2717',
    star: '\u2606', starf: '\u2605', hearts: '\u2665', spades: '\u2660',
    clubs: '\u2663', diams: '\u2666',
  };

  function decodeEntity(name) {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return null;
      try { return String.fromCodePoint(code); } catch (err) { return null; }
    }
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(SAFE_ENTITY, key) ? SAFE_ENTITY[key] : null;
  }

  function safeUrl(url, allowMail) {
    const u = String(url || '').trim();
    if (/^(https?:)?\/\//i.test(u) || u.startsWith('/') || u.startsWith('./') || u.startsWith('../') || u.startsWith('#')) return u;
    if (allowMail && /^mailto:/i.test(u)) return u;
    return null;
  }

  function normalizeRef(label) {
    return String(label || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  // ---------------------------------------------------------------------------
  // LaTeX math (KaTeX, bundled locally under katex/)
  // ---------------------------------------------------------------------------

  function renderTex(tex, display) {
    const k = global.katex;
    const src = String(tex == null ? '' : tex);
    if (k && typeof k.renderToString === 'function') {
      try {
        return k.renderToString(src, {
          displayMode: !!display,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
        });
      } catch (err) {
        /* fall through to plain-text fallback */
      }
    }
    return `<code class="math-src">${escapeHtml(src)}</code>`;
  }

  function mathBlockHtml(tex) {
    return `<div class="math-block">${renderTex(tex, true)}</div>`;
  }

  function inline(text, refs, depth) {
    const level = depth || 0;
    if (level > 3) return escapeHtml(text);
    const codes = [];
    const raw = [];
    const stash = (html) => {
      raw.push(html);
      return `\u0000R${raw.length - 1}\u0000`;
    };
    let s = String(text == null ? '' : text);

    // Inline code spans: an opening run of N backticks must be closed by a run
    // of exactly N backticks (so ``code with ` inside`` works).
    {
      let out = '';
      let i = 0;
      while (i < s.length) {
        if (s[i] !== '`') {
          out += s[i];
          i++;
          continue;
        }
        let j = i;
        while (s[j] === '`') j++;
        const run = j - i;
        let k = j;
        let close = -1;
        while (k < s.length) {
          if (s[k] === '`') {
            let m = k;
            while (s[m] === '`') m++;
            if (m - k === run) {
              close = k;
              break;
            }
            k = m;
          } else {
            k++;
          }
        }
        if (close < 0) {
          out += s.slice(i, j);
          i = j;
          continue;
        }
        let code = s.slice(j, close);
        // CommonMark: strip one leading and trailing space when both exist.
        if (/^ [\s\S]* $/.test(code) && /[^ ]/.test(code)) code = code.slice(1, -1);
        codes.push(code);
        out += `\u0000C${codes.length - 1}\u0000`;
        i = close + run;
      }
      s = out;
    }

    // Math runs before backslash escapes so TeX like `\\`, `\{`, `\_` is kept
    // intact; `\$` is skipped because the opener may not follow a backslash.
    s = s.replace(/(^|[^\\])\$\$([^\n$]+?)\$\$/g, (m, pre, tex) => {
      const t = tex.trim();
      if (!t) return m;
      return pre + stash(`<span class="math-inline math-inline-display">${renderTex(t, true)}</span>`);
    });
    s = s.replace(/(^|[^\\$])\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d)/g, (m, pre, tex) => {
      const t = tex.trim();
      if (!t) return m;
      return pre + stash(`<span class="math-inline">${renderTex(t, false)}</span>`);
    });

    // Backslash escapes: keep the escaped character literal.
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!~|>$])/g, (_, ch) => stash(escapeHtml(ch)));

    // A small whitelist of safe inline HTML tags (no attributes allowed).
    s = s.replace(/<\/?(?:br|kbd|sup|sub|mark|u|ins|del|s|em|strong)\s*\/?>/gi, (tag) => {
      let t = tag.toLowerCase().replace(/\s+/g, '');
      if (t === '<br/>' || t === '<br>') t = '<br/>';
      return stash(t);
    });

    const linkHtml = (labelHtml, url, title) => {
      const href = safeUrl(url, true);
      if (!href) return null;
      return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ''} target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
    };
    const imgHtml = (alt, url) => {
      const src = safeUrl(url, false);
      if (!src) return null;
      return `<img class="md-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt || '')}" loading="lazy" />`;
    };

    // Autolinks: <https://…>, <mailto:…>, <user@example.com>.
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (m, url) => {
      const display = url.replace(/^mailto:/i, '');
      const html = linkHtml(escapeHtml(display), url, '');
      return html ? stash(html) : escapeHtml(m);
    });
    s = s.replace(/<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/g, (m, mail) => {
      const html = linkHtml(escapeHtml(mail), `mailto:${mail}`, '');
      return html ? stash(html) : escapeHtml(m);
    });

    // Inline images and links: ![alt](url "title") / [text](url "title").
    s = s.replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+["']([^"']*)["'])?\s*\)/g, (m, alt, url) => {
      const html = imgHtml(alt, url);
      return html ? stash(html) : m;
    });
    s = s.replace(/\[([^\]]+)\]\(\s*<?([^\s)>]+)>?(?:\s+["']([^"']*)["'])?\s*\)/g, (m, label, url, title) => {
      const html = linkHtml(inline(label, refs, level + 1), url, title);
      return html ? stash(html) : m;
    });

    // Reference-style images and links.
    if (refs && Object.keys(refs).length) {
      s = s.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (m, alt, label) => {
        const ref = refs[normalizeRef(label || alt)];
        if (!ref) return m;
        const html = imgHtml(alt, ref.url);
        return html ? stash(html) : m;
      });
      s = s.replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (m, label, refid) => {
        const ref = refs[normalizeRef(refid || label)];
        if (!ref) return m;
        const html = linkHtml(inline(label, refs, level + 1), ref.url, ref.title);
        return html ? stash(html) : m;
      });
      s = s.replace(/\[([^\]]+)\](?!\(|\[)/g, (m, label) => {
        const ref = refs[normalizeRef(label)];
        if (!ref) return m;
        const html = linkHtml(inline(label, refs, level + 1), ref.url, ref.title);
        return html ? stash(html) : m;
      });
    }

    // Bare URLs. Stop at whitespace, quotes, angle brackets and CJK
    // punctuation/ideographs so a URL never swallows the sentence after it;
    // trailing ASCII punctuation and unbalanced brackets are trimmed below.
    s = s.replace(/(^|[^\w=\/])(https?:\/\/[^\s<>"`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+)/g, (m, pre, rawUrl) => {
      let url = rawUrl;
      let trail = '';
      // Strip trailing sentence punctuation and unbalanced closing brackets.
      const strip = (ch) => {
        trail = ch + trail;
        url = url.slice(0, -1);
      };
      let guard = 60;
      while (url && guard-- > 0) {
        const last = url.slice(-1);
        if ('.,;:!?，。；：！？、'.includes(last)) {
          strip(last);
          continue;
        }
        if ('）】》」』”’'.includes(last)) {
          strip(last);
          continue;
        }
        if (last === ')' || last === ']') {
          const open = last === ')' ? '(' : '[';
          const opens = url.split(open).length - 1;
          const closes = url.split(last).length - 1;
          if (closes > opens) {
            strip(last);
            continue;
          }
        }
        break;
      }
      if (!url) return m;
      const html = linkHtml(escapeHtml(url), url, '');
      return html ? pre + stash(html) + trail : m;
    });

    // Escape everything that is still raw markup.
    s = escapeHtml(s);

    // Decode HTML entities that were written in the Markdown source.
    s = s.replace(/&amp;(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/gi, (m, name) => {
      const ch = decodeEntity(name);
      return ch == null ? m : escapeHtml(ch);
    });

    // Emphasis.
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

    // Restore placeholders.
    s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
    s = s.replace(/\u0000R(\d+)\u0000/g, (_, i) => raw[Number(i)] || '');
    return s;
  }

  // -------------------------------------------------------------------------
  // Block parsing
  // -------------------------------------------------------------------------

  const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
  const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

  function extractRefs(text) {
    const lines = text.split('\n');
    const refs = {};
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fm = line.match(/^\s*(`{3,}|~{3,})/);
      if (fm) {
        const ch = fm[1][0];
        if (!fence) fence = { ch, len: fm[1].length };
        else if (new RegExp(`^\\s*\\${ch}{${fence.len},}\\s*$`).test(line)) fence = null;
        continue;
      }
      if (fence) continue;
      const m = line.match(/^\s{0,3}\[([^\]\n]+)\]:\s*(?:<([^>\s]+)>|(\S+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/);
      if (m) {
        refs[normalizeRef(m[1])] = { url: m[2] || m[3], title: m[4] || m[5] || m[6] || '' };
        lines[i] = '';
      }
    }
    return { refs, lines };
  }

  function parseTableRow(row) {
    let s = row.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  function buildTable(lines, i, refs) {
    const head = parseTableRow(lines[i]);
    const aligns = parseTableRow(lines[i + 1]).map((c) =>
      c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'
    );
    i += 2;
    const rows = [];
    while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
      rows.push(parseTableRow(lines[i]));
      i++;
    }
    const th = head
      .map((c, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${inline(c, refs, 0)}</th>`)
      .join('');
    const body = rows
      .map(
        (r) =>
          '<tr>' +
          head
            .map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${inline(r[idx] || '', refs, 0)}</td>`)
            .join('') +
          '</tr>'
      )
      .join('');
    const html = `<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
    return { html, i };
  }

  function buildList(items, idx, indent, refs) {
    const ordered = items[idx].ordered;
    const task = !ordered && /^\[([ xX])\]\s+/.test(items[idx].text);
    let html = ordered ? '<ol>' : task ? '<ul class="task-list">' : '<ul>';
    let i = idx;
    while (i < items.length && items[i].indent === indent && items[i].ordered === ordered) {
      let text = items[i].text;
      let prefix = '';
      if (task) {
        const tm = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (tm) {
          prefix = `<input type="checkbox" disabled${tm[1].toLowerCase() === 'x' ? ' checked' : ''} /> `;
          text = tm[2];
        }
      }
      const rendered = inline(text, refs, 0);
      i++;
      if (i < items.length && items[i].indent > indent) {
        const sub = buildList(items, i, items[i].indent, refs);
        html += `<li>${prefix}${rendered}${sub.html}</li>`;
        i = sub.i;
      } else {
        html += `<li>${prefix}${rendered}</li>`;
      }
    }
    html += ordered ? '</ol>' : '</ul>';
    return { html, i };
  }

  function renderBlocks(lines, refs) {
    const out = [];
    const n = lines.length;
    let i = 0;

    while (i < n) {
      const line = lines[i];

      // fenced code (closing fence must be at least as long as the opener)
      const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/);
      if (fence) {
        const marker = fence[1][0];
        const fenceLen = fence[1].length;
        const lang = (fence[2] || '').toLowerCase();
        const closeRe = new RegExp(`^\\s*\\${marker}{${fenceLen},}\\s*$`);
        const buf = [];
        i++;
        while (i < n && !closeRe.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++; // closing fence (or past end)
        out.push(codeBlockHtml(buf.join('\n'), lang));
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // display math: $$ … $$ or \[ … \] (single-line or multi-line)
      {
        const open = line.match(/^\s*(\$\$|\\\[)([\s\S]*)$/);
        if (open) {
          const closer = open[1] === '$$' ? '$$' : '\\]';
          const tail = open[2];
          const singleRe = closer === '$$' ? /^\s*([\s\S]*?)\s*\$\$\s*$/ : /^\s*([\s\S]*?)\s*\\\]\s*$/;
          const single = tail.match(singleRe);
          if (single && single[1].trim()) {
            out.push(mathBlockHtml(single[1]));
            i++;
            continue;
          }
          // multi-line: collect until a line ending with the closer
          const buf = [];
          let closed = false;
          if (tail.trim()) buf.push(tail);
          let j = i + 1;
          while (j < n) {
            const t = lines[j].trim();
            if (t === closer) {
              closed = true;
              j++;
              break;
            }
            if (t.endsWith(closer) && t.length > closer.length) {
              buf.push(t.slice(0, t.length - closer.length).trim());
              closed = true;
              j++;
              break;
            }
            buf.push(lines[j]);
            j++;
          }
          if (closed && buf.join('\n').trim()) {
            out.push(mathBlockHtml(buf.join('\n').trim()));
            i = j;
            continue;
          }
          // not closed (e.g. still streaming): fall through and render as text
        }
      }

      // <details> block (safe subset of raw HTML)
      if (/^\s*<details(?:\s[^>]*)?>\s*$/i.test(line)) {
        const buf = [];
        i++;
        while (i < n && !/^\s*<\/details>\s*$/i.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++; // closing tag
        let summary = '详情';
        let summaryIdx = -1;
        for (let k = 0; k < buf.length; k++) {
          const mm = buf[k].match(/^\s*<summary>([\s\S]*?)<\/summary>\s*$/i);
          if (mm) {
            summary = mm[1];
            summaryIdx = k;
            break;
          }
        }
        const rest = buf.filter((_, k) => k !== summaryIdx);
        out.push(
          `<details class="md-details"><summary>${inline(summary, refs, 0)}</summary>` +
            `<div class="md-details-body">${renderBlocks(rest, refs)}</div></details>`
        );
        continue;
      }

      // heading
      const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (h) {
        const lvl = h[1].length;
        out.push(`<h${lvl}>${inline(h[2], refs, 0)}</h${lvl}>`);
        i++;
        continue;
      }

      // setext heading (underline with === or ---)
      if (
        i + 1 < n &&
        line.trim() &&
        /^\s{0,3}(?:=+|-+)\s*$/.test(lines[i + 1]) &&
        !/^\s*(`{3,}|~{3,}|>|#{1,6}\s|[-*+]\s|\d+[.)]\s|<details)/.test(line)
      ) {
        const lvl = lines[i + 1].trim()[0] === '=' ? 1 : 2;
        out.push(`<h${lvl}>${inline(line.trim(), refs, 0)}</h${lvl}>`);
        i += 2;
        continue;
      }

      // horizontal rule
      if (HR_RE.test(line)) {
        out.push('<hr/>');
        i++;
        continue;
      }

      // blockquote / GitHub alert
      if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < n && /^\s*>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const alert = buf[0] && buf[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (alert) {
          const kind = alert[1].toLowerCase();
          const title = { note: '提示', tip: '技巧', important: '重要', warning: '警告', caution: '注意' }[kind];
          const restLines = [alert[2], ...buf.slice(1)].filter((l) => l.trim());
          out.push(
            `<div class="md-alert ${kind}"><div class="md-alert-title">${title}</div>` +
              `<div class="md-alert-body">${renderBlocks(restLines, refs)}</div></div>`
          );
        } else {
          out.push('<blockquote>' + renderBlocks(buf, refs) + '</blockquote>');
        }
        continue;
      }

      // table
      if (line.includes('|') && i + 1 < n && TABLE_SEP_RE.test(lines[i + 1])) {
        const t = buildTable(lines, i, refs);
        out.push(t.html);
        i = t.i;
        continue;
      }

      // list
      if (LIST_RE.test(line)) {
        const items = [];
        while (i < n) {
          const m = lines[i].match(LIST_RE);
          if (m) {
            items.push({
              indent: m[1].replace(/\t/g, '  ').length,
              ordered: /\d/.test(m[2]),
              text: m[3],
            });
            i++;
            continue;
          }
          if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
            items[items.length - 1].text += ' ' + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        if (items.length) {
          let pos = 0;
          while (pos < items.length) {
            const res = buildList(items, pos, items[pos].indent, refs);
            out.push(res.html);
            pos = res.i > pos ? res.i : pos + 1;
          }
        }
        continue;
      }

      // paragraph
      const buf = [];
      while (
        i < n &&
        lines[i].trim() &&
        !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
        !/^#{1,6}\s/.test(lines[i]) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !LIST_RE.test(lines[i]) &&
        !HR_RE.test(lines[i]) &&
        !/^\s*<\/?details/i.test(lines[i]) &&
        !/^\s*(\$\$|\\\[)/.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < n && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        // Trailing `\` (or two spaces, already trimmed) is a hard line break;
        // lines are joined with <br/>, so just drop the marker itself.
        let l = lines[i].trim();
        if (l.endsWith('\\')) l = l.slice(0, -1).replace(/\s+$/, '');
        buf.push(l);
        i++;
      }
      if (buf.length) out.push('<p>' + buf.map((l) => inline(l, refs, 0)).join('<br/>') + '</p>');
      else i++; // safety net
    }

    return out.join('\n');
  }

  function renderMarkdown(src) {
    if (src == null) return '';
    const text = String(src).replace(/\r\n?/g, '\n');
    const { refs, lines } = extractRefs(text);
    return renderBlocks(lines, refs);
  }

  global.renderMarkdown = renderMarkdown;
  global.escapeHtml = escapeHtml;
})(window);
