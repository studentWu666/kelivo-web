// EdgeOne Makers cloud function route (webdav/backup).
import { edgeoneHandler } from '../../../cloud/edgeone.mjs';

export const onRequest = edgeoneHandler();
