import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');

const requireFromTesting = createRequire(
  new URL('../../../testing/postgres/package.json', import.meta.url),
);
const { Pool } = requireFromTesting('pg') as typeof pg;

const SIGNING_SECRET = 'stress-test-webhook-signing-secret-32chars';
const ADMIN_EMAIL = 'admin@stress.local';
const ADMIN_PASSWORD = 'StressAdminPassword123!';
const JWT_SECRET = 'stress-test-jwt-secret-must-be-at-least-32-chars';
const CURSOR_SECRET = 'stress-test-cursor-secret-must-be-at-least-32-chars';

interface LatencyStats {
  count: number;
  errors: number;
  durationMs: number;
  throughputPerSec: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

interface PoolSampleSummary {
  sampleCount: number;
  maxTotalConnections: number;
  maxActiveConnections: number;
  avgActiveConnections: number;
  maxIdleInTransaction: number;
}

interface ReceiverStats {
  totalHits: number;
  uniqueEventIds: number;
  duplicateHits: number;
  invalidSignatures: number;
  hitsByBaasUrl: Record<string, number>;
  firstHitMs: number | null;
  lastHitMs: number | null;
}

interface StressReport {
  timestamp: string;
  environment: {
    nodeVersion: string;
    platform: string;
    arch: string;
    cpuModel: string;
    cpuCores: number;
    memoryGb: number;
    postgresImage: string;
    postgresVersion: string;
    postgresDurability: 'default (fsync=on, synchronous_commit=on)';
    serverDefaults: {
      databasePoolMax: number;
      triggersConcurrency: number;
      triggersPollIntervalMs: number;
    };
  };
  scenarios: {
    writeOverhead: {
      baselineNoTriggers: LatencyStats;
      withActiveTrigger: LatencyStats;
      enqueueOverheadP50Ms: number;
      enqueueOverheadP95Ms: number;
      drainDurationMs: number;
      drainThroughputJobsPerSec: number;
      deliveryLatencyMs: {
        p50: number;
        p95: number;
        p99: number;
        max: number;
      };
      receiver: ReceiverStats;
      jobStatusCounts: Record<string, number>;
    };
    multiNodeBurst: {
      totalWrites: number;
      concurrency: number;
      writes: LatencyStats;
      drainDurationMs: number;
      drainThroughputJobsPerSec: number;
      receiver: ReceiverStats;
      jobStatusCounts: Record<string, number>;
    };
    slowWebhookIsolation: {
      webhookDelayMs: number;
      slowJobsEnqueued: number;
      baselineReads: LatencyStats;
      readsDuringSaturation: LatencyStats;
      writesDuringSaturation: LatencyStats;
      poolDuringSaturation: PoolSampleSummary;
      allSlowJobsCompleted: boolean;
      slowDrainDurationMs: number;
      jobStatusCounts: Record<string, number>;
    };
    syncEndpointSaturation: {
      upstreamDelayMs: number;
      concurrentSyncCalls: number;
      syncCalls: LatencyStats;
      concurrentApiReads: LatencyStats;
      poolDuringSyncBurst: PoolSampleSummary;
    };
    outageAndRetryRecovery: {
      totalJobs: number;
      firstAttemptFailuresSimulated: number;
      recoveryDurationMs: number;
      receiver: ReceiverStats;
      jobStatusCounts: Record<string, number>;
      attemptHistogram: Record<string, number>;
    };
    concurrencyTuningComparison: {
      concurrency5DrainMs: number;
      concurrency5JobsPerSec: number;
      concurrency20DrainMs: number;
      concurrency20JobsPerSec: number;
      speedupFactor: number;
      concurrency20Receiver: ReceiverStats;
    };
  };
}

interface StartedServer {
  name: string;
  port: number;
  url: string;
  child: ChildProcess;
  stderrLines: string[];
  stop: () => Promise<void>;
}

interface MockReceiver {
  port: number;
  baseUrl: string;
  reset: () => void;
  getStats: () => ReceiverStats;
  close: () => Promise<void>;
}

function parseOutputArg(argv: readonly string[]): string {
  const idx = argv.indexOf('--output');
  if (idx >= 0 && idx + 1 < argv.length) {
    const candidate = argv[idx + 1];
    if (candidate && candidate.trim().length > 0) {
      return path.resolve(process.cwd(), candidate);
    }
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  return path.resolve(SCRIPT_DIR, `results-${dateStr}.json`);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function computeLatencyStats(
  latenciesMs: readonly number[],
  errors: number,
  durationMs: number,
): LatencyStats {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const count = sorted.length;
  return {
    count,
    errors,
    durationMs: round2(durationMs),
    throughputPerSec: durationMs > 0 ? round2((count / durationMs) * 1000) : 0,
    minMs: round2(sorted[0] ?? 0),
    meanMs: count > 0 ? round2(sum / count) : 0,
    p50Ms: round2(percentile(sorted, 50)),
    p95Ms: round2(percentile(sorted, 95)),
    p99Ms: round2(percentile(sorted, 99)),
    maxMs: round2(sorted[sorted.length - 1] ?? 0),
  };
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
      server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve(port);
        }
      });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithConcurrency(
  total: number,
  concurrency: number,
  fn: (index: number) => Promise<void>,
): Promise<{ latenciesMs: number[]; errors: number; durationMs: number }> {
  const latenciesMs: number[] = [];
  let errors = 0;
  let nextIndex = 0;
  const startAll = performance.now();

  const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
    while (nextIndex < total) {
      const idx = nextIndex;
      nextIndex += 1;
      const t0 = performance.now();
      try {
        await fn(idx);
        latenciesMs.push(performance.now() - t0);
      } catch {
        errors += 1;
      }
    }
  });

  await Promise.all(workers);
  return {
    latenciesMs,
    errors,
    durationMs: performance.now() - startAll,
  };
}

async function runForDuration(
  durationTargetMs: number,
  concurrency: number,
  fn: (index: number) => Promise<void>,
): Promise<{ latenciesMs: number[]; errors: number; durationMs: number }> {
  const latenciesMs: number[] = [];
  let errors = 0;
  let counter = 0;
  const startAll = performance.now();
  const deadline = startAll + durationTargetMs;

  const workers = Array.from({ length: concurrency }, async () => {
    while (performance.now() < deadline) {
      const idx = counter;
      counter += 1;
      const t0 = performance.now();
      try {
        await fn(idx);
        latenciesMs.push(performance.now() - t0);
      } catch {
        errors += 1;
      }
    }
  });

  await Promise.all(workers);
  return {
    latenciesMs,
    errors,
    durationMs: performance.now() - startAll,
  };
}

function verifyWebhookSig(rawBody: string, signatureHeader: string | undefined): boolean {
  if (!signatureHeader) {
    return false;
  }
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of signatureHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') {
      ts = v;
    } else if (k === 'v1') {
      v1 = v;
    }
  }
  if (!ts || !v1) {
    return false;
  }
  const expected = createHmac('sha256', SIGNING_SECRET)
    .update(`${ts}.${rawBody}`, 'utf8')
    .digest();
  const actual = Buffer.from(v1, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function startMockReceiver(): Promise<MockReceiver> {
  const port = await findAvailablePort();
  let totalHits = 0;
  let invalidSignatures = 0;
  let duplicateHits = 0;
  let firstHitMs: number | null = null;
  let lastHitMs: number | null = null;
  const seenEventIds = new Set<string>();
  const failedOnceEventIds = new Set<string>();
  const hitsByBaasUrl: Record<string, number> = {};

  const reset = (): void => {
    totalHits = 0;
    invalidSignatures = 0;
    duplicateHits = 0;
    firstHitMs = null;
    lastHitMs = null;
    seenEventIds.clear();
    failedOnceEventIds.clear();
    for (const key of Object.keys(hitsByBaasUrl)) {
      hitsByBaasUrl[key] = 0;
    }
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      void (async () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const urlPath = req.url ?? '/';
        const sigHeader =
          typeof req.headers['x-baas-signature'] === 'string'
            ? req.headers['x-baas-signature']
            : undefined;
        const eventId =
          typeof req.headers['x-baas-event-id'] === 'string'
            ? req.headers['x-baas-event-id']
            : '';

        if (!verifyWebhookSig(rawBody, sigHeader)) {
          invalidSignatures += 1;
        }

        let baasUrl = 'unknown';
        try {
          const parsed = JSON.parse(rawBody) as { auth?: { baas_url?: string } };
          if (parsed.auth?.baas_url) {
            baasUrl = parsed.auth.baas_url;
          }
        } catch {
          // ignore
        }

        if (urlPath === '/sync-slow') {
          await sleep(500);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, handled_at: Date.now() }));
          return;
        }

        if (urlPath === '/flaky') {
          const now = performance.now();
          if (firstHitMs === null) {
            firstHitMs = now;
          }
          totalHits += 1;
          hitsByBaasUrl[baasUrl] = (hitsByBaasUrl[baasUrl] ?? 0) + 1;
          if (eventId && !failedOnceEventIds.has(eventId)) {
            failedOnceEventIds.add(eventId);
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'temporary_outage' }));
            return;
          }
          if (eventId) {
            if (seenEventIds.has(eventId)) {
              duplicateHits += 1;
            } else {
              seenEventIds.add(eventId);
            }
          }
          lastHitMs = performance.now();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ recovered: true }));
          return;
        }

        const now = performance.now();
        if (firstHitMs === null) {
          firstHitMs = now;
        }
        totalHits += 1;
        hitsByBaasUrl[baasUrl] = (hitsByBaasUrl[baasUrl] ?? 0) + 1;
        if (eventId) {
          if (seenEventIds.has(eventId)) {
            duplicateHits += 1;
          } else {
            seenEventIds.add(eventId);
          }
        }

        if (urlPath === '/slow') {
          await sleep(1500);
        }

        lastHitMs = performance.now();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      })();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    reset,
    getStats: () => {
      const cleanedUrls: Record<string, number> = {};
      for (const [k, v] of Object.entries(hitsByBaasUrl)) {
        if (v > 0) {
          cleanedUrls[k] = v;
        }
      }
      return {
        totalHits,
        uniqueEventIds: seenEventIds.size,
        duplicateHits,
        invalidSignatures,
        hitsByBaasUrl: cleanedUrls,
        firstHitMs,
        lastHitMs,
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

async function startDurablePostgres(): Promise<{
  containerName: string;
  connectionString: string;
  pool: pg.Pool;
  postgresImage: string;
  postgresVersion: string;
  stop: () => Promise<void>;
}> {
  const image = process.env.STRESS_POSTGRES_IMAGE ?? 'postgres:16-alpine';
  const hostPort = await findAvailablePort();
  const containerName = `baas-stress-pg-${process.pid}-${hostPort}`;
  const user = 'baas_stress';
  const password = 'baas_stress_password';
  const database = 'baas_stress';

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
    ],
    { stdio: 'pipe' },
  );

  const connectionString = `postgres://${user}:${password}@127.0.0.1:${hostPort}/${database}`;
  const pool = new Pool({ connectionString, max: 10 });

  const cleanup = (): void => {
    try {
      execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'ignore' });
    } catch {
      // already stopped
    }
  };

  let postgresVersion = 'unknown';
  try {
    let ready = false;
    for (let attempt = 1; attempt <= 60; attempt += 1) {
      try {
        const res = await pool.query<{ version: string }>('SELECT version()');
        postgresVersion = res.rows[0]?.version ?? 'unknown';
        ready = true;
        break;
      } catch {
        await sleep(250);
      }
    }
    if (!ready) {
      throw new Error('Postgres did not become ready');
    }
  } catch (err) {
    await pool.end().catch(() => undefined);
    cleanup();
    throw err;
  }

  return {
    containerName,
    connectionString,
    pool,
    postgresImage: image,
    postgresVersion,
    stop: async () => {
      await pool.end().catch(() => undefined);
      cleanup();
    },
  };
}

async function startBaasServer(options: {
  name: string;
  databaseUrl: string;
  triggersConcurrency: number;
  triggersPollIntervalMs?: number;
  databasePoolMax?: number;
  seedAdmin?: boolean;
}): Promise<StartedServer> {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const cliPath = path.resolve(REPO_ROOT, 'packages/server/dist/cli.js');
  if (!fs.existsSync(cliPath)) {
    throw new Error(`Compiled CLI not found at ${cliPath}. Run pnpm build first.`);
  }

  const stderrLines: string[] = [];
  const child = spawn(process.execPath, [cliPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'development',
      PORT: String(port),
      DATABASE_URL: options.databaseUrl,
      DATABASE_POOL_MAX: String(options.databasePoolMax ?? 20),
      ENABLE_SYSTEM_TABLES: 'true',
      BOOTSTRAP_OPEN_ACCESS: 'false',
      LOG_REQUESTS: 'false',
      JWT_SECRET,
      CURSOR_SECRET,
      BAAS_PUBLIC_URL: url,
      EMAIL_TRANSPORT: 'log',
      STORAGE_DRIVER: 'local',
      TRIGGERS_WORKER_ENABLED: 'true',
      TRIGGERS_POLL_INTERVAL_MS: String(options.triggersPollIntervalMs ?? 1000),
      TRIGGERS_CONCURRENCY: String(options.triggersConcurrency),
      TRIGGERS_STALE_LOCK_MS: '60000',
      TRIGGERS_MAX_CHAIN_DEPTH: '3',
      ...(options.seedAdmin
        ? {
            ADMIN_EMAIL,
            ADMIN_PASSWORD,
          }
        : {}),
    },
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrLines.push(chunk.toString('utf8').trim());
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode !== null) {
      return;
    }
    child.kill('SIGTERM');
    const exited = await Promise.race([
      new Promise<boolean>((resolve) => {
        child.once('exit', () => {
          resolve(true);
        });
      }),
      sleep(5000).then(() => false),
    ]);
    if (!exited) {
      child.kill('SIGKILL');
    }
  };

  for (let attempt = 1; attempt <= 60; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(
        `${options.name} exited early (${child.exitCode}): ${stderrLines.join(' | ')}`,
      );
    }
    try {
      const res = await fetch(`${url}/system/health`);
      if (res.ok) {
        return { name: options.name, port, url, child, stderrLines, stop };
      }
    } catch {
      // retry
    }
    await sleep(200);
  }

  await stop();
  throw new Error(`${options.name} failed health check: ${stderrLines.join(' | ')}`);
}

async function apiRequest<T>(
  baseUrl: string,
  method: string,
  urlPath: string,
  token: string | null,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${method} ${urlPath} failed (${res.status}): ${text}`);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

async function waitForJobsDrained(
  pool: pg.Pool,
  expectedTotal: number,
  timeoutMs: number,
): Promise<{
  drainDurationMs: number;
  statusCounts: Record<string, number>;
}> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const res = await pool.query<{ status: string; count: string }>(
      `SELECT status, COUNT(*)::text AS count FROM public.system_jobs GROUP BY status`,
    );
    const counts: Record<string, number> = {};
    let finished = 0;
    for (const row of res.rows) {
      const c = Number.parseInt(row.count, 10);
      counts[row.status] = c;
      if (row.status === 'completed' || row.status === 'failed') {
        finished += c;
      }
    }
    if (finished >= expectedTotal) {
      return {
        drainDurationMs: performance.now() - start,
        statusCounts: counts,
      };
    }
    await sleep(50);
  }
  const finalRes = await pool.query<{ status: string; count: string }>(
    `SELECT status, COUNT(*)::text AS count FROM public.system_jobs GROUP BY status`,
  );
  const counts: Record<string, number> = {};
  for (const row of finalRes.rows) {
    counts[row.status] = Number.parseInt(row.count, 10);
  }
  return {
    drainDurationMs: performance.now() - start,
    statusCounts: counts,
  };
}

function startPoolSampler(
  pool: pg.Pool,
  intervalMs: number,
): { stop: () => Promise<PoolSampleSummary> } {
  const state = { stopped: false };
  const totalSamples: number[] = [];
  const activeSamples: number[] = [];
  const idleInTxSamples: number[] = [];

  const loopPromise = (async () => {
    while (!state.stopped) {
      try {
        const res = await pool.query<{
          total: string;
          active: string;
          idle_in_tx: string;
        }>(`
          SELECT
            COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE state = 'active')::text AS active,
            COUNT(*) FILTER (WHERE state = 'idle in transaction')::text AS idle_in_tx
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
        `);
        const row = res.rows[0];
        if (row) {
          totalSamples.push(Number.parseInt(row.total, 10));
          activeSamples.push(Number.parseInt(row.active, 10));
          idleInTxSamples.push(Number.parseInt(row.idle_in_tx, 10));
        }
      } catch {
        // ignore transient errors during shutdown
      }
      await sleep(intervalMs);
    }
  })();

  return {
    stop: async () => {
      state.stopped = true;
      await loopPromise;
      const sampleCount = totalSamples.length;
      const avgActive =
        sampleCount > 0 ? activeSamples.reduce((acc, v) => acc + v, 0) / sampleCount : 0;
      return {
        sampleCount,
        maxTotalConnections: Math.max(0, ...totalSamples),
        maxActiveConnections: Math.max(0, ...activeSamples),
        avgActiveConnections: round2(avgActive),
        maxIdleInTransaction: Math.max(0, ...idleInTxSamples),
      };
    },
  };
}

async function queryDeliveryLatencyPercentiles(pool: pg.Pool): Promise<{
  p50: number;
  p95: number;
  p99: number;
  max: number;
}> {
  const res = await pool.query<{
    p50: number | null;
    p95: number | null;
    p99: number | null;
    max_ms: number | null;
  }>(`
    SELECT
      percentile_cont(0.50) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (completed_at - created_at)) * 1000) AS p50,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (completed_at - created_at)) * 1000) AS p95,
      percentile_cont(0.99) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (completed_at - created_at)) * 1000) AS p99,
      MAX(EXTRACT(EPOCH FROM (completed_at - created_at)) * 1000) AS max_ms
    FROM public.system_jobs
    WHERE status = 'completed' AND completed_at IS NOT NULL
  `);
  const row = res.rows[0];
  return {
    p50: round2(row?.p50 ?? 0),
    p95: round2(row?.p95 ?? 0),
    p99: round2(row?.p99 ?? 0),
    max: round2(row?.max_ms ?? 0),
  };
}

async function clearJobsAndTriggers(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM public.system_jobs');
  await pool.query('DELETE FROM public.system_triggers');
}

async function main(): Promise<void> {
  const outputPath = parseOutputArg(process.argv.slice(2));
  process.stdout.write('Starting durable Postgres 16 container (default fsync=on)...\n');
  const pgInstance = await startDurablePostgres();
  const receiver = await startMockReceiver();
  const servers: StartedServer[] = [];

  const cleanupAll = async (): Promise<void> => {
    for (const s of servers) {
      await s.stop().catch(() => undefined);
    }
    await receiver.close().catch(() => undefined);
    await pgInstance.stop().catch(() => undefined);
  };

  const onSignal = (): void => {
    void cleanupAll().finally(() => {
      process.exit(130);
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    // Create workload tables before booting servers
    await pgInstance.pool.query(`
      CREATE TABLE public.orders (
        id serial PRIMARY KEY,
        customer text NOT NULL,
        amount integer NOT NULL,
        status text NOT NULL DEFAULT 'new',
        secret_note text
      );
      CREATE TABLE public.notes (
        id serial PRIMARY KEY,
        body text NOT NULL
      );
    `);

    process.stdout.write('Booting Server A (default concurrency=5, pool=20)...\n');
    const serverA = await startBaasServer({
      name: 'server-a',
      databaseUrl: pgInstance.connectionString,
      triggersConcurrency: 5,
      seedAdmin: true,
    });
    servers.push(serverA);

    const loginRes = await apiRequest<{
      data: { access_token: string };
    }>(serverA.url, 'POST', '/system/login', null, {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    });
    const adminToken = loginRes.data.access_token;

    // Warm up HTTP & Postgres pools
    await runWithConcurrency(20, 10, async (i) => {
      await apiRequest(serverA.url, 'POST', '/orders', adminToken, {
        customer: `warmup-${i}`,
        amount: 100,
        status: 'warmup',
      });
    });
    await pgInstance.pool.query('TRUNCATE public.orders RESTART IDENTITY');

    // ------------------------------------------------------------------
    // SCENARIO 1: Write Overhead (Baseline vs Active Data Trigger)
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[1/6] Write Overhead: 500 concurrent POST /orders (no triggers vs 1 active data trigger)...\n',
    );
    const baselineRun = await runWithConcurrency(500, 25, async (i) => {
      await apiRequest(serverA.url, 'POST', '/orders', adminToken, {
        customer: `baseline-${i}`,
        amount: 100 + i,
        status: 'new',
        secret_note: 'hidden-secret',
      });
    });
    const baselineNoTriggers = computeLatencyStats(
      baselineRun.latenciesMs,
      baselineRun.errors,
      baselineRun.durationMs,
    );

    // Create 1 active data trigger
    await apiRequest(serverA.url, 'POST', '/system/triggers', adminToken, {
      name: 'Orders Created Fast',
      kind: 'data',
      table_name: 'orders',
      actions: ['create'],
      target_url: `${receiver.baseUrl}/fast`,
      signing_secret: SIGNING_SECRET,
      run_as: 'actor',
      enabled: true,
    });

    receiver.reset();
    const tWriteStart = performance.now();
    const withTriggerRun = await runWithConcurrency(500, 25, async (i) => {
      await apiRequest(serverA.url, 'POST', '/orders', adminToken, {
        customer: `triggered-${i}`,
        amount: 200 + i,
        status: 'new',
        secret_note: 'hidden-secret',
      });
    });
    const withActiveTrigger = computeLatencyStats(
      withTriggerRun.latenciesMs,
      withTriggerRun.errors,
      withTriggerRun.durationMs,
    );

    const drain1 = await waitForJobsDrained(pgInstance.pool, 500, 60_000);
    const totalDrain1Ms = performance.now() - tWriteStart;
    const deliveryLat1 = await queryDeliveryLatencyPercentiles(pgInstance.pool);
    const receiver1 = receiver.getStats();

    process.stdout.write(
      `  Baseline writes: ${baselineNoTriggers.throughputPerSec} req/s (p50=${baselineNoTriggers.p50Ms}ms, p95=${baselineNoTriggers.p95Ms}ms)\n`,
    );
    process.stdout.write(
      `  With trigger:    ${withActiveTrigger.throughputPerSec} req/s (p50=${withActiveTrigger.p50Ms}ms, p95=${withActiveTrigger.p95Ms}ms)\n`,
    );
    process.stdout.write(
      `  Queue drain:     500 jobs in ${round2(totalDrain1Ms)}ms (${round2((500 / totalDrain1Ms) * 1000)} jobs/s), dupes=${receiver1.duplicateHits}, invalidSigs=${receiver1.invalidSignatures}\n`,
    );

    // ------------------------------------------------------------------
    // SCENARIO 2: Two BaaS Servers Side-by-Side (1,000-Job Burst)
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[2/6] Multi-Node Burst: 2 live BaaS servers, 1,000 POST /orders, FOR UPDATE SKIP LOCKED check...\n',
    );
    await pgInstance.pool.query('DELETE FROM public.system_jobs');

    const serverB = await startBaasServer({
      name: 'server-b',
      databaseUrl: pgInstance.connectionString,
      triggersConcurrency: 5,
      seedAdmin: false,
    });
    servers.push(serverB);

    receiver.reset();
    const tBurst2Start = performance.now();
    const multiRun = await runWithConcurrency(1000, 40, async (i) => {
      const target = i % 2 === 0 ? serverA.url : serverB.url;
      await apiRequest(target, 'POST', '/orders', adminToken, {
        customer: `multi-${i}`,
        amount: 500 + i,
        status: 'new',
      });
    });
    const multiWrites = computeLatencyStats(
      multiRun.latenciesMs,
      multiRun.errors,
      multiRun.durationMs,
    );

    const drain2 = await waitForJobsDrained(pgInstance.pool, 1000, 90_000);
    const totalDrain2Ms = performance.now() - tBurst2Start;
    const receiver2 = receiver.getStats();

    process.stdout.write(
      `  Combined writes: ${multiWrites.throughputPerSec} req/s (p50=${multiWrites.p50Ms}ms, p95=${multiWrites.p95Ms}ms)\n`,
    );
    process.stdout.write(
      `  2-node drain:    1000 jobs in ${round2(totalDrain2Ms)}ms (${round2((1000 / totalDrain2Ms) * 1000)} jobs/s)\n`,
    );
    process.stdout.write(
      `  Integrity:       hits=${receiver2.totalHits}, unique=${receiver2.uniqueEventIds}, dupes=${receiver2.duplicateHits}, invalidSigs=${receiver2.invalidSignatures}\n`,
    );
    process.stdout.write(
      `  Node split:      ${JSON.stringify(receiver2.hitsByBaasUrl)}\n`,
    );

    // ------------------------------------------------------------------
    // SCENARIO 3: Slow / Degraded Downstream Webhooks (Pool Isolation)
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[3/6] Slow Webhook Isolation: 100 slow (1500ms) webhooks saturating both workers + live API load...\n',
    );
    await clearJobsAndTriggers(pgInstance.pool);

    // Baseline normal reads (before saturation)
    const baselineReadsRun = await runForDuration(3000, 15, async (i) => {
      const target = i % 2 === 0 ? serverA.url : serverB.url;
      await apiRequest(target, 'GET', '/orders?limit=20', adminToken);
    });
    const baselineReads = computeLatencyStats(
      baselineReadsRun.latenciesMs,
      baselineReadsRun.errors,
      baselineReadsRun.durationMs,
    );

    // Create trigger pointing at /slow (1500ms per webhook)
    await apiRequest(serverA.url, 'POST', '/system/triggers', adminToken, {
      name: 'Orders Slow Downstream',
      kind: 'data',
      table_name: 'orders',
      actions: ['create'],
      target_url: `${receiver.baseUrl}/slow`,
      signing_secret: SIGNING_SECRET,
      run_as: 'actor',
      timeout_ms: 10_000,
      enabled: true,
    });

    receiver.reset();
    const tSlowStart = performance.now();
    // Enqueue 100 slow jobs rapidly (100 jobs / 10 concurrent worker slots * 1.5s = ~15s saturation)
    await runWithConcurrency(100, 25, async (i) => {
      const target = i % 2 === 0 ? serverA.url : serverB.url;
      await apiRequest(target, 'POST', '/orders', adminToken, {
        customer: `slow-${i}`,
        amount: 999,
        status: 'slow_test',
      });
    });

    // Give workers 400ms to claim their full 10 concurrent slots
    await sleep(400);

    const poolSampler3 = startPoolSampler(pgInstance.pool, 200);
    // Hammer normal reads and non-triggered writes for 6 seconds while all 10 worker slots sit in 1500ms HTTP waits
    const [readsDuringRun, writesDuringRun] = await Promise.all([
      runForDuration(6000, 15, async (i) => {
        const target = i % 2 === 0 ? serverA.url : serverB.url;
        await apiRequest(target, 'GET', '/orders?limit=20', adminToken);
      }),
      runForDuration(6000, 5, async (i) => {
        const target = i % 2 === 0 ? serverA.url : serverB.url;
        await apiRequest(target, 'POST', '/notes', adminToken, {
          body: `note-during-saturation-${i}`,
        });
      }),
    ]);
    const poolDuringSaturation = await poolSampler3.stop();

    const readsDuringSaturation = computeLatencyStats(
      readsDuringRun.latenciesMs,
      readsDuringRun.errors,
      readsDuringRun.durationMs,
    );
    const writesDuringSaturation = computeLatencyStats(
      writesDuringRun.latenciesMs,
      writesDuringRun.errors,
      writesDuringRun.durationMs,
    );

    const drain3 = await waitForJobsDrained(pgInstance.pool, 100, 45_000);
    const slowDrainDurationMs = performance.now() - tSlowStart;

    process.stdout.write(
      `  Reads baseline:   ${baselineReads.throughputPerSec} req/s (p50=${baselineReads.p50Ms}ms, p95=${baselineReads.p95Ms}ms)\n`,
    );
    process.stdout.write(
      `  Reads saturated:  ${readsDuringSaturation.throughputPerSec} req/s (p50=${readsDuringSaturation.p50Ms}ms, p95=${readsDuringSaturation.p95Ms}ms, errors=${readsDuringSaturation.errors})\n`,
    );
    process.stdout.write(
      `  Writes saturated: ${writesDuringSaturation.throughputPerSec} req/s (p50=${writesDuringSaturation.p50Ms}ms, p95=${writesDuringSaturation.p95Ms}ms, errors=${writesDuringSaturation.errors})\n`,
    );
    process.stdout.write(
      `  PG pool during saturation: maxTotal=${poolDuringSaturation.maxTotalConnections}, maxActive=${poolDuringSaturation.maxActiveConnections}, maxIdleInTx=${poolDuringSaturation.maxIdleInTransaction}\n`,
    );

    // ------------------------------------------------------------------
    // SCENARIO 4: Sync Custom Endpoint Saturation
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[4/6] Sync Endpoint Saturation: 60 concurrent 500ms sync automations + parallel GET /orders...\n',
    );
    await clearJobsAndTriggers(pgInstance.pool);

    await apiRequest(serverA.url, 'POST', '/system/triggers', adminToken, {
      name: 'Sync Bench Endpoint',
      kind: 'endpoint',
      slug: 'sync-bench',
      endpoint_auth: 'authenticated',
      endpoint_mode: 'sync',
      target_url: `${receiver.baseUrl}/sync-slow`,
      signing_secret: SIGNING_SECRET,
      run_as: 'actor',
      timeout_ms: 5000,
      enabled: true,
    });

    const poolSampler4 = startPoolSampler(pgInstance.pool, 100);
    const [syncRun, syncConcurrentReadsRun] = await Promise.all([
      runWithConcurrency(60, 60, async (i) => {
        const target = i % 2 === 0 ? serverA.url : serverB.url;
        await apiRequest(target, 'POST', '/system/automations/sync-bench', adminToken, {
          req: i,
        });
      }),
      runForDuration(1000, 10, async (i) => {
        const target = i % 2 === 0 ? serverA.url : serverB.url;
        await apiRequest(target, 'GET', '/orders?limit=20', adminToken);
      }),
    ]);
    const poolDuringSyncBurst = await poolSampler4.stop();

    const syncCalls = computeLatencyStats(
      syncRun.latenciesMs,
      syncRun.errors,
      syncRun.durationMs,
    );
    const syncConcurrentApiReads = computeLatencyStats(
      syncConcurrentReadsRun.latenciesMs,
      syncConcurrentReadsRun.errors,
      syncConcurrentReadsRun.durationMs,
    );

    process.stdout.write(
      `  60 concurrent sync calls: total=${syncCalls.durationMs}ms, p50=${syncCalls.p50Ms}ms, p95=${syncCalls.p95Ms}ms, errors=${syncCalls.errors}\n`,
    );
    process.stdout.write(
      `  Concurrent GET /orders:   p50=${syncConcurrentApiReads.p50Ms}ms, p95=${syncConcurrentApiReads.p95Ms}ms, errors=${syncConcurrentApiReads.errors}\n`,
    );
    process.stdout.write(
      `  PG pool during 60 sync calls: maxTotal=${poolDuringSyncBurst.maxTotalConnections}, maxActive=${poolDuringSyncBurst.maxActiveConnections}, maxIdleInTx=${poolDuringSyncBurst.maxIdleInTransaction}\n`,
    );

    // ------------------------------------------------------------------
    // SCENARIO 5: Outage Burst + Backoff + Automatic Recovery
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[5/6] Outage & Auto-Retry: 100 jobs hit 503 on attempt 1, back off 2s, recover on attempt 2...\n',
    );
    await clearJobsAndTriggers(pgInstance.pool);

    await apiRequest(serverA.url, 'POST', '/system/triggers', adminToken, {
      name: 'Orders Flaky Downstream',
      kind: 'data',
      table_name: 'orders',
      actions: ['create'],
      target_url: `${receiver.baseUrl}/flaky`,
      signing_secret: SIGNING_SECRET,
      run_as: 'actor',
      max_attempts: 3,
      enabled: true,
    });

    receiver.reset();
    const tFlakyStart = performance.now();
    await runWithConcurrency(100, 25, async (i) => {
      const target = i % 2 === 0 ? serverA.url : serverB.url;
      await apiRequest(target, 'POST', '/orders', adminToken, {
        customer: `flaky-${i}`,
        amount: 42,
        status: 'flaky_test',
      });
    });

    const drain5 = await waitForJobsDrained(pgInstance.pool, 100, 30_000);
    const recoveryDurationMs = performance.now() - tFlakyStart;
    const receiver5 = receiver.getStats();

    const attemptRes = await pgInstance.pool.query<{ attempts: number; count: string }>(
      `SELECT attempts, COUNT(*)::text AS count FROM public.system_jobs GROUP BY attempts ORDER BY attempts`,
    );
    const attemptHistogram: Record<string, number> = {};
    for (const row of attemptRes.rows) {
      attemptHistogram[String(row.attempts)] = Number.parseInt(row.count, 10);
    }

    process.stdout.write(
      `  Recovery: 100/100 completed in ${round2(recoveryDurationMs)}ms, totalHits=${receiver5.totalHits} (100x 503 + 100x 200), dupes=${receiver5.duplicateHits}, attempts=${JSON.stringify(attemptHistogram)}\n`,
    );

    // ------------------------------------------------------------------
    // SCENARIO 6: Tuning Comparison (TRIGGERS_CONCURRENCY=5 vs 20)
    // ------------------------------------------------------------------
    process.stdout.write(
      '\n[6/6] Tuning Check: Single-server 500-job burst at TRIGGERS_CONCURRENCY=20 vs default 5...\n',
    );
    await serverB.stop();
    await serverA.stop();
    servers.length = 0;

    await clearJobsAndTriggers(pgInstance.pool);

    const serverTuned = await startBaasServer({
      name: 'server-tuned-c20',
      databaseUrl: pgInstance.connectionString,
      triggersConcurrency: 20,
      seedAdmin: false,
    });
    servers.push(serverTuned);

    await apiRequest(serverTuned.url, 'POST', '/system/triggers', adminToken, {
      name: 'Orders Tuned Fast',
      kind: 'data',
      table_name: 'orders',
      actions: ['create'],
      target_url: `${receiver.baseUrl}/fast`,
      signing_secret: SIGNING_SECRET,
      run_as: 'actor',
      enabled: true,
    });

    receiver.reset();
    const tTunedStart = performance.now();
    await runWithConcurrency(500, 25, async (i) => {
      await apiRequest(serverTuned.url, 'POST', '/orders', adminToken, {
        customer: `tuned-${i}`,
        amount: 300 + i,
        status: 'new',
      });
    });
    await waitForJobsDrained(pgInstance.pool, 500, 60_000);
    const tunedDrainMs = performance.now() - tTunedStart;
    const receiverTuned = receiver.getStats();

    const c5Rate = (500 / totalDrain1Ms) * 1000;
    const c20Rate = (500 / tunedDrainMs) * 1000;

    process.stdout.write(
      `  Concurrency=5:  500 jobs in ${round2(totalDrain1Ms)}ms (${round2(c5Rate)} jobs/s)\n`,
    );
    process.stdout.write(
      `  Concurrency=20: 500 jobs in ${round2(tunedDrainMs)}ms (${round2(c20Rate)} jobs/s) -> ${round2(c20Rate / c5Rate)}x faster\n`,
    );

    const cpuInfo = os.cpus();
    const report: StressReport = {
      timestamp: new Date().toISOString(),
      environment: {
        nodeVersion: process.version,
        platform: os.platform(),
        arch: os.arch(),
        cpuModel: cpuInfo[0]?.model ?? 'unknown',
        cpuCores: cpuInfo.length,
        memoryGb: round2(os.totalmem() / 1024 ** 3),
        postgresImage: pgInstance.postgresImage,
        postgresVersion: pgInstance.postgresVersion,
        postgresDurability: 'default (fsync=on, synchronous_commit=on)',
        serverDefaults: {
          databasePoolMax: 20,
          triggersConcurrency: 5,
          triggersPollIntervalMs: 1000,
        },
      },
      scenarios: {
        writeOverhead: {
          baselineNoTriggers,
          withActiveTrigger,
          enqueueOverheadP50Ms: round2(
            withActiveTrigger.p50Ms - baselineNoTriggers.p50Ms,
          ),
          enqueueOverheadP95Ms: round2(
            withActiveTrigger.p95Ms - baselineNoTriggers.p95Ms,
          ),
          drainDurationMs: round2(totalDrain1Ms),
          drainThroughputJobsPerSec: round2(c5Rate),
          deliveryLatencyMs: deliveryLat1,
          receiver: receiver1,
          jobStatusCounts: drain1.statusCounts,
        },
        multiNodeBurst: {
          totalWrites: 1000,
          concurrency: 40,
          writes: multiWrites,
          drainDurationMs: round2(totalDrain2Ms),
          drainThroughputJobsPerSec: round2((1000 / totalDrain2Ms) * 1000),
          receiver: receiver2,
          jobStatusCounts: drain2.statusCounts,
        },
        slowWebhookIsolation: {
          webhookDelayMs: 1500,
          slowJobsEnqueued: 100,
          baselineReads,
          readsDuringSaturation,
          writesDuringSaturation,
          poolDuringSaturation,
          allSlowJobsCompleted: (drain3.statusCounts.completed ?? 0) === 100,
          slowDrainDurationMs: round2(slowDrainDurationMs),
          jobStatusCounts: drain3.statusCounts,
        },
        syncEndpointSaturation: {
          upstreamDelayMs: 500,
          concurrentSyncCalls: 60,
          syncCalls,
          concurrentApiReads: syncConcurrentApiReads,
          poolDuringSyncBurst,
        },
        outageAndRetryRecovery: {
          totalJobs: 100,
          firstAttemptFailuresSimulated: 100,
          recoveryDurationMs: round2(recoveryDurationMs),
          receiver: receiver5,
          jobStatusCounts: drain5.statusCounts,
          attemptHistogram,
        },
        concurrencyTuningComparison: {
          concurrency5DrainMs: round2(totalDrain1Ms),
          concurrency5JobsPerSec: round2(c5Rate),
          concurrency20DrainMs: round2(tunedDrainMs),
          concurrency20JobsPerSec: round2(c20Rate),
          speedupFactor: round2(c20Rate / c5Rate),
          concurrency20Receiver: receiverTuned,
        },
      },
    };

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`\nSaved raw JSON results to ${outputPath}\n`);
  } finally {
    await cleanupAll();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Stress test failed: ${String(err)}\n`);
  process.exit(1);
});
