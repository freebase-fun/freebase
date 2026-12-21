#!/bin/sh
# Run once from a checkout. No existing Postgres or application credentials needed.
set -eu
cd "$(dirname "$0")/../.."
pnpm install --frozen-lockfile
pnpm --filter @freebase-fun/filters build
npm ci --prefix examples/lab --no-audit --no-fund
if [ "${1:-demo}" = test ] && [ -z "${CHROMIUM_PATH:-}" ]; then
  examples/lab/node_modules/.bin/playwright install chromium
fi
exec node --import tsx examples/lab/run.mjs "$@"
