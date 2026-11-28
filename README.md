# Picturd

A small, self-hosted photo gallery. Upload your photos and Picturd sorts them into a timeline by the date they were taken (read from EXIF), makes fast thumbnails, and lets you organise them into albums.

## Features

- **Upload** with the button or by dragging files anywhere onto the page, with a progress panel. Duplicates are detected by content hash and skipped.
- **Timeline** grouped by month and day, newest first, in a justified grid that keeps each photo's shape. It loads more as you scroll.
- **EXIF**: capture date, camera, lens, aperture, shutter, focal length, ISO and GPS. Photos with no EXIF date fall back to the file's last-modified time.
- **Thumbnails and previews** are generated as WebP on upload (480px and 2048px), with EXIF orientation applied. Originals are kept untouched.
- **Albums**: create, rename, delete, pick a cover, add from a selection, or upload straight into an album.
- **Favorites**.
- **Full-screen viewer** with arrow keys or swipe, an info panel (`I`), favorite (`F`), download original, add to album, and delete.
- **Search** by date or filename: `2023`, `june 2024`, `2024-06-15`, `15 june 2024`, `IMG_42`, or a camera name. There is also a from/to date range filter.
- **Multi-select**: click the circle on a photo, Shift-click for a range, or select a whole day at once. Then favorite, add to an album, remove from an album, or delete.
- **Optional password** (HTTP Basic auth).
- Works on phones, and follows the system light or dark theme.

Supported formats: JPEG, PNG, WebP, GIF, TIFF, AVIF. HEIC is not supported yet (see Roadmap).

## Run with Docker Compose

```bash
cp .env.example .env      # optional: set a password, port, timezone
docker compose up -d --build
```

Then open http://localhost:3000.

Everything Picturd stores lives in `./data`:

```
data/
  picturd.db     SQLite database (metadata, albums)
  originals/     your original files, in YYYY-MM folders
  thumbs/        480px WebP thumbnails
  previews/      2048px WebP previews for the viewer
```

To back up, copy the `data` folder (stop the container first, or use `sqlite3 picturd.db ".backup backup.db"`).

### Settings (`.env`)

| Variable | Default | What it does |
| --- | --- | --- |
| `PICTURD_PORT` | `3000` | Port on the host |
| `PICTURD_PASSWORD` | empty | If set, the browser asks for a password (any username works) |
| `MAX_UPLOAD_MB` | `200` | Largest single file accepted |
| `TZ` | `UTC` | Timezone used for file dates when a photo has no EXIF date |
| `PICTURD_IMPORT_DIR` | `./import` | Folder mounted read-only at `/import` for bulk import |

### Import an existing photo folder

Point `PICTURD_IMPORT_DIR` at your photo folder, restart, then run:

```bash
docker compose exec picturd node src/import.js /import
```

It walks the folder recursively and copies each photo into the library. Your source files are not changed. You can run it again later: photos already imported are skipped.

### Exposing it to the internet

Put Picturd behind a reverse proxy with HTTPS (Caddy, Traefik, nginx) and set `PICTURD_PASSWORD`. Basic auth sends the password with every request, so only use it over HTTPS.

## Run without Docker

Needs Node.js 20 or newer.

```bash
npm install
npm start              # http://localhost:3000, data in ./data
npm run dev            # restarts on file changes
npm test               # API tests
npm run import -- /path/to/photos
```

## How it is built

- **Backend**: Node.js, Express, SQLite (better-sqlite3), sharp for image processing, exifr for EXIF.
- **Frontend**: plain HTML, CSS and JavaScript modules in `public/`, with no build step.

```
src/server.js   HTTP API, media serving, auth
src/ingest.js   hashing, EXIF parsing, thumbnail/preview generation
src/search.js   turns "june 2024 img" into SQL filters
src/import.js   bulk import CLI
src/db.js       schema and data folders
public/         the web app
test/           API tests (node --test)
```

### API

| Method | Path | |
| --- | --- | --- |
| `POST` | `/api/photos` | multipart `files[]`, optional `albumId`, `lastModified[]` |
| `GET` | `/api/photos` | `q`, `from`, `to`, `album`, `favorite=1`, `limit`, `before` (cursor) |
| `GET` / `PATCH` / `DELETE` | `/api/photos/:id` | PATCH accepts `favorite`, `taken_at` |
| `POST` | `/api/photos/bulk` | `{ ids, action: delete \| favorite \| unfavorite }` |
| `GET` | `/api/timeline` | photo counts per month |
| `GET` / `POST` | `/api/albums` | |
| `GET` / `PATCH` / `DELETE` | `/api/albums/:id` | PATCH accepts `name`, `description`, `cover_photo_id` |
| `POST` | `/api/albums/:id/photos` | `{ photoIds }` |
| `POST` | `/api/albums/:id/photos/remove` | `{ photoIds }` |
| `GET` | `/media/thumb/:id`, `/media/preview/:id`, `/media/original/:id` | |

## Roadmap ideas

- HEIC/HEIF and RAW support (needs libheif / libraw in the image)
- Video playback
- Map view from GPS data
- Multiple users and share links
- Background job queue for very large imports
- Face and object search
