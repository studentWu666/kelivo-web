// EdgeOne Makers cloud function route (chat).
import { edgeoneHandler } from '../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
