# syntax=docker/dockerfile:1

FROM node:20-alpine AS builder

RUN corepack enable && corepack prepare pnpm@10.6.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY LICENSE ./
COPY packages/admin-ui/package.json ./packages/admin-ui/package.json
COPY packages/filters/package.json ./packages/filters/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/server/package.json ./packages/server/package.json
COPY testing/postgres/package.json ./testing/postgres/package.json

RUN pnpm install --frozen-lockfile --ignore-scripts --filter . --filter @freebase-fun/filters --filter freebase-mcp --filter @freebase-fun/server --filter @freebase-fun/admin-ui

COPY packages/filters ./packages/filters
COPY packages/mcp ./packages/mcp
COPY packages/server ./packages/server
COPY packages/admin-ui ./packages/admin-ui

RUN pnpm --filter @freebase-fun/filters build \
  && pnpm --filter freebase-mcp build \
  && pnpm --filter @freebase-fun/server build \
  && pnpm --filter @freebase-fun/admin-ui build \
  && pnpm --filter @freebase-fun/server --prod deploy --legacy /prod/server

FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder --chown=node:node /prod/server ./
COPY --from=builder --chown=node:node /app/packages/admin-ui/dist ./studio
COPY --from=builder --chown=node:node /app/LICENSE ./LICENSE

RUN mkdir -p /app/storage \
  && chown node:node /app /app/storage \
  && chmod 0750 /app/storage

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3000}/system/health || exit 1

CMD ["node", "dist/cli.js"]
