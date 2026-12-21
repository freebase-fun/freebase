#!/usr/bin/env node
import { loadRealtimeConfig } from './config.js';
import { createRealtimeServer, logEvent } from './server.js';

async function main(): Promise<void> {
  const config = loadRealtimeConfig(process.env);
  const server = await createRealtimeServer({ config });
  await server.start();

  logEvent('info', 'realtime_cli_ready', {
    url: server.url,
    wsUrl: server.wsUrl,
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logEvent('info', 'realtime_cli_shutdown_signal', { signal });
    void server
      .stop()
      .then(() => {
        process.exit(0);
      })
      .catch((error: unknown) => {
        logEvent('error', 'realtime_cli_shutdown_error', {
          message: error instanceof Error ? error.message : String(error),
        });
        process.exit(1);
      });
  };

  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
}

void main().catch((error: unknown) => {
  logEvent('error', 'realtime_cli_fatal', {
    message: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
