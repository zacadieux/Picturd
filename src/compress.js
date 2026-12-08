// Gzip for text responses, with no extra dependency. Photo pages are JSON of up to a few hundred
// items (about 125 KB for 240), and app.js is about 140 KB: both shrink to roughly a fifth, which
// matters over a phone connection or a VPN back home. Images and videos are already compressed,
// so media responses are left alone.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MIN_BYTES = 1024;
const TEXT_TYPE = /^(application\/json|text\/|application\/javascript|image\/svg\+xml)/;
const acceptsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

// Wraps res.send so JSON and HTML bodies go out gzipped when the client accepts it.
// Express computes the ETag from the body it is given, so 304s keep working.
function gzipResponses(req, res, next) {
  if (!acceptsGzip(req)) return next();
  const send = res.send;
  res.send = function (body) {
    res.send = send;
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      const type = res.get('Content-Type') || '';
      const len = Buffer.byteLength(body);
      if (len >= MIN_BYTES && TEXT_TYPE.test(type) && !res.get('Content-Encoding')) {
        res.set('Content-Encoding', 'gzip');
        res.vary('Accept-Encoding');
        return send.call(this, zlib.gzipSync(body, { level: 5 }));
      }
    }
    return send.call(this, body);
  };
  next();
}

// Serves the frontend's text files (app.js, app.css, ...) gzipped from memory. Each file is
// compressed once, and again only if it changes on disk. Anything else falls through to
// express.static.
function staticGzip(root, cacheControl) {
  const cache = new Map();
  const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html' };
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !acceptsGzip(req)) return next();
    const ext = path.extname(req.path);
    if (!TYPES[ext] || req.path.includes('..')) return next();
    const file = path.join(root, req.path);
    let st;
    try { st = fs.statSync(file); } catch { return next(); }
    if (!st.isFile()) return next();
    let c = cache.get(file);
    if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
      const raw = fs.readFileSync(file);
      const gz = zlib.gzipSync(raw, { level: 9 });
      c = { mtime: st.mtimeMs, size: st.size, gz, etag: `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20)}-gz"` };
      cache.set(file, c);
    }
    res.set({ 'Content-Type': `${TYPES[ext]}; charset=utf-8`, 'Cache-Control': cacheControl(file), ETag: c.etag, Vary: 'Accept-Encoding' });
    if (req.headers['if-none-match'] === c.etag) return res.status(304).end();
    res.set({ 'Content-Encoding': 'gzip', 'Content-Length': c.gz.length });
    res.end(req.method === 'HEAD' ? undefined : c.gz);
  };
}

module.exports = { gzipResponses, staticGzip };
