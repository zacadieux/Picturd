# Changelog

Picturd's built-in updater shows the section for the new version to admins in Settings > Server,
so keep each entry short and written for the person running the server. Add a `## <version>`
section when you bump the version in package.json.

## 0.15.0

- Built-in updater: Picturd now tells admins when a new version is out (Settings > Server) and can install it with one click.
- One-click updates need the Docker socket in the stack (see deploy/PORTAINER.md). Without it, Picturd shows how to update in Portainer.
- The Android app checks for new versions too, and installs them from inside the app.
