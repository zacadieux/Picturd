// Runs in a short-lived helper container that Picturd starts from the NEW image when an admin
// clicks "Update now". A container can't replace itself, so this one does it from outside:
//   stop the old Picturd container -> rename it -> create a new one with the same settings and
//   the new image -> start it -> wait until it's healthy -> remove the old one.
// If the new container doesn't come up, it is removed and the old one is renamed back and started.
// The outcome is written to <data>/update-status.json, which the running Picturd shows in Settings > Server.
//
//   node src/update-helper.js <old container id> <image reference> <status file> <old version>
const fs = require('fs');
const docker = require('./docker');

const [oldId, imageRef, statusFile, fromVersion] = process.argv.slice(2);
const log = (...a) => console.log(new Date().toISOString(), ...a);

function writeStatus(s) {
  if (!statusFile) return;
  try { fs.writeFileSync(statusFile, JSON.stringify({ ...s, at: new Date().toISOString() })); } catch (e) { log('Could not write status:', e.message); }
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The new container's settings: the old container's, minus whatever only came from the OLD image,
// so the new image's own defaults (command, env such as NODE_VERSION, labels like the version) apply.
function buildConfig(old, oldImage) {
  const img = oldImage?.Config || {};
  const cfg = { ...old.Config, Image: imageRef };
  if (cfg.Hostname && old.Id.startsWith(cfg.Hostname)) delete cfg.Hostname; // Docker's default hostname is the id
  const imgEnv = new Set(img.Env || []);
  cfg.Env = (cfg.Env || []).filter((e) => !imgEnv.has(e));
  const labels = { ...(cfg.Labels || {}) };
  for (const [k, v] of Object.entries(img.Labels || {})) if (labels[k] === v) delete labels[k];
  cfg.Labels = labels;
  for (const k of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'ExposedPorts', 'Volumes', 'Healthcheck', 'StopSignal', 'Shell', 'OnBuild', 'ArgsEscaped']) {
    if (k in cfg && same(cfg[k], img[k])) delete cfg[k];
  }
  // Exposed ports that the stack publishes must stay declared.
  const ports = Object.keys(old.HostConfig?.PortBindings || {});
  if (ports.length) cfg.ExposedPorts = { ...(cfg.ExposedPorts || {}), ...Object.fromEntries(ports.map((p) => [p, {}])) };

  const mode = old.HostConfig?.NetworkMode || '';
  const nets = Object.entries(old.NetworkSettings?.Networks || {});
  const endpoint = (ep) => ({
    Aliases: (ep.Aliases || []).filter((a) => !old.Id.startsWith(a)),
    IPAMConfig: ep.IPAMConfig || undefined,
    Links: ep.Links || undefined,
    DriverOpts: ep.DriverOpts || undefined,
  });
  let first = null, rest = [];
  if (nets.length && !/^(host|none|container:)/.test(mode)) {
    const i = Math.max(0, nets.findIndex(([n]) => n === mode));
    first = nets[i]; rest = nets.filter((_, j) => j !== i);
  }
  return {
    body: { ...cfg, HostConfig: old.HostConfig, NetworkingConfig: first ? { EndpointsConfig: { [first[0]]: endpoint(first[1]) } } : undefined },
    extraNetworks: rest.map(([n, ep]) => [n, endpoint(ep)]),
  };
}

// Running, and healthy if the image has a health check. Gives a slow start up to ~2 minutes.
async function waitHealthy(id) {
  const until = Date.now() + 120e3;
  while (Date.now() < until) {
    await sleep(3000);
    const c = await docker.inspectContainer(id);
    if (!c.State.Running) throw new Error(`The new container stopped (exit code ${c.State.ExitCode})`);
    const h = c.State.Health?.Status;
    if (!h || h === 'healthy') return;
    if (h === 'unhealthy') throw new Error('The new container is unhealthy');
  }
  log('Still starting after 2 minutes; keeping it.');
}

async function main() {
  if (!oldId || !imageRef) throw new Error('usage: update-helper.js <container> <image> [status file]');
  const old = await docker.inspectContainer(oldId);
  const name = old.Name.replace(/^\//, '');
  const oldImage = await docker.inspectImage(old.Image).catch(() => null);
  const from = fromVersion || null;
  const { body, extraNetworks } = buildConfig(old, oldImage);
  writeStatus({ state: 'running', from });

  log(`Stopping ${name}`);
  await docker.stopContainer(old.Id, 20);
  const parked = `${name}-old-${Date.now().toString(36)}`;
  await docker.renameContainer(old.Id, parked);

  let created = null;
  try {
    log(`Creating ${name} from ${imageRef}`);
    created = await docker.createContainer(name, body);
    for (const [net, ep] of extraNetworks) await docker.connectNetwork(net, { Container: created.Id, EndpointConfig: ep });
    await docker.startContainer(created.Id);
    await waitHealthy(created.Id);
  } catch (e) {
    log('Update failed, putting the old container back:', e.message);
    if (created) await docker.removeContainer(created.Id).catch(() => {});
    await docker.renameContainer(old.Id, name).catch((x) => log('Rename back failed:', x.message));
    await docker.startContainer(old.Id).catch((x) => log('Restart failed:', x.message));
    writeStatus({ state: 'failed', from, error: e.message });
    return;
  }
  log('New container is up, removing the old one');
  await docker.removeContainer(old.Id).catch((e) => log('Could not remove the old container:', e.message));
  // The old image is no longer used by anything here; Docker refuses if something else still uses it.
  if (oldImage && oldImage.Id !== (await docker.inspectContainer(created.Id)).Image) await docker.removeImage(oldImage.Id).catch(() => {});
  writeStatus({ state: 'done', from });
}

if (require.main === module) {
  main().then(() => process.exit(0), (e) => { log('Update failed:', e.message); writeStatus({ state: 'failed', from: fromVersion || null, error: e.message }); process.exit(1); });
}

module.exports = { buildConfig };
