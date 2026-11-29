# revcord — Discord <-> Stoat bridge (https://github.com/mayudev/revcord),
# built from a pinned upstream commit.
#
# Why not the upstream Dockerfile:
#  - it uses node:17, which is EOL and cannot run the current dependencies;
#  - it writes SQLite to the working directory, while here the database lives
#    on a mounted volume (DB_PATH), so it survives `docker compose down`.
#
# To update the bridge, change REVCORD_REF to a newer commit on
# https://github.com/mayudev/revcord/commits/main and rebuild:
#   docker compose --profile bridge build revcord
#   docker compose --profile bridge up -d revcord
#
# On this network npmjs often resets long downloads (ECONNRESET/ETIMEDOUT),
# so the default is its full mirror. Package integrity is still verified
# against package-lock.json; pass the official registry if you prefer:
#   docker compose --profile bridge build \
#     --build-arg NPM_REGISTRY=https://registry.npmjs.org revcord

FROM node:22-alpine AS build

ARG REVCORD_REF=a1302fc7fb88a05d7076ffc1818bcdb938cbe945
ARG NPM_REGISTRY=https://registry.npmmirror.com

RUN apk add --no-cache python3 make g++ tar curl

WORKDIR /build
# Upstream hardcodes the SQLite filename; DB_PATH is set in compose.yml.
RUN curl -fsSL --retry 5 --retry-delay 2 \
      -o /tmp/revcord.tgz \
      "https://codeload.github.com/mayudev/revcord/tar.gz/${REVCORD_REF}" \
 && tar xzf /tmp/revcord.tgz --strip-components=1 \
 && sed -i 's#storage: "revcord.sqlite"#storage: process.env.DB_PATH || "revcord.sqlite"#' app/Main.ts \
 && npm config set registry "$NPM_REGISTRY" \
 && npm ci --fetch-retries=5 --fetch-retry-maxtimeout=30000 --fetch-timeout=120000 \
 && npm run build \
 && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /build /app

# The TypeScript build is CommonJS, so the old
# --experimental-specifier-resolution=node flag is not needed.
CMD ["node", "build/index.js"]
