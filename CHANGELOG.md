# Changelog

Picturd's built-in updater shows the section for the new version to admins in Settings > Server,
so keep each entry short and written for the person running the server. Add a `## <version>`
section when you bump the version in package.json.

## 0.17.0

- Sign-ins behind a reverse proxy: a proxy on the same machine or a private network (the usual Docker setup) is now trusted by default. Before, if TRUST_PROXY wasn't set, 10 wrong passwords from anyone locked everyone out for 15 minutes, and the sign-in cookie wasn't marked secure. Settings > Server warns if the proxy still isn't trusted.
- Nightly database backups: Picturd copies its database (accounts, albums, favorites, shares) every night and keeps the last 7. Settings > Server lists them, with Back up now and downloads. Photos and videos themselves aren't in the copy.
- Check library (Settings > Server): makes missing thumbnails again and lists uploads whose original file is gone, which can then go to the trash.
- Android app: photos the server refused before, like iPhone HEIC photos before 0.16, are backed up once the server has been updated.

## 0.16.1

- Android app: Phone backup closes when you leave it, so the app always comes back on the timeline, from the home screen or the recent apps list. Tapping the backup notification opens the timeline with Phone backup on top.

## 0.16.0

- Timeline, albums, favorites and search now fill the full width: photos are laid out in even rows like a photo wall, days sit side by side, and a long day carries on into the next row. No more empty space on the right or a lone photo on its own row, especially on phones.
- iPhone HEIC photos are now shown, with thumbnails, previews and editing. Uploads, drive scans and phone backups all pick them up; HEIC files that phone backup saved on a drive before show up after the drive's next scan. The original HEIC file is kept as is.
- Install Picturd on your home screen or desktop: "Add to Home Screen" (iPhone) or "Install app" (Chrome, Edge) now opens it in its own window with the Picturd icon.
- Albums can have a description. Click the album's name or "Add a description" on the album page.

## 0.15.6

- Android app: always opens on the timeline. It no longer opens backup setup after you sign in, and opening the app from the home screen no longer brings back Phone backup if it was left open. Backup is under Phone backup in the menu.

## 0.15.5

- Going Back to the timeline (or an album, favorites or search) puts you where you were, instead of at the top.
- Uploads and drive scans make thumbnails faster: each photo is now decoded once instead of twice.
- Album pages open faster on big albums.

## 0.15.4

- Android app: the sign-in screen starts with photos.cadicloud.com filled in. Another server can still be typed in.

## 0.15.3

- Duplicates page opens much faster on big libraries, and instantly when nothing has changed.
- Albums and Trash pages load faster on big libraries.
- Settings > Server shows the real database size (it left out recent changes).
- Phones: the search box hint is no longer cut off.
- Safari: the timeline no longer shifts when scrolling back up after a scrubber jump.

## 0.15.2

- Android app: opens on the timeline instead of the phone backup settings. Backup setup is offered once right after signing in, and is always under Phone backup in the menu.

## 0.15.1

- Faster timeline on big libraries: each page of photos loads in a few ms instead of about 80 ms at 100k items. The Videos page and searches with a year ("2019", "june 2019") are quicker too.
- Smoother scrolling far down a long timeline, and selecting photos stays quick after a long scroll.
- Jumping to a month with the timeline scrubber lands exactly on that month.
- Phone viewer: the date under the file name is no longer cut off.

## 0.15.0

- Built-in updater: Picturd now tells admins when a new version is out (Settings > Server) and can install it with one click.
- One-click updates need the Docker socket in the stack (see deploy/PORTAINER.md). Without it, Picturd shows how to update in Portainer.
- The Android app checks for new versions too, and installs them from inside the app.
