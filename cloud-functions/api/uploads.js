// EdgeOne Makers cloud function route: POST /api/uploads (image upload).
import { edgeoneHandler } from '../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
