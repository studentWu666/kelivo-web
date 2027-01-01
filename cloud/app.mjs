/**
 * Shared, runtime-agnostic entry for the cloud deployments
 * (Cloudflare Workers / EdgeOne Makers Cloud Functions).
 *
 * It reuses the exact same chat proxy, web-tool loop and model fetching code
 * as the local server (server.mjs) and only swaps the storage layer:
 *   - local Node server : ./data/store.json on disk
 *   - Cloudflare Worker : Workers KV binding `KELIVO_KV`
 *   - EdgeOne Makers    : Blob storage via @edgeone/pages-blob
 *
 * Local-only features that need the filesystem / node:sqlite (Kelivo ZIP
 * backup export & import, WebDAV backup) are answered with a clear 501.
 */
import {
  fetchModelIds,
  streamOpenAI,
  streamAnthropic,
  streamGemini,
  chatOpenAI,
  chatAnthropic,
  chatGemini,
  planIsActive,
  hydrateChatImages,
  decodeImageUpload,
  imageMetaFromUpload,
  imageMimeFromId,
  isValidImageId,
} from '../server.mjs';
import { WebToolError, planWebTools, testLocalSearch } from '../web-tools.mjs';
import { createMemoryPlan } from '../memory-tools.mjs';
import { createImageToolPlan } from '../image-tools.mjs';

const VERSION = '1.0.0';

const EMPTY_STORE = () => ({
  settings: {},
  providers: [],
  conversations: [],
  assistants: [],
  memoryEntries: [],
  profileFields: [],
});

const LOCAL_ONLY_MESSAGE =
  '云端版仅保存对话数据到平台存储，暂不支持原版 Kelivo ZIP 备份与 WebDAV（它们依赖本机文件系统与 SQLite）。请在本地运行 node server.mjs 使用这些功能。';

// Node fetch wraps the real socket/DNS/TLS error in err.cause; surface it so
// cloud logs / SSE errors are actionable instead of a bare "fetch failed".
function errorText(err) {
  const parts = [];
  let cur = err;
  for (let depth = 0; cur && depth < 4; depth++) {
    const msg = typeof cur === 'string' ? cur : cur.message || String(cur);
    const code = cur && cur.code ? String(cur.code) : '';
    const piece = code && !String(msg).includes(code) ? `${code}: ${msg}` : String(msg);
    if (piece && !parts.includes(piece)) parts.push(piece);
    cur = cur && cur.cause;
  }
  return parts.join(' <- ') || 'unknown error';
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function normalizeStore(raw) {
  let j = raw;
  if (typeof raw === 'string') {
    try {
      j = raw ? JSON.parse(raw) : {};
    } catch {
      j = {};
    }
  }
  if (!j || typeof j !== 'object') j = {};
  return {
    _rev: Number(j._rev) || 0,
    settings: j.settings && typeof j.settings === 'object' ? j.settings : {},
    providers: Array.isArray(j.providers) ? j.providers : [],
    conversations: Array.isArray(j.conversations) ? j.conversations : [],
    assistants: Array.isArray(j.assistants) ? j.assistants : [],
    memoryEntries: Array.isArray(j.memoryEntries) ? j.memoryEntries : [],
    profileFields: Array.isArray(j.profileFields) ? j.profileFields : [],
  };
}

async function handleChat(request, storage) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: '无效的请求体' }, 400);
  }
  const { provider, model, messages } = payload || {};
  if (!provider || typeof provider !== 'object') return json({ error: '缺少 provider 配置' }, 400);
  if (!model) return json({ error: '缺少模型名称' }, 400);
  if (!Array.isArray(messages) || !messages.length) return json({ error: '没有可发送的消息' }, 400);

  await hydrateChatImages(payload, async (id) => (storage && typeof storage.getImage === 'function' ? await storage.getImage(id) : null));

  const encoder = new TextEncoder();
  const controller = new AbortController();
  let ctrl = null;
  let closed = false;
  const stream = new ReadableStream({
    start(c) {
      ctrl = c;
    },
    cancel() {
      closed = true;
      controller.abort();
    },
  });
  const writeRaw = (text) => {
    if (closed || !ctrl) return;
    try {
      ctrl.enqueue(encoder.encode(text));
    } catch {
      /* stream already closed */
    }
  };
  const write = (obj) => writeRaw(`data: ${JSON.stringify(obj)}\n\n`);
  // SSE comment heartbeat: keeps the connection alive (and lets clients/proxies
  // tell a live stream from a dead one) during long silent stretches such as
  // reasoning models before their first token, slow web fetches, or tool rounds.
  const heartbeat = setInterval(() => writeRaw(': keep-alive\n\n'), 10000);
  try {
    if (request.signal) request.signal.addEventListener('abort', () => controller.abort(), { once: true });
  } catch {
    /* ignore */
  }

  const type = provider.type || 'openai';
  (async () => {
    try {
      let plan = null;
      if (payload.webTools && typeof payload.webTools === 'object') {
        try {
          plan = planWebTools(provider, model, payload.webTools);
        } catch (err) {
          if (err instanceof WebToolError) {
            write({ type: 'error', message: err.message });
            write({ type: 'done' });
            return;
          }
          throw err;
        }
      }
      const memoryPlan = createMemoryPlan(payload, {
        mutate: async (fn) => {
          const current = normalizeStore(await storage.get());
          const out = await fn(current);
          if (out && out.save) {
            current._rev = Math.max(Date.now(), Number(current._rev) + 1, 1);
            await storage.set(JSON.stringify(current));
          }
          return out;
        },
      });
      if (memoryPlan) plan = plan || { search: null, fetch: null };
      if (memoryPlan) plan.memory = memoryPlan;
      const imagePlan = createImageToolPlan(payload, async (id) => (storage && typeof storage.getImage === 'function' ? await storage.getImage(id) : null));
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
        write({ type: 'error', message: errorText(err) });
      }
    } finally {
      clearInterval(heartbeat);
      if (!closed) {
        closed = true;
        try {
          ctrl.close();
        } catch {
          /* already closed */
        }
      }
    }
  })();

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

/**
 * @param {Request} request
 * @param {{ get: () => Promise<string|object|null>, set: (text: string) => Promise<void> }} storage
 * @param {Record<string, unknown>} [env]
 * @returns {Promise<Response>}
 */
// Optional single-user password gate for cloud deployments: set the
// KELIVO_PASSWORD environment variable to require a password. A correct login
// issues a 10-year HttpOnly cookie signed with HMAC-SHA256(password).
const CLOUD_AUTH_COOKIE = 'kelivo_auth';
const CLOUD_AUTH_MAX_AGE = 315360000;

async function cloudAuthToken(password) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('kelivo-auth-v1')));
  let out = '';
  for (const b of sig) out += b.toString(16).padStart(2, '0');
  return out;
}

function cloudCookieValue(request, name) {
  const raw = String((request.headers && request.headers.get && request.headers.get('cookie')) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  }
  return '';
}

function safeEqualString(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function cloudAuthCookie(request, token, clear) {
  const parts = [
    `${CLOUD_AUTH_COOKIE}=${clear ? '' : encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${clear ? 0 : CLOUD_AUTH_MAX_AGE}`,
  ];
  try {
    if (new URL(request.url).protocol === 'https:') parts.push('Secure');
  } catch {
    /* ignore */
  }
  return parts.join('; ');
}

function jsonWithCookie(data, status, cookie) {
  const res = json(data, status);
  if (cookie) res.headers.set('Set-Cookie', cookie);
  return res;
}

export async function handleCloudRequest(request, storage, env) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return json({ error: 'Bad URL' }, 400);
  }
  const method = String(request.method || 'GET').toUpperCase();
  const pathname = url.pathname;

  const envPassword = env && env.KELIVO_PASSWORD ? String(env.KELIVO_PASSWORD) : '';
  const expectedAuth = envPassword ? await cloudAuthToken(envPassword) : '';
  const cloudAuthed =
    !envPassword || safeEqualString(cloudCookieValue(request, CLOUD_AUTH_COOKIE), expectedAuth);

  try {
    if (pathname === '/api/health') {
      return json({
        ok: true,
        name: 'kelivo-web',
        version: VERSION,
        cloud: true,
        capabilities: { backup: false, webdav: false, store: 'remote', uploads: true },
      });
    }

    if (pathname === '/api/auth/status' && method === 'GET') {
      return json({ enabled: !!envPassword, authenticated: cloudAuthed, source: envPassword ? 'env' : 'none' });
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!envPassword) return json({ ok: true, enabled: false });
      let body = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const pw = body && typeof body.password === 'string' ? body.password : '';
      if (!pw) return json({ ok: false, error: '请输入密码' }, 400);
      const given = await cloudAuthToken(pw);
      if (!safeEqualString(given, expectedAuth)) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return json({ ok: false, error: '密码不正确' }, 401);
      }
      return jsonWithCookie({ ok: true }, 200, cloudAuthCookie(request, expectedAuth, false));
    }
    if (pathname === '/api/auth/logout' && method === 'POST') {
      return jsonWithCookie({ ok: true }, 200, cloudAuthCookie(request, '', true));
    }
    if (pathname === '/api/auth/set-password' && method === 'POST') {
      return json({ ok: false, error: '云端版请通过环境变量 KELIVO_PASSWORD 配置访问密码' }, 403);
    }
    // Require the auth cookie for all other API routes when a password is set.
    if (pathname.startsWith('/api/') && envPassword && !cloudAuthed) {
      return json({ error: 'unauthorized', authRequired: true }, 401);
    }

    if (pathname === '/api/store') {
      if (method === 'GET') {
        let raw = null;
        try {
          raw = await storage.get();
        } catch (err) {
          return json({ error: errorText(err) }, 500);
        }
        return json(normalizeStore(raw));
      }
      if (method === 'PUT' || method === 'POST') {
        let next;
        try {
          next = await request.json();
        } catch {
          return json({ error: 'Invalid JSON body' }, 400);
        }
        if (!next || typeof next !== 'object') return json({ error: 'Invalid store' }, 400);
        const hasBaseRev = next._rev !== undefined && next._rev !== null && next._rev !== '';
        let current = null;
        try {
          current = normalizeStore(await storage.get());
        } catch (err) {
          current = null;
        }
        if (hasBaseRev && current && Number(next._rev) !== Number(current._rev)) {
          return json({ ok: false, error: 'conflict', _rev: current._rev, store: current }, 409);
        }
        const data = normalizeStore(next);
        data._rev = Math.max(Date.now(), Number(current && current._rev) + 1, Number(next._rev) + 1, 1);
        try {
          await storage.set(JSON.stringify(data));
        } catch (err) {
          return json({ error: errorText(err) }, 500);
        }
        return json({ ok: true, _rev: data._rev });
      }
      return json({ error: 'Method not allowed' }, 405);
    }

    if (pathname === '/api/models' && method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (!body || !body.provider || typeof body.provider !== 'object') return json({ error: '缺少 provider 配置' }, 400);
      try {
        const models = await fetchModelIds(body.provider);
        return json({ models });
      } catch (err) {
        return json({ error: errorText(err) }, 502);
      }
    }

    if (pathname === '/api/websearch/test' && method === 'POST') {
      try {
        let body = {};
        try {
          body = await request.json();
        } catch {
          body = {};
        }
        const out = await testLocalSearch(body && body.webTools ? body.webTools : body, body && body.query);
        return json({ ok: true, ...out });
      } catch (err) {
        return json({ ok: false, error: errorText(err) });
      }
    }

    if (pathname === '/api/uploads' && method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      let up;
      try {
        up = decodeImageUpload(body);
      } catch (err) {
        return json({ ok: false, error: String((err && err.message) || err) });
      }
      if (!storage || typeof storage.setImage !== 'function') {
        return json({ ok: false, error: '当前云端存储不支持图片上传' }, 501);
      }
      try {
        await storage.setImage(up.id, up.bytes, up.mime);
      } catch (err) {
        return json({ ok: false, error: errorText(err) }, 500);
      }
      return json({ ok: true, image: imageMetaFromUpload(up) });
    }

    if (pathname.startsWith('/api/uploads/') && (method === 'GET' || method === 'HEAD')) {
      let id = '';
      try {
        id = decodeURIComponent(pathname.slice('/api/uploads/'.length));
      } catch {
        id = '';
      }
      if (!isValidImageId(id)) return json({ error: 'Not found' }, 404);
      if (!storage || typeof storage.getImage !== 'function') return json({ error: '当前云端存储不支持图片' }, 501);
      let got = null;
      try {
        got = await storage.getImage(id);
      } catch (err) {
        return json({ error: errorText(err) }, 500);
      }
      if (!got || typeof got.base64 !== 'string' || !got.base64) return json({ error: 'Not found' }, 404);
      const bytes = Buffer.from(got.base64, 'base64');
      const headers = {
        'Content-Type': got.mime || imageMimeFromId(id) || 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
      };
      return new Response(method === 'HEAD' ? null : bytes, { status: 200, headers });
    }

    if (pathname === '/api/chat' && method === 'POST') return await handleChat(request, storage);

    if (pathname.startsWith('/api/backup/') || pathname.startsWith('/api/webdav/')) {
      return json({ ok: false, error: LOCAL_ONLY_MESSAGE }, 501);
    }

    return json({ error: 'Not found' }, 404);
  } catch (err) {
    console.error('[cloud-api]', errorText(err));
    return json({ error: errorText(err) }, 500);
  }
}
