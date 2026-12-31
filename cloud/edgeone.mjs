/**
 * EdgeOne Makers Cloud Function helper shared by every route file under
 * cloud-functions/api/ (one concrete file per route, because the platform's
 * deploy-time builder only reliably registers named routes — a catch-all
 * `[[default]].js` with a plain `onRequest` export silently falls through to
 * static files after a GitHub-import build).
 */
import { getStore } from '@edgeone/pages-blob';
import { handleCloudRequest } from './app.mjs';
import { installEdgeOneFetch } from './edgeone-fetch.mjs';

// Patch global fetch before any request is handled (see edgeone-fetch.mjs).
installEdgeOneFetch();

let blobStore = null;
function blob() {
  if (!blobStore) blobStore = getStore({ name: 'kelivo-web', consistency: 'strong' });
  return blobStore;
}

/**
 * Returns an EdgeOne `onRequest` handler that serves /api/* via the shared
 * cloud handler (storage: EdgeOne Blob, key `store.json`).
 */
export function edgeoneHandler() {
  return async function onRequest(context) {
    const request = context.request;
    const storage = {
      async get() {
        const value = await blob().get('store.json', { type: 'text' });
        return value == null ? null : value;
      },
      async set(text) {
        await blob().set('store.json', text);
      },
    };
    return handleCloudRequest(request, storage, context.env || {});
  };
}
