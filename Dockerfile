# RailTally: one image, one process, one SQLite file.
#
#   docker run -d -p 8080:8080 -v railtally-data:/data ghcr.io/railtally/railtally:0.7
#
# The community catalog service (catalog.railtally.app) is a second image from the same file:
#
#   docker build --target catalog -t railtally-catalog .
#
# Configuration is environment variables (see apps/server/README.md).
# Keep /data on local disk: the server refuses NFS/SMB/FUSE-backed data folders.

ARG NODE_IMAGE=node:24-alpine

# --- Stage 1: production dependencies only ------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app

# Manifests first, so dependency layers are cached until they change.
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY packages/importers/package.json packages/importers/
COPY apps/web/package.json apps/web/
# Every workspace's package.json, or npm ci rejects the lockfile.
COPY apps/catalog/package.json apps/catalog/
COPY apps/desktop/package.json apps/desktop/
# Every workspace with a package.json must be listed here (and in the web stage), or `npm ci`
# fails on the lockfile.

# --omit=dev: the root only has dev tools (TypeScript, Vitest, Biome, drizzle-kit).
# --ignore-scripts: nothing in production needs an install script, and the SQLite
# driver ships prebuilt binaries (incl. Alpine/musl), so no compiler is involved.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# --- Stage 2: build the web app (needs dev tools; only its static output ships) -
# Runs on the build machine's own platform: dist/ is the same for amd64 and arm64, and
# installing the dev tools under arm64 emulation took over 40 minutes (the 0.5.1 release
# timed out on it).
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY packages/importers/package.json packages/importers/
COPY apps/web/package.json apps/web/
# Every workspace's package.json, or npm ci rejects the lockfile.
COPY apps/catalog/package.json apps/catalog/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --ignore-scripts
COPY packages/shared packages/shared
# The browser uses only these browser-safe core files: normalize.ts (show mode's search),
# units.ts (metric/imperial), amount.ts (reading typed amounts), barcode-guess.ts (a maker
# guessed from a scan, offline too) and invoice/ (reading an
# invoice PDF into the order form), plus core's message files
# (locales). Any new @railtally/core/<file> import in apps/web needs a line here.
COPY packages/core/src/amount.ts packages/core/src/amount.ts
COPY packages/core/src/barcode-guess.ts packages/core/src/barcode-guess.ts
COPY packages/core/src/invoice packages/core/src/invoice
COPY packages/core/src/normalize.ts packages/core/src/normalize.ts
COPY packages/core/src/units.ts packages/core/src/units.ts
COPY packages/core/src/locales packages/core/src/locales
COPY scripts/third-party-notices.ts scripts/third-party-notices.ts
COPY scripts/notices scripts/notices
COPY apps/web apps/web
RUN npm run build -w @railtally/web

# --- Catalog service (docs/community-catalog.md): build with --target catalog ----
# Not part of a RailTally install; it runs next to the demo at catalog.railtally.app.
FROM ${NODE_IMAGE} AS catalog
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="RailTally community catalog"       org.opencontainers.image.description="Open list of model railroad products used by RailTally"       org.opencontainers.image.source="https://github.com/RailTally/railtally"       org.opencontainers.image.licenses="AGPL-3.0-only"       org.opencontainers.image.version="${VERSION}"       org.opencontainers.image.revision="${REVISION}"
ENV NODE_ENV=production     CATALOG_HOST=0.0.0.0     CATALOG_PORT=8091     CATALOG_DATA_DIR=/data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# Our licence, and THIRD-PARTY-NOTICES.txt: every package in this image's node_modules.
COPY LICENSE ./
# Prebuilt LGPL libraries (sharp's libvips) ask for these texts alongside.
COPY scripts/notices/LGPL-3.0.txt scripts/notices/GPL-3.0.txt licenses/
COPY scripts/third-party-notices.ts scripts/third-party-notices.ts
COPY scripts/notices scripts/notices
RUN node scripts/third-party-notices.ts node_modules THIRD-PARTY-NOTICES.txt "RailTally community catalog (Docker image): third-party notices."
COPY package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/shared/src packages/shared/src
COPY packages/core/package.json packages/core/
COPY packages/core/src packages/core/src
COPY packages/importers/package.json packages/importers/
COPY packages/importers/src packages/importers/src
# core's package index imports the RailTally database package; the catalog has its own database.
COPY packages/db/package.json packages/db/
COPY packages/db/src packages/db/src
COPY apps/catalog/package.json apps/catalog/
COPY apps/catalog/src apps/catalog/src
# The built-in lists products point into (manufacturers, road names, scales…).
COPY seed-data seed-data
# The logo, shared with the web app (the public pages show it and serve it as the favicon).
COPY apps/web/public/favicon.svg apps/web/public/favicon.svg
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8091
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3   CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.CATALOG_PORT||8091)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/catalog/src/main.ts", "serve"]

# --- Stage 3: runtime ---------------------------------------------------------
FROM ${NODE_IMAGE}
ARG VERSION=dev
ARG REVISION=unknown

LABEL org.opencontainers.image.title="RailTally" \
      org.opencontainers.image.description="Self-hosted collection manager for model railroaders" \
      org.opencontainers.image.source="https://github.com/RailTally/railtally" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

ENV NODE_ENV=production \
    RAILTALLY_HOST=0.0.0.0 \
    RAILTALLY_PORT=8080 \
    RAILTALLY_DATA_DIR=/data

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# Our licence; the web app's bundle has third-party-notices.txt in its dist.
COPY LICENSE ./
# Prebuilt LGPL libraries (sharp's libvips, libheif-js) ask for these texts alongside.
COPY scripts/notices/LGPL-3.0.txt scripts/notices/GPL-3.0.txt licenses/
# THIRD-PARTY-NOTICES.txt: every package in this image's node_modules, with its licence texts.
COPY scripts/third-party-notices.ts scripts/third-party-notices.ts
COPY scripts/notices scripts/notices
RUN node scripts/third-party-notices.ts node_modules THIRD-PARTY-NOTICES.txt "RailTally server (Docker image): third-party notices. The web app lists its own in apps/web/dist/third-party-notices.txt."
COPY package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/shared/src packages/shared/src
COPY packages/core/package.json packages/core/
COPY packages/core/src packages/core/src
COPY packages/importers/package.json packages/importers/
COPY packages/importers/src packages/importers/src
COPY packages/db/package.json packages/db/
COPY packages/db/src packages/db/src
COPY packages/db/migrations packages/db/migrations
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=web /app/apps/web/dist apps/web/dist
# Reference lists loaded into every collection (scales, manufacturers, road names…).
COPY seed-data seed-data

# Run as the unprivileged `node` user that the official image provides.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080

# 200 only after migrations finish; 503 while starting or after a failed start.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RAILTALLY_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Node runs the TypeScript directly (type stripping); there is no build step.
CMD ["node", "apps/server/src/main.ts"]
