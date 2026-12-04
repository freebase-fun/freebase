#!/usr/bin/env node
import {
  redactSecret,
  resolveMcpCliConfig,
  startMcpStdioServer,
} from './stdio-server.js';

async function main(): Promise<void> {
  const resolved = resolveMcpCliConfig(process.env);
  if (!resolved.ok) {
    process.stderr.write(`[freebase-mcp] ${resolved.errorMessage}\n`);
    process.exitCode = 1;
    return;
  }

  const server = startMcpStdioServer({
    freebaseUrl: resolved.config.freebaseUrl,
    apiToken: resolved.config.apiToken,
    input: process.stdin,
    output: process.stdout,
    errorOutput: process.stderr,
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void server.close();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await server.waitUntilClosed;
}

main().catch((err: unknown) => {
  const rawDetail = err instanceof Error ? err.message : String(err);
  const detail = redactSecret(rawDetail, process.env['FREEBASE_TOKEN'] ?? '');
  process.stderr.write(`[freebase-mcp] Fatal error: ${detail}\n`);
  process.exit(1);
});
