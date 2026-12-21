# syntax=docker/dockerfile:1

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS node-base

FROM node-base AS builder

RUN corepack enable && corepack prepare pnpm@10.6.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY LICENSE ./
COPY packages/realtime/package.json ./packages/realtime/package.json

RUN pnpm install --frozen-lockfile --ignore-scripts --filter . --filter @freebase-fun/realtime

COPY packages/realtime ./packages/realtime

RUN pnpm --filter @freebase-fun/realtime build \
  && pnpm --filter @freebase-fun/realtime --prod deploy --legacy /prod/realtime

FROM node-base AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3001
ENV REALTIME_STORAGE_DIR=/app/data

COPY --from=builder --chown=node:node /prod/realtime ./
COPY --from=builder --chown=node:node /app/LICENSE ./LICENSE

RUN mkdir -p /app/data \
  && chown node:node /app /app/data \
  && chmod 0750 /app/data

USER node

EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3001}/health || exit 1

CMD ["node", "dist/cli.js"]
