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
      };
      return handleCloudRequest(request, storage, env);
    }
    if (env && env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
};
