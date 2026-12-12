// Built-in updater. Like the other apps' updaters, Picturd reads a small "latest.json" that CI
// publishes with each release ({ version, build, notes, ... }), tells admins when a newer
// version is out, and installs it with one click:
//   - With the Docker socket mounted (/var/run/docker.sock), Picturd pulls its own image again and
//     starts a helper container (src/update-helper.js) that swaps the old container for a new one.
//   - Or with PICTURD_UPDATE_WEBHOOK set (a Portainer stack/service webhook, or anything else that
//     redeploys), Picturd calls that URL.
//   - Otherwise it shows the update and how to apply it in Portainer.
// Picturd only ever pulls the image reference its own container already uses, never one named in
// latest.json, so the manifest can tell it that an update exists but not what to run.
const fs = require('fs');
const path = require('path');
const docker = require('./docker');
const { DIRS } = require('./db');

const VERSION = require('../package.json').version;
const DEFAULT_URL = 'https://github.com/zacadieux/Picturd/releases/download/server-latest/latest.json';
const RAW_URL = process.env.PICTURD_UPDATE_URL ?? DEFAULT_URL;
const MANIFEST_URL = /^(|0|off|false|no)$/i.test(RAW_URL.trim()) ? null : RAW_URL.trim();
const WEBHOOK = (process.env.PICTURD_UPDATE_WEBHOOK || '').trim();
const CHECK_EVERY = 6 * 3600e3;
const STATUS_FILE = path.join(DIRS.root, 'update-status.json');

const state = { latest: null, checkedAt: null, error: null, job: { state: 'idle' } };

// 0.14.1 < 0.15.0 < 0.15.0.1; anything after a "-" (0.15.0-beta) sorts before the plain version.
function compareVersions(a, b) {
  const split = (v) => { const [main, pre] = String(v).replace(/^v/, '').split('-'); return { n: main.split('.').map((x) => parseInt(x, 10) || 0), pre: pre || '' }; };
  const A = split(a), B = split(b);
  for (let i = 0; i < Math.max(A.n.length, B.n.length); i++) {
    const d = (A.n[i] || 0) - (B.n[i] || 0);
    if (d) return Math.sign(d);
  }
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;
  if (!B.pre) return -1;
  return A.pre < B.pre ? -1 : 1;
}

async function check() {
  if (!MANIFEST_URL) return state;
  try {
    const r = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': `Picturd/${VERSION}`, Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error(`The update server answered ${r.status}`);
    const m = await r.json();
    if (!m || typeof m.version !== 'string' || !/^\d+(\.\d+)*(-[\w.]+)?$/.test(m.version)) throw new Error('The update information is not valid');
    state.latest = {
      version: m.version, build: Number.isFinite(+m.build) ? +m.build : null,
      notes: typeof m.notes === 'string' ? m.notes.slice(0, 4000) : '',
      date: typeof m.date === 'string' ? m.date : null,
      url: typeof m.url === 'string' && /^https:\/\//.test(m.url) ? m.url : null,
    };
    state.error = null;
  } catch (e) {
    state.error = e.name === 'TimeoutError' ? 'The update server did not answer' : e.message;
  }
  state.checkedAt = new Date().toISOString();
  return state;
}

// How (and whether) this server can install an update by itself. Cached for a minute.
let methodCache = null;
async function applyMethod() {
  if (methodCache && Date.now() - methodCache.at < 60e3) return methodCache.value;
  let value;
  if (docker.available()) {
    const id = docker.selfContainerId();
    try {
      if (!id) throw new Error('Picturd could not find its own container');
      const c = await docker.inspectContainer(id);
      const ref = c.Config.Image, parsed = docker.parseRef(ref);
      if (!parsed) value = { method: null, reason: 'pinned', image: ref, detail: `The container runs a fixed image (${ref}), so there's nothing newer to pull.` };
      else if (/^v?\d+\.\d+\.\d+$/.test(parsed.tag)) value = { method: null, reason: 'pinned', image: ref, detail: `The stack is pinned to version ${parsed.tag} (PICTURD_TAG). Set PICTURD_TAG to latest in Portainer to get updates.` };
      else value = { method: 'docker', image: ref, container: c.Id, name: c.Name.replace(/^\//, '') };
    } catch (e) {
      value = { method: WEBHOOK ? 'webhook' : null, reason: 'docker-error', detail: `Picturd can see the Docker socket but couldn't use it: ${e.message}` };
    }
  } else if (WEBHOOK) value = { method: 'webhook' };
  else value = { method: null, reason: 'no-docker' };
  methodCache = { at: Date.now(), value };
  return value;
}

function lastUpdate() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { return null; }
}

async function status() {
  const apply = await applyMethod();
  return {
    current: VERSION,
    enabled: !!MANIFEST_URL,
    latest: state.latest,
    available: !!state.latest && compareVersions(state.latest.version, VERSION) > 0,
    checked_at: state.checkedAt,
    error: state.error,
    apply,
    job: state.job,
    last: lastUpdate(),
  };
}

const setJob = (j) => { state.job = { ...j, at: new Date().toISOString() }; };

async function runDockerUpdate(apply) {
  setJob({ state: 'pulling', message: `Downloading ${apply.image}`, current: 0, total: 0 });
  await docker.pull(apply.image, (p) => { state.job.current = p.current; state.job.total = p.total; });
  const [img, self] = await Promise.all([docker.inspectImage(apply.image), docker.inspectContainer(apply.container)]);
  if (img.Id === self.Image) {
    const tag = docker.parseRef(apply.image).tag;
    return setJob({ state: 'current', message: `This server already runs the newest ${tag} image. If a newer version is out, its image may still be building: try again in a few minutes.` });
  }
  setJob({ state: 'restarting', message: 'Restarting Picturd on the new version' });
  try { fs.writeFileSync(STATUS_FILE, JSON.stringify({ state: 'running', from: VERSION, at: new Date().toISOString() })); } catch {}
  // The helper runs from the NEW image, with this container's volumes (the Docker socket and /data).
  const helper = await docker.createContainer(`${apply.name}-updater-${Date.now().toString(36)}`, {
    Image: img.Id,
    Cmd: ['node', 'src/update-helper.js', apply.container, apply.image, STATUS_FILE, VERSION],
    Labels: { 'app.picturd.updater': '1' },
    Healthcheck: { Test: ['NONE'] },
    HostConfig: { VolumesFrom: [apply.container], AutoRemove: true, NetworkMode: 'none' },
  });
  await docker.startContainer(helper.Id);
}

async function runWebhook() {
  setJob({ state: 'restarting', message: 'Asked the redeploy webhook to update Picturd' });
  const r = await fetch(WEBHOOK, { method: 'POST', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`The update webhook answered ${r.status}`);
}

async function apply() {
  if (['pulling', 'restarting'].includes(state.job.state)) return state.job;
  methodCache = null;
  const how = await applyMethod();
  if (!how.method) { const e = new Error(how.detail || 'This server can\'t update itself. Update the stack in Portainer instead.'); e.status = 409; throw e; }
  setJob({ state: 'pulling', message: 'Starting' });
  (how.method === 'docker' ? runDockerUpdate(how) : runWebhook()).catch((e) => {
    console.error('Update failed:', e.message);
    setJob({ state: 'failed', message: e.message });
  });
  return state.job;
}

function start() {
  if (!MANIFEST_URL) return;
  setTimeout(() => check().catch(() => {}), 30e3).unref();
  setInterval(() => check().catch(() => {}), CHECK_EVERY).unref();
}

module.exports = { VERSION, MANIFEST_URL, compareVersions, check, status, apply, start, applyMethod };
