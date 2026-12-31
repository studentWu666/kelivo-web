/**
 * EdgeOne Makers Cloud Function (Node.js runtime) — catch-all for /api/*.
 *
 * Storage: EdgeOne Makers Blob (key `store.json` in the `kelivo-web` store),
 * using strong consistency so a save is visible to the next read.
 */
import { getStore } from '@edgeone/pages-blob';
import { handleCloudRequest } from '../../cloud/app.mjs';

export async function onRequest(context) {
  const request = context.request;
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });

  const store = getStore({ name: 'kelivo-web', consistency: 'strong' });
  const storage = {
    async get() {
      const value = await store.get('store.json', { type: 'text' });
      return value == null ? null : value;
    },
    async set(text) {
      await store.set('store.json', text);
    },
  };
  return handleCloudRequest(request, storage, context.env || {});
}
