import fs from 'node:fs';
import path from 'node:path';
import { createFreebaseServer } from './app.js';

function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
  ];

  const envFilePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!envFilePath) {
    return;
  }

  const hadExplicitStorageDir =
    typeof process.env.STORAGE_LOCAL_DIR === 'string' &&
    process.env.STORAGE_LOCAL_DIR.trim().length > 0;

  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const normalized = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = normalized.slice(0, eqIndex).trim();
    if (key.length === 0) {
      continue;
    }

    let value = normalized.slice(eqIndex + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.startsWith("'")))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }

  if (!hadExplicitStorageDir) {
    const envDir = path.dirname(envFilePath);
    const trimmedDir = process.env.STORAGE_LOCAL_DIR?.trim();
    const rawStorageDir = trimmedDir && trimmedDir.length > 0 ? trimmedDir : './storage';
    if (!path.isAbsolute(rawStorageDir)) {
      process.env.STORAGE_LOCAL_DIR = path.resolve(envDir, rawStorageDir);
    }
  }
}

loadDotEnvIfPresent();

async function main(): Promise<void> {
  const server = await createFreebaseServer({
    onWarning: (msg) => {
      process.stderr.write(`[schema-warning] ${msg}\n`);
    },
  });

  const port = await server.start();
  process.stdout.write(
    `${JSON.stringify({
      event: 'server_started',
      port,
      tables: server.getSchemaRegistry().tables.size,
      timestamp: new Date().toISOString(),
    })}\n`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(
      `${JSON.stringify({
        event: 'server_stopping',
        signal,
        timestamp: new Date().toISOString(),
      })}\n`,
    );
    try {
      await server.stop();
      process.exit(0);
    } catch (err) {
      process.stderr.write(`Shutdown error: ${String(err)}\n`);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal startup error: ${String(err)}\n`);
  process.exit(1);
});
