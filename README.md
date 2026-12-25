# Picturd

[![Docker image](https://github.com/zacadieux/Picturd/actions/workflows/docker.yml/badge.svg)](https://github.com/zacadieux/Picturd/actions/workflows/docker.yml)

A small, self-hosted photo and video gallery for a household or a group of friends. Everyone gets their own account and private library. Upload photos and videos and Picturd sorts them into a timeline by the date they were taken, makes fast thumbnails, and lets you organise them into albums.

## Features

- **Drives**: admins add folders that already hold photos and videos, such as a NAS share, USB disk or old backup, and choose which users can see each one. Picturd indexes them in place, without copying, and rescans on a schedule (manual, 15 minutes to weekly) to pick up new, changed and deleted files. Only admins can delete files on a drive (through the trash, so they can be restored for 30 days); drives can take uploads and phone backups into drives you allow, and favorites stay per person. A drive can also fill albums by itself: one album for the whole drive, or one per top-level folder, for everyone who can see it. New files join after each scan; photos someone takes out of an album stay out, and an album they delete is not recreated. An admin can also let a drive take uploads: people then choose My library or the drive when they upload, and files are saved in the drive's `Picturd uploads/<username>/` folder (the folder must be mounted without `:ro`).
- **Accounts with private libraries.** The first person to open Picturd creates the admin account. Admins add, remove and reset other accounts under **Settings → Users**. Each person only ever sees their own photos, videos and albums.
- **Settings**: one place with sections for Profile (name, avatar color), Appearance (theme and thumbnail size), Library (start page, whether drive items show in the timeline, video autoplay, ask before deleting), and Sign-in & devices (change password, see where you're signed in, sign out other devices). Admins also get Users, Drives and a Server overview (version, disk space, configuration). Settings are saved to the account, so they follow you between devices.
- **Trash with undo**: deleting moves items to the Trash, with an Undo button on the confirmation. Restore or delete forever from the Trash page. Items are removed for good after 30 days (`TRASH_DAYS`).
- **Videos**: MP4, MOV, WebM, MKV, AVI, 3GP and MPEG. Picturd reads the recording date, duration, resolution and GPS (when present) with ffprobe, makes a poster thumbnail with ffmpeg, and plays videos in the viewer with seeking. Formats your browser can't play (for example some HEVC or AVI files) offer a download instead.
- **Upload** with the button or by dragging files anywhere onto the page, with a progress panel. Duplicates are detected by content hash and skipped.
- **Timeline** grouped by month and day, newest first, in a justified grid that keeps each item's shape. Month headers stick while you scroll, and a **date scrubber** on the right jumps straight to any month.
- **Zoom** the grid with the slider in the top bar.
- **EXIF**: capture date, camera, lens, aperture, shutter, focal length, ISO and GPS. Items with no capture date fall back to the file's last-modified time, and you can **edit the date** from the info panel.
- **Thumbnails and previews** are generated as WebP on upload, with orientation applied. Originals are kept untouched.
- **Albums**: create, rename, delete, pick a cover, add from a selection, or upload straight into an album.
- **Favorites** and a **Videos** view.
- **Full-screen viewer** with arrow keys or swipe, zoom and pan (double-click, scroll wheel, pinch, or Z; zooming in loads the full-resolution original), a slideshow (S), an info panel, favorite, download original, add to album, delete, and controls that fade away while you watch.
- **Search** by date, filename, camera, lens, drive folder or type: `2023`, `june 2024`, `2024-06-15`, `IMG_42`, `rome` (matches a drive folder named Rome), `videos`. There is also a from/to date range filter.
- **Multi-select**: click the circle on an item, Shift-click for a range, or select a whole day at once.
- **Shared albums**: share an album with other people on the server, as **Can view** or **Can add**. They find it under Albums → Shared with you, can browse, open and download it, and with Can add they upload or add their own photos and take out what they added. Shared photos don't show up in their own timeline. Leaving an album, or being removed from it, takes out what that person added.
- **Photo editing**: the pencil in the viewer (or E) opens an editor that works with a mouse or a finger: crop (free or Original, Square, 4:3, 3:2, 16:9), rotate, straighten (±45°, the frame fills itself), flip; brightness, contrast, highlights, shadows, saturation, warmth, vignette and sharpness, plus **Auto**; filters (Vivid, Warm, Cool, Fade, Mono, Noir, Sepia); undo/redo (Ctrl+Z, Ctrl+Shift+Z) and hold-to-compare. The server renders the edits from the full-size original with the same pixel code as the preview. **Save as a copy** saves a new photo, "name (edited).jpg", with the same date, place and camera, in the same albums of yours; a drive photo's copy goes next to it in its folder when you're an admin or the drive takes uploads, otherwise into your own library. For what you may delete, **Replace the original** saves the copy and moves the original to the trash (restorable for TRASH_DAYS, with Undo).
- **Duplicates**: a Duplicates page finds exact copies of the same file and photos that look the same (resized, re-saved or lightly edited), across your library and the drives you can see. Each set suggests the copy to keep (the largest, preferring one on a drive); you can pick another, move the rest to the trash, or mark a set as not duplicates. **Remove all exact copies** cleans up in one go, with Undo. Uploads also say when a file is already on a drive. Items indexed before this version are checked in the background.
- **Download as zip**: select any number of items and click **Download**, or use **Download** on an album, to get the originals in one zip. It streams as it's made, without temp files, so large downloads (ZIP64 past 4 GB) start right away.
- **Keyboard shortcuts**: `/` search, `u` upload, `← →` navigate, `Space` play or pause, `i` info, `f` favorite, `?` show all.
- Works on phones.

Supported photo formats: JPEG, PNG, WebP, GIF, TIFF, AVIF, and HEIC/HEIF (iPhone photos; decoded with libheif, which the Docker image includes. Outside Docker, install `libheif-examples` for `heif-dec` or `heif-convert`).

## Deploy with Portainer

GitHub Actions publishes a multi-arch image (amd64 and arm64) to `ghcr.io/zacadieux/picturd:latest` on every push to `main`. In Portainer, add a stack from **Repository**: use `https://github.com/zacadieux/Picturd` with compose path `deploy/portainer-stack.yml`. Full steps are in [deploy/PORTAINER.md](deploy/PORTAINER.md).

## Run with Docker Compose

```bash
cp .env.example .env      # optional: port, timezone, upload limit
docker compose up -d      # pulls ghcr.io/zacadieux/picturd:latest
# or build from this checkout instead:
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Then open http://localhost:3000 and create the first account. That account is the admin.

Everything Picturd stores lives in `./data`:

```
data/
  picturd.db     SQLite database (accounts, metadata, albums)
  originals/     original files, in u<user-id>/YYYY-MM folders
  thumbs/        480px WebP thumbnails (video posters too)
  previews/      2048px WebP previews for the viewer
```

To back up, copy the `data` folder (stop the container first, or use `sqlite3 picturd.db ".backup backup.db"`).

### Settings (`.env`)

| Variable | Default | What it does |
| --- | --- | --- |
| `PICTURD_PORT` | `3000` | Port on the host |
| `MAX_UPLOAD_MB` | `4096` | Largest single file accepted |
| `DUPLICATE_SIMILARITY` | `4` | How alike two photos must be to count as look-alikes: bits that may differ out of 64 (0 to 12). Lower is stricter |
| `SCAN_CONCURRENCY` | `3` | Files a drive scan indexes at once (1 to 8). Lower it on a slow NAS or a small CPU |
| `TRASH_DAYS` | `30` | Days deleted items stay in the trash before they're removed for good |
| `TZ` | `UTC` | Timezone used for file dates when an item has no capture date |
| `PICTURD_DRIVES_ROOT` | `/drives` | Drives must be mounted inside this folder (comma-separate several roots) |
| `TRUST_PROXY` | local network | Which reverse proxies to trust for client IPs and HTTPS. By default a proxy on this machine or a private network (where Docker puts one) is trusted. Set a hop count (`1`), the proxy's address or subnet, or `off`. Settings → Server warns when it's wrong |
| `PICTURD_BACKUPS` | on | Nightly copy of the database (`off` to turn it off). Settings → Server lists the copies and has **Back up now** |
| `PICTURD_BACKUP_DIR` | `<data>/backups` | Where database copies go. A folder on another disk is safer |
| `PICTURD_BACKUP_KEEP` | `7` | How many daily copies to keep |
| `PICTURD_BACKUP_HOUR` | `3` | Hour of the day (server time) the copy is made |
| `PICTURD_IMPORT_DIR` | `./import` | Folder mounted read-only at `/import` for bulk import |
| `PICTURD_UPDATE_URL` | the `server-latest` release's `latest.json` | Where the built-in updater checks for new versions (`off` to turn it off) |
| `PICTURD_UPDATE_WEBHOOK` | empty | Redeploy webhook that **Update now** calls when the Docker socket isn't mounted |

Built-in updater: admins see new versions in **Settings → Server**. Mount `/var/run/docker.sock:/var/run/docker.sock` to install them with one click (see [deploy/PORTAINER.md](deploy/PORTAINER.md#updating)).

### Import an existing photo folder

Point `PICTURD_IMPORT_DIR` at your photo folder, restart, then run:

```bash
docker compose exec picturd node src/import.js --user <username> /import
```

It walks the folder recursively and copies each photo and video into that person's library. Your source files are not changed. You can run it again later: photos already imported are skipped.

### Exposing it to the internet

Put Picturd behind a reverse proxy with HTTPS (Caddy, Traefik, nginx) (a proxy on the same machine or a private network is trusted by default; otherwise set `TRUST_PROXY`). Sign-in uses an HTTP-only session cookie (30 days), passwords are hashed with scrypt, sign-in attempts are rate limited, and cross-site write requests are rejected.

### Upgrading from v0.1

v0.1 had no accounts. When v0.2 starts on an old `data` folder it upgrades the database in place, and the first account you create takes over the existing library and albums. Back up `data` before upgrading.

## Run without Docker

Needs Node.js 20 or newer, and `ffmpeg` on the PATH for video support.

```bash
npm install
npm start              # http://localhost:3000, data in ./data
npm run dev            # restarts on file changes
npm test               # API tests (needs ffmpeg for the video test)
npm run import -- --user zac /path/to/photos
```

## How it is built

- **Backend**: Node.js, Express, SQLite (better-sqlite3), sharp for images, exifr for EXIF, ffmpeg/ffprobe for video.
- **Frontend**: plain HTML, CSS and JavaScript modules in `public/`, with no build step.

```
src/server.js   HTTP API, media serving, users
src/auth.js     password hashing, sessions, rate limiting
src/ingest.js   hashing, EXIF and video metadata, thumbnail/preview generation
src/search.js   turns "june 2024 img" into SQL filters
src/import.js   bulk import CLI
src/db.js       schema, migrations and data folders
public/         the web app
test/           API tests (node --test)
```

### API

All endpoints except `/api/auth/*` and `/healthz` need a signed-in session, and only ever touch the caller's own library.

| Method | Path | |
| --- | --- | --- |
| `GET` | `/api/auth/state` | `{ setupNeeded, user }` |
| `POST` | `/api/auth/setup` | first account only: `{ username, password, display_name }` |
| `POST` | `/api/auth/login`, `/api/auth/logout` | |
| `GET` / `PATCH` | `/api/me` | `display_name`, `color`, `settings`, `current_password` + `new_password` |
| `GET` / `POST` | `/api/users` | admin only |
| `PATCH` / `DELETE` | `/api/users/:id` | admin only: `is_admin`, `password`, `display_name` |
| `PUT` | `/api/users/:id/drives` | admin only: `{ source_ids }`, the drives this user can see |
| `GET` / `POST` | `/api/drives` | admin only: `{ name, path, scan_interval_min, user_ids, auto_album }` where `auto_album` is `null`, `"drive"` or `"folders"` |
| `PATCH` / `DELETE` | `/api/drives/:id` | admin only. DELETE removes the index and thumbnails, never the files |
| `POST` | `/api/drives/:id/scan` | admin only: rescan now |
| `GET` | `/api/drives/folders?path=` | admin only: folder picker inside `PICTURD_DRIVES_ROOT` |
| `GET` | `/api/me/drives` | drives the signed-in user can see |
| `POST` | `/api/photos` | multipart `files[]`, optional `albumId`, `driveId` (save onto a drive that allows uploads), `lastModified[]` |
| `GET` | `/api/photos` | `q`, `from`, `to`, `album`, `favorite=1`, `type=image\|video`, `source=<drive id>\|uploads`, `limit`, `before` (cursor) |
| `GET` / `PATCH` / `DELETE` | `/api/photos/:id` | PATCH accepts `favorite`, `taken_at` |
| `GET` | `/api/duplicates` | sets of exact copies and look-alikes: `{ groups: [{ key, kind, keep, removable, photos }], exact, similar, checking }` |
| `GET` / `PUT` | `/api/albums/:id/shares` | members of an album; PUT (owner only) `{ shares: [{ user_id, can_add }] }` replaces them |
| `POST` | `/api/albums/:id/leave` | leave an album shared with you |
| `GET` | `/api/people` | everyone else on the server, for sharing |
| `POST` | `/api/photos/:id/edit` | `{ edits: { rotate, flipH, flipV, straighten, crop: { x, y, w, h }, brightness, contrast, highlights, shadows, saturation, warmth, vignette, sharpness, filter }, replace? }`: save an edited copy (crop in 0..1 fractions, adjustments -100..100, sharpness 0..100, straighten ±45°). replace moves the original to the trash if you may delete it. Returns `{ status, photo, saved_to, replaced }` |
| `POST` | `/api/duplicates/dismiss` | `{ key }`: not duplicates, hide this set |
| `POST` | `/api/photos/zip` | form or JSON `ids` (comma-separated): the originals as one zip, streamed |
| `GET` | `/api/albums/:id/zip` | a whole album as one zip |
| `POST` | `/api/photos/bulk` | `{ ids, action: delete \| favorite \| unfavorite }` |
| `GET` | `/api/timeline` | item counts per month |
| `GET` / `POST` | `/api/albums` | |
| `GET` / `PATCH` / `DELETE` | `/api/albums/:id` | PATCH accepts `name`, `description`, `cover_photo_id` |
| `POST` | `/api/albums/:id/photos`, `/api/albums/:id/photos/remove` | `{ photoIds }` |
| `GET` | `/media/thumb/:id`, `/media/preview/:id`, `/media/original/:id` | originals support Range requests |

## Roadmap ideas

- RAW support (needs libraw in the image)
- Transcoding videos the browser can't play natively
- Map view from GPS data
- Shared albums between users, and public share links
- Background job queue for very large imports
- Face and object search
