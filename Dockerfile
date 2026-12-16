# syntax=docker/dockerfile:1
FROM node:24.20.0-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build && pnpm build:server

FROM base AS runner
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/dist/worker.mjs /app/dist/cli.mjs /app/dist/migrate.mjs ./
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
# Migrations run before the server starts; there is a single web container.
CMD ["sh", "-c", "node migrate.mjs && exec node server.js"]
