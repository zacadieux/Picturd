# Deploying Picturd with Portainer

Every push to `main` builds a Picturd image for amd64 and arm64 with GitHub Actions, and publishes it at:

```
ghcr.io/zacadieux/picturd:latest
```

Portainer pulls the image straight from there and picks the right architecture for your server. The image includes ffmpeg, so photos and videos both work without anything else installed on the host.

## Option A: stack from the Git repository (recommended)

Portainer keeps the stack file in sync with GitHub.

1. In Portainer, go to **Stacks** and click **Add stack**.
2. Name it `picturd` and choose **Repository**.
3. Fill in:
   - **Repository URL**: `https://github.com/zacadieux/Picturd`
   - **Repository reference**: `refs/heads/main`
   - **Compose path**: `deploy/portainer-stack.yml`
4. Optionally, turn on **GitOps updates**, so stack file changes on GitHub are applied automatically. Turn on **Re-pull image** too, so Portainer also picks up new images.
5. Optionally, add environment variables (see below).
6. Click **Deploy the stack**.

## Option B: paste the stack

1. Go to **Stacks**, click **Add stack**, and choose **Web editor**.
2. Paste the contents of [`portainer-stack.yml`](portainer-stack.yml).
3. Click **Deploy the stack**.

## Environment variables

All of these are optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `PICTURD_TAG` | `latest` | Image tag. Follow `latest`, pin a version such as `0.10.0`, or `0.10` for the newest 0.10.x |
| `PICTURD_PORT` | `3000` | Port on the host |
| `TZ` | `UTC` | Your timezone, for example `America/New_York` |
| `TRUST_PROXY` | local network | Which reverse proxies to trust for client IPs and HTTPS. By default a proxy on this machine or a private network (where Docker puts one) is trusted. Set a hop count (`1`), the proxy's address or subnet, or `off`. Settings → Server warns when it's wrong |
| `PICTURD_BACKUPS` | on | Nightly copy of the database (`off` to turn it off). Settings → Server lists the copies and has **Back up now** |
| `PICTURD_BACKUP_DIR` | `<data>/backups` | Where database copies go. A folder on another disk is safer |
| `PICTURD_BACKUP_KEEP` | `7` | How many daily copies to keep |
| `PICTURD_BACKUP_HOUR` | `3` | Hour of the day (server time) the copy is made |
| `MAX_UPLOAD_MB` | `4096` | Largest single upload |
| `TRASH_DAYS` | `30` | Days deleted items stay in the trash |
| `SCAN_CONCURRENCY` | `3` | Files a drive scan indexes at once (1 to 8). Lower it on a slow NAS or a small CPU |
| `DUPLICATE_SIMILARITY` | `4` | How alike two photos must be to show as look-alikes on the Duplicates page (0 to 12, lower is stricter) |
| `PICTURD_UPDATE_URL` | the `server-latest` release's `latest.json` | Where Picturd checks for new versions. `off` turns the check off |
| `PICTURD_UPDATE_WEBHOOK` | empty | A redeploy webhook (Portainer Business stack webhook) that **Update now** calls when the Docker socket isn't mounted |

## Drives (scan existing folders and disks)

Picturd can index folders that already hold photos and videos, such as a NAS share, a USB disk or an old backup. It reads them in place: nothing is copied, existing files are only deleted when an admin deletes them (see below), and only thumbnails are stored in Picturd's volume.

1. Picturd runs in Docker, so it only sees folders mounted into the container under `/drives`. The stack file mounts the host's `/mnt` (disks and NAS shares) and `/media` (USB drives) there, writable, so drives can take uploads and phone backups:
   ```yaml
       volumes:
         - picturd-data:/data
         - /mnt:/drives/mnt
         - /media:/drives/media
         # - /volume1/photo:/drives/photo   # Synology, or any other folder
   ```
   Add `:ro` to the end of a line (for example `- /mnt:/drives/mnt:ro`) if you want that folder read-only. Stacks made before 0.11.6 had `:ro` on both lines; remove it to let drives take uploads.
   If your photos live somewhere else, add a line for that folder, then click **Update the stack**. If you made the stack in the Web editor before version 0.4.2, add the two lines above yourself. A USB disk plugged in after the container started shows up after a restart of the stack.
2. In Picturd, open **Settings → Drives** (the account menu has a shortcut under Admin).
3. Click **Add drive** and browse to the folder (or type its path, like `/drives/mnt/nas/photos`). The window shows which folder will be added and how many photos are directly inside. Give it a name, choose how often to rescan (manual, every 15 minutes, hourly, every 6 hours, daily or weekly), and tick who can see it.
4. The first scan starts right away. Its progress shows on the page.

Each person sees the drives they've been given in their sidebar, timeline, search and albums. You can also change a person's drives from **Settings → Users**, using **Drive access**.

People can view, download, favorite and add drive items to albums, but not re-date them.

**Deleting drive files (admins only).** An admin can delete photos and videos on a drive the same way as their own: select them, or open one and press Delete. They go to the admin's **Trash** first and disappear for everyone, and the file stays on the drive so it can be restored for 30 days (`TRASH_DAYS`). When the trash is emptied, or after those days, the file is deleted from the drive itself. This needs the drive mounted without `:ro`. Other people can't delete drive files.

Rescans pick up new, changed and deleted files. If a drive is missing or empty when a scan runs, for example an unplugged USB disk, Picturd keeps its index instead of wiping it.

**Remove** on a drive only deletes Picturd's index and thumbnails. It never touches the files.

### Uploading into a drive

Drives are mounted writable, but Picturd only writes to a drive you allow. To let people upload (and back up their phones) straight onto a drive:

1. Make sure the drive's folder isn't mounted with `:ro`. With the default stack lines (`- /mnt:/drives/mnt` and `- /media:/drives/media`) there's nothing to do.
2. In Picturd, open **Settings → Drives → Edit** on the drive and tick **Allow uploads to this drive**. If the folder is still read-only, the window says so.

Now everyone who can see the drive gets a choice when they upload: **My library** (private, can be deleted later) or the drive. Files sent to the drive are saved in `Picturd uploads/<username>/<YYYY-MM>/` inside it, then indexed like the rest of the drive. Like other drive items they're read-only in Picturd, so delete them on the drive itself if needed.

## First sign-in

Open `http://<your-server>:3000`. The first account you create becomes the admin. Add accounts for everyone else under **Settings → Users**.

## Updating

### From inside Picturd (built-in updater)

Picturd checks for a new version every few hours. When one is out, admins get a notice and **Settings → Server** shows the version and what's new.

To install it with one click (**Update now**), let Picturd manage its own container by adding the Docker socket to the stack's `volumes:` and updating the stack once:

```yaml
      - /var/run/docker.sock:/var/run/docker.sock
```

Picturd then pulls its image again (the same tag the stack uses, so this needs `latest` or a `0.x` tag, not a pinned version) and starts a short-lived helper container that swaps the old container for a new one with the same settings, ports, volumes and networks. If the new version doesn't start and pass its health check, the helper puts the old container back. The page reloads by itself on the new version.

The Docker socket gives Picturd admins control of Docker on that machine. If you'd rather not, leave it out: Picturd still tells you about updates, and you apply them in Portainer as below. With Portainer Business you can instead set `PICTURD_UPDATE_WEBHOOK` to the stack's webhook URL, and **Update now** calls it.

To turn the update check off, set `PICTURD_UPDATE_URL` to `off`.

### From Portainer

- **Following `latest`**: open the stack, click **Update the stack**, and tick **Re-pull image and redeploy**. With GitOps updates and Re-pull image turned on, Portainer does this for you.
- **Pinned tag**: change `PICTURD_TAG` to the new version (for example `0.10.0`) and update the stack.

Your data volume is kept. Database upgrades run automatically when the container starts, so check **Settings → Server** afterwards for the version. Going back to an older version after an upgrade isn't supported, so back up first if you might want to.

After updating to 0.9 or later, Picturd checks photos indexed earlier for duplicates in the background (two at a time, so a NAS isn't swamped). The Duplicates page shows the progress.

Every build of `main` is published as `latest`, as its version from `package.json` (such as `0.10.0` and `0.10`), and as `sha-<commit>`. A Git tag such as `v0.11.0` also publishes `0.11.0`.

## Where your data lives

The library sits in the named volume `picturd_picturd-data`. Portainer adds the stack name as a prefix. On most hosts that volume is at `/var/lib/docker/volumes/picturd_picturd-data/_data`.

To keep the library in a folder you choose, for example on a NAS share, replace `picturd-data:/data` in the stack with a host path such as `/srv/picturd:/data`.

To back up, stop the stack and copy that folder or volume.

## Bulk import an existing photo folder

1. Add a read-only mount to the stack, such as `- /path/to/photos:/import:ro`, and update the stack.
2. Open the container in Portainer, choose **Console**, and connect with `/bin/sh`.
3. Run:

```sh
node src/import.js --user <username> /import
```

## Behind a reverse proxy (Nginx Proxy Manager, Traefik, Caddy)

- A proxy on the same machine or a private network (the usual Docker setup) is trusted by default, so secure cookies and the sign-in rate limit see the real client. If Settings → Server says the proxy isn't trusted, set `TRUST_PROXY` to its address or to `1`.
- Allow large request bodies so video uploads aren't cut off. In Nginx Proxy Manager, open the proxy host, go to **Advanced**, and add `client_max_body_size 0;`.
- Serve it over HTTPS.

## Restoring a database backup

Picturd copies its database (accounts, albums, favorites, shares, what's indexed where) every night into `backups/` in the data volume, or `PICTURD_BACKUP_DIR`. Photos and videos are not in it. To restore one:

1. Stop the stack.
2. In the data volume, replace `picturd.db` with the backup you want (for example `backups/picturd-2026-12-24.db`), and delete `picturd.db-wal` and `picturd.db-shm`.
3. Start the stack, then run **Check library** in Settings → Server to rebuild any missing thumbnails.

## Troubleshooting

- **"failed to read dockerfile: open Dockerfile: no such file or directory"**: the stack is trying to build the image instead of pulling it. Use the stack file from this guide: in a Repository stack, set **Compose path** to `deploy/portainer-stack.yml`; in the Web editor, paste `deploy/portainer-stack.yml`, not a file with a `build:` line. Picturd before 0.11.2 had `build: .` in the root `docker-compose.yml`, which causes this error.
- **A USB disk or NAS share mounted after the stack started doesn't show up**: restart the stack. If your host supports shared mounts (most Linux servers with systemd do), you can avoid this by adding `,rslave` to the line, for example `- /media:/drives/media:ro,rslave`. If the deploy then fails with "not a shared or slave mount", remove it again.
- **"Mounted read-only" when allowing uploads into a drive**: that folder's line in the stack still ends in `:ro`. Remove `:ro` and click **Update the stack**. If the share itself is read-only on the NAS (for example an NFS or SMB mount with `ro` on the host), change it there too.
- **Container shows as unhealthy**: open its logs in Portainer. Picturd prints why it stopped, for example a data folder it can't write to.

- **`pull access denied` or `unauthorized` from ghcr.io**: the package is private. On GitHub, go to your profile, then **Packages**, then **picturd**, then **Package settings**. Set the visibility to **Public**. To keep it private instead, add a registry in Portainer (**Registries**, **Add registry**, **Custom**). Use URL `ghcr.io`, your GitHub username, and a personal access token with the `read:packages` scope.
- **No server with internet access, or you want an offline copy**: `deploy/build-images.sh dist` builds importable `.tar.gz` images for both architectures. Import one under **Images**, then **Import**, and set `image:` in the stack to the imported name (the script prints it, such as `picturd:0.10.0`).
