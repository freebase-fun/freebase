import { execFileSync } from 'node:child_process';
import net from 'node:net';
import pg from 'pg';

export interface TestPostgresInstance {
  connectionString: string;
  pool: pg.Pool;
  resetSchema: () => Promise<void>;
  stop: () => Promise<void>;
}

export interface StartTestPostgresOptions {
  image?: string;
}

export async function startTestPostgres(
  options: StartTestPostgresOptions = {},
): Promise<TestPostgresInstance> {
  const externalUrl = process.env.TEST_DATABASE_URL;

  if (externalUrl) {
    const pool = new pg.Pool({ connectionString: externalUrl, max: 10 });
    await waitForPostgres(pool, 30, 500);
    await resetSchema(pool);
    return {
      connectionString: externalUrl,
      pool,
      resetSchema: () => resetSchema(pool),
      stop: async () => {
        await pool.end();
      },
    };
  }

  const image = options.image ?? process.env.TEST_POSTGRES_IMAGE ?? 'postgres:16-alpine';
  const hostPort = await findAvailablePort();
  const containerName = `freebase-test-pg-${process.pid}-${hostPort}`;
  const user = 'freebase_test';
  const password = 'freebase_test_password';
  const database = 'freebase_test';

  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      containerName,
      '-e',
      `POSTGRES_USER=${user}`,
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      '-e',
      `POSTGRES_DB=${database}`,
      '-p',
      `127.0.0.1:${hostPort}:5432`,
      image,
      '-c',
      'fsync=off',
      '-c',
      'synchronous_commit=off',
      '-c',
      'full_page_writes=off',
    ],
    { stdio: 'pipe' },
  );

  const connectionString = `postgres://${user}:${password}@127.0.0.1:${hostPort}/${database}`;
  const pool = new pg.Pool({ connectionString, max: 15 });

  try {
    await waitForPostgres(pool, 60, 250);
  } catch (err) {
    await pool.end().catch(() => undefined);
    stopContainerQuietly(containerName);
    throw err;
  }

  return {
    connectionString,
    pool,
    resetSchema: () => resetSchema(pool),
    stop: async () => {
      await pool.end().catch(() => undefined);
      stopContainerQuietly(containerName);
    },
  };
}

async function resetSchema(pool: pg.Pool): Promise<void> {
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
}

async function waitForPostgres(
  pool: pg.Pool,
  maxAttempts: number,
  delayMs: number,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error(
    `Postgres did not become ready after ${maxAttempts} attempts: ${String(lastError)}`,
  );
}

function stopContainerQuietly(containerName: string): void {
  try {
    execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'ignore' });
  } catch {
    // Container may already be removed
  }
}

function findAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to bind ephemeral port'));
        return;
      }
      const { port } = address;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(port);
        }
      });
    });
  });
}
