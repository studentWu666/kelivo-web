/**
 * Cloudflare Workers entry point.
 *
 * - /api/*  → shared cloud handler (storage: Workers KV binding `KELIVO_KV`)
 * - other   → static assets from ./public via the `ASSETS` binding configured
 *             in wrangler.jsonc (Workers Static Assets)
 */
import { handleCloudRequest } from './app.mjs';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const kv = env && env.KELIVO_KV;
      const storage = {
        async get() {
          if (!kv) throw new Error('未绑定 KV 命名空间：请确认 wrangler.jsonc 中的 KELIVO_KV 绑定已创建');
          return await kv.get('store');
        },
        async set(text) {
          if (!kv) throw new Error('未绑定 KV 命名空间：请确认 wrangler.jsonc 中的 KELIVO_KV 绑定已创建');
          await kv.put('store', text);
        },
        async getImage(id) {
          if (!kv) throw new Error('未绑定 KV 命名空间：请确认 wrangler.jsonc 中的 KELIVO_KV 绑定已创建');
          const got = await kv.getWithMetadata('img:' + id, 'arrayBuffer');
          if (!got || !got.value) return null;
          const bytes = new Uint8Array(got.value);
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          }
          const mime = got.metadata && typeof got.metadata === 'object' ? got.metadata.mime : '';
          return { mime: typeof mime === 'string' ? mime : '', base64: btoa(bin) };
        },
        async setImage(id, bytes, mime) {
          if (!kv) throw new Error('未绑定 KV 命名空间：请确认 wrangler.jsonc 中的 KELIVO_KV 绑定已创建');
          const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
          await kv.put('img:' + id, data, { metadata: { mime } });
        },
      };
      return handleCloudRequest(request, storage, env);
    }
    if (env && env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
};
