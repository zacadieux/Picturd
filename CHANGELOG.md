# Changelog

Picturd's built-in updater shows the section for the new version to admins in Settings > Server,
so keep each entry short and written for the person running the server. Add a `## <version>`
section when you bump the version in package.json.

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
