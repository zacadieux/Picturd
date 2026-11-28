#!/usr/bin/env bash
# Build importable Picturd images for amd64 and arm64 and save them as .tar.gz.
# Needs: docker, node/npm. No QEMU needed: native modules and ffmpeg come prebuilt from npm.
#   deploy/build-images.sh [output-dir]
# Set BASE=mirror.gcr.io/library/node:22-bookworm-slim if Docker Hub rate-limits you.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/dist}"
VERSION="$(node -p "require('$ROOT/package.json').version")"
WORK="$(mktemp -d)"
trap 'rm -r "$WORK"' EXIT
mkdir -p "$OUT"

for pair in amd64:x64 arm64:arm64; do
  PLATFORM="${pair%%:*}"; CPU="${pair##*:}"
  CTX="$WORK/$PLATFORM"; mkdir -p "$CTX/ff" "$CTX/app"
  echo "== $PLATFORM: ffmpeg/ffprobe"
  (cd "$WORK" && npm pack --silent "@ffmpeg-installer/linux-$CPU" "@ffprobe-installer/linux-$CPU" >/dev/null)
  tar -xzf "$WORK"/ffmpeg-installer-linux-$CPU-*.tgz -C "$CTX/ff" --strip-components=1 package/ffmpeg
  tar -xzf "$WORK"/ffprobe-installer-linux-$CPU-*.tgz -C "$CTX/ff" --strip-components=1 package/ffprobe
  chmod 755 "$CTX/ff/ffmpeg" "$CTX/ff/ffprobe"
  echo "== $PLATFORM: app and node_modules"
  cp -r "$ROOT/src" "$ROOT/public" "$ROOT/package.json" "$ROOT/package-lock.json" "$CTX/app/"
  (cd "$CTX/app" && npm_config_arch=$CPU npm_config_platform=linux npm ci --omit=dev --ignore-scripts --os=linux --cpu=$CPU --libc=glibc --silent)
  rm "$CTX/app/package-lock.json"
  echo "== $PLATFORM: image"
  docker build --platform "linux/$PLATFORM" --build-arg BASE="${BASE:-node:22-bookworm-slim}" -f "$ROOT/deploy/Dockerfile.prebuilt" -t "picturd:$VERSION-$PLATFORM" "$CTX"
  docker tag "picturd:$VERSION-$PLATFORM" "picturd:$VERSION"
  docker save "picturd:$VERSION" | gzip -6 > "$OUT/picturd-$VERSION-$PLATFORM.tar.gz"
  rm "$WORK"/*.tgz
done
echo "Images written to $OUT"
