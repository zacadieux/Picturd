// A tiny Docker Engine API client over the Unix socket, just enough for the built-in updater:
// inspect containers and images, pull an image, create/start/stop/rename/remove containers.
// No dependencies: plain http requests on the socket.
const http = require('http');
const fs = require('fs');

const SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

class DockerError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function available() {
  try { return fs.statSync(SOCKET).isSocket(); } catch { return false; }
}

// One request. Resolves with the parsed JSON (or text) body; rejects on HTTP errors.
// onData, when given, receives each chunk of a streamed body (used for pull progress).
function request(method, path, body, { onData, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      socketPath: SOCKET, method, path, timeout,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => { chunks.push(c); if (onData) onData(c); });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        if (res.statusCode >= 400) return reject(new DockerError(res.statusCode, json?.message || text || `Docker answered ${res.statusCode}`));
        resolve(json ?? text);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const enc = encodeURIComponent;

// "ghcr.io/zacadieux/picturd:latest" -> { repo: 'ghcr.io/zacadieux/picturd', tag: 'latest' }.
// A digest reference (repo@sha256:...) or a bare image id can't be updated by pulling.
function parseRef(ref) {
  if (!ref || /^sha256:/.test(ref) || ref.includes('@')) return null;
  const slash = ref.lastIndexOf('/'), colon = ref.lastIndexOf(':');
  if (colon > slash) return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) };
  return { repo: ref, tag: 'latest' };
}

// Pulls an image. The body is a stream of JSON lines; the last error line (if any) means it failed.
async function pull(ref, onProgress) {
  const r = parseRef(ref);
  if (!r) throw new Error(`Can't pull ${ref}`);
  let buf = '', error = null;
  const layers = new Map();
  await request('POST', `/images/create?fromImage=${enc(r.repo)}&tag=${enc(r.tag)}`, undefined, {
    timeout: 30 * 60e3,
    onData: (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.error) error = m.error;
        if (m.id && m.progressDetail?.total) layers.set(m.id, m.progressDetail);
        if (onProgress) {
          let cur = 0, total = 0;
          for (const d of layers.values()) { cur += d.current || 0; total += d.total || 0; }
          onProgress({ status: m.status, current: cur, total });
        }
      }
    },
  });
  if (error) throw new Error(error);
}

// The id of the container this process runs in, or null when not in Docker.
function selfContainerId() {
  try {
    const m = fs.readFileSync('/proc/self/mountinfo', 'utf8').match(/\/(?:docker\/)?containers\/([0-9a-f]{64})\//);
    if (m) return m[1];
  } catch {}
  try {
    const m = fs.readFileSync('/proc/self/cgroup', 'utf8').match(/([0-9a-f]{64})/);
    if (m) return m[1];
  } catch {}
  return null;
}

module.exports = {
  SOCKET, DockerError, available, request, parseRef, pull, selfContainerId,
  inspectContainer: (id) => request('GET', `/containers/${enc(id)}/json`),
  inspectImage: (id) => request('GET', `/images/${enc(id)}/json`),
  createContainer: (name, body) => request('POST', `/containers/create${name ? `?name=${enc(name)}` : ''}`, body),
  startContainer: (id) => request('POST', `/containers/${enc(id)}/start`),
  stopContainer: (id, t = 20) => request('POST', `/containers/${enc(id)}/stop?t=${t}`, undefined, { timeout: (t + 30) * 1000 }),
  renameContainer: (id, name) => request('POST', `/containers/${enc(id)}/rename?name=${enc(name)}`),
  removeContainer: (id, force = true) => request('DELETE', `/containers/${enc(id)}?force=${force ? 1 : 0}`),
  connectNetwork: (net, body) => request('POST', `/networks/${enc(net)}/connect`, body),
  removeImage: (id) => request('DELETE', `/images/${enc(id)}`),
};
