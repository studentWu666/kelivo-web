// EdgeOne Makers cloud function route: GET /api/uploads/:id (serve uploaded image).
import { edgeoneHandler } from '../../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
