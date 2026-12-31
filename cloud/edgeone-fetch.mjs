/**
 * fetch() compatibility layer for EdgeOne Makers Node.js Cloud Functions.
 *
 * Why this exists:
 *   In the EdgeOne Makers Node 20 runtime, the native global fetch (undici) is
 *   routed through a platform egress proxy whose host placeholder
 *   `{{pages_proxy_host}}` is not always substituted (observed on both
 *   direct-upload and GitHub deployments as of 2027-01). Every outbound fetch
 *   then fails with:
 *       TypeError: fetch failed
 *         cause: getaddrinfo ENOTFOUND {{pages_proxy_host}}
 *   while plain `node:https` / `node:http` requests from the same function do
 *   reach the internet normally.
 *
 *   The shared API handler (cloud/app.mjs → server.mjs / web-tools.mjs) calls
 *   global fetch() everywhere, so for EdgeOne we install this shim once at
 *   function startup: a small fetch-compatible client built on node:http(s)
 *   that returns real `Response` objects (ReadableStream body, AbortSignal,
 *   redirects, gzip/deflate/br decompression).
 *
 *   Cloudflare Workers and the local Node server keep using their native fetch.
 */
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

const MAX_REDIRECTS = 10;

function toHeaders(init) {
  const h = new Headers();
  if (!init) return h;
  if (typeof init.forEach === 'function' && typeof init.get === 'function') {
    init.forEach((v, k) => h.append(k, v));
  } else if (Array.isArray(init)) {
    for (const [k, v] of init) h.append(k, v);
  } else if (typeof init === 'object') {
    for (const [k, v] of Object.entries(init)) {
      if (v == null) continue;
      if (Array.isArray(v)) v.forEach((x) => h.append(k, String(x)));
      else h.set(k, String(v));
    }
  }
  return h;
}

function bodyToBuffer(body) {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(String(body), 'utf8');
}

function requestOnce(url, method, headers, bodyBuf, signal) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      reject(new TypeError('fetch failed', { cause: new Error(`unsupported protocol: ${u.protocol}`) }));
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const opts = { method, headers: Object.fromEntries(headers.entries()), signal };
    const req = mod.request(u, opts, (res) => resolve(res));
    req.on('error', (err) => {
      if ((err && err.name === 'AbortError') || (signal && signal.aborted)) {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      } else {
        reject(new TypeError('fetch failed', { cause: err }));
      }
    });
    if (bodyBuf && bodyBuf.length) req.write(bodyBuf);
    req.end();
  });
}

function toResponse(res) {
  const status = res.statusCode || 0;
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v == null) continue;
    if (Array.isArray(v)) {
      if (k.toLowerCase() === 'set-cookie') v.forEach((x) => headers.append(k, x));
      else headers.set(k, v.join(', '));
    } else {
      headers.set(k, v);
    }
  }
  if (status === 204 || status === 205 || status === 304) {
    res.resume();
    return new Response(null, { status, statusText: res.statusMessage || '', headers });
  }
  const enc = String(res.headers['content-encoding'] || '').trim().toLowerCase();
  let stream = res;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
    else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
    else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
  } catch {
    stream = res;
  }
  if (enc) {
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  return new Response(Readable.toWeb(stream), {
    status,
    statusText: res.statusMessage || '',
    headers,
  });
}

export async function nodeFetch(input, init = {}) {
  let rawUrl;
  if (typeof input === 'string') rawUrl = input;
  else if (input instanceof URL) rawUrl = input.href;
  else if (input && typeof input.url === 'string') rawUrl = input.url;
  else rawUrl = String(input);

  let url = new URL(rawUrl).href;
  let method = String(init.method || 'GET').toUpperCase();
  const headers = toHeaders(init.headers);
  let bodyBuf = bodyToBuffer(init.body);
  const signal = init.signal || undefined;

  if (signal && signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  if (bodyBuf && bodyBuf.length && !headers.has('content-length')) {
    headers.set('content-length', String(bodyBuf.length));
  }

  for (let hop = 0; ; hop++) {
    const res = await requestOnce(url, method, headers, bodyBuf, signal);
    const status = res.statusCode || 0;
    const location = res.headers.location;
    if (location && [301, 302, 303, 307, 308].includes(status) && hop < MAX_REDIRECTS) {
      res.resume();
      url = new URL(location, url).href;
      const toGet = status === 303 || ((status === 301 || status === 302) && method === 'POST');
      if (toGet && method !== 'GET') {
        method = 'GET';
        bodyBuf = null;
        headers.delete('content-type');
        headers.delete('content-length');
      }
      continue;
    }
    return toResponse(res);
  }
}

let installed = false;

/** Replace globalThis.fetch with the node:https based implementation (idempotent). */
export function installEdgeOneFetch() {
  if (installed) return;
  installed = true;
  globalThis.fetch = nodeFetch;
}
