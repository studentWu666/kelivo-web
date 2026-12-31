#!/usr/bin/env node
/**
 * Tiny in-memory WebDAV server for offline testing of the backup/restore flow.
 * Supports PROPFIND, MKCOL, PUT, GET and Basic auth.
 *
 *   MOCK_DAV_USER=kelivo MOCK_DAV_PASS=testpass node tools/mock-webdav.mjs
 */
import http from 'node:http';

const PORT = Number(process.env.MOCK_DAV_PORT || 4998);
const USER = process.env.MOCK_DAV_USER || 'kelivo';
const PASS = process.env.MOCK_DAV_PASS || 'testpass';

/** dirs: Set of collection paths without trailing slash; files: Map path -> {body, mtime} */
const dirs = new Set(['/kelivo_backups']);
const files = new Map();

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function authorized(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const raw = Buffer.from(h.slice(6), 'base64').toString('utf8');
  return raw === `${USER}:${PASS}`;
}

function propfind(pathname, depth, res) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const entries = [];
  const addDir = (p) => {
    const name = p.split('/').filter(Boolean).pop() || '';
    entries.push({ href: `${p}/`, collection: true, name, mtime: new Date().toUTCString(), size: 0 });
  };
  if (dirs.has(clean)) {
    addDir(clean);
    if (depth !== '0') {
      for (const d of dirs) {
        if (d !== clean && d.startsWith(clean + '/') && !d.slice(clean.length + 1).includes('/')) addDir(d);
      }
      for (const [p, f] of files) {
        if (p.startsWith(clean + '/') && !p.slice(clean.length + 1).includes('/')) {
          entries.push({ href: p, collection: false, name: p.split('/').pop(), mtime: new Date(f.mtime).toUTCString(), size: Buffer.byteLength(f.body, 'utf8') });
        }
      }
    }
  } else {
    const f = files.get(clean);
    if (!f) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    entries.push({ href: clean, collection: false, name: clean.split('/').pop(), mtime: new Date(f.mtime).toUTCString(), size: Buffer.byteLength(f.body, 'utf8') });
  }
  const body = entries
    .map((e) => {
      const base = e.href.split('/').map(encodeURIComponent).join('/').replace(/%2F/g, '/');
      return (
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<D:response xmlns:D="DAV:">' +
        `<D:href>${xmlEsc(base)}</D:href>` +
        '<D:propstat><D:prop>' +
        `<D:displayname>${xmlEsc(e.name)}</D:displayname>` +
        (e.collection ? '<D:resourcetype><D:collection/></D:resourcetype>' : `<D:resourcetype/><D:getcontentlength>${e.size}</D:getcontentlength>`) +
        `<D:getlastmodified>${xmlEsc(e.mtime)}</D:getlastmodified>` +
        '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>' +
        '</D:response>'
      );
    })
    .join('');
  res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
  res.end(`<D:multistatus xmlns:D="DAV:">${body}</D:multistatus>`);
}

const server = http.createServer((req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mock-dav"' });
    return res.end('Unauthorized');
  }
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === '/__debug/files') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify([...files.keys()]));
  }
  if (req.method === 'PROPFIND') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => propfind(pathname, req.headers.depth || '1', res));
    return;
  }
  if (req.method === 'MKCOL') {
    const clean = pathname.replace(/\/+$/, '');
    if (dirs.has(clean)) {
      res.writeHead(405);
      return res.end();
    }
    dirs.add(clean);
    res.writeHead(201);
    return res.end();
  }
  if (req.method === 'PUT') {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024 * 1024) return req.destroy();
      chunks.push(c);
    });
    req.on('end', () => {
      const clean = pathname.replace(/\/+$/, '');
      const dir = clean.slice(0, clean.lastIndexOf('/')) || '/';
      if (!dirs.has(dir)) {
        res.writeHead(409);
        return res.end('Conflict');
      }
      const existed = files.has(clean);
      files.set(clean, { body: Buffer.concat(chunks).toString('utf8'), mtime: Date.now() });
      res.writeHead(existed ? 204 : 201);
      res.end();
    });
    return;
  }
  if (req.method === 'GET') {
    const clean = pathname.replace(/\/+$/, '');
    const f = files.get(clean);
    if (!f) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(f.body) });
    return res.end(f.body);
  }
  res.writeHead(405);
  res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock-webdav listening on http://127.0.0.1:${PORT}/kelivo_backups`);
});
