#!/usr/bin/env node
/**
 * Kelivo WebUI server.
 *
 * Zero-dependency Node.js server that:
 *   - serves the static WebUI from ./public
 *   - persists the local store (settings / providers / conversations) to ./data/store.json
 *   - proxies streaming chat requests to OpenAI-compatible, Anthropic and Gemini APIs
 *     so the browser never has to deal with CORS.
 *
 * Run:  node server.mjs      (listens on http://127.0.0.1:4173)
 */
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { buildMergedKelivoBackupZip, saveKelivoSource, clearKelivoSource } from './kelivo-merge.mjs';
import {
  SEARCH_TOOL_NAME,
  FETCH_TOOL_NAME,
  SEARCH_SYSTEM_PROMPT,
  WebToolError,
  planWebTools,
  isFunctionToolPlan,
  needsSearchSystemPrompt,
  openAiToolPlan,
  anthropicToolPlan,
  geminiToolPlan,
  executeWebTool,
  testLocalSearch,
} from './web-tools.mjs';
import { createMemoryPlan, isMemoryToolName } from './memory-tools.mjs';
import { createImageToolPlan, isImageToolName } from './image-tools.mjs';

// import.meta.url is not always available outside Node (e.g. Workers runtime);
// the cloud adapters never touch the filesystem, so a fallback directory is fine.
const __filename = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return '';
  }
})();
const __dirname = __filename ? path.dirname(__filename) : process.cwd();
// Computed at runtime so bundlers (EdgeOne / Wrangler) do not try to resolve node:sqlite.
const SQLITE_MODULE = ['node', 'sqlite'].join(':');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.KELIVO_DATA ? path.resolve(process.env.KELIVO_DATA) : path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const IMAGE_ID_RE = /^img_[a-f0-9]{8,32}\.(png|jpg|webp|gif)$/;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function imageMimeFromId(id) {
  const m = /\.([a-z0-9]+)$/i.exec(String(id || ''));
  return m ? IMAGE_EXT_MIME[m[1].toLowerCase()] || '' : '';
}

function randomHexId(nBytes) {
  const a = new Uint8Array(nBytes);
  globalThis.crypto.getRandomValues(a);
  let out = '';
  for (const b of a) out += b.toString(16).padStart(2, '0');
  return out;
}

// Decodes a validated image data URL (PNG / JPEG / WebP / GIF) into bytes + metadata.
export function decodeImageUpload(body) {
  const dataUrl = body && typeof body.dataUrl === 'string' ? body.dataUrl : '';
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl);
  if (!m) throw new Error('仅支持 PNG / JPEG / WebP / GIF 图片');
  const mime = m[1];
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) throw new Error('图片数据为空');
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`图片过大（${(bytes.length / 1048576).toFixed(1)} MB），单张上限 ${Math.round(MAX_IMAGE_BYTES / 1048576)} MB`);
  }
  const id = `img_${randomHexId(8)}.${IMAGE_MIME_EXT[mime]}`;
  const width = Math.max(0, Math.round(Number(body.width) || 0));
  const height = Math.max(0, Math.round(Number(body.height) || 0));
  const name = String(body.name || '').trim().slice(0, 120) || id;
  return { id, mime, bytes, name, width, height, size: bytes.length };
}

export function isValidImageId(id) {
  return IMAGE_ID_RE.test(String(id || ''));
}

export function imageMetaFromUpload(up) {
  return { id: up.id, mime: up.mime, name: up.name, width: up.width, height: up.height, size: up.size };
}

// Resolves message.images references into inline base64 before talking upstream.
// loader(id) → Promise<{ mime, base64 } | null>
export async function hydrateChatImages(payload, loader) {
  if (!payload || !Array.isArray(payload.messages)) return;
  for (const m of payload.messages) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.images) || !m.images.length) continue;
    const loaded = [];
    for (const img of m.images) {
      if (!img || typeof img !== 'object') continue;
      const id = String(img.id || '');
      if (!IMAGE_ID_RE.test(id)) continue;
      try {
        const r = await loader(id);
        if (r && typeof r.base64 === 'string' && r.base64) {
          loaded.push({ mime: r.mime || String(img.mime || '') || imageMimeFromId(id), data: r.base64 });
        }
      } catch {
        /* unreadable image: skip it rather than failing the whole request */
      }
    }
    m._images = loaded;
  }
}

async function readUploadImage(id) {
  if (!IMAGE_ID_RE.test(String(id || ''))) return null;
  try {
    const buf = await fsp.readFile(path.join(UPLOAD_DIR, id));
    return { mime: imageMimeFromId(id), base64: buf.toString('base64') };
  } catch {
    return null;
  }
}

async function readUploadImageBytes(id) {
  if (!IMAGE_ID_RE.test(String(id || ''))) return null;
  try {
    const buf = await fsp.readFile(path.join(UPLOAD_DIR, id));
    return buf.length ? buf : null;
  } catch {
    return null;
  }
}

function trimBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

function upstreamError(status, text) {
  let detail = String(text || '');
  try {
    const j = JSON.parse(text);
    if (j && j.error) detail = j.error.message || (typeof j.error === 'string' ? j.error : JSON.stringify(j.error));
    else if (j && j.message) detail = j.message;
  } catch {
    /* keep raw text */
  }
  return `上游服务返回 ${status}：${String(detail).slice(0, 600)}`;
}

// ---------------------------------------------------------------------------
// Provider URL helpers
// ---------------------------------------------------------------------------

// True when the URL points at a bare origin (no path, or just "/"). People
// often paste just the relay's host; OpenAI-compatible APIs actually live
// under /v1, and hitting /chat/completions on the root returns the relay's
// HTML dashboard with HTTP 200 instead of an API response.
function hasNoPath(base) {
  try {
    const u = new URL(base);
    return !u.pathname || u.pathname === '/';
  } catch {
    return false;
  }
}

function openAiUrls(p) {
  let base = trimBase(p.baseUrl) || 'https://api.openai.com/v1';
  if (/\/chat\/completions$/.test(base)) {
    return { chat: base, models: base.replace(/\/chat\/completions$/, '/models') };
  }
  if (hasNoPath(base)) base += '/v1';
  return { chat: `${base}/chat/completions`, models: `${base}/models` };
}

function anthropicBase(p) {
  let base = trimBase(p.baseUrl) || 'https://api.anthropic.com/v1';
  if (hasNoPath(base)) base += '/v1';
  return base;
}

function geminiBase(p) {
  let base = trimBase(p.baseUrl) || 'https://generativelanguage.googleapis.com/v1beta';
  if (hasNoPath(base)) base += '/v1beta';
  return base;
}

/**
 * Turn a fetch body into a stream of `data:` payloads (SSE).
 * Stops at [DONE] only when the caller checks for it.
 */
async function* sseData(body) {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data) yield data;
      }
    }
    // flush trailing line without newline
    const tail = buf.trim();
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data) yield data;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
    try {
      await body.cancel();
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Upstream response validation
//
// A misconfigured Base URL (e.g. missing /v1) usually still answers HTTP 200 —
// with the relay's HTML dashboard — and yields zero SSE events. Without these
// checks the whole request "succeeds" with no text, which surfaces as a silent
// empty assistant reply. Fail loudly with an actionable message instead.
// ---------------------------------------------------------------------------

function safeUrl(url) {
  try {
    const u = new URL(String(url || ''));
    for (const k of ['key', 'api_key', 'apikey', 'access_token', 'token']) {
      if (u.searchParams.has(k)) u.searchParams.set(k, '***');
    }
    return u.href;
  } catch {
    return String(url || '');
  }
}

function isHtmlText(text) {
  const s = String(text || '');
  return /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(s) || /<body[\s>]/i.test(s.slice(0, 4000));
}

function htmlMismatchError(url, status, contentType, text) {
  const head = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return new Error(
    `上游返回了一个网页而不是 API 响应（请求地址：${safeUrl(url)}，HTTP ${status}）` +
      `——请检查提供商的 Base URL 是否填错，例如遗漏了 /v1 或填成了网站首页。` +
      (head ? `响应开头：${head}` : ''),
  );
}

function upstreamUnreadableError(url, status, contentType, text) {
  const head = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return new Error(
    `上游返回了非预期内容（请求地址：${safeUrl(url)}，HTTP ${status}，Content-Type: ${contentType || '未知'}）` +
      (head ? `：${head}` : ''),
  );
}

function emptyReplyError(detail) {
  return new Error(
    '上游返回了空回复（没有任何文本内容）' +
      (detail ? `：${detail}` : '') +
      '。请检查模型名称、接口地址是否正确，或稍后重试。',
  );
}

/**
 * Inspect a response that was requested as stream:true.
 * Returns { sse, json }:
 *   - sse:  async iterable of `data:` payload strings (real SSE)
 *   - json: parsed body when a relay ignored stream:true and answered JSON
 * Throws a descriptive error for HTML pages, empty bodies or other junk.
 */
async function openUpstreamStream(resp, url) {
  const ct = String(resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/event-stream')) {
    return { sse: sseData(resp.body), json: null };
  }
  const text = await resp.text();
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`上游返回了空响应体（HTTP ${resp.status}，请求地址：${safeUrl(url)}）`);
  if (ct.includes('html') || isHtmlText(trimmed)) throw htmlMismatchError(url, resp.status, ct, trimmed);
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { sse: null, json: JSON.parse(trimmed) };
    } catch {
      /* fall through to SSE-in-text check */
    }
  }
  // Some gateways stream SSE with text/plain or omit the content type.
  if (/(^|\n)\s*data:\s*/.test(trimmed)) {
    const payloads = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return { sse: (async function* () { yield* payloads; })(), json: null };
  }
  throw upstreamUnreadableError(url, resp.status, ct, trimmed);
}

async function readUpstreamJson(resp, url) {
  const ct = String(resp.headers.get('content-type') || '').toLowerCase();
  const text = await resp.text();
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`上游返回了空响应体（HTTP ${resp.status}，请求地址：${safeUrl(url)}）`);
  try {
    return JSON.parse(trimmed);
  } catch {
    if (ct.includes('html') || isHtmlText(trimmed)) throw htmlMismatchError(url, resp.status, ct, trimmed);
    throw upstreamUnreadableError(url, resp.status, ct, trimmed);
  }
}

// ---------------------------------------------------------------------------
// Store (data/store.json)
// ---------------------------------------------------------------------------

const EMPTY_STORE = () => ({ _rev: 0, settings: {}, providers: [], conversations: [], assistants: [], memoryEntries: [], profileFields: [] });

let storeRev = 0;
function bumpStoreRev(cur) {
  const next = Math.max(Date.now(), Number(storeRev) + 1, Number(cur || 0) + 1);
  storeRev = next;
  return next;
}

async function loadStore() {
  try {
    const raw = await fsp.readFile(STORE_FILE, 'utf8');
    const j = JSON.parse(raw);
    const rev = Number(j && j._rev) || 0;
    if (rev > storeRev) storeRev = rev;
    return {
      _rev: rev,
      settings: j && typeof j.settings === 'object' && j.settings ? j.settings : {},
      providers: Array.isArray(j && j.providers) ? j.providers : [],
      conversations: Array.isArray(j && j.conversations) ? j.conversations : [],
      assistants: Array.isArray(j && j.assistants) ? j.assistants : [],
      memoryEntries: Array.isArray(j && j.memoryEntries) ? j.memoryEntries : [],
      profileFields: Array.isArray(j && j.profileFields) ? j.profileFields : [],
    };
  } catch {
    return EMPTY_STORE();
  }
}

function cleanHeaders(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (!k || typeof v !== 'string') continue;
    const key = String(k).trim();
    if (!key) continue;
    out[key] = v;
  }
  return out;
}

let writeChain = Promise.resolve();

async function writeStoreFile(data) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmp, STORE_FILE);
}

function enqueueStoreWrite(fn) {
  // Serialize writes so rapid saves never interleave. A failed write must not
  // poison the chain and block every later save.
  const task = writeChain.catch(() => {}).then(fn);
  writeChain = task.catch((err) => {
    console.error('[store] write failed:', err.message);
  });
  return task;
}

function saveStore(data) {
  return enqueueStoreWrite(async () => {
    data._rev = bumpStoreRev(data && data._rev);
    await writeStoreFile(data);
    broadcastEvent('store', { _rev: data._rev });
    return data._rev;
  });
}

// Optimistic concurrency: only overwrite when the caller's base revision still
// matches the file on disk. Concurrent edits get a conflict response instead of
// silently replacing the other device's messages; the client then 3-way merges.
function saveStoreIfRev(data, baseRev, deviceId) {
  return enqueueStoreWrite(async () => {
    const current = await loadStore();
    const lock = activeLockInfo();
    // While another device owns the generation lock, refuse its store writes so
    // a stale/second device can never clobber an in-flight conversation.
    if (lock && deviceId && String(deviceId) !== String(lock.deviceId)) {
      return { locked: true, lock };
    }
    if (Number(baseRev) !== Number(current._rev)) {
      return { conflict: true, current };
    }
    data._rev = bumpStoreRev(current._rev);
    await writeStoreFile(data);
    broadcastEvent('store', { _rev: data._rev });
    return { ok: true, _rev: data._rev };
  });
}

// ---------------------------------------------------------------------------
// Live multi-device sync: generation lock + SSE push
// ---------------------------------------------------------------------------
// One device owns a generation lock at a time. The owner sends + streams; every
// other device receives the new messages immediately over SSE, shows the
// "generating" state, and cannot send until the lock is released. This prevents
// two devices from racing on the same shared store instead of merging after.
const LOCK_TTL = 10 * 60 * 1000; // safety net if a browser crashes mid-generation
let activeLock = null;
const sseClients = new Set();

function activeLockInfo() {
  if (activeLock && Number(activeLock.expiresAt) > Date.now()) return activeLock;
  if (activeLock) {
    activeLock = null;
    broadcastEvent('lock', { lock: null });
  }
  return null;
}

function broadcastEvent(event, data) {
  if (!sseClients.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of [...sseClients]) {
    try { client.res.write(payload); }
    catch { sseClients.delete(client); }
  }
}

function handleEvents(req, res, url) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const deviceId = url.searchParams.get('deviceId') || '';
  const client = { res, deviceId };
  sseClients.add(client);
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); }
    catch { clearInterval(heartbeat); sseClients.delete(client); }
  }, 15000);
  // Send the current lock state on connect so a newly opened device is in sync.
  try { res.write(`event: lock\ndata: ${JSON.stringify({ lock: activeLockInfo() })}\n\n`); }
  catch {}
  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
}

async function handleLock(req, res) {
  const body = await readJsonBody(req);
  const deviceId = body && body.deviceId ? String(body.deviceId) : '';
  const convId = body && body.convId != null ? String(body.convId) : '';
  if (!deviceId) return sendJson(res, 400, { error: 'deviceId required' });
  const existing = activeLockInfo();
  if (existing && String(existing.deviceId) !== deviceId) {
    return sendJson(res, 423, { ok: false, error: 'locked', lock: existing });
  }
  activeLock = {
    deviceId,
    convId,
    startedAt: existing ? existing.startedAt : Date.now(),
    expiresAt: Date.now() + LOCK_TTL,
  };
  broadcastEvent('lock', { lock: activeLock });
  return sendJson(res, 200, { ok: true, lock: activeLock });
}

async function handleUnlock(req, res) {
  const body = await readJsonBody(req);
  const deviceId = body && body.deviceId ? String(body.deviceId) : '';
  const current = activeLockInfo();
  if (current && (!deviceId || String(current.deviceId) === deviceId)) {
    activeLock = null;
    broadcastEvent('lock', { lock: null });
  }
  return sendJson(res, 200, { ok: true });
}

// ---------------------------------------------------------------------------
// Simple single-user password gate
// ---------------------------------------------------------------------------
// Optional access password. When set (UI: settings.auth.json, or the
// KELIVO_PASSWORD environment variable) every /api call except the auth
// endpoints requires a valid `kelivo_auth` cookie. A successful login issues a
// 10-year HttpOnly cookie, so a device only asks for the password once.

const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const AUTH_COOKIE = 'kelivo_auth';
const AUTH_COOKIE_MAX_AGE = 315360000; // 10 years
const ENV_PASSWORD = String(process.env.KELIVO_PASSWORD || '');

let authCache = null;

async function loadAuth() {
  if (authCache) return authCache;
  try {
    const raw = await fsp.readFile(AUTH_FILE, 'utf8');
    const j = JSON.parse(raw);
    authCache = {
      salt: j && typeof j.salt === 'string' ? j.salt : '',
      hash: j && typeof j.hash === 'string' ? j.hash : '',
      secret: j && typeof j.secret === 'string' ? j.secret : '',
    };
  } catch {
    authCache = { salt: '', hash: '', secret: '' };
  }
  return authCache;
}

async function saveAuth(a) {
  authCache = a;
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${AUTH_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(a, null, 2), 'utf8');
  await fsp.rename(tmp, AUTH_FILE);
}

function scryptPassword(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(String(saltHex), 'hex'), 32).toString('hex');
}

function timingSafeHexEqual(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function authEnabled(a) {
  return !!ENV_PASSWORD || !!(a && a.hash);
}

// In env-password mode the signing secret is derived from the env value, so no
// secret file is needed and changing KELIVO_PASSWORD invalidates old cookies.
function authSecret(a) {
  if (ENV_PASSWORD) {
    return crypto.createHash('sha256').update('kelivo-auth-env-v1:' + ENV_PASSWORD).digest('hex');
  }
  return (a && a.secret) || '';
}

function authToken(secret) {
  return crypto.createHmac('sha256', String(secret)).update('kelivo-auth-v1').digest('hex');
}

function authCheckPassword(a, password) {
  const pw = String(password || '');
  if (!pw) return false;
  if (ENV_PASSWORD) {
    const x = crypto.createHash('sha256').update(pw).digest();
    const y = crypto.createHash('sha256').update(ENV_PASSWORD).digest();
    if (crypto.timingSafeEqual(x, y)) return true;
  }
  if (a && a.hash && a.salt) {
    return timingSafeHexEqual(scryptPassword(pw, a.salt), a.hash);
  }
  return false;
}

function parseCookies(req) {
  const out = {};
  const raw = String((req && req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function authCookieHeader(req, token, clear) {
  const parts = [
    `${AUTH_COOKIE}=${clear ? '' : encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${clear ? 0 : AUTH_COOKIE_MAX_AGE}`,
  ];
  // Only mark Secure when the request came through HTTPS (reverse proxy);
  // plain LAN HTTP would otherwise drop the cookie.
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') parts.push('Secure');
  return parts.join('; ');
}

function isAuthenticated(req, a) {
  if (!authEnabled(a)) return true;
  const secret = authSecret(a);
  if (!secret) return false;
  const token = parseCookies(req)[AUTH_COOKIE] || '';
  if (!token) return false;
  return timingSafeHexEqual(token, authToken(secret));
}

async function handleAuthStatus(req, res) {
  const a = await loadAuth();
  return sendJson(res, 200, {
    enabled: authEnabled(a),
    authenticated: isAuthenticated(req, a),
    source: ENV_PASSWORD ? 'env' : a.hash ? 'settings' : 'none',
  });
}

async function handleAuthLogin(req, res) {
  const a = await loadAuth();
  if (!authEnabled(a)) return sendJson(res, 200, { ok: true, enabled: false });
  const body = await readJsonBody(req);
  const password = body && typeof body.password === 'string' ? body.password : '';
  if (!password) return sendJson(res, 400, { ok: false, error: '请输入密码' });
  if (!authCheckPassword(a, password)) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return sendJson(res, 401, { ok: false, error: '密码不正确' });
  }
  if (!ENV_PASSWORD && !a.secret) {
    a.secret = crypto.randomBytes(32).toString('hex');
    await saveAuth(a);
  }
  res.setHeader('Set-Cookie', authCookieHeader(req, authToken(authSecret(a)), false));
  return sendJson(res, 200, { ok: true });
}

async function handleAuthSetPassword(req, res) {
  if (ENV_PASSWORD) {
    return sendJson(res, 403, { ok: false, error: '访问密码由服务器环境变量 KELIVO_PASSWORD 管理，无法在网页中修改' });
  }
  const a = await loadAuth();
  if (a.hash && !isAuthenticated(req, a)) {
    return sendJson(res, 401, { ok: false, error: '请先登录' });
  }
  const body = await readJsonBody(req);
  const newPassword = body && typeof body.newPassword === 'string' ? body.newPassword : '';
  if (!newPassword) {
    // Turn protection off.
    await saveAuth({ salt: '', hash: '', secret: '' });
    res.setHeader('Set-Cookie', authCookieHeader(req, '', true));
    return sendJson(res, 200, { ok: true, enabled: false });
  }
  if (newPassword.length < 4) return sendJson(res, 400, { ok: false, error: '密码至少需要 4 个字符' });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = scryptPassword(newPassword, salt);
  const secret = crypto.randomBytes(32).toString('hex');
  await saveAuth({ salt, hash, secret });
  // Rotate the signing secret and re-issue this device's cookie: other devices
  // must log in again with the new password, this one stays signed in.
  res.setHeader('Set-Cookie', authCookieHeader(req, authToken(authSecret({ secret })), false));
  return sendJson(res, 200, { ok: true, enabled: true });
}

async function handleAuthLogout(req, res) {
  res.setHeader('Set-Cookie', authCookieHeader(req, '', true));
  return sendJson(res, 200, { ok: true });
}

// ---------------------------------------------------------------------------
// /api/models
// ---------------------------------------------------------------------------

export async function fetchModelIds(p) {
  const type = p.type || 'openai';
  if (type === 'anthropic') {
    const base = anthropicBase(p);
    const url = `${base}/models?limit=1000`;
    const r = await fetch(url, {
      headers: { 'x-api-key': p.apiKey || '', 'anthropic-version': '2023-06-01' },
    });
    if (!r.ok) throw new Error(upstreamError(r.status, await r.text()));
    const j = await readUpstreamJson(r, url);
    return (j.data || []).map((m) => m && m.id).filter(Boolean);
  }
  if (type === 'gemini') {
    const base = geminiBase(p);
    const url = `${base}/models?key=${encodeURIComponent(p.apiKey || '')}&pageSize=1000`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(upstreamError(r.status, await r.text()));
    const j = await readUpstreamJson(r, url);
    return (j.models || []).map((m) => String((m && m.name) || '').replace(/^models\//, '')).filter(Boolean);
  }
  // OpenAI-compatible
  const { models } = openAiUrls(p);
  const headers = {};
  if (p.apiKey) headers.Authorization = `Bearer ${p.apiKey}`;
  const r = await fetch(models, { headers });
  if (!r.ok) throw new Error(upstreamError(r.status, await r.text()));
  const j = await readUpstreamJson(r, models);
  const arr = Array.isArray(j) ? j : j.data || j.models || [];
  return arr
    .map((m) => (typeof m === 'string' ? m : m.id || m.name || m.model))
    .filter(Boolean)
    .map(String);
}

async function handleModels(req, res) {
  const { provider } = await readJsonBody(req);
  if (!provider || typeof provider !== 'object') return sendJson(res, 400, { error: '缺少 provider 配置' });
  try {
    const models = await fetchModelIds(provider);
    sendJson(res, 200, { models });
  } catch (err) {
    sendJson(res, 502, { error: String((err && err.message) || err) });
  }
}

// ---------------------------------------------------------------------------
// /api/chat  → unified SSE stream:
//   {"type":"delta","text":"..."}      assistant text
//   {"type":"reasoning","text":"..."}  thinking / reasoning text
//   {"type":"usage","prompt_tokens":n,"completion_tokens":n,"cached_tokens":n,"cache_write_tokens":n,"reasoning_tokens":n}
//   {"type":"error","message":"..."}
//   {"type":"done"}
// ---------------------------------------------------------------------------

function normalizeMessages(messages) {
  const out = [];
  for (const m of messages || []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const content = typeof m.content === 'string' ? m.content : '';
    const serverToolCalls =
      m.role === 'assistant' && Array.isArray(m.server_tool_calls) && m.server_tool_calls.length
        ? m.server_tool_calls
        : null;
    const images =
      m.role === 'user' && Array.isArray(m._images)
        ? m._images.filter((i) => i && typeof i.data === 'string' && i.data && /^image\//.test(String(i.mime || '')))
        : [];
    if (!content && !images.length && !serverToolCalls) continue;
    const item = { role: m.role, content, images };
    if (serverToolCalls) item.server_tool_calls = serverToolCalls;
    out.push(item);
  }
  return out;
}

// ---- multimodal message builders (per protocol) ----------------------------

function toOpenAiMessage(m) {
  const base = { role: m.role, content: m.content };
  // DeepSeek server-tool history (read_link signatures etc.) must be echoed
  // back verbatim on later turns so previously read pages stay in context.
  if (m.role === 'assistant' && Array.isArray(m.server_tool_calls) && m.server_tool_calls.length) {
    base.server_tool_calls = m.server_tool_calls;
  }
  if (!m.images || !m.images.length) return base;
  const parts = [];
  if (m.content) parts.push({ type: 'text', text: m.content });
  for (const img of m.images) {
    parts.push({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.data}` } });
  }
  return { ...base, content: parts };
}

function toAnthropicMessage(m) {
  if (!m.images || !m.images.length) return { role: m.role, content: m.content };
  const blocks = [];
  for (const img of m.images) {
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } });
  }
  if (m.content) blocks.push({ type: 'text', text: m.content });
  return { role: m.role, content: blocks };
}

function toGeminiParts(m) {
  const parts = [];
  for (const img of m.images || []) {
    parts.push({ inlineData: { mimeType: img.mime, data: img.data } });
  }
  if (m.content) parts.push({ text: m.content });
  return parts;
}

function toGeminiContents(msgs) {
  return msgs.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toGeminiParts(m) }));
}

// ---- usage normalisation (all providers → one shape) -----------------------
function numOrUndef(v) {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

// OpenAI: prompt_tokens already includes cached tokens; completion_tokens
// includes reasoning tokens when the provider reports them.
function emitOpenAiUsage(u, write) {
  if (!u || typeof u !== 'object') return;
  const prompt = numOrUndef(u.prompt_tokens);
  const completion = numOrUndef(u.completion_tokens);
  const cached = numOrUndef(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? numOrUndef(u.cached_tokens);
  const reasoning =
    numOrUndef(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) ?? numOrUndef(u.reasoning_tokens);
  const ev = { type: 'usage' };
  if (prompt !== undefined) ev.prompt_tokens = prompt;
  if (completion !== undefined) ev.completion_tokens = completion;
  if (cached !== undefined) ev.cached_tokens = cached;
  if (reasoning !== undefined) ev.reasoning_tokens = reasoning;
  const total = numOrUndef(u.total_tokens);
  if (total !== undefined) ev.total_tokens = total;
  if (Object.keys(ev).length > 1) write(ev);
}

// Anthropic reports input_tokens without the cache buckets, so fold them into
// prompt_tokens (OpenAI semantics). Streams emit partial updates: merge them.
function anthropicUsage(u, state) {
  if (!u || typeof u !== 'object') return;
  const input = numOrUndef(u.input_tokens);
  const output = numOrUndef(u.output_tokens);
  const read = numOrUndef(u.cache_read_input_tokens);
  const writeTok = numOrUndef(u.cache_creation_input_tokens);
  if (input !== undefined) state.input = input;
  if (output !== undefined) state.output = output;
  if (read !== undefined) state.cached = read;
  if (writeTok !== undefined) state.cacheWrite = writeTok;
}

function emitAnthropicUsage(state, write) {
  if (state.input === undefined && state.output === undefined) return;
  const prompt = (state.input || 0) + (state.cached || 0) + (state.cacheWrite || 0);
  const ev = { type: 'usage', prompt_tokens: prompt };
  if (state.output !== undefined) ev.completion_tokens = state.output;
  ev.cached_tokens = state.cached || 0;
  ev.cache_write_tokens = state.cacheWrite || 0;
  write(ev);
}

// Gemini: promptTokenCount includes cached content; candidatesTokenCount may or
// may not include thoughts, while totalTokenCount always covers everything.
function emitGeminiUsage(meta, write) {
  if (!meta || typeof meta !== 'object') return;
  const prompt = numOrUndef(meta.promptTokenCount);
  const candidates = numOrUndef(meta.candidatesTokenCount);
  const thoughts = numOrUndef(meta.thoughtsTokenCount) ?? 0;
  const total = numOrUndef(meta.totalTokenCount);
  if (prompt === undefined && candidates === undefined && total === undefined) return;
  let completion = candidates;
  if (prompt !== undefined && total !== undefined) {
    completion = Math.max(candidates || 0, total - prompt);
  } else if (completion === undefined) {
    completion = thoughts;
  }
  const ev = { type: 'usage' };
  if (prompt !== undefined) ev.prompt_tokens = prompt;
  ev.completion_tokens = completion;
  const cached = numOrUndef(meta.cachedContentTokenCount);
  if (cached !== undefined) ev.cached_tokens = cached;
  if (thoughts > 0) ev.reasoning_tokens = thoughts;
  write(ev);
}

function emitOpenAiMessage(d, write) {
  if (!d) return;
  const r = d.reasoning_content != null ? d.reasoning_content : d.reasoning;
  if (typeof r === 'string' && r) write({ type: 'reasoning', text: r });
  if (typeof d.content === 'string' && d.content) {
    write({ type: 'delta', text: d.content });
  } else if (Array.isArray(d.content)) {
    for (const part of d.content) {
      if (part && typeof part.text === 'string' && part.text) write({ type: 'delta', text: part.text });
    }
  }
}

export async function streamOpenAI(payload, write, signal) {
  const { provider, model, messages, system, temperature, maxTokens, topP } = payload;
  const { chat } = openAiUrls(provider);
  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  Object.assign(headers, cleanHeaders(payload.customHeaders));
  const custom = payload.customBody && typeof payload.customBody === 'object' ? payload.customBody : null;

  const msgs = [];
  if (system) msgs.push({ role: 'system', content: String(system) });
  msgs.push(...normalizeMessages(messages).map(toOpenAiMessage));

  const baseBody = { model, messages: msgs, stream: true };
  if (typeof temperature === 'number' && Number.isFinite(temperature)) baseBody.temperature = temperature;
  if (typeof topP === 'number' && Number.isFinite(topP)) baseBody.top_p = topP;
  if (Number(maxTokens) > 0) baseBody.max_tokens = Number(maxTokens);
  if (custom) Object.assign(baseBody, custom);

  const post = (body) => fetch(chat, { method: 'POST', headers, body: JSON.stringify(body), signal });

  let sawOutput = false;
  let finishReason = '';
  const out = (ev) => {
    if (ev && (ev.type === 'delta' || ev.type === 'reasoning') && ev.text) sawOutput = true;
    write(ev);
  };
  const handleChunk = (j) => {
    if (j && j.error) {
      const msg = (j.error && j.error.message) || (typeof j.error === 'string' ? j.error : 'Upstream error');
      throw new Error(msg);
    }
    const choice = j && j.choices && j.choices[0];
    if (choice && choice.finish_reason) finishReason = String(choice.finish_reason);
    emitOpenAiMessage(choice && (choice.delta || choice.message), out);
    if (j && j.usage && typeof j.usage === 'object') emitOpenAiUsage(j.usage, out);
  };
  const ensureOutput = () => {
    if (sawOutput) return;
    const why = finishReason && finishReason !== 'stop' ? `finish_reason=${finishReason}` : '';
    throw emptyReplyError(why);
  };

  // Non-streaming mode (assistant "流式输出" turned off)
  if (payload.stream === false) {
    const body = Object.assign({}, baseBody, { stream: false });
    delete body.stream_options;
    const resp = await post(body);
    if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
    const j = await readUpstreamJson(resp, chat);
    handleChunk(j);
    ensureOutput();
    return;
  }

  let resp = await post({ ...baseBody, stream: true, stream_options: { include_usage: true } });
  if (!resp.ok) {
    const text = await resp.text();
    // Some relays reject stream_options — retry without it.
    if (resp.status === 400 && /stream_options/i.test(text)) {
      resp = await post({ ...baseBody, stream: true });
      if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
    } else {
      throw new Error(upstreamError(resp.status, text));
    }
  }

  const up = await openUpstreamStream(resp, chat);
  if (up.json) {
    handleChunk(up.json);
  } else {
    for await (const data of up.sse) {
      if (data === '[DONE]') break;
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      handleChunk(j);
    }
  }
  ensureOutput();
}

export async function streamAnthropic(payload, write, signal) {
  const { provider, model, messages, system, temperature, maxTokens, topP } = payload;
  const base = anthropicBase(provider);
  const msgs = normalizeMessages(messages).map(toAnthropicMessage);
  if (!msgs.length) throw new Error('没有可发送的消息');

  const body = {
    model,
    max_tokens: Math.max(Number(maxTokens) || 4096, 1024),
    messages: msgs,
    stream: payload.stream !== false,
  };
  if (system) body.system = String(system);
  if (typeof temperature === 'number' && Number.isFinite(temperature)) {
    body.temperature = Math.min(1, Math.max(0, temperature));
  }
  if (typeof topP === 'number' && Number.isFinite(topP)) {
    body.top_p = Math.min(1, Math.max(0, topP));
  }

  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': provider.apiKey || '',
    'anthropic-version': '2023-06-01',
  };
  Object.assign(headers, cleanHeaders(payload.customHeaders));

  let sawOutput = false;
  const out = (ev) => {
    if (ev && (ev.type === 'delta' || ev.type === 'reasoning') && ev.text) sawOutput = true;
    write(ev);
  };
  const url = `${base}/messages`;
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));

  const handlePayload = (j) => {
    if (j.type === 'error') throw new Error((j.error && j.error.message) || 'Anthropic 返回错误');
    for (const block of j.content || []) {
      if (block.type === 'text' && block.text) out({ type: 'delta', text: block.text });
      else if (block.type === 'thinking' && block.thinking) out({ type: 'reasoning', text: block.thinking });
    }
    if (j.usage) {
      const u = {};
      anthropicUsage(j.usage, u);
      emitAnthropicUsage(u, out);
    }
  };

  if (payload.stream === false) {
    const j = await readUpstreamJson(resp, url);
    handlePayload(j);
    if (!sawOutput) throw emptyReplyError();
    return;
  }

  const up = await openUpstreamStream(resp, url);
  if (up.json) {
    handlePayload(up.json);
    if (!sawOutput) throw emptyReplyError();
    return;
  }
  const acc = {};
  for await (const data of up.sse) {
    let j;
    try {
      j = JSON.parse(data);
    } catch {
      continue;
    }
    if (j.type === 'error') {
      throw new Error((j.error && j.error.message) || 'Anthropic error');
    }
    if (j.type === 'message_start' && j.message && j.message.usage) {
      anthropicUsage(j.message.usage, acc);
      emitAnthropicUsage(acc, out);
    }
    if (j.type === 'content_block_delta' && j.delta) {
      if (j.delta.type === 'text_delta' && j.delta.text) out({ type: 'delta', text: j.delta.text });
      else if (j.delta.type === 'thinking_delta' && j.delta.thinking) {
        out({ type: 'reasoning', text: j.delta.thinking });
      }
    }
    if (j.type === 'message_delta' && j.usage) {
      anthropicUsage(j.usage, acc);
      emitAnthropicUsage(acc, out);
    }
    if (j.type === 'message_stop') break;
  }
  if (!sawOutput) throw emptyReplyError();
}

export async function streamGemini(payload, write, signal) {
  const { provider, model, messages, system, temperature, maxTokens, topP } = payload;
  const base = geminiBase(provider);
  const msgs = normalizeMessages(messages);
  if (!msgs.length) throw new Error('没有可发送的消息');

  const contents = toGeminiContents(msgs);
  const generationConfig = {};
  if (typeof temperature === 'number' && Number.isFinite(temperature)) generationConfig.temperature = temperature;
  if (typeof topP === 'number' && Number.isFinite(topP)) generationConfig.topP = topP;
  if (Number(maxTokens) > 0) generationConfig.maxOutputTokens = Number(maxTokens);

  const body = { contents, generationConfig };
  if (system) body.systemInstruction = { parts: [{ text: String(system) }] };

  const headers = { 'Content-Type': 'application/json' };
  Object.assign(headers, cleanHeaders(payload.customHeaders));
  const key = encodeURIComponent(provider.apiKey || '');

  let sawOutput = false;
  const out = (ev) => {
    if (ev && (ev.type === 'delta' || ev.type === 'reasoning') && ev.text) sawOutput = true;
    write(ev);
  };
  const handleParts = (parts) => {
    for (const part of parts || []) {
      if (!part || typeof part.text !== 'string' || !part.text) continue;
      if (part.thought) out({ type: 'reasoning', text: part.text });
      else out({ type: 'delta', text: part.text });
    }
  };
  const handlePayload = (j) => {
    if (j && j.error) throw new Error(j.error.message || 'Gemini 返回错误');
    const cand = j && j.candidates && j.candidates[0];
    if (cand && cand.content && Array.isArray(cand.content.parts)) handleParts(cand.content.parts);
    if (j && j.usageMetadata) emitGeminiUsage(j.usageMetadata, out);
  };

  if (payload.stream === false) {
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${key}`;
    const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
    const j = await readUpstreamJson(resp, url);
    handlePayload(j);
    if (!sawOutput) throw emptyReplyError();
    return;
  }

  const url = `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${key}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));

  const up = await openUpstreamStream(resp, url);
  if (up.json) {
    handlePayload(up.json);
  } else {
    for await (const data of up.sse) {
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      handlePayload(j);
    }
  }
  if (!sawOutput) throw emptyReplyError();
}

// ---------------------------------------------------------------------------
// Web Search / Web Fetch capable chat runners (used when either tool is on)
// ---------------------------------------------------------------------------

const MAX_TOOL_ROUNDS = 8;

export function planIsActive(plan) {
  return !!(plan && (plan.search || plan.fetch || plan.memory || plan.image));
}

function usageAdd(totals, ev) {
  if (!ev) return;
  for (const k of ['prompt_tokens', 'completion_tokens', 'cached_tokens', 'cache_write_tokens', 'reasoning_tokens', 'total_tokens']) {
    if (ev[k] != null && Number.isFinite(Number(ev[k]))) totals[k] = (totals[k] || 0) + Math.round(Number(ev[k]));
  }
}

function emitUsageTotals(write, totals) {
  if (!Object.keys(totals).length) return;
  write({ type: 'usage', ...totals });
}

async function executeToolForLoop(plan, write, callId, name, rawArgs, signal) {
  let args = rawArgs;
  if (typeof args === 'string') {
    try { args = JSON.parse(args || '{}'); } catch { args = {}; }
  }
  if (!args || typeof args !== 'object') args = {};
  const memory = isMemoryToolName(name);
  const image = isImageToolName(name);
  const tool = memory ? plan && plan.memory : image ? plan && plan.image : name === SEARCH_TOOL_NAME ? plan.search : name === FETCH_TOOL_NAME ? plan.fetch : null;
  const input = memory
    ? {
      id: String(args.id || args.entry_id || ''),
      entry_id: String(args.entry_id || ''),
      action: String(args.action || ''),
      query: String(args.query || ''),
      content: String(args.content || ''),
      type: String(args.type || ''),
      scope: String(args.scope || ''),
      include_archived: args.include_archived === true,
      limit: Number.isFinite(Number(args.limit)) ? Number(args.limit) : null,
      offset: Number.isFinite(Number(args.offset)) ? Number(args.offset) : null,
      conversation_id: String(args.conversation_id || ''),
      fields: Array.isArray(args.fields)
        ? args.fields.map((f) => ({ key: String((f && f.key) || ''), value: String((f && f.value) || '') }))
        : [],
    }
    : image
      ? { image_id: String(args.image_id || args.path || '') }
      : name === SEARCH_TOOL_NAME
        ? { query: String(args.query == null ? '' : args.query) }
        : {
          url: String(args.url == null ? '' : args.url),
          method: String(args.method || 'GET'),
          max_length: Number.isFinite(Number(args.max_length)) ? Number(args.max_length) : null,
          start_index: Number.isFinite(Number(args.start_index)) ? Math.max(0, Math.floor(Number(args.start_index))) : 0,
          raw: args.raw === true,
        };
  write({ type: 'tool_start', id: callId, name, via: tool ? tool.via : '', label: tool ? tool.label : '', input });
  let res;
  try {
    if (memory) res = await plan.memory.run(name, args, signal);
    else if (image) {
      if (!tool) {
        const msg = 'view_image is not enabled for this conversation';
        res = { ok: false, error: msg, content: JSON.stringify({ type: 'tool_error', error: 'tool_disabled', tool: name, message: msg }) };
      } else {
        res = await tool.run(args);
      }
    } else {
      res = await executeWebTool(plan, name, args, signal);
    }
  } catch (err) {
    const msg = String((err && err.message) || err);
    res = { ok: false, error: msg, content: JSON.stringify({ type: 'tool_error', error: 'tool_failed', tool: name, message: msg }) };
  }
  const ev = { type: 'tool_end', id: callId, name, ok: !!res.ok, summary: res.summary || '', error: res.error || '' };
  if (res.action) ev.action = res.action;
  if (res.items) ev.items = res.items;
  if (res.itemCount != null) ev.itemCount = res.itemCount;
  if (res.title) ev.title = res.title;
  if (res.url) ev.url = res.url;
  if (res.totalLength != null) ev.totalLength = res.totalLength;
  if (res.imageId) ev.imageId = res.imageId;
  write(ev);
  if (memory && res.ok && res.changed) {
    write({
      type: 'memory_changed',
      action: res.action || '',
      entry: res.entry || null,
      archivedEntry: res.archivedEntry || null,
      archivedId: res.archivedId || '',
      deletedId: res.deletedId || '',
      profileUpdated: res.profileUpdated || [],
      profileCleared: res.profileCleared || [],
      legacy: res.legacy || null,
    });
  }
  return { content: String(res.content || ''), images: Array.isArray(res.images) ? res.images : [] };
}

function withCitationsPrompt(system, plan) {
  const raw = system ? String(system) : '';
  if (!plan || !needsSearchSystemPrompt(plan)) return raw;
  if (raw.includes('<citations>')) return raw;
  return [raw, SEARCH_SYSTEM_PROMPT].filter(Boolean).join('\n\n');
}

function withToolSystemPrompt(system, plan) {
  // The native app injects the memory rules itself; the proxy only adds the
  // search citation contract when a local search_web tool is active.
  return withCitationsPrompt(system, plan);
}

// ---------------------------------------------------------------------------
// DeepSeek server-side web tools (deepseek_web_search / deepseek_read_url)
//
// Declared in `tools`, executed inside DeepSeek's API. Chat Completions streams
// their progress through choice.server_tool_event and sends the final
// server_tool_calls + annotations on the last delta. Translate them into the
// same tool_start/tool_end cards used for local function tools, plus an
// `annotations` event the frontend uses to render inline citations.
// ---------------------------------------------------------------------------

function deepSeekServerToolName(call) {
  const type = String((call && call.type) || '');
  if (type === 'deepseek_web_search' || type === 'deepseek_read_url') return type;
  const kind = String((call && call.kind) || '');
  if (kind === 'read_link') return 'deepseek_read_url';
  return 'deepseek_web_search';
}

function deepSeekServerToolInput(call) {
  const action = call && call.action && typeof call.action === 'object' ? call.action : {};
  const type = String(action.type || '');
  if (type === 'search' || Array.isArray(action.queries)) {
    const queries = Array.isArray(action.queries) ? action.queries.map((q) => String(q || '')).filter(Boolean) : [];
    return { action: 'search', query: queries.join(' · ') };
  }
  if (type === 'read_link') return { action: 'read_link', url: String(action.url || (call && call.page && call.page.url) || '') };
  if (type === 'open_page') return { action: 'open_page', url: String(action.url || (call && call.page && call.page.url) || '') };
  if (type === 'find_in_page') return { action: 'find_in_page', url: String(action.url || ''), pattern: String(action.pattern || '') };
  if (type === 'image_search' || type === 'deep_image_search') return { action: type, query: '' };
  if (type) return { action: type, url: String(action.url || '') };
  return { action: String((call && call.kind) || 'search'), url: String((call && call.page && call.page.url) || '') };
}

function deepSeekServerToolInfo(call) {
  const name = deepSeekServerToolName(call);
  const kind = String((call && call.kind) || '');
  let label = 'DeepSeek 联网搜索';
  if (name === 'deepseek_read_url') label = 'DeepSeek 阅读链接';
  else if (kind === 'deep_search' || kind === 'deep_image_search') label = 'DeepSeek 深度搜索';
  return { name, label, input: deepSeekServerToolInput(call), started: false };
}

function newDeepSeekServerState() {
  return { tools: new Map(), ended: new Set() };
}

function emitDeepSeekServerToolStart(call, write, state) {
  if (!call || !call.id) return;
  const id = String(call.id);
  let info = state.tools.get(id);
  if (!info) {
    info = deepSeekServerToolInfo(call);
    state.tools.set(id, info);
  }
  if (info.started) return;
  info.started = true;
  write({ type: 'tool_start', id, name: info.name, via: 'cloud', label: info.label, input: info.input });
}

function emitDeepSeekServerToolEnd(call, write, state) {
  if (!call || !call.id) return;
  const id = String(call.id);
  if (state.ended.has(id)) return;
  let info = state.tools.get(id);
  if (!info) {
    info = deepSeekServerToolInfo(call);
    state.tools.set(id, info);
  }
  if (!info.started) {
    info.started = true;
    write({ type: 'tool_start', id, name: info.name, via: 'cloud', label: info.label, input: info.input });
  }
  state.ended.add(id);
  const status = String(call.status || (call.error ? 'failed' : 'completed'));
  const ok = status !== 'failed' && !call.error;
  const ev = { type: 'tool_end', id, name: info.name, ok, summary: '', error: '' };
  const sources = Array.isArray(call.sources) ? call.sources : [];
  if (!ok) {
    const err = call.error && (call.error.code || call.error.message) ? String(call.error.code || call.error.message) : '调用失败';
    ev.error = err;
    ev.summary = err;
  } else if (sources.length) {
    const items = sources.map((src, i) => ({
      index: i + 1,
      id: `${id}_${i}`,
      title: String((src && (src.title || src.url)) || ''),
      url: String((src && src.url) || ''),
      text: String((src && src.snippet) || ''),
    }));
    ev.items = items;
    ev.itemCount = items.length;
    ev.summary = `${items.length} 条来源`;
  } else if (call.page && (call.page.url || call.page.title)) {
    ev.title = String(call.page.title || '');
    ev.url = String(call.page.url || '');
    ev.summary = call.page.title ? String(call.page.title).slice(0, 120) : '已读取';
  } else {
    ev.summary = '完成';
  }
  if (!ev.url && info.input && info.input.url) ev.url = info.input.url;
  write(ev);
}

function handleDeepSeekServerEvent(ev, write, state) {
  if (!ev || typeof ev !== 'object') return;
  const call = ev.call;
  if (!call || !call.id) return;
  if (ev.type === 'call_started') emitDeepSeekServerToolStart(call, write, state);
  else if (ev.type === 'call_completed') {
    emitDeepSeekServerToolStart(call, write, state);
    emitDeepSeekServerToolEnd(call, write, state);
  }
}

function emitDeepSeekFinalServerTools(list, write, state) {
  let count = 0;
  for (const step of Array.isArray(list) ? list : []) {
    if (!step || !Array.isArray(step.calls)) continue;
    for (const call of step.calls) {
      if (!call || !call.id) continue;
      count++;
      emitDeepSeekServerToolStart(call, write, state);
      emitDeepSeekServerToolEnd(call, write, state);
    }
  }
  return count > 0;
}

function emitDeepSeekAnnotations(anns, write) {
  if (!Array.isArray(anns) || !anns.length) return;
  const clean = anns.filter((a) => a && typeof a === 'object' && (a.url_citation || a.type === 'url_citation'));
  if (clean.length) write({ type: 'annotations', annotations: clean });
}

export async function chatOpenAI(payload, write, signal, plan) {
  const { provider, model } = payload;
  const { chat } = openAiUrls(provider);
  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  Object.assign(headers, cleanHeaders(payload.customHeaders));
  const custom = payload.customBody && typeof payload.customBody === 'object' ? payload.customBody : null;

  const toolPlan = openAiToolPlan(plan);
  const hasFunctionTools = isFunctionToolPlan(plan);
  const sysText = withToolSystemPrompt(payload.system, plan);
  const msgs = [];
  if (sysText) msgs.push({ role: 'system', content: sysText });
  msgs.push(...normalizeMessages(payload.messages).map(toOpenAiMessage));

  const base = { model };
  if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) base.temperature = payload.temperature;
  if (typeof payload.topP === 'number' && Number.isFinite(payload.topP)) base.top_p = payload.topP;
  if (Number(payload.maxTokens) > 0) base.max_tokens = Number(payload.maxTokens);
  if (toolPlan.tools.length) {
    base.tools = toolPlan.tools;
    if (hasFunctionTools) base.tool_choice = 'auto';
  }
  Object.assign(base, toolPlan.bodyExtra);
  if (custom) Object.assign(base, custom);
  if (toolPlan.tools.length && !Array.isArray(base.tools)) base.tools = toolPlan.tools;

  const post = (body) => fetch(chat, { method: 'POST', headers, body: JSON.stringify(body), signal });
  const replayReasoning = /deepseek/i.test(`${provider.baseUrl || ''} ${provider.id || ''} ${provider.name || ''} ${model || ''}`);
  const totals = {};
  const deepSeekState = newDeepSeekServerState();

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const roundUsage = {};
    const innerWrite = (ev) => { if (ev && ev.type === 'usage') usageAdd(roundUsage, ev); else write(ev); };
    let roundContent = '';
    let roundReasoning = '';
    let roundUsedServerTool = false;
    const captureWrite = (ev) => {
      if (!ev) return;
      if (ev.type === 'delta') roundContent += ev.text || '';
      else if (ev.type === 'reasoning') roundReasoning += ev.text || '';
      innerWrite(ev);
    };
    const tcMap = new Map();
    const mergeToolCalls = (list) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const tc = list[i];
        if (!tc || typeof tc !== 'object') continue;
        const idx = Number.isFinite(Number(tc.index)) ? Number(tc.index) : i;
        let entry = tcMap.get(idx);
        if (!entry) { entry = { id: '', name: '', args: '' }; tcMap.set(idx, entry); }
        if (tc.id) entry.id = String(tc.id);
        const fn = tc.function || {};
        if (typeof fn.name === 'string' && fn.name) entry.name += fn.name;
        if (typeof fn.arguments === 'string') entry.args += fn.arguments;
        else if (fn.arguments && typeof fn.arguments === 'object') entry.args += JSON.stringify(fn.arguments);
      }
    };

    const body = { ...base, messages: msgs };
    const handleChunk = (j) => {
      if (j && j.error) {
        const msg = (j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '上游服务返回错误');
        throw new Error(msg);
      }
      const choice = j && j.choices && j.choices[0];
      if (choice && choice.server_tool_event) {
        roundUsedServerTool = true;
        handleDeepSeekServerEvent(choice.server_tool_event, write, deepSeekState);
      }
      const delta = choice && (choice.delta || choice.message);
      emitOpenAiMessage(delta, captureWrite);
      if (delta && Array.isArray(delta.tool_calls)) mergeToolCalls(delta.tool_calls);
      if (delta && Array.isArray(delta.annotations) && delta.annotations.length) {
        roundUsedServerTool = true;
        emitDeepSeekAnnotations(delta.annotations, write);
      }
      if (delta && Array.isArray(delta.server_tool_calls) && delta.server_tool_calls.length) {
        roundUsedServerTool = true;
        write({ type: 'server_tool_state', server_tool_calls: delta.server_tool_calls });
        emitDeepSeekFinalServerTools(delta.server_tool_calls, write, deepSeekState);
      }
      if (j && j.usage && typeof j.usage === 'object') emitOpenAiUsage(j.usage, innerWrite);
    };
    if (payload.stream === false) {
      const resp = await post({ ...body, stream: false });
      if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
      handleChunk(await readUpstreamJson(resp, chat));
    } else {
      let resp = await post({ ...body, stream: true, stream_options: { include_usage: true } });
      if (!resp.ok) {
        const text = await resp.text();
        if (resp.status === 400 && /stream_options/i.test(text)) {
          resp = await post({ ...body, stream: true });
          if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
        } else {
          throw new Error(upstreamError(resp.status, text));
        }
      }
      const up = await openUpstreamStream(resp, chat);
      if (up.json) {
        handleChunk(up.json);
      } else {
        for await (const data of up.sse) {
          if (data === '[DONE]') break;
          let j;
          try { j = JSON.parse(data); } catch { continue; }
          handleChunk(j);
        }
      }
    }
    if (!roundContent && !roundReasoning && tcMap.size === 0 && !roundUsedServerTool) throw emptyReplyError();
    usageAdd(totals, roundUsage);
    emitUsageTotals(write, totals);

    const calls = [...tcMap.entries()].sort((a, b) => a[0] - b[0]).map(([, c], i) => ({
      id: c.id || `call_${crypto.randomUUID().slice(0, 8)}${i}`,
      name: c.name,
      args: c.args || '{}',
    })).filter((c) => c.name);
    if (!calls.length) return;

    const assistantMsg = {
      role: 'assistant',
      content: roundContent || '',
      tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
    };
    if (replayReasoning && roundReasoning) assistantMsg.reasoning_content = roundReasoning;
    msgs.push(assistantMsg);
    for (const c of calls) {
      const result = await executeToolForLoop(plan, write, c.id, c.name, c.args, signal);
      msgs.push({ role: 'tool', tool_call_id: c.id, content: result.content });
      if (result.images.length) {
        const parts = [{ type: 'text', text: `Image returned by view_image (${c.id}):` }];
        for (const img of result.images) {
          parts.push({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.base64}`, detail: 'high' } });
        }
        msgs.push({ role: 'user', content: parts });
      }
    }
  }
  write({ type: 'delta', text: '\n\n（工具调用轮数已达上限，停止继续调用工具。）' });
}

export async function chatAnthropic(payload, write, signal, plan) {
  const { provider, model } = payload;
  const base = anthropicBase(provider);
  const msgs = normalizeMessages(payload.messages).map(toAnthropicMessage);
  if (!msgs.length) throw new Error('没有可发送的消息');
  const toolPlan = anthropicToolPlan(plan);
  const sysText = withToolSystemPrompt(payload.system, plan);

  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': provider.apiKey || '',
    'anthropic-version': '2023-06-01',
  };
  Object.assign(headers, cleanHeaders(payload.customHeaders));
  const totals = { input: 0, output: 0, cached: 0, cacheWrite: 0 };

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const body = {
      model,
      max_tokens: Math.max(Number(payload.maxTokens) || 4096, 1024),
      messages: msgs,
      stream: payload.stream !== false,
    };
    if (sysText) body.system = sysText;
    if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) body.temperature = Math.min(1, Math.max(0, payload.temperature));
    if (typeof payload.topP === 'number' && Number.isFinite(payload.topP)) body.top_p = Math.min(1, Math.max(0, payload.topP));
    if (toolPlan.tools.length) body.tools = toolPlan.tools;

    const url = `${base}/messages`;
    const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));

    const roundUsage = {};
    let roundContent = '';
    let roundThinking = false;
    const calls = [];
    const handleJson = (j) => {
      if (j.type === 'error') throw new Error((j.error && j.error.message) || 'Anthropic 返回错误');
      for (const b of j.content || []) {
        if (!b) continue;
        if (b.type === 'text' && b.text) { write({ type: 'delta', text: b.text }); roundContent += b.text; }
        else if (b.type === 'thinking' && b.thinking) { write({ type: 'reasoning', text: b.thinking }); roundThinking = true; }
        else if (b.type === 'tool_use' && (b.name === SEARCH_TOOL_NAME || b.name === FETCH_TOOL_NAME || isMemoryToolName(b.name) || isImageToolName(b.name))) {
          const id = String(b.id || `toolu_${crypto.randomUUID().slice(0, 8)}`);
          const input = b.input && typeof b.input === 'object' ? b.input : {};
          calls.push({ id, name: b.name, args: input, block: { type: 'tool_use', id, name: b.name, input } });
        }
      }
      if (j.usage) anthropicUsage(j.usage, roundUsage);
    };
    if (payload.stream === false) {
      handleJson(await readUpstreamJson(resp, url));
    } else {
      const blocks = new Map();
      const orderedIdx = [];
      const up = await openUpstreamStream(resp, url);
      if (up.json) {
        handleJson(up.json);
      } else {
      for await (const data of up.sse) {
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.type === 'error') throw new Error((j.error && j.error.message) || 'Anthropic error');
        if (j.type === 'message_start' && j.message && j.message.usage) {
          anthropicUsage(j.message.usage, roundUsage);
        } else if (j.type === 'content_block_start' && j.content_block) {
          const idx = Number(j.index) || 0;
          blocks.set(idx, { type: j.content_block.type, text: '', id: j.content_block.id || '', name: j.content_block.name || '', inputJson: '' });
          orderedIdx.push(idx);
          if (j.content_block.type === 'text' && j.content_block.text) {
            write({ type: 'delta', text: j.content_block.text });
            roundContent += j.content_block.text;
            blocks.get(idx).text += j.content_block.text;
          }
        } else if (j.type === 'content_block_delta' && j.delta) {
          const idx = Number(j.index) || 0;
          const b = blocks.get(idx);
          if (j.delta.type === 'text_delta' && j.delta.text) {
            write({ type: 'delta', text: j.delta.text });
            roundContent += j.delta.text;
            if (b) b.text += j.delta.text;
          } else if (j.delta.type === 'thinking_delta' && j.delta.thinking) {
            write({ type: 'reasoning', text: j.delta.thinking });
            roundThinking = true;
          } else if (j.delta.type === 'input_json_delta' && j.delta.partial_json) {
            if (b) b.inputJson += j.delta.partial_json;
          }
        } else if (j.type === 'message_delta') {
          if (j.usage) anthropicUsage(j.usage, roundUsage);
        } else if (j.type === 'message_stop') {
          break;
        }
      }
      for (const idx of orderedIdx) {
        const b = blocks.get(idx);
        if (!b || b.type !== 'tool_use') continue;
        if (b.name !== SEARCH_TOOL_NAME && b.name !== FETCH_TOOL_NAME && !isMemoryToolName(b.name) && !isImageToolName(b.name)) continue;
        let input = {};
        if (b.inputJson) {
          try { input = JSON.parse(b.inputJson); } catch { input = {}; }
        }
        if (!input || typeof input !== 'object') input = {};
        const id = b.id || `toolu_${crypto.randomUUID().slice(0, 8)}`;
        calls.push({ id, name: b.name, args: input, block: { type: 'tool_use', id, name: b.name, input } });
      }
      }
    }

    if (!roundContent && !roundThinking && !calls.length) throw emptyReplyError();
    if (roundUsage.input !== undefined || roundUsage.output !== undefined) {
      totals.input += Number(roundUsage.input) || 0;
      totals.output += Number(roundUsage.output) || 0;
      totals.cached += Number(roundUsage.cached) || 0;
      totals.cacheWrite += Number(roundUsage.cacheWrite) || 0;
      write({
        type: 'usage',
        prompt_tokens: totals.input + totals.cached + totals.cacheWrite,
        completion_tokens: totals.output,
        cached_tokens: totals.cached,
        cache_write_tokens: totals.cacheWrite,
      });
    }
    if (!calls.length) return;

    const content = [];
    if (roundContent) content.push({ type: 'text', text: roundContent });
    for (const c of calls) content.push(c.block);
    msgs.push({ role: 'assistant', content });
    const results = [];
    for (const c of calls) {
      const out = await executeToolForLoop(plan, write, c.id, c.name, c.args, signal);
      const resultContent = out.images.length
        ? [
          { type: 'text', text: out.content || '(no output)' },
          ...out.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } })),
        ]
        : out.content;
      results.push({ type: 'tool_result', tool_use_id: c.id, content: resultContent });
    }
    msgs.push({ role: 'user', content: results });
  }
  write({ type: 'delta', text: '\n\n（工具调用轮数已达上限，停止继续调用工具。）' });
}

export async function chatGemini(payload, write, signal, plan) {
  const { provider, model } = payload;
  const base = geminiBase(provider);
  const msgs = normalizeMessages(payload.messages);
  if (!msgs.length) throw new Error('没有可发送的消息');
  const contents = toGeminiContents(msgs);
  const toolPlan = geminiToolPlan(plan);
  const sysText = withToolSystemPrompt(payload.system, plan);
  const generationConfig = {};
  if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) generationConfig.temperature = payload.temperature;
  if (typeof payload.topP === 'number' && Number.isFinite(payload.topP)) generationConfig.topP = payload.topP;
  if (Number(payload.maxTokens) > 0) generationConfig.maxOutputTokens = Number(payload.maxTokens);
  const headers = { 'Content-Type': 'application/json' };
  Object.assign(headers, cleanHeaders(payload.customHeaders));
  const key = encodeURIComponent(provider.apiKey || '');
  const totals = {};

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const body = { contents, generationConfig };
    if (sysText) body.systemInstruction = { parts: [{ text: sysText }] };
    if (toolPlan.tools.length) body.tools = toolPlan.tools;
    const roundUsage = {};
    const innerWrite = (ev) => { if (ev && ev.type === 'usage') usageAdd(roundUsage, ev); else write(ev); };
    const respParts = [];
    const calls = [];
    let roundText = '';
    let sawPart = false;
    const handleParts = (parts) => {
      for (const part of parts || []) {
        if (!part || typeof part !== 'object') continue;
        if (typeof part.text === 'string' && part.text) {
          sawPart = true;
          if (part.thought) write({ type: 'reasoning', text: part.text });
          else { write({ type: 'delta', text: part.text }); roundText += part.text; }
          const clone = { text: part.text };
          if (part.thought) clone.thought = true;
          if (part.thoughtSignature) clone.thoughtSignature = part.thoughtSignature;
          respParts.push(clone);
        }
        if (part.functionCall && part.functionCall.name) {
          sawPart = true;
          const fc = part.functionCall;
          const clone = { functionCall: { name: fc.name, args: fc.args || {} } };
          if (part.thoughtSignature) clone.thoughtSignature = part.thoughtSignature;
          respParts.push(clone);
          if (fc.name === SEARCH_TOOL_NAME || fc.name === FETCH_TOOL_NAME || isMemoryToolName(fc.name) || isImageToolName(fc.name)) {
            calls.push({ id: `call_${crypto.randomUUID().slice(0, 8)}`, name: fc.name, args: fc.args && typeof fc.args === 'object' ? fc.args : {} });
          }
        }
      }
    };

    const handlePayload = (j) => {
      if (j && j.error) throw new Error(j.error.message || 'Gemini 返回错误');
      const cand = j && j.candidates && j.candidates[0];
      if (cand && cand.content && Array.isArray(cand.content.parts)) handleParts(cand.content.parts);
      if (j && j.usageMetadata) emitGeminiUsage(j.usageMetadata, innerWrite);
    };
    if (payload.stream === false) {
      const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${key}`;
      const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
      handlePayload(await readUpstreamJson(resp, url));
    } else {
      const url = `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${key}`;
      const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      if (!resp.ok) throw new Error(upstreamError(resp.status, await resp.text()));
      const up = await openUpstreamStream(resp, url);
      if (up.json) {
        handlePayload(up.json);
      } else {
        for await (const data of up.sse) {
          let j;
          try { j = JSON.parse(data); } catch { continue; }
          handlePayload(j);
        }
      }
    }
    if (!sawPart && !calls.length) throw emptyReplyError();
    usageAdd(totals, roundUsage);
    emitUsageTotals(write, totals);
    if (!calls.length) return;

    contents.push({ role: 'model', parts: respParts.length ? respParts : [{ text: roundText || '' }] });
    const responseParts = [];
    for (const c of calls) {
      const out = await executeToolForLoop(plan, write, c.id, c.name, c.args, signal);
      responseParts.push({ functionResponse: { name: c.name, response: { result: out.content } } });
      for (const img of out.images) {
        responseParts.push({ text: `Image returned by view_image (${c.id}):` });
        responseParts.push({ inlineData: { mimeType: img.mime, data: img.base64 } });
      }
    }
    contents.push({ role: 'user', parts: responseParts });
  }
  write({ type: 'delta', text: '\n\n（工具调用轮数已达上限，停止继续调用工具。）' });
}

async function handleChat(req, res) {
  const payload = await readJsonBody(req);
  const { provider, model, messages } = payload;
  if (!provider || typeof provider !== 'object') return sendJson(res, 400, { error: '缺少 provider 配置' });
  if (!model) return sendJson(res, 400, { error: '缺少模型名称' });
  if (!Array.isArray(messages) || !messages.length) return sendJson(res, 400, { error: '没有可发送的消息' });

  await hydrateChatImages(payload, readUploadImage);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const write = (obj) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };
  // SSE comment heartbeat for long silent stretches (thinking, slow tools).
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, 10000);
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const type = provider.type || 'openai';
  try {
    let plan = null;
    if (payload.webTools && typeof payload.webTools === 'object') {
      try {
        plan = planWebTools(provider, model, payload.webTools);
      } catch (err) {
        if (err instanceof WebToolError) {
          write({ type: 'error', message: err.message });
          write({ type: 'done' });
          clearInterval(heartbeat);
          res.end();
          return;
        }
        throw err;
      }
    }
    const memoryPlan = createMemoryPlan(payload, {
      mutate: async (fn) => {
        const current = await loadStore();
        const out = await fn(current);
        if (out && out.save) await saveStore(current);
        return out;
      },
    });
    if (memoryPlan) plan = plan || { search: null, fetch: null };
    if (memoryPlan) plan.memory = memoryPlan;
    const imagePlan = createImageToolPlan(payload, readUploadImage);
    if (imagePlan) plan = plan || { search: null, fetch: null };
    if (imagePlan) plan.image = imagePlan;
    const active = planIsActive(plan);
    if (type === 'anthropic') {
      if (active) await chatAnthropic(payload, write, controller.signal, plan);
      else await streamAnthropic(payload, write, controller.signal);
    } else if (type === 'gemini') {
      if (active) await chatGemini(payload, write, controller.signal, plan);
      else await streamGemini(payload, write, controller.signal);
    } else {
      if (active) await chatOpenAI(payload, write, controller.signal, plan);
      else await streamOpenAI(payload, write, controller.signal);
    }
    write({ type: 'done' });
  } catch (err) {
    if (controller.signal.aborted) {
      write({ type: 'done', aborted: true });
    } else {
      console.error('[chat]', err && err.message ? err.message : err);
      write({ type: 'error', message: String((err && err.message) || err) });
    }
  }
  clearInterval(heartbeat);
  res.end();
}

async function handleWebSearchTest(req, res) {
  try {
    const body = await readJsonBody(req);
    const out = await testLocalSearch(body && body.webTools ? body.webTools : body, body && body.query);
    sendJson(res, 200, { ok: true, ...out });
  } catch (err) {
    sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

// ---------------------------------------------------------------------------
// Image uploads / serving (user-sent images, referenced by message.images[].id)
// ---------------------------------------------------------------------------

async function handleImageUpload(req, res) {
  try {
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const up = decodeImageUpload(body);
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
    await fsp.writeFile(path.join(UPLOAD_DIR, up.id), up.bytes, { flag: 'wx' });
    return sendJson(res, 200, { ok: true, image: imageMetaFromUpload(up) });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

async function serveUpload(pathname, req, res) {
  let id = '';
  try {
    id = decodeURIComponent(pathname.slice('/api/uploads/'.length));
  } catch {
    id = '';
  }
  if (!IMAGE_ID_RE.test(id)) return sendJson(res, 404, { error: 'Not found' });
  try {
    const filePath = path.join(UPLOAD_DIR, id);
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      'Content-Type': imageMimeFromId(id) || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

// ---------------------------------------------------------------------------
// WebDAV backup / restore
// ---------------------------------------------------------------------------

const DAV_PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:displayname/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/>' +
  '</d:prop></d:propfind>';

async function loadWebdavDefaults() {
  try {
    const raw = await fsp.readFile(path.join(DATA_DIR, 'webdav.json'), 'utf8');
    const j = JSON.parse(raw);
    if (!j || typeof j !== 'object') return null;
    const url = trimBase(j.url || '');
    if (!url) return null;
    return { url, username: String(j.username || ''), password: String(j.password || '') };
  } catch {
    return null;
  }
}

async function resolveWebdavCfg(input) {
  const defaults = (await loadWebdavDefaults()) || {};
  const c = input && typeof input === 'object' ? input : {};
  const rawUrl = trimBase(c.url || '');
  const useDefaults = !rawUrl;
  const cfg = {
    url: trimBase(useDefaults ? defaults.url || '' : rawUrl),
    username: useDefaults
      ? String(defaults.username || '')
      : Object.prototype.hasOwnProperty.call(c, 'username')
        ? String(c.username || '')
        : String(defaults.username || ''),
    password: useDefaults
      ? String(defaults.password || '')
      : Object.prototype.hasOwnProperty.call(c, 'password')
        ? String(c.password || '')
        : String(defaults.password || ''),
  };
  if (!cfg.url) throw new Error('请先填写 WebDAV 服务器地址');
  if (!/^https?:\/\//i.test(cfg.url)) throw new Error('WebDAV 地址需以 http:// 或 https:// 开头');
  return cfg;
}

function davAuth(cfg) {
  if (!cfg.username && !cfg.password) return {};
  return { Authorization: 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64') };
}

function davDirUrl(cfg) {
  return `${trimBase(cfg.url)}/`;
}

function davFileUrl(cfg, name) {
  return `${trimBase(cfg.url)}/${encodeURIComponent(name)}`;
}

function davStatusError(status) {
  if (status === 401) return '认证失败（401）：用户名或密码不正确';
  if (status === 403) return '没有权限（403）：账号无法访问或写入该目录';
  if (status === 404) return '远程目录或文件不存在（404）';
  if (status === 405) return '服务端不支持该操作（405）';
  if (status === 409) return '远程目录不存在（409）';
  if (status === 507) return 'WebDAV 空间不足（507）';
  return `WebDAV 返回 ${status}`;
}

async function davFetch(cfg, method, target, opts = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeout || 20000);
  try {
    return await fetch(target, {
      method,
      headers: {
        'User-Agent': 'Kelivo-WebUI/1.0',
        ...davAuth(cfg),
        ...(opts.headers || {}),
      },
      body: opts.body,
      signal: ac.signal,
      redirect: 'follow',
    });
  } catch (err) {
    let detail = String((err && err.message) || err);
    if (err && err.name === 'AbortError') detail = '连接超时';
    else if (err && err.cause && (err.cause.code || err.cause.message)) detail = err.cause.code || err.cause.message;
    throw new Error(`无法连接 WebDAV：${detail}`);
  } finally {
    clearTimeout(timer);
  }
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function parseDavList(xml, baseUrl) {
  const out = [];
  const responseRe = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let m;
  while ((m = responseRe.exec(xml))) {
    const block = m[1];
    const pick = (tag) => {
      const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tag}>`, 'i');
      const r = re.exec(block);
      return r ? r[1].trim() : '';
    };
    const href = decodeXmlEntities(pick('href'));
    if (!href) continue;
    const isCollection =
      /<(?:[a-zA-Z0-9_-]+:)?collection\b[^>]*\/?>/i.test(block) || /\/\s*$/.test(href);
    if (isCollection) continue;
    let pathname = href;
    try {
      pathname = decodeURIComponent(new URL(href, baseUrl).pathname);
    } catch {
      /* keep raw href */
    }
    const name = pathname.replace(/\/+$/, '').split('/').pop() || '';
    if (!name) continue;
    const rawSize = Number(pick('getcontentlength'));
    out.push({
      name,
      size: Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0,
      lastModified: pick('getlastmodified') || '',
      type: /\.json$/i.test(name) ? 'json' : /\.kbackup$/i.test(name) ? 'kbackup' : /\.zip$/i.test(name) ? 'zip' : 'other',
    });
  }
  const seen = new Map();
  for (const f of out) seen.set(f.name, f);
  return [...seen.values()].sort(
    (a, b) => (Date.parse(b.lastModified) || 0) - (Date.parse(a.lastModified) || 0) || b.name.localeCompare(a.name)
  );
}

function davStamp(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

async function davEnsureDir(cfg) {
  const probe = await davFetch(cfg, 'PROPFIND', davDirUrl(cfg), {
    headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: DAV_PROPFIND_BODY,
  });
  if (probe.status === 207 || probe.status === 200) return;
  if (probe.status !== 404) throw new Error(davStatusError(probe.status));
  const mk = await davFetch(cfg, 'MKCOL', davDirUrl(cfg));
  if (![200, 201, 204, 405].includes(mk.status)) throw new Error(davStatusError(mk.status));
}

async function handleWebdavTest(req, res) {
  try {
    const body = await readJsonBody(req);
    const cfg = await resolveWebdavCfg(body);
    const resp = await davFetch(cfg, 'PROPFIND', davDirUrl(cfg), {
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body: DAV_PROPFIND_BODY,
    });
    if (resp.status !== 207 && resp.status !== 200) {
      return sendJson(res, 200, { ok: false, error: davStatusError(resp.status), status: resp.status });
    }
    return sendJson(res, 200, { ok: true, url: cfg.url });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

async function handleWebdavList(req, res) {
  try {
    const body = await readJsonBody(req);
    const cfg = await resolveWebdavCfg(body);
    const baseUrl = davDirUrl(cfg);
    const resp = await davFetch(cfg, 'PROPFIND', baseUrl, {
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: DAV_PROPFIND_BODY,
    });
    if (resp.status !== 207 && resp.status !== 200) {
      return sendJson(res, 200, { ok: false, error: davStatusError(resp.status), files: [] });
    }
    const xml = await resp.text();
    const all = parseDavList(xml, baseUrl);
    const files = body && body.all ? all : all.filter((f) => f.type !== 'other');
    return sendJson(res, 200, { ok: true, files });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err), files: [] });
  }
}

async function handleWebdavBackup(req, res) {
  try {
    const body = await readJsonBody(req);
    const cfg = await resolveWebdavCfg(body);
    const current = await loadStore();
    const exportedAt = new Date().toISOString();
    // Upload in original Kelivo backup format so the official client can restore it.
    const out = await buildKelivoBackupZip(current);
    const filename = out.filename;

    await davEnsureDir(cfg);
    let resp = await davFetch(cfg, 'PUT', davFileUrl(cfg, filename), {
      headers: { 'Content-Type': 'application/zip' },
      body: out.zip,
    });
    if (resp.status === 404 || resp.status === 409) {
      // Directory may have vanished or need creating between probe and PUT.
      await davEnsureDir(cfg);
      resp = await davFetch(cfg, 'PUT', davFileUrl(cfg, filename), {
        headers: { 'Content-Type': 'application/zip' },
        body: out.zip,
      });
    }
    if (![200, 201, 204].includes(resp.status)) {
      return sendJson(res, 200, { ok: false, error: davStatusError(resp.status), status: resp.status });
    }
    return sendJson(res, 200, {
      ok: true,
      filename,
      size: out.zip.length,
      exportedAt,
      stats: out.stats,
    });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

function normalizeStorePayload(obj) {
  const hasShape =
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    ('conversations' in obj || 'providers' in obj || 'assistants' in obj || 'settings' in obj);
  if (!hasShape) return null;
  return {
    settings: obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings) ? obj.settings : {},
    providers: Array.isArray(obj.providers) ? obj.providers : [],
    conversations: Array.isArray(obj.conversations) ? obj.conversations : [],
    assistants: Array.isArray(obj.assistants) ? obj.assistants : [],
    memoryEntries: Array.isArray(obj.memoryEntries) ? obj.memoryEntries : [],
    profileFields: Array.isArray(obj.profileFields) ? obj.profileFields : [],
  };
}

function readZipEntries(buf) {
  // Locate End Of Central Directory (EOCD) scanning backwards.
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP 文件损坏：找不到中央目录');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  // ZIP64 support (large archives carry the real offsets in a ZIP64 EOCD).
  const locator = eocd - 20;
  if (locator >= 0 && buf.readUInt32LE(locator) === 0x07064b50) {
    const z64Off = Number(buf.readBigUInt64LE(locator + 8));
    if (z64Off >= 0 && z64Off + 56 <= buf.length && buf.readUInt32LE(z64Off) === 0x06064b50) {
      count = Number(buf.readBigUInt64LE(z64Off + 32));
      cdOffset = Number(buf.readBigUInt64LE(z64Off + 48));
    }
  }
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    // Parse ZIP64 extra field when 32-bit fields are saturated.
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const hid = buf.readUInt16LE(e);
        const hsz = buf.readUInt16LE(e + 2);
        if (hid === 0x0001) {
          let q = e + 4;
          const qEnd = e + 4 + hsz;
          if (uncompSize === 0xffffffff && q + 8 <= qEnd) { uncompSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff && q + 8 <= qEnd) { compSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff && q + 8 <= qEnd) { localOffset = Number(buf.readBigUInt64LE(q)); q += 8; }
          break;
        }
        e += 4 + hsz;
      }
    }
    const name = nameBuf.toString(flags & 0x800 ? 'utf8' : 'latin1');
    entries.push({ name, method, compSize, uncompSize, localOffset, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!entries.length) {
    throw new Error(`ZIP 中央目录为空（count=${count}, cdOffset=${cdOffset}, size=${buf.length}）`);
  }
  return entries;
}

function extractZipEntry(buf, entry) {
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error(`ZIP 条目损坏：${entry.name}`);
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw new Error(`不支持的 ZIP 压缩方式 ${entry.method}（${entry.name}）`);
}

function kelivoUsToMs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n / 1000) : Date.now();
}

function msToKelivoUs(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : Date.now() * 1000;
}

// Internal prompt key → original Kelivo preference base name.
const KELIVO_MEMORY_PROMPTS = [
  ['legacyRules', 'memory_legacy_prompt'],
  ['rules', 'memory_rules_prompt'],
  ['gate', 'memory_gate_prompt'],
  ['extract', 'memory_extract_prompt'],
  ['smartAdd', 'memory_smart_add_prompt'],
  ['smartAddBatch', 'memory_smart_add_batch_prompt'],
  ['profileDistill', 'memory_profile_distill_prompt'],
  ['migrate', 'memory_migrate_prompt'],
];

async function convertKelivoZipToStore(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).toString('ascii') === 'KELIVENC') {
    throw new Error('这是加密备份（.kbackup），需要先在原版 Kelivo 中输入备份密码解密后才能导入');
  }
  const entries = readZipEntries(buf);
  const dbEntry = entries.find((e) => e.name === 'database/kelivo.db');
  if (!dbEntry) throw new Error('这个压缩包不是 Kelivo 备份：缺少 database/kelivo.db');
  const dbBuf = extractZipEntry(buf, dbEntry);

  // User-sent images are stored as `upload/<file>` entries + `image` message
  // parts. Import them into data/uploads/ so the WebUI can display and resend
  // them, and attach the resulting metadata as message.images[].
  const entryByName = new Map(entries.map((e) => [e.name, e]));
  const importedImages = new Map(); // zip entry name -> image meta | null
  const MAX_IMPORTED_IMAGE_BYTES = 25 * 1024 * 1024;
  let importedImageCount = 0;
  async function importImagePart(uri, mimeHint) {
    const raw = String(uri || '');
    const m = /^kelivo-file:\/\/\/(.+)$/.exec(raw);
    if (!m) return null;
    const rel = m[1].replace(/^\.?\//, '');
    let decoded = rel;
    try { decoded = decodeURIComponent(rel); } catch { /* keep raw */ }
    let entry = null;
    for (const cand of [rel, decoded]) {
      if (!cand.startsWith('upload/') || cand.includes('..') || cand.includes('\\')) continue;
      const e = entryByName.get(cand);
      if (e) { entry = e; break; }
    }
    if (!entry) return null;
    const key = entry.name;
    if (importedImages.has(key)) return importedImages.get(key);
    importedImages.set(key, null); // break potential cycles
    let meta = null;
    try {
      const bytes = extractZipEntry(buf, entry);
      if (bytes.length && bytes.length <= MAX_IMPORTED_IMAGE_BYTES) {
        const extMatch = /\.([A-Za-z0-9]+)$/.exec(key);
        const extRaw = extMatch ? extMatch[1].toLowerCase() : '';
        const ext = extRaw === 'jpeg' ? 'jpg' : extRaw;
        let mime = IMAGE_EXT_MIME[ext] || '';
        const hint = String(mimeHint || '').toLowerCase();
        if (!mime && (hint === 'image/png' || hint === 'image/jpeg' || hint === 'image/webp' || hint === 'image/gif')) mime = hint;
        if (mime && IMAGE_MIME_EXT[mime]) {
          const id = `img_${crypto.randomBytes(8).toString('hex')}.${IMAGE_MIME_EXT[mime]}`;
          await fsp.mkdir(UPLOAD_DIR, { recursive: true });
          await fsp.writeFile(path.join(UPLOAD_DIR, id), bytes, { flag: 'wx' });
          const baseName = key.slice('upload/'.length);
          let displayName = baseName;
          try { displayName = decodeURIComponent(baseName); } catch { /* keep raw */ }
          meta = { id, mime, name: displayName || id, width: 0, height: 0, size: bytes.length };
          importedImageCount++;
        }
      }
    } catch {
      meta = null;
    }
    importedImages.set(key, meta);
    return meta;
  }

  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import(SQLITE_MODULE));
  } catch (err) {
    throw new Error('导入 Kelivo 压缩备份需要 Node.js 22.5 或更高版本（当前环境无法加载 node:sqlite）');
  }

  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmpFile = path.join(DATA_DIR, `.import-${process.pid}-${Date.now()}.db`);
  await fsp.writeFile(tmpFile, dbBuf);
  let db;
  try {
    db = new DatabaseSync(tmpFile, { readonly: true });
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name)
    );
    if (!tables.has('conversation_rows') || !tables.has('message_rows')) {
      throw new Error('这个 Kelivo 备份的数据库结构不是受支持的版本');
    }
    const hasParts = tables.has('message_part_rows');
    const hasProviders = tables.has('provider_rows');
    const hasAssistants = tables.has('assistant_rows');

    // --- Providers ---
    const providers = [];
    const providerIds = new Set();
    if (hasProviders) {
      for (const row of db.prepare('SELECT provider_key, payload FROM provider_rows ORDER BY sort_order').all()) {
        let p;
        try { p = JSON.parse(row.payload); } catch { continue; }
        if (!p || typeof p !== 'object') continue;
        // Order-only placeholder rows have no provider config; original Kelivo
        // keeps them purely to remember provider ordering.
        if (p.enabled === '__kelivo_provider_order_only__') continue;
        let id = String(row.provider_key || p.id || '').trim();
        if (!id) id = `provider_${providers.length + 1}`;
        const modelsRaw = [];
        if (Array.isArray(p.models)) modelsRaw.push(...p.models);
        if (p.modelOverrides && typeof p.modelOverrides === 'object') modelsRaw.push(...Object.keys(p.modelOverrides));
        const models = [...new Set(modelsRaw.map((x) => String(x).trim()).filter(Boolean))];
        const pt = String(p.providerType || '').toLowerCase();
        let type = 'openai';
        if (pt.includes('claude') || pt.includes('anthropic')) type = 'anthropic';
        else if (pt.includes('gemini') || pt.includes('vertex') || pt.includes('google')) type = 'gemini';
        providers.push({
          id,
          name: String(p.name || row.provider_key || id),
          type,
          baseUrl: String(p.baseUrl || '').trim(),
          apiKey: String(p.apiKey || ''),
          models,
        });
        providerIds.add(id);
      }
    }

    // --- Assistants ---
    const assistants = [];
    const assistantIds = new Set();
    if (hasAssistants) {
      for (const row of db.prepare('SELECT id, payload, updated_at FROM assistant_rows ORDER BY sort_order').all()) {
        let a;
        try { a = JSON.parse(row.payload); } catch { continue; }
        if (!a || typeof a !== 'object') continue;
        const id = String(a.id || row.id || '').trim();
        if (!id) continue;
        const providerId = String(a.chatModelProvider || '');
        const hasTemp = a.temperature != null && Number.isFinite(Number(a.temperature));
        const hasTopP = a.topP != null && Number.isFinite(Number(a.topP));
        const updated = kelivoUsToMs(row.updated_at);
        const presetMessages = Array.isArray(a.presetMessages)
          ? a.presetMessages.filter((x) => x && typeof x === 'object').map((x) => ({ ...x }))
          : [];
        const regexRules = Array.isArray(a.regexRules)
          ? a.regexRules.filter((x) => x && typeof x === 'object').map((x) => ({ ...x }))
          : [];
        const customHeaders = Array.isArray(a.customHeaders)
          ? a.customHeaders.filter((x) => x && typeof x === 'object').map((x) => {
              const name = String(x.name != null ? x.name : x.key != null ? x.key : '').trim();
              const value = String(x.value != null ? x.value : '');
              return name ? `${name}: ${value}` : '';
            }).filter(Boolean).join('\n')
          : '';
        let customBody = '';
        if (Array.isArray(a.customBody) && a.customBody.length) {
          const obj = {};
          for (const x of a.customBody) {
            if (!x || typeof x !== 'object') continue;
            const k = String(x.key != null ? x.key : x.name != null ? x.name : '').trim();
            if (k) obj[k] = String(x.value != null ? x.value : '');
          }
          if (Object.keys(obj).length) customBody = JSON.stringify(obj);
        }
        assistants.push({
          id,
          name: String(a.name || '新助手'),
          systemPrompt: String(a.systemPrompt || ''),
          temperature: hasTemp ? Number(a.temperature) : 1,
          temperatureEnabled: hasTemp,
          topP: hasTopP ? Number(a.topP) : 1,
          topPEnabled: hasTopP,
          contextCount: Number.isFinite(Number(a.contextMessageSize)) && Number(a.contextMessageSize) > 0 ? Number(a.contextMessageSize) : 64,
          contextCountEnabled: a.limitContextMessages === true,
          maxTokens: Number.isFinite(Number(a.maxTokens)) ? Number(a.maxTokens) : 0,
          maxTokensEnabled: a.maxTokens != null && Number.isFinite(Number(a.maxTokens)),
          providerId: providerIds.has(providerId) ? providerId : '',
          model: String(a.chatModelId || ''),
          streaming: a.streamOutput !== false,
          useAvatar: a.useAssistantAvatar === true,
          useName: a.useAssistantName === true,
          independentPrompt: a.allowConversationSystemPrompt === true,
          independentInstruction: a.allowConversationPromptInjection === true,
          promptAddTime: a.appendCurrentTimeToUserMessage === true,
          promptIsoTime: a.useIso8601TimeFormat === true,
          memoryEnabled: a.enableMemory === true,
          memoryRecall: a.allowPastConversationRecall === true,
          memoryWriteScope: ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'].includes(a.memoryWriteScope) ? a.memoryWriteScope : 'alwaysGlobal',
          useUserProfile: a.useUserProfile !== false,
          chatTemplate: String(a.messageTemplate || '{{ message }}') || '{{ message }}',
          tools: { time: Array.isArray(a.localToolIds) && a.localToolIds.includes('get_time_info') },
          presets: presetMessages,
          regexRules,
          customHeaders,
          customBody,
          createdAt: updated,
          updatedAt: updated,
        });
        assistantIds.add(id);
      }
    }

    // --- Conversations & messages ---
    const conversations = [];
    const msgStmt = db.prepare('SELECT * FROM message_rows WHERE conversation_id = ? ORDER BY message_order ASC, id ASC');
    const partStmt = hasParts ? db.prepare('SELECT kind, payload FROM message_part_rows WHERE revision_id = ? ORDER BY ordinal ASC') : null;
    let messageCount = 0;
    for (const c of db.prepare('SELECT * FROM conversation_rows ORDER BY updated_at DESC').all()) {
      const msgs = [];
      let fallbackProvider = '';
      let fallbackModel = '';
      for (const mr of msgStmt.all(c.id)) {
        const role = mr.role === 'user' ? 'user' : mr.role === 'assistant' ? 'assistant' : '';
        if (!role) continue;
        const textParts = [];
        const reasonParts = [];
        const extraParts = [];
        const images = [];
        if (partStmt) {
          for (const pt of partStmt.all(mr.id)) {
            const kind = String(pt.kind || '');
            const payload = pt.payload == null ? '' : String(pt.payload);
            if (kind === 'text') {
              if (payload) textParts.push(payload);
            } else if (kind === 'reasoning') {
              if (payload) reasonParts.push(payload);
            } else if (kind === 'image') {
              let parsed = null;
              try { parsed = JSON.parse(payload); } catch { parsed = null; }
              let meta = null;
              if (parsed && typeof parsed === 'object') {
                meta = await importImagePart(parsed.uri || '', parsed.mime || '');
              }
              if (meta) {
                if (!images.some((x) => x.id === meta.id)) images.push(meta);
              } else {
                extraParts.push('![图片]');
              }
            } else if (kind === 'file') {
              let n = '';
              try { n = JSON.parse(payload).name || ''; } catch { /* ignore */ }
              extraParts.push(n ? `[附件：${n}]` : '[附件]');
            } else if (kind === 'tool_call') {
              if (!textParts.length) {
                let n = '';
                try { n = JSON.parse(payload).name || ''; } catch { /* ignore */ }
                if (n) extraParts.push(`[工具调用：${n}]`);
              }
            }
          }
        }
        let content = textParts.join('');
        const reasoning = reasonParts.join('\n').trim();
        // extraParts only holds placeholders for image parts that could not be
        // hydrated (missing / unsupported upload entry).
        if (!content.trim() && extraParts.length) content = extraParts.join('\n');
        if (!content && !reasoning && !images.length) continue;
        const msg = { id: String(mr.id), role, content, createdAt: kelivoUsToMs(mr.timestamp) };
        if (images.length) msg.images = images;
        if (mr.model_id) msg.model = String(mr.model_id);
        if (mr.provider_id) msg.providerId = String(mr.provider_id);
        if (reasoning) {
          msg.reasoning = reasoning;
          if (mr.reasoning_start_at && mr.reasoning_finished_at) {
            const sec = (Number(mr.reasoning_finished_at) - Number(mr.reasoning_start_at)) / 1e6;
            if (Number.isFinite(sec) && sec > 0) msg.reasoningSeconds = Math.round(sec * 10) / 10;
          }
        }
        if (mr.completion_tokens != null || mr.prompt_tokens != null || mr.total_tokens != null) {
          msg.usage = {
            completion_tokens: Number(mr.completion_tokens ?? mr.total_tokens ?? 0),
            prompt_tokens: Number(mr.prompt_tokens ?? 0),
          };
        }
        if (!fallbackProvider && msg.providerId && msg.model) {
          fallbackProvider = msg.providerId;
          fallbackModel = msg.model;
        }
        msgs.push(msg);
        messageCount++;
      }

      const convOverrideProvider = String(c.chat_model_provider || '');
      const convOverrideModel = String(c.chat_model_id || '');
      const assistantId = assistantIds.has(String(c.assistant_id || '')) ? String(c.assistant_id) : '';
      let providerId = providerIds.has(convOverrideProvider) ? convOverrideProvider : '';
      let model = providerId ? convOverrideModel : '';
      if (!assistantId && !providerId && providerIds.has(fallbackProvider)) {
        providerId = fallbackProvider;
        model = fallbackModel;
      }
      conversations.push({
        id: String(c.id),
        title: String(c.title || '新对话').trim() || '新对话',
        pinned: c.is_pinned === 1 || c.is_pinned === true,
        providerId,
        model,
        assistantId,
        createdAt: kelivoUsToMs(c.created_at),
        updatedAt: kelivoUsToMs(c.updated_at),
        messages: msgs,
      });
    }

    // --- Memory entries & user profile (new memory system) ---
    const memoryEntries = [];
    if (tables.has('memory_entry_rows')) {
      const rows = db.prepare('SELECT * FROM memory_entry_rows ORDER BY sort_order ASC').all();
      for (const r of rows) {
        let payload = {};
        try { payload = JSON.parse(r.payload || '{}') || {}; } catch { payload = {}; }
        const scope = r.scope === 'assistant' ? 'assistant' : 'global';
        const type = ['identity', 'workflow', 'voice', 'instruction'].includes(r.type) ? r.type : 'identity';
        const status = r.status === 'archived' ? 'archived' : 'active';
        const source = ['manual', 'tool', 'extracted', 'distilled'].includes(payload.source) ? payload.source : 'manual';
        const createdAt = kelivoUsToMs(r.entry_created_at || payload.createdAt);
        const updatedAt = kelivoUsToMs(r.entry_updated_at || payload.updatedAt || r.updated_at);
        memoryEntries.push({
          id: String(r.id || payload.id || ''),
          scope,
          assistantId: scope === 'assistant' ? String(r.assistant_id || payload.assistantId || '') : '',
          ...(payload.conversationId ? { conversationId: String(payload.conversationId) } : {}),
          type,
          status,
          content: String(r.content != null ? r.content : payload.content || ''),
          source,
          relatedIds: Array.isArray(payload.relatedIds) ? payload.relatedIds.map(String) : [],
          migrationIds: Array.isArray(payload.migrationIds) ? payload.migrationIds.map(String) : [],
          createdAt,
          updatedAt: Math.max(createdAt, updatedAt),
        });
      }
    }

    const profileFields = [];
    if (tables.has('user_profile_field_rows')) {
      for (const r of db.prepare('SELECT * FROM user_profile_field_rows ORDER BY sort_order ASC').all()) {
        let payload = {};
        try { payload = JSON.parse(r.payload || '{}') || {}; } catch { payload = {}; }
        const key = String(r.id || payload.id || '').trim();
        if (!key) continue;
        profileFields.push({
          id: key,
          value: String(payload.value != null ? payload.value : ''),
          source: ['manual', 'tool', 'extracted', 'distilled'].includes(payload.source) ? payload.source : 'manual',
          updatedAt: kelivoUsToMs(payload.updatedAt || r.updated_at),
        });
      }
    }

    // --- Settings (small subset that has an equivalent here) ---
    const settings = {};
    if (tables.has('preference_rows')) {
      const prefs = {};
      for (const row of db.prepare('SELECT key, value FROM preference_rows').all()) {
        try { prefs[row.key] = JSON.parse(row.value); } catch { prefs[row.key] = row.value; }
      }
      const aid = prefs.current_assistant_id_v1 ? String(prefs.current_assistant_id_v1) : '';
      if (aid && assistantIds.has(aid)) settings.activeAssistantId = aid;
      const theme = String(prefs.theme_mode_v1 || prefs.app_theme_mode_v1 || prefs.theme_v1 || '');
      if (theme === 'light' || theme === 'dark' || theme === 'system') settings.theme = theme;

      const mem = {};
      if (prefs.memory_legacy_mode_v1 != null) mem.legacyMode = prefs.memory_legacy_mode_v1 === true;
      if (prefs.memory_model_v1) {
        const raw = String(prefs.memory_model_v1);
        const idx = raw.indexOf('::');
        if (idx > 0) {
          const pid = raw.slice(0, idx);
          const mid = raw.slice(idx + 2);
          mem.modelProviderId = providerIds.has(pid) ? pid : providerIds.has(raw) ? raw : '';
          mem.model = mid;
          if (!providerIds.has(pid) && providerIds.has(raw)) mem.model = '';
        }
      }
      if (prefs.memory_model_thinking_enabled_v1 != null) mem.thinkingEnabled = prefs.memory_model_thinking_enabled_v1 === true;
      if (prefs.memory_prompt_lang_v1 === 'zh' || prefs.memory_prompt_lang_v1 === 'en' || prefs.memory_prompt_lang_v1 === 'auto') mem.promptLang = prefs.memory_prompt_lang_v1;
      if (prefs.memory_injection_max_items_v1 != null) {
        const n = Number(prefs.memory_injection_max_items_v1);
        if (Number.isFinite(n)) mem.injectMaxItems = Math.min(100, Math.max(1, Math.round(n)));
      }
      if (prefs.memory_trace_enabled_v1 != null) mem.traceEnabled = prefs.memory_trace_enabled_v1 === true;
      const prompts = {};
      for (const [promptKey, base] of KELIVO_MEMORY_PROMPTS) {
        const zh = prefs[`${base}_zh_v1`];
        const en = prefs[`${base}_en_v1`];
        const text = typeof zh === 'string' && zh ? zh : typeof en === 'string' && en ? en : '';
        if (text) prompts[promptKey] = text;
      }
      if (Object.keys(prompts).length) mem.prompts = prompts;
      if (Object.keys(mem).length) settings.memory = mem;
    }

    const store = { settings, providers, conversations, assistants, memoryEntries, profileFields };
    const stats = {
      conversations: conversations.length,
      messages: messageCount,
      images: importedImageCount,
      providers: providers.length,
      assistants: assistants.length,
      memories: memoryEntries.length,
      profileFields: profileFields.length,
    };
    return { store, stats };
  } finally {
    try { if (db) db.close(); } catch { /* ignore */ }
    await fsp.unlink(tmpFile).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Export in original Kelivo backup format (kelivo-backup v3, SQLite payload)
// ---------------------------------------------------------------------------

function kelivoRandomId(prefix, len = 8) {
  const alphabet = '0123456789abcdef';
  let out = prefix;
  for (let i = 0; i < len; i++) out += alphabet[crypto.randomInt(0, 16)];
  return out;
}

function kelivoSha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const crc = zlib.crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    local.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, eocd]);
}

function kelivoProviderPayload(p, key) {
  const type = p.type === 'anthropic' ? 'claude' : p.type === 'gemini' ? 'google' : 'openai';
  return {
    id: key,
    enabled: true,
    name: String(p.name || key),
    apiKey: String(p.apiKey || ''),
    baseUrl: String(p.baseUrl || ''),
    autoVersionDisabled: false,
    providerType: type,
    chatPath: type === 'openai' ? '/chat/completions' : null,
    useResponseApi: false,
    promptCacheKeyEnabled: false,
    vertexAI: null,
    location: null,
    projectId: null,
    serviceAccountJson: '',
    models: Array.isArray(p.models) ? p.models.map(String) : [],
    disabledModels: [],
    modelOverrides: {},
    customHeaders: [],
    customBody: [],
    proxyEnabled: false,
    proxyType: null,
    proxyHost: '',
    proxyPort: '8080',
    proxyUsername: '',
    proxyPassword: '',
    avatarType: null,
    avatarValue: null,
    avatarMonochrome: false,
    multiKeyEnabled: false,
    apiKeys: [],
    keyManagement: {
      strategy: 'roundRobin',
      maxFailuresBeforeDisable: 3,
      failureRecoveryTimeMinutes: 5,
      enableAutoRecovery: true,
      roundRobinIndex: null,
    },
    aihubmixAppCodeEnabled: false,
    balanceEnabled: false,
    balanceApiPath: null,
    balanceResultPath: null,
    balanceMethod: 'GET',
    balanceHeaders: [],
    balanceBody: '',
    claudePromptCachingEnabled: false,
    claudePromptCachingTtl: '5m',
  };
}

function kelivoAssistantPayload(a, providerKeys) {
  const temperature = Number(a.temperature);
  const topP = Number(a.topP);
  const contextCount = Number(a.contextCount);
  const maxTokens = Number(a.maxTokens);
  const pid = a.providerId && providerKeys.has(a.providerId) ? a.providerId : null;
  const model = pid && a.model ? String(a.model) : null;
  return {
    id: String(a.id),
    name: String(a.name || '新助手'),
    avatar: null,
    useAssistantAvatar: !!a.useAvatar,
    useAssistantName: !!a.useName,
    chatModelProvider: pid,
    chatModelId: model,
    temperature: a.temperatureEnabled && Number.isFinite(temperature) ? temperature : null,
    topP: a.topPEnabled && Number.isFinite(topP) ? topP : null,
    contextMessageSize: Number.isFinite(contextCount) && contextCount >= 1 ? Math.min(4096, Math.round(contextCount)) : 64,
    limitContextMessages: !!a.contextCountEnabled,
    streamOutput: a.streaming !== false,
    reasoning: null,
    maxTokens: a.maxTokensEnabled && Number.isFinite(maxTokens) && maxTokens > 0 ? Math.round(maxTokens) : null,
    systemPrompt: String(a.systemPrompt || ''),
    allowConversationSystemPrompt: !!a.independentPrompt,
    allowConversationPromptInjection: !!a.independentInstruction,
    messageTemplate: String(a.chatTemplate || '{{ message }}') || '{{ message }}',
    searchEnabled: false,
    mcpServerIds: [],
    allowConversationMcp: false,
    delegationEnabled: false,
    generalSubagentEnabled: true,
    delegateAssistantIds: [],
    availableAsSubagent: false,
    subagentDescription: '',
    localToolIds: a.tools && a.tools.time ? ['get_time_info'] : [],
    imageToolDefaults: {},
    defaultWorkspaceId: null,
    defaultWorkspaceSetup: 'suggest',
    skillIds: null,
    healthDataTypeIds: [],
    background: null,
    useGradientBackground: false,
    gradientBackgroundAnimated: true,
    gradientBackgroundPhase: 7,
    gradientBackgroundOffsetX: 0,
    gradientBackgroundOffsetY: 0,
    customHeaders: [],
    customBody: [],
    enableMemory: !!a.memoryEnabled,
    useUserProfile: a.useUserProfile !== false,
    memoryFullInjectionTypes: [],
    autoOrganizeMemory: false,
    memoryOrganizeEveryNTurns: 1,
    memorySmartAddMode: 'batched',
    memoryWriteScope: ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'].includes(a.memoryWriteScope) ? a.memoryWriteScope : 'alwaysGlobal',
    allowPastConversationRecall: !!a.memoryRecall,
    generateConversationSummary: false,
    recentChatsSummaryMessageCount: 5,
    appendCurrentTimeToUserMessage: false,
    useIso8601TimeFormat: false,
    presetMessages: [],
    regexRules: [],
  };
}

function kelivoMemoryPayload(m) {
  // Keep assistant-scoped memories even when the original assistant was
  // deleted (Kelivo's own backups keep these orphaned entries too).
  const aid = String(m.assistantId || '').trim();
  const scope = m.scope === 'assistant' && aid ? 'assistant' : 'global';
  const type = ['identity', 'workflow', 'voice', 'instruction'].includes(m.type) ? m.type : 'identity';
  const status = m.status === 'archived' ? 'archived' : 'active';
  const source = ['manual', 'tool', 'extracted', 'distilled'].includes(m.source) ? m.source : 'manual';
  const createdAt = msToKelivoUs(m.createdAt);
  const updatedAt = Math.max(createdAt, msToKelivoUs(m.updatedAt));
  const out = {
    id: String(m.id),
    scope,
    assistantId: scope === 'assistant' ? aid : null,
    ...(scope === 'assistant' && m.conversationId ? { conversationId: String(m.conversationId) } : {}),
    type,
    status,
    content: String(m.content || ''),
    source,
    relatedIds: Array.isArray(m.relatedIds) ? m.relatedIds.map(String) : [],
    createdAt,
    updatedAt,
  };
  if (Array.isArray(m.migrationIds) && m.migrationIds.length) out.migrationIds = m.migrationIds.map(String);
  return out;
}

async function buildKelivoBackupZip(store) {
  // If the WebUI imported an original Kelivo backup, export on top of that
  // archive so attachments / tool calls / extension payloads survive.
  const merged = await buildMergedKelivoBackupZip(store, DATA_DIR);
  if (merged) return merged;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import(SQLITE_MODULE));
  } catch (err) {
    throw new Error('导出 Kelivo 备份需要 Node.js 22.5 或更高版本（当前环境无法加载 node:sqlite）');
  }
  const schemaSql = await fsp.readFile(path.join(__dirname, 'kelivo-schema.sql'), 'utf8');
  const nowMs = Date.now();
  const nowUs = nowMs * 1000;
  const providers = Array.isArray(store.providers) ? store.providers : [];
  const assistants = Array.isArray(store.assistants) ? store.assistants : [];
  const conversations = Array.isArray(store.conversations) ? store.conversations : [];
  const memoryEntries = Array.isArray(store.memoryEntries) ? store.memoryEntries : [];
  const profileFields = Array.isArray(store.profileFields) ? store.profileFields : [];

  // Providers: make sure every key is a unique non-empty string.
  const providerKeys = new Map();
  const usedProviderKeys = new Set();
  const providerPayloads = {};
  let pSeq = 0;
  for (const p of providers) {
    if (!p || typeof p !== 'object') continue;
    let key = String(p.id || `provider_${++pSeq}`);
    while (usedProviderKeys.has(key)) key = `${key}_${++pSeq}`;
    usedProviderKeys.add(key);
    providerKeys.set(String(p.id || ''), key);
    providerPayloads[key] = kelivoProviderPayload(p, key);
  }
  const providerOrder = Object.keys(providerPayloads);

  // Assistants
  const assistantIds = new Set();
  const assistantPayloads = [];
  assistants.forEach((a, idx) => {
    if (!a || typeof a !== 'object') return;
    const id = String(a.id || `assistant_${idx + 1}`);
    if (assistantIds.has(id)) return;
    assistantIds.add(id);
    assistantPayloads.push(kelivoAssistantPayload({ ...a, id }, usedProviderKeys));
  });

  // Memory entries (drop entries without content; ensure unique ids)
  const memPayloads = [];
  const usedMemIds = new Set();
  for (const raw of memoryEntries) {
    if (!raw || typeof raw !== 'object') continue;
    const content = String(raw.content || '').trim();
    if (!content) continue;
    let id = String(raw.id || '').trim();
    if (!id || !/^mem_[0-9a-fA-F]+$/.test(id) || usedMemIds.has(id)) {
      do { id = kelivoRandomId('mem_'); } while (usedMemIds.has(id));
    }
    usedMemIds.add(id);
    memPayloads.push(kelivoMemoryPayload({ ...raw, id, content }));
  }

  // User profile fields
  const KNOWN_PROFILE_KEYS = ['preferred_name', 'gender', 'pronouns', 'preferred_language', 'timezone', 'occupation', 'location'];
  const profileMap = new Map();
  for (const f of profileFields) {
    if (!f || typeof f !== 'object') continue;
    const key = String(f.id || '').trim();
    if (!key || !/^(preferred_name|gender|pronouns|preferred_language|timezone|occupation|location|custom\.[A-Za-z0-9_\-]{1,32})$/.test(key)) continue;
    const value = String(f.value == null ? '' : f.value);
    if (!value.trim()) continue;
    const source = ['manual', 'tool', 'extracted', 'distilled'].includes(f.source) ? f.source : 'manual';
    profileMap.set(key, {
      id: key,
      value,
      source,
      updatedAt: msToKelivoUs(f.updatedAt || nowMs),
    });
  }
  const orderedProfileKeys = [
    ...KNOWN_PROFILE_KEYS.filter((k) => profileMap.has(k)),
    ...Array.from(profileMap.keys()).filter((k) => k.startsWith('custom.')).sort(),
  ];
  const profilePayloads = orderedProfileKeys.map((k) => profileMap.get(k));

  // Conversations & messages
  const convRows = [];
  const msgRows = [];
  const partRows = [];
  const uploadEntries = new Map(); // upload file name -> Buffer
  const assetRowMap = new Map(); // asset id -> row
  const msgAssetRows = []; // message_asset_rows
  const imageBytesCache = new Map(); // image id -> Buffer | null
  let imageRefCount = 0;
  const usedConvIds = new Set();
  const usedMsgIds = new Set();
  const usedGroupIds = new Set();
  for (const c of conversations) {
    if (!c || typeof c !== 'object') continue;
    let cid = String(c.id || '');
    if (!cid || usedConvIds.has(cid)) cid = kelivoRandomId('conv_', 12);
    usedConvIds.add(cid);
    const messages = Array.isArray(c.messages) ? c.messages : [];
    const validMsgs = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
    let order = 0;
    for (const m of validMsgs) {
      const content = String(m.content || '');
      const reasoning = String(m.reasoning || '');
      const isAsst = m.role === 'assistant';
      const msgImages = [];
      if (!isAsst && Array.isArray(m.images)) {
        for (const img of m.images) {
          if (!img || typeof img !== 'object') continue;
          const id = String(img.id || '');
          if (!IMAGE_ID_RE.test(id)) continue;
          let bytes = imageBytesCache.get(id);
          if (bytes === undefined) {
            bytes = await readUploadImageBytes(id);
            imageBytesCache.set(id, bytes || null);
          }
          if (!bytes) continue;
          const mime = /^image\/(png|jpeg|webp|gif)$/.test(String(img.mime || ''))
            ? String(img.mime)
            : imageMimeFromId(id);
          msgImages.push({ id, bytes, mime, fileName: `kw-${id}` });
        }
      }
      const hasImageRefs = !isAsst && Array.isArray(m.images) && m.images.length > 0;
      if (!content && !reasoning && !msgImages.length && !hasImageRefs) continue;
      let mid = String(m.id || '');
      if (!mid || usedMsgIds.has(mid)) mid = kelivoRandomId('msg_', 12);
      usedMsgIds.add(mid);
      const ts = msToKelivoUs(m.createdAt || c.createdAt || nowMs);
      const pid = isAsst && m.providerId && providerKeys.has(String(m.providerId)) ? providerKeys.get(String(m.providerId)) : null;
      const model = isAsst && pid && m.model ? String(m.model) : null;
      const usage = m.usage && typeof m.usage === 'object' ? m.usage : null;
      const promptTokens = usage && Number.isFinite(Number(usage.prompt_tokens)) ? Math.max(0, Math.round(Number(usage.prompt_tokens))) : null;
      const completionTokens = usage && Number.isFinite(Number(usage.completion_tokens)) ? Math.max(0, Math.round(Number(usage.completion_tokens))) : null;
      const totalTokens = promptTokens != null || completionTokens != null ? (promptTokens || 0) + (completionTokens || 0) : null;
      let rStart = null;
      let rEnd = null;
      const rSec = Number(m.reasoningSeconds);
      if (reasoning && Number.isFinite(rSec) && rSec > 0) {
        rEnd = ts;
        rStart = ts - Math.round(rSec * 1e6);
      }
      msgRows.push({
        id: mid,
        conversation_id: cid,
        role: m.role,
        timestamp: ts,
        model_id: model,
        provider_id: pid,
        total_tokens: totalTokens,
        is_streaming: 0,
        reasoning_start_at: rStart,
        reasoning_finished_at: rEnd,
        version: 0,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        message_order: order++,
        updated_at: ts,
      });
      let ordinal = 0;
      if (isAsst && reasoning) {
        partRows.push({ conversation_id: cid, revision_id: mid, ordinal: ordinal++, kind: 'reasoning', payload: reasoning, created_at: ts, updated_at: ts });
      }
      if (content) {
        partRows.push({ conversation_id: cid, revision_id: mid, ordinal: ordinal++, kind: 'text', payload: content, created_at: ts, updated_at: ts });
      }
      // Original Kelivo stores user image parts after the text part and keeps
      // the actual file under upload/ in the archive.
      for (const im of msgImages) {
        const uri = `kelivo-file:///upload/${im.fileName}`;
        partRows.push({
          conversation_id: cid, revision_id: mid, ordinal: ordinal++,
          kind: 'image', payload: JSON.stringify({ uri, mime: im.mime }), created_at: ts, updated_at: ts,
        });
        const sha = kelivoSha256(im.bytes);
        const assetId = `asset_${sha}`;
        if (!assetRowMap.has(assetId)) {
          assetRowMap.set(assetId, {
            id: assetId, content_hash: sha, path: uri, byte_size: im.bytes.length,
            created_at: ts, last_referenced_at: ts,
          });
        }
        msgAssetRows.push({ conversation_id: cid, revision_id: mid, asset_id: assetId, kind: 'image' });
        if (!uploadEntries.has(im.fileName)) uploadEntries.set(im.fileName, im.bytes);
        imageRefCount++;
      }
      // Image bytes unavailable: keep a placeholder so image-only turns survive.
      if (!isAsst && !content && !msgImages.length && hasImageRefs) {
        partRows.push({ conversation_id: cid, revision_id: mid, ordinal: ordinal++, kind: 'text', payload: '[图片]', created_at: ts, updated_at: ts });
      }
      if (isAsst) {
        partRows.push({ conversation_id: cid, revision_id: mid, ordinal: ordinal++, kind: 'assistant_round_end', payload: 'null', created_at: ts, updated_at: ts });
      }
    }
    if (!msgRows.some((r) => r.conversation_id === cid)) {
      // Keep empty conversations? The original app stores conversations with zero messages fine.
    }
    const aid = c.assistantId && assistantIds.has(String(c.assistantId)) ? String(c.assistantId) : null;
    const overridePid = c.providerId && providerKeys.has(String(c.providerId)) ? providerKeys.get(String(c.providerId)) : null;
    convRows.push({
      id: cid,
      title: String(c.title || '新话题'),
      created_at: msToKelivoUs(c.createdAt || c.updatedAt || nowMs),
      updated_at: msToKelivoUs(c.updatedAt || c.createdAt || nowMs),
      is_pinned: c.pinned ? 1 : 0,
      assistant_id: aid,
      chat_model_provider: overridePid,
      chat_model_id: overridePid && c.model ? String(c.model) : null,
    });
  }

  // Preferences: only keys the official Kelivo app actually knows about.
  // (WebUI-only memory options such as custom prompts / legacy mode are kept
  // local; writing unknown preference keys would pollute the original app.)
  const prefs = {};
  const activeAsst = store.settings && store.settings.activeAssistantId;
  if (activeAsst && assistantIds.has(String(activeAsst))) prefs.current_assistant_id_v1 = String(activeAsst);
  const mem = store.settings && store.settings.memory && typeof store.settings.memory === 'object' ? store.settings.memory : {};
  const memPid = mem.modelProviderId && providerKeys.has(String(mem.modelProviderId)) ? providerKeys.get(String(mem.modelProviderId)) : '';
  const memModel = memPid && mem.model ? String(mem.model) : '';
  if (memPid && memModel) prefs.memory_model_v1 = `${memPid}::${memModel}`;
  prefs.memory_model_thinking_enabled_v1 = mem.thinkingEnabled === true;

  const settingsJson = {
    ...prefs,
    assistants_v1: JSON.stringify(assistantPayloads),
    provider_configs_v1: JSON.stringify(providerPayloads),
    providers_order_v1: providerOrder,
    provider_groups_v1: '[]',
    mcp_servers_v1: '[]',
    world_books_v1: '[]',
    assistant_memories_v1: '[]',
    quick_phrases_v1: '[]',
    search_services_v1: '[]',
    tts_services_v1: '[]',
    instruction_injections_v1: '[]',
    assistant_tags_v1: '[]',
    memory_entries_v1: JSON.stringify(memPayloads),
    workspaces_v1: '[]',
    skills_v1: '[]',
    user_profile_fields_v1: JSON.stringify(profilePayloads),
  };

  const tmpDir = path.join(DATA_DIR, '.export');
  await fsp.mkdir(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `kelivo-export-${process.pid}-${Date.now()}.db`);
  let db;
  try {
    db = new DatabaseSync(dbFile);
    db.exec(schemaSql);
    db.exec('PRAGMA user_version = 9;');
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');

    // Preferences
    const insPref = db.prepare('INSERT INTO preference_rows (key, value, updated_at) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(prefs)) insPref.run(k, JSON.stringify(v), nowUs);

    // Providers
    const insProv = db.prepare('INSERT INTO provider_rows (provider_key, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
    providerOrder.forEach((key, i) => insProv.run(key, i, JSON.stringify(providerPayloads[key]), nowUs));

    // Assistants
    const insAsst = db.prepare('INSERT INTO assistant_rows (id, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
    assistantPayloads.forEach((a, i) => insAsst.run(a.id, i, JSON.stringify(a), nowUs));

    // Conversations
    const insConv = db.prepare(
      'INSERT INTO conversation_rows (id, title, created_at, updated_at, is_pinned, assistant_id, truncate_index, version_selections_json, summary, last_summarized_message_count, chat_suggestions_json, injected_memory_hash, last_memory_extracted_order, chat_model_provider, chat_model_id, extras_json) ' +
        "VALUES (?, ?, ?, ?, ?, ?, -1, '{}', NULL, 0, '[]', NULL, -1, ?, ?, '{}')"
    );
    for (const c of convRows) {
      insConv.run(c.id, c.title, c.created_at, c.updated_at, c.is_pinned, c.assistant_id, c.chat_model_provider, c.chat_model_id);
    }

    // Messages
    const insMsg = db.prepare(
      'INSERT INTO message_rows (id, conversation_id, role, timestamp, model_id, provider_id, total_tokens, is_streaming, reasoning_start_at, reasoning_finished_at, translation, reasoning_segments_json, group_id, version, prompt_tokens, completion_tokens, cached_tokens, duration_ms, message_order, updated_at, sender_id, extras_json) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, '{}')"
    );
    for (const r of msgRows) {
      let groupId = null;
      if (r.role === 'assistant') {
        do { groupId = kelivoRandomId('grp_', 12); } while (usedGroupIds.has(groupId));
        usedGroupIds.add(groupId);
      }
      insMsg.run(
        r.id, r.conversation_id, r.role, r.timestamp, r.model_id, r.provider_id, r.total_tokens, r.is_streaming,
        r.reasoning_start_at, r.reasoning_finished_at, groupId, r.version, r.prompt_tokens, r.completion_tokens,
        r.message_order, r.updated_at
      );
    }

    // Message parts
    const insPart = db.prepare(
      'INSERT INTO message_part_rows (conversation_id, revision_id, ordinal, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const p of partRows) insPart.run(p.conversation_id, p.revision_id, p.ordinal, p.kind, p.payload, p.created_at, p.updated_at);

    // Image assets referenced by message parts (same layout as original Kelivo)
    const insAsset = db.prepare(
      'INSERT OR IGNORE INTO asset_rows (id, content_hash, path, byte_size, width, height, thumbnail_path, created_at, last_referenced_at, extras_json) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, \'{}\')'
    );
    for (const a of assetRowMap.values()) insAsset.run(a.id, a.content_hash, a.path, a.byte_size, a.created_at, a.last_referenced_at);
    const insMsgAsset = db.prepare(
      'INSERT OR IGNORE INTO message_asset_rows (conversation_id, revision_id, asset_id, kind) VALUES (?, ?, ?, ?)'
    );
    for (const ma of msgAssetRows) insMsgAsset.run(ma.conversation_id, ma.revision_id, ma.asset_id, ma.kind);

    // Memory entries
    const insMem = db.prepare(
      'INSERT INTO memory_entry_rows (id, sort_order, scope, assistant_id, type, status, content, content_normalized, entry_created_at, entry_updated_at, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    memPayloads.forEach((m, i) => {
      const norm = String(m.content || '').trim().replace(/\s+/g, ' ').toLowerCase();
      insMem.run(m.id, i, m.scope, m.assistantId, m.type, m.status, m.content, norm, m.createdAt, m.updatedAt, JSON.stringify(m), nowUs);
    });

    // User profile fields
    const insProfile = db.prepare('INSERT INTO user_profile_field_rows (id, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
    profilePayloads.forEach((f, i) => insProfile.run(f.id, i, JSON.stringify(f), nowUs));

    // Storage metadata required by Kelivo's restore validation / startup
    const insMeta = db.prepare('INSERT INTO chat_storage_meta_rows (key, value) VALUES (?, ?)');
    insMeta.run('hive_migration_complete_v1', 'true');
    insMeta.run('business_migration_complete_v1', 'true');
    insMeta.run('database_identity_v1', crypto.randomUUID());
    db.exec('COMMIT;');
    db.exec('PRAGMA journal_mode = DELETE;');
    db.close();
    db = null;

    const dbBuf = await fsp.readFile(dbFile);
    const settingsBuf = Buffer.from(JSON.stringify(settingsJson), 'utf8');
    const conversationCount = convRows.length;
    const messageCount = msgRows.length;
    const includeFiles = uploadEntries.size > 0;
    const shaSettings = kelivoSha256(settingsBuf);
    const shaDb = kelivoSha256(dbBuf);
    const manifest = {
      format: 'kelivo-backup',
      formatVersion: 3,
      minimumReadableFormatVersion: 3,
      payloadKind: 'sqlite',
      createdAtUtc: new Date().toISOString(),
      appVersion: '1.3.11+2096',
      includeChats: true,
      includeFiles,
      secretsIncluded: true,
      businessEntityRowIds: {
        assistants_v1: assistantPayloads.map((a) => a.id),
        provider_groups_v1: [],
        mcp_servers_v1: [],
        world_books_v1: [],
        assistant_memories_v1: [],
        quick_phrases_v1: [],
        search_services_v1: [],
        tts_services_v1: [],
        instruction_injections_v1: [],
        assistant_tags_v1: [],
        memory_entries_v1: memPayloads.map((m) => m.id),
        workspaces_v1: [],
        skills_v1: [],
        user_profile_fields_v1: profilePayloads.map((f) => f.id),
      },
      scope: {
        chats: true,
        files: includeFiles,
        creations: false,
        assistants: true,
        providers: true,
        mcp: true,
        environmentVariables: true,
        skills: false,
        worldBooks: true,
        memories: true,
        quickPhrases: true,
        instructions: true,
        workspaces: false,
        searchServices: true,
        speechServices: true,
        settings: true,
      },
      database: {
        entry: 'database/kelivo.db',
        schemaVersion: 9,
        minimumReadableSchemaVersion: 2,
        conversationCount,
        messageCount,
      },
      entries: {
        'settings.json': { bytes: settingsBuf.length, sha256: shaSettings },
        'database/kelivo.db': { bytes: dbBuf.length, sha256: shaDb },
      },
    };
    const zipEntries = [
      { name: 'settings.json', data: settingsBuf },
      { name: 'database/kelivo.db', data: dbBuf },
    ];
    for (const [fileName, data] of uploadEntries) {
      const entryName = `upload/${fileName}`;
      zipEntries.push({ name: entryName, data });
      manifest.entries[entryName] = { bytes: data.length, sha256: kelivoSha256(data) };
    }
    const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
    zipEntries.push({ name: 'manifest.json', data: manifestBuf });
    const zip = makeZip(zipEntries);
    const stampDate = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${stampDate.getFullYear()}-${p2(stampDate.getMonth() + 1)}-${p2(stampDate.getDate())}T${p2(stampDate.getHours())}-${p2(stampDate.getMinutes())}-${p2(stampDate.getSeconds())}.${String(stampDate.getMilliseconds()).padStart(3, '0')}000`;
    return {
      zip,
      filename: `kelivo_backup_${stamp}.zip`,
      stats: {
        conversations: convRows.length,
        messages: messageCount,
        images: imageRefCount,
        providers: providerOrder.length,
        assistants: assistantPayloads.length,
        memories: memPayloads.length,
        profileFields: profilePayloads.length,
      },
    };
  } finally {
    try { if (db) db.close(); } catch { /* ignore */ }
    await fsp.unlink(dbFile).catch(() => {});
  }
}

async function handleExportKelivo(req, res) {
  try {
    const body = await readJsonBody(req, 128 * 1024 * 1024);
    const current = body && body.store && typeof body.store === 'object' ? normalizeStorePayload(body.store) : null;
    const store = current || (await loadStore());
    const out = await buildKelivoBackupZip(store);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': out.zip.length,
      'Content-Disposition': `attachment; filename="${out.filename}"`,
      'X-Kelivo-Filename': out.filename,
      'Cache-Control': 'no-store',
    });
    res.end(out.zip);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
  }
}

async function handleImportKelivo(req, res) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 512 * 1024 * 1024) return sendJson(res, 200, { ok: false, error: '备份文件过大（超过 512 MB）' });
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks);
    if (!buf.length) return sendJson(res, 200, { ok: false, error: '文件内容为空' });
    const converted = await convertKelivoZipToStore(buf);
    const current = await loadStore();
    let safetyFile = '';
    try {
      const autoDir = path.join(DATA_DIR, 'auto-backups');
      await fsp.mkdir(autoDir, { recursive: true });
      safetyFile = path.join('auto-backups', `before-restore-${davStamp()}.json`);
      await fsp.writeFile(path.join(DATA_DIR, safetyFile), JSON.stringify(current, null, 2), 'utf8');
    } catch {
      safetyFile = '';
    }
    const next = converted.store;
    if (!next.settings || typeof next.settings !== 'object') next.settings = {};
    if (!next.settings.webdav || !String(next.settings.webdav.url || '').trim()) {
      if (current.settings && current.settings.webdav) next.settings.webdav = current.settings.webdav;
    }
    await saveStore({
      settings: next.settings || {},
      providers: Array.isArray(next.providers) ? next.providers : [],
      conversations: Array.isArray(next.conversations) ? next.conversations : [],
      assistants: Array.isArray(next.assistants) ? next.assistants : [],
      memoryEntries: Array.isArray(next.memoryEntries) ? next.memoryEntries : [],
      profileFields: Array.isArray(next.profileFields) ? next.profileFields : [],
    });
    // Keep the original archive so future exports can merge WebUI edits onto
    // the original database / attachments instead of a lossy projection.
    try { await saveKelivoSource(DATA_DIR, buf); } catch { /* export falls back to projection */ }
    return sendJson(res, 200, { ok: true, store: next, stats: converted.stats, safetyFile: safetyFile.replace(/\\/g, '/') });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

async function handleWebdavRestore(req, res) {
  try {
    const body = await readJsonBody(req);
    const cfg = await resolveWebdavCfg(body);
    const filename = String(body.filename || '').trim();
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      return sendJson(res, 200, { ok: false, error: '备份文件名无效' });
    }
    const isKelivoZip = /\.zip$/i.test(filename);
    const isEncrypted = /\.kbackup$/i.test(filename);
    if (isEncrypted) {
      return sendJson(res, 200, { ok: false, error: '这是加密备份（.kbackup），需要先在原版 Kelivo 中输入备份密码解密后才能导入' });
    }
    const resp = await davFetch(cfg, 'GET', davFileUrl(cfg, filename), { timeout: isKelivoZip ? 120000 : 45000 });
    if (resp.status !== 200) {
      return sendJson(res, 200, { ok: false, error: davStatusError(resp.status) });
    }
    let next;
    let stats = null;
    let exportedAt = '';
    let sourceBuf = null;
    if (isKelivoZip) {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 512 * 1024 * 1024) return sendJson(res, 200, { ok: false, error: '备份文件过大（超过 512 MB）' });
      const converted = await convertKelivoZipToStore(buf);
      next = converted.store;
      stats = converted.stats;
      sourceBuf = buf;
    } else {
      const text = await resp.text();
      if (text.length > 64 * 1024 * 1024) return sendJson(res, 200, { ok: false, error: '备份文件过大（超过 64 MB）' });
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return sendJson(res, 200, { ok: false, error: '远程备份文件不是有效的 JSON' });
      }
      next = normalizeStorePayload(parsed);
      if (!next) return sendJson(res, 200, { ok: false, error: '远程备份格式不正确，缺少对话/设置等字段' });
      exportedAt = parsed.exportedAt || '';
    }

    // Keep a local safety copy of the outgoing data before overwriting it.
    const current = await loadStore();
    let safetyFile = '';
    try {
      const autoDir = path.join(DATA_DIR, 'auto-backups');
      await fsp.mkdir(autoDir, { recursive: true });
      safetyFile = path.join('auto-backups', `before-restore-${davStamp()}.json`);
      await fsp.writeFile(path.join(DATA_DIR, safetyFile), JSON.stringify(current, null, 2), 'utf8');
      const keep = (await fsp.readdir(autoDir)).filter((n) => /^before-restore-.*\.json$/.test(n)).sort();
      for (const old of keep.slice(0, Math.max(0, keep.length - 10))) {
        await fsp.unlink(path.join(autoDir, old)).catch(() => {});
      }
    } catch {
      safetyFile = '';
    }

    // Never lose the device's own WebDAV connection settings just because the
    // restored archive predates them (or came from another client).
    if ((!next.settings || typeof next.settings !== 'object') ) next.settings = {};
    if (!next.settings.webdav || !String(next.settings.webdav.url || '').trim()) {
      if (current.settings && current.settings.webdav) next.settings.webdav = current.settings.webdav;
    }

    await saveStore(next);
    if (sourceBuf) {
      try { await saveKelivoSource(DATA_DIR, sourceBuf); } catch { /* export falls back to projection */ }
    } else {
      await clearKelivoSource(DATA_DIR);
    }
    return sendJson(res, 200, {
      ok: true,
      store: next,
      stats,
      kind: isKelivoZip ? 'kelivo-zip' : 'json',
      safetyFile: safetyFile.replace(/\\/g, '/'),
      exportedAt,
    });
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: String((err && err.message) || err) });
  }
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

async function serveStatic(pathname, req, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    const stat = await fsp.stat(filePath);
    if (stat.isDirectory()) {
      return serveStatic(`${rel.replace(/\/?$/, '')}/index.html`, req, res);
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

function startServer() {
  const server = http.createServer(async (req, res) => {

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return sendJson(res, 400, { error: 'Bad URL' });
    }
    try {
      if (url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, name: 'kelivo-web', version: '1.0.0' });
      }
      if (url.pathname === '/api/auth/status' && req.method === 'GET') return await handleAuthStatus(req, res);
      if (url.pathname === '/api/auth/login' && req.method === 'POST') return await handleAuthLogin(req, res);
      if (url.pathname === '/api/auth/set-password' && req.method === 'POST') return await handleAuthSetPassword(req, res);
      if (url.pathname === '/api/auth/logout' && req.method === 'POST') return await handleAuthLogout(req, res);
      // When an access password is configured, all other /api routes need the
      // long-lived auth cookie. /api/health stays open for deploy health checks
      // and static files stay open so the login screen can load.
      if (url.pathname.startsWith('/api/')) {
        const auth = await loadAuth();
        if (!isAuthenticated(req, auth)) {
          return sendJson(res, 401, { error: 'unauthorized', authRequired: true });
        }
      }
      if (url.pathname === '/api/events' && req.method === 'GET') return handleEvents(req, res, url);
      if (url.pathname === '/api/lock' && req.method === 'POST') return await handleLock(req, res);
      if (url.pathname === '/api/unlock' && req.method === 'POST') return await handleUnlock(req, res);
      if (url.pathname === '/api/locks' && req.method === 'GET') {
        return sendJson(res, 200, { lock: activeLockInfo() });
      }
      if (url.pathname === '/api/store') {
        if (req.method === 'GET') {
          const store = await loadStore();
          const defaults = await loadWebdavDefaults();
          if (defaults) {
            if (!store.settings || typeof store.settings !== 'object') store.settings = {};
            const cur = store.settings.webdav && typeof store.settings.webdav === 'object' ? store.settings.webdav : null;
            if (!cur || !trimBase(cur.url)) {
              store.settings.webdav = defaults;
            } else {
              const sameUrl = trimBase(cur.url) === trimBase(defaults.url || '');
              store.settings.webdav = {
                url: cur.url || defaults.url || '',
                username: cur.username !== undefined && cur.username !== '' ? cur.username : sameUrl ? defaults.username || '' : '',
                password: cur.password !== undefined && cur.password !== '' ? cur.password : sameUrl ? defaults.password || '' : '',
              };
            }
          }
          return sendJson(res, 200, store);
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const next = await readJsonBody(req);
          if (!next || typeof next !== 'object') return sendJson(res, 400, { error: 'Invalid store' });
          const data = {
            settings: next.settings && typeof next.settings === 'object' ? next.settings : {},
            providers: Array.isArray(next.providers) ? next.providers : [],
            conversations: Array.isArray(next.conversations) ? next.conversations : [],
            assistants: Array.isArray(next.assistants) ? next.assistants : [],
            memoryEntries: Array.isArray(next.memoryEntries) ? next.memoryEntries : [],
            profileFields: Array.isArray(next.profileFields) ? next.profileFields : [],
          };
          const deviceId = next.deviceId ? String(next.deviceId) : '';
          const hasBaseRev = next._rev !== undefined && next._rev !== null && next._rev !== '';
          if (hasBaseRev) {
            const result = await saveStoreIfRev(data, next._rev, deviceId);
            if (result.locked) {
              return sendJson(res, 423, { ok: false, error: 'locked', lock: result.lock, store: await loadStore() });
            }
            if (result.conflict) {
              return sendJson(res, 409, { ok: false, error: 'conflict', _rev: result.current._rev, store: result.current });
            }
            return sendJson(res, 200, { ok: true, _rev: result._rev });
          }
          const lock = activeLockInfo();
          if (lock && deviceId && String(lock.deviceId) !== deviceId) {
            return sendJson(res, 423, { ok: false, error: 'locked', lock, store: await loadStore() });
          }
          await saveStore(data);
          return sendJson(res, 200, { ok: true, _rev: data._rev });
        }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      if (url.pathname === '/api/webdav/test' && req.method === 'POST') return await handleWebdavTest(req, res);
      if (url.pathname === '/api/webdav/list' && req.method === 'POST') return await handleWebdavList(req, res);
      if (url.pathname === '/api/webdav/backup' && req.method === 'POST') return await handleWebdavBackup(req, res);
      if (url.pathname === '/api/webdav/restore' && req.method === 'POST') return await handleWebdavRestore(req, res);
      if (url.pathname === '/api/backup/export-kelivo' && req.method === 'POST') return await handleExportKelivo(req, res);
      if (url.pathname === '/api/backup/import-kelivo' && req.method === 'POST') return await handleImportKelivo(req, res);
      if (url.pathname === '/api/backup/drop-source' && req.method === 'POST') {
        await clearKelivoSource(DATA_DIR);
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/uploads' && req.method === 'POST') return await handleImageUpload(req, res);
      if (url.pathname.startsWith('/api/uploads/') && (req.method === 'GET' || req.method === 'HEAD')) {
        return await serveUpload(url.pathname, req, res);
      }
      if (url.pathname === '/api/models' && req.method === 'POST') return await handleModels(req, res);
      if (url.pathname === '/api/websearch/test' && req.method === 'POST') return await handleWebSearchTest(req, res);
      if (url.pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
      if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(url.pathname, req, res);
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, 500, { error: String((err && err.message) || err) });
      else if (!res.writableEnded) res.end();
    }
  });


server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  Kelivo WebUI is running');
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  data: ${STORE_FILE}`);
  console.log('');
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=4180 node server.mjs`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
}

// Only start the HTTP server when this exact file is the Node entry point.
// Bundled cloud deployments (EdgeOne / Wrangler) rewrite import.meta.url, so
// also require the entry basename to be server.mjs.
const isMainEntry = (() => {
  try {
    if (typeof process === 'undefined' || !process.argv || !process.argv[1]) return false;
    const entry = path.resolve(process.argv[1]);
    if (path.basename(entry) !== 'server.mjs') return false;
    return entry === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (isMainEntry) startServer();
