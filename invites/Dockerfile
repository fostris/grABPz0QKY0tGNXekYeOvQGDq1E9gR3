FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
# registry.npmjs.org resets connections for npm from this network (the same
# metadata URL works with plain fetch, so it is npm's client being filtered).
# The npmmirror mirror serves the same packages and is reachable.
RUN npm config set registry https://registry.npmmirror.com \
  && npm ci --omit=dev --no-audit --no-fund \
  --fetch-retries=6 --fetch-retry-mintimeout=2000 --fetch-retry-maxtimeout=60000

COPY server.js ./

ENV NODE_ENV=production
EXPOSE 8100

USER node

CMD ["node", "server.js"]
