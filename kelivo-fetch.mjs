/**
 * Kelivo's built-in @kelivo/fetch tool, mirrored from the open-source app
 * (lib/core/services/mcp/kelivo_fetch/kelivo_fetch_server.dart).
 *
 * Keeping this protocol identical matters for conversation portability: the
 * model must see the same tool name, schema and textual result shape as in the
 * native app, so a transcript replayed on either side keeps the same meaning.
 */

export const KELIVO_FETCH_TOOL_NAME = 'kelivo_fetch';
export const KELIVO_FETCH_DEFAULT_MAX_LENGTH = 5000;
export const KELIVO_FETCH_MAX_LENGTH_LIMIT = 20000;
const FETCH_TIMEOUT_MS = 60000;
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const KELIVO_FETCH_DESCRIPTION =
  'Fetch the public contents of a web page. Only fetch a URL that ' +
  'already appears in the conversation: one provided by the user or ' +
  'returned by a prior web_search, kelivo_fetch, or other tool. ' +
  'Cannot access content that requires authentication, including private ' +
  'documents or pages behind login walls. HTML is simplified to compact ' +
  'Markdown with bounded output by default. Continue truncated content with ' +
  'start_index; use raw=true only when exact source is required. ' +
  'method=POST with a body calls an API endpoint the user has asked for; ' +
  'a POST response cannot be continued with start_index, so raise ' +
  'max_length when it is truncated.';

export function kelivoFetchDefinition() {
  return {
    type: 'function',
    function: {
      name: KELIVO_FETCH_TOOL_NAME,
      description: KELIVO_FETCH_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description:
              'Use the URL exactly as given; do not add www. It must include ' +
              'http:// or https://: https://example.com is valid, while ' +
              'example.com is invalid.',
          },
          method: {
            type: 'string',
            description:
              'HTTP method. Use POST only for an API endpoint the user asked ' +
              'you to call; GET for reading web pages.',
            enum: ['GET', 'POST'],
            default: 'GET',
          },
          headers: {
            type: 'object',
            description: 'Optional headers to include in the request',
          },
          body: {
            type: 'string',
            description:
              'Request body for POST, as a string; send a JSON string for JSON ' +
              'APIs. Sent as UTF-8; Content-Type defaults to application/json ' +
              'when omitted.',
          },
          max_length: {
            type: 'integer',
            description: 'Maximum content characters to return',
            default: KELIVO_FETCH_DEFAULT_MAX_LENGTH,
            minimum: 1,
            maximum: KELIVO_FETCH_MAX_LENGTH_LIMIT,
          },
          start_index: {
            type: 'integer',
            description:
              'Character index used to continue truncated content; GET only',
            default: 0,
            minimum: 0,
          },
          raw: {
            type: 'boolean',
            description:
              'Return raw source instead of compact, readable Markdown',
            default: false,
          },
        },
        required: ['url'],
      },
    },
  };
}

function parseInteger(value, name, defaultValue) {
  if (value == null) return defaultValue;
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) return value;
  throw new Error(`Invalid ${name}: expected an integer`);
}

function charsetOf(contentType) {
  const m = /charset\s*=\s*"?([\w-]+)/i.exec(String(contentType || ''));
  return m ? m[1].toLowerCase() : null;
}

/** Validate and normalise arguments exactly like KelivoFetchRequestPayload.parse. */
export function parseKelivoFetchArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new Error('Invalid arguments: expected an object containing url');
  }
  const map = rawArgs;
  const urlRaw = String(map.url == null ? '' : map.url).trim();
  let uri;
  try {
    uri = new URL(urlRaw);
  } catch {
    uri = null;
  }
  if (!uri || (uri.protocol !== 'http:' && uri.protocol !== 'https:')) {
    throw new Error(`Invalid url: ${urlRaw}`);
  }

  const headers = {};
  if (map.headers && typeof map.headers === 'object' && !Array.isArray(map.headers)) {
    for (const [k, v] of Object.entries(map.headers)) {
      if (k == null || v == null) continue;
      headers[String(k)] = String(v);
    }
  }

  const methodAny = map.method;
  if (methodAny != null && typeof methodAny !== 'string') {
    throw new Error('Invalid method: expected a string');
  }
  const method = String(methodAny == null ? 'GET' : methodAny).trim().toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    throw new Error(`Invalid method: ${method} is not supported; expected GET or POST`);
  }

  const bodyAny = map.body;
  let body = null;
  if (typeof bodyAny === 'string') body = bodyAny;
  else if (bodyAny && typeof bodyAny === 'object') body = JSON.stringify(bodyAny);
  else if (bodyAny != null) throw new Error('Invalid body: expected a string or a JSON value');
  if (body != null && method !== 'POST') {
    throw new Error('Invalid body: only POST requests can carry a body');
  }
  if (body != null) {
    const contentTypeKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type') || '';
    if (!contentTypeKey) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    } else {
      const declared = charsetOf(headers[contentTypeKey]);
      if (declared && declared !== 'utf-8' && declared !== 'utf8') {
        throw new Error(
          'Invalid headers: request bodies are sent as UTF-8, so ' +
          `Content-Type cannot declare charset=${declared}`
        );
      }
    }
  }

  const maxLength = parseInteger(map.max_length, 'max_length', KELIVO_FETCH_DEFAULT_MAX_LENGTH);
  if (maxLength < 1 || maxLength > KELIVO_FETCH_MAX_LENGTH_LIMIT) {
    throw new Error(`Invalid max_length: expected a value from 1 to ${KELIVO_FETCH_MAX_LENGTH_LIMIT}`);
  }
  const startIndex = parseInteger(map.start_index, 'start_index', 0);
  if (startIndex < 0) throw new Error('Invalid start_index: expected a non-negative value');
  if (startIndex > 0 && method !== 'GET') {
    throw new Error(
      `Invalid start_index: a ${method} response cannot be continued because ` +
      'that would repeat the request; raise max_length instead'
    );
  }
  if (map.raw != null && typeof map.raw !== 'boolean') {
    throw new Error('Invalid raw: expected a boolean');
  }

  return {
    url: uri.toString(),
    originalUrl: urlRaw,
    method,
    body,
    headers,
    maxLength,
    startIndex,
    raw: map.raw === true,
  };
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Exact counterpart of KelivoFetcher._bounded. */
export function kelivoBoundText(text, payload) {
  const s = String(text == null ? '' : text);
  if (payload.startIndex >= s.length) return 'No more content available.';
  let start = payload.startIndex;
  if (start > 0 && isLowSurrogate(s.charCodeAt(start))) start -= 1;
  let end = Math.min(start + payload.maxLength, s.length);
  if (end < s.length && end > start && isHighSurrogate(s.charCodeAt(end - 1)) && isLowSurrogate(s.charCodeAt(end))) {
    end = end - start === 1 ? end + 1 : end - 1;
  }
  const content = s.slice(start, end);
  if (end >= s.length) return content;
  const shown = `[Content truncated: showing characters ${start}-${end - 1} of ${s.length}.`;
  if (payload.method !== 'GET') {
    return `${content}\n\n${shown} Raise max_length to see more; a ${payload.method} cannot be continued with start_index.]`;
  }
  return `${content}\n\n${shown} Call kelivo_fetch with start_index=${end} to continue.]`;
}

function decodeHtmlEntities(s) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–',
    middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', times: '×', divide: '÷',
  };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, n) => {
      const cp = Number(n);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (named[name] != null ? named[name] : m));
}

function stripTags(s) {
  return decodeHtmlEntities(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function findMainRegion(src) {
  const candidates = [];
  const pushMatch = (re, indexOffset) => {
    const m = re.exec(src);
    if (!m) return;
    candidates.push({ index: m.index, html: m[indexOffset] });
  };
  pushMatch(/<article\b[^>]*>([\s\S]*?)<\/article>/i, 1);
  pushMatch(/<main\b[^>]*>([\s\S]*?)<\/main>/i, 1);
  pushMatch(/<([a-zA-Z0-9]+)\b[^>]*\brole\s*=\s*["']main["'][^>]*>([\s\S]*?)<\/\1>/i, 2);
  if (!candidates.length) return '';
  candidates.sort((a, b) => a.index - b.index);
  return candidates[0].html;
}

/** Extract the readable region and convert it to Markdown (approximates html2md). */
export function htmlToMarkdown(html, baseUrl) {
  let src = String(html || '');
  src = src.replace(/<!--[\s\S]*?-->/g, ' ');
  src = src.replace(/<(script|style|noscript|template|svg|iframe|nav|aside|footer|form)\b[\s\S]*?<\/\1>/gi, ' ');
  src = src.replace(/<(script|style|noscript|template|svg|iframe|nav|aside|footer|form)\b[^>]*\/?>/gi, ' ');

  const main = findMainRegion(src);
  if (main) {
    src = main;
  } else {
    const bm = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(src);
    if (bm) src = bm[1];
    src = src.replace(/<head\b[\s\S]*?<\/head>/gi, ' ');
  }

  const resolve = (href) => {
    try {
      return new URL(href, baseUrl).toString();
    } catch {
      return href;
    }
  };
  src = src.replace(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (m, q, d1, d2, d3, inner) => {
    const href = decodeHtmlEntities(d1 || d2 || d3 || '');
    const text = stripTags(inner);
    if (!href || /^javascript:/i.test(href)) return text;
    if (!text) return '';
    return `[${text}](${resolve(href)})`;
  });
  src = src.replace(/<img\b[^>]*>/gi, (m) => {
    const altM = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m);
    const srcM = /\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m);
    const alt = decodeHtmlEntities(altM ? altM[2] || altM[3] || '' : '');
    const s = srcM ? decodeHtmlEntities(srcM[2] || srcM[3] || srcM[4] || '') : '';
    if (!s || /^data:/i.test(s)) return '';
    return alt ? `![${alt}](${resolve(s)})` : '';
  });

  const tokens = src.match(/<[^>]+>|[^<]+/g) || [];
  let out = '';
  let inPre = false;
  let preBuf = '';
  const blockNewline = () => {
    if (!out.endsWith('\n')) out += '\n';
  };
  const blank = () => {
    out = out.replace(/[ \t]+$/gm, '');
    if (!out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
  };
  for (const tok of tokens) {
    if (tok.startsWith('<')) {
      const m = /^<\s*(\/?)\s*([a-zA-Z0-9]+)/.exec(tok);
      if (!m) continue;
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (tag === 'pre') {
        if (!closing) {
          inPre = true;
          preBuf = '';
          blank();
        } else {
          inPre = false;
          out += '```\n' + preBuf.replace(/\n+$/, '') + '\n```';
          blank();
          preBuf = '';
        }
        continue;
      }
      if (inPre) {
        if (tag === 'br') preBuf += '\n';
        else if (tag === 'div' || tag === 'p') preBuf += '\n';
        continue;
      }
      if (tag === 'br') out += '\n';
      else if (tag === 'hr') {
        blank();
        out += '---';
        blank();
      } else if (/^h[1-6]$/.test(tag)) {
        if (closing) blank();
        else {
          blank();
          out += '#'.repeat(Number(tag[1])) + ' ';
        }
      } else if (tag === 'li') {
        if (closing) out += '\n';
        else {
          blockNewline();
          out += '- ';
        }
      } else if (tag === 'tr') {
        if (closing) out += '\n';
      } else if (tag === 'td' || tag === 'th') {
        if (closing) out += ' | ';
        else out += ' ';
      } else if (tag === 'code') {
        out += '`';
      } else if (tag === 'strong' || tag === 'b') {
        out += '**';
      } else if (tag === 'em' || tag === 'i') {
        out += '*';
      } else if (tag === 'blockquote') {
        if (closing) blank();
        else {
          blank();
          out += '> ';
        }
      } else if (['p', 'div', 'section', 'article', 'main', 'header', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'figure', 'figcaption', 'details', 'summary'].includes(tag)) {
        if (closing) blank();
        else blockNewline();
      }
    } else {
      let text = decodeHtmlEntities(tok);
      if (inPre) preBuf += text;
      else {
        text = text.replace(/[ \t\r\n]+/g, ' ');
        if (!text.trim()) {
          if (out && !/[\s\n(]$/.test(out)) out += ' ';
          continue;
        }
        if (!out || /[\s\n(]$/.test(out) || text.startsWith(' ')) out += text.replace(/^ +/, '');
        else out += ' ' + text.replace(/^ +/, '');
      }
    }
  }
  if (preBuf) out += '```\n' + preBuf + '\n```';
  out = out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
  out = out.replace(/\*\*\s+/g, '**').replace(/\s+\*\*/g, '**');
  return out;
}

function isHtmlBody(body, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) return true;
  if (ct) return false;
  const prefix = body.length > 256 ? body.slice(0, 256) : body;
  return /<\s*(?:!doctype\s+html|html)\b/i.test(prefix);
}

function htmlToModelText(html, finalUrl) {
  // Remove non-content nodes first, then pick main/article/[role=main];
  // if conversion is empty, fall back to plain text.
  const cleaned = String(html || '').replace(/<(script|style|noscript|template|svg|iframe|nav|aside|footer|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const region = findMainRegion(cleaned);
  const md = htmlToMarkdown(cleaned, finalUrl).trim();
  if (md) return md.replace(/\n{3,}/g, '\n\n');
  const raw = region || cleaned;
  return decodeHtmlEntities(String(raw).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function decodeResponseBody(bytes, contentType) {
  const declared = charsetOf(contentType);
  if (declared) {
    try {
      return new TextDecoder(declared).decode(bytes);
    } catch { /* fall through */ }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Dart http falls back to latin1 except for JSON content types.
    if (String(contentType || '').toLowerCase().includes('application/json')) {
      return new TextDecoder('utf-8').decode(bytes);
    }
    return new TextDecoder('latin1').decode(bytes);
  }
}

function contentForModel(body, contentType, finalUrl) {
  const ct = String(contentType || '').toLowerCase();
  if (isHtmlBody(body, ct)) return htmlToModelText(body, finalUrl);
  if (ct.includes('application/json') || ct.includes('+json')) {
    try {
      return JSON.stringify(JSON.parse(body));
    } catch { /* keep malformed body */ }
  }
  return String(body).trim();
}

function timeoutSignal(signal) {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  if (!signal) return timeout;
  try {
    return AbortSignal.any([signal, timeout]);
  } catch {
    return timeout;
  }
}

/**
 * Execute one kelivo_fetch call. Returns the plain-text result that is handed
 * to the model (exactly like the in-memory MCP server does).
 */
export async function executeKelivoFetch(rawArgs, signal) {
  let payload;
  try {
    payload = parseKelivoFetchArgs(rawArgs);
  } catch (err) {
    const msg = String((err && err.message) || err);
    return { ok: false, error: msg, content: `Invalid argument(s): ${msg}` };
  }

  const headers = new Headers();
  headers.set('User-Agent', DEFAULT_UA);
  for (const [k, v] of Object.entries(payload.headers)) {
    try { headers.set(k, v); } catch { /* fetch will reject invalid header names */ }
  }

  let resp;
  try {
    const init = {
      method: payload.method,
      headers,
      redirect: 'follow',
      signal: timeoutSignal(signal),
    };
    if (payload.method === 'POST') init.body = Buffer.from(payload.body == null ? '' : payload.body, 'utf8');
    resp = await fetch(payload.url, init);
  } catch (err) {
    const detail = String((err && err.cause && err.cause.message) || (err && err.message) || err);
    const msg = `Failed to fetch ${payload.url}: Exception: ${detail}`;
    return { ok: false, error: msg, content: `Exception: ${msg}`, url: payload.url };
  }

  const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
  const finalUrl = resp.url || payload.url;
  let body;
  try {
    const buf = Buffer.from(await resp.arrayBuffer());
    body = decodeResponseBody(buf, contentType);
  } catch (err) {
    const msg = `Failed to read response: ${String((err && err.message) || err)}`;
    return { ok: false, error: msg, content: `Exception: ${msg}`, url: finalUrl };
  }

  const text = payload.raw ? body : contentForModel(body, contentType, finalUrl);
  if (resp.status < 200 || resp.status >= 300) {
    const bounded = kelivoBoundText(text, payload).trim();
    const content = bounded ? `HTTP ${resp.status}\n\n${bounded}` : `HTTP ${resp.status}`;
    return { ok: false, error: `HTTP ${resp.status}`, content, url: finalUrl, httpStatus: resp.status };
  }

  const bounded = kelivoBoundText(text, payload);
  return {
    ok: true,
    content: bounded,
    summary: contentSummary(text, payload),
    url: finalUrl,
    totalLength: text.length,
    httpStatus: resp.status,
  };
}

function contentSummary(text, payload) {
  const s = String(text || '');
  if (payload.startIndex >= s.length) return '没有更多内容';
  const remaining = Math.max(0, s.length - payload.startIndex);
  return remaining > payload.maxLength ? `${s.length} 字符 · 已截取 ${payload.maxLength}` : `${s.length} 字符`;
}
