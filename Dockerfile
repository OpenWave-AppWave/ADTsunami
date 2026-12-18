# syntax=docker/dockerfile:1
FROM node:26.14.0-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS base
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
RUN apk add --no-cache ffmpeg && mkdir -p /data/recordings && chown node:node /data/recordings
COPY --from=build /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/dist/worker.mjs /app/dist/cli.mjs /app/dist/migrate.mjs ./
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
# Migrations run before the server starts; there is a single web container.
CMD ["sh", "-c", "node migrate.mjs && exec node server.js"]
