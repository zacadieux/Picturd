FROM node:22-bookworm-slim
# ffmpeg/ffprobe: video thumbnails and metadata. libheif-examples (heif-convert, and heif-enc
# for the check below): iPhone HEIC photos. Newer Debian ships libheif's HEVC decoder as a
# separate plugin package; bookworm builds it in, so the plugin is installed only where it exists.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libheif-examples \
 && (apt-get install -y --no-install-recommends libheif-plugin-libde265 libheif-plugin-x265 || true) \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# --ignore-scripts: better-sqlite3 and sharp ship prebuilt binaries for linux x64/arm64, so no compiler or python is needed
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
# Fail the build if this image can't turn a HEIC back into a picture.
RUN node -e "require('sharp')({create:{width:64,height:64,channels:3,background:'#c00'}}).png().toFile('/tmp/t.png')" \
 && heif-enc -q 50 /tmp/t.png -o /tmp/t.heic && node -e "require('./src/heic').decodeHeic('/tmp/t.heic').then((b)=>console.log('HEIC ok', b.length))" \
 && rm -f /tmp/t.png /tmp/t.heic
ENV DATA_DIR=/data PORT=3000
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://localhost:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
