// EdgeOne Makers cloud function route (health).
import { edgeoneHandler } from '../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
