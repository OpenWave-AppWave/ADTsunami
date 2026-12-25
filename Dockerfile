# syntax=docker/dockerfile:1
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
# Node 25+ no longer ships corepack: install it, then it fetches the pnpm pinned (with its hash) in package.json.
RUN npm install -g corepack@0.37.0 && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build && pnpm build:server

FROM base AS runner
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
# Call recordings (feature 018): ffprobe/ffmpeg in the worker; the volume's mount point owned by the app user, so a new
# named volume starts writable.
# At least 9.1, which fixed the memory errors published in November 2026; a cached layer would keep an older one.
RUN apk add --no-cache "ffmpeg>=9.1" && mkdir -p /data/recordings && chown node:node /data/recordings
COPY --from=build /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/dist/worker.mjs /app/dist/cli.mjs /app/dist/migrate.mjs /app/dist/report.mjs ./
COPY --from=build /app/src/server/limit-requests.cjs ./
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
# Migrations run before the server starts; there is a single web container.
CMD ["sh", "-c", "node migrate.mjs && exec node --require ./limit-requests.cjs server.js"]
