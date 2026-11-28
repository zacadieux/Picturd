# Deploying Picturd with Portainer

You need two files: the image for your server's CPU and the stack file.

| File | Use it for |
| --- | --- |
| `picturd-0.2.0-amd64.tar.gz` | Most PCs, NAS boxes and VPSs (Intel or AMD, `uname -m` shows `x86_64`) |
| `picturd-0.2.0-arm64.tar.gz` | Raspberry Pi 4/5 on a 64-bit OS, Ampere or Graviton servers, and other ARM machines (`uname -m` shows `aarch64`) |
| `portainer-stack.yml` | The stack definition |

The image includes Node.js, ffmpeg and ffprobe, so photos and videos work without anything else on the host.

## 1. Import the image

1. In Portainer, open your environment and go to **Images**.
2. Click **Import**, choose the `.tar.gz` file for your CPU, and click **Upload**.
3. When it finishes, `picturd:0.2.0` appears in the image list.

If the upload stalls on a big file, copy it to the server and load it there instead:

```bash
docker load -i picturd-0.2.0-amd64.tar.gz
```

## 2. Create the stack

1. Go to **Stacks** and click **Add stack**.
2. Name it `picturd`.
3. Choose **Web editor** and paste in the contents of `portainer-stack.yml`.
4. Optionally, under **Environment variables**, add:
   - `PICTURD_PORT`: the host port. The default is `3000`.
   - `TZ`: your timezone, for example `America/New_York`.
   - `TRUST_PROXY`: `1` if you put it behind a reverse proxy.
   - `MAX_UPLOAD_MB`: the largest single upload. The default is `4096`.
5. Click **Deploy the stack**.

The container shows as **healthy** after about 10 seconds.

## 3. First sign-in

Open `http://<your-server>:3000`. The first account you create becomes the admin. Add accounts for everyone else under **Manage users** in the account menu.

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

- Set `TRUST_PROXY=1` so secure cookies and the sign-in rate limit see the real client.
- Allow large request bodies so video uploads aren't cut off. In Nginx Proxy Manager, open the proxy host, go to **Advanced**, and add `client_max_body_size 0;`.
- Serve it over HTTPS.

## Updating

1. Import the new image under **Images**, as in step 1.
2. Change the `image:` tag in the stack if the version changed.
3. Click **Update the stack**.

Your data volume is kept. Database upgrades run automatically when the container starts.

## Building the images yourself

From the source folder, on any machine with Docker and Node.js:

```bash
deploy/build-images.sh dist
```

If Docker Hub rate-limits the base image pull, set `BASE=mirror.gcr.io/library/node:22-bookworm-slim` first.

You can also skip the import step: build the regular image with `docker compose build` on the server, then use that image name in the stack.
