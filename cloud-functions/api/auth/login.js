// EdgeOne Makers cloud function route (auth/login).
import { edgeoneHandler } from '../../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
