import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { createFreebaseServer } from '../../packages/server/src/app.ts';
import { catalog } from './catalog.mjs';
import { seed } from './seed.mjs';

import { challenges } from './challenges.mjs';
const begin = performance.now();
const [mode = 'demo', name] = process.argv.slice(2);
const examples = [...challenges, ...catalog].filter((x) => !name || x.table === name);
if (!examples.length || !['demo', 'test'].includes(mode))
  throw Error('Expected demo|test and an optional example name');
const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const port = probe.address().port;
probe.close();
const dir = await mkdtemp(join(tmpdir(), 'freebase-lab-'));
// embedded-postgres stops the cluster and exits on SIGINT/SIGTERM, even
// during startup or tests. Its exit hook can preempt our async finally.
const clean = () => rmSync(dir, { recursive: true, force: true });
process.once('exit', clean);
const password = randomUUID();
const pg = new EmbeddedPostgres({
  databaseDir: join(dir, 'db'),
  port,
  password,
  postgresFlags: ['-h', host, '-k', dir],
  onLog: () => {},
});
let server, api, started;
try {
  await pg.initialise();
  await pg.start();
  started = true;
  const admin = { email: 'admin@example.test', password: randomUUID() };
  api = await createFreebaseServer({
    onLog: () => {},
    env: {
      DATABASE_URL:
        'postgres://postgres:' + password + '@' + host + ':' + port + '/postgres',
      ADMIN_EMAIL: admin.email,
      ADMIN_PASSWORD: admin.password,
      JWT_SECRET: randomUUID(),
      CURSOR_SECRET: randomUUID(),
      STORAGE_LOCAL_DIR: join(dir, 'files'),
      CORS_ORIGINS: 'http://127.0.0.1',
      BOOTSTRAP_OPEN_ACCESS: 'false',
    },
  });
  const html = await readFile(new URL('./index.html', import.meta.url));
  const prefix = '/lab/' + randomUUID() + '/';
  const assets = new Map([
    [
      prefix + 'challenge-ui.mjs',
      ['text/javascript', await readFile(new URL('./challenge-ui.mjs', import.meta.url))],
    ],
    [prefix, ['text/html; charset=utf-8', html]],
    [
      prefix + 'style.css',
      ['text/css', await readFile(new URL('./style.css', import.meta.url))],
    ],
    [
      prefix + 'app.mjs',
      ['text/javascript', await readFile(new URL('./app.mjs', import.meta.url))],
    ],
  ]);
  server = createServer((req, res) => {
    if (req.headers.host !== host + ':' + server.address().port)
      return res.writeHead(400).end();
    const path = req.url.split('?')[0];
    if (assets.has(path)) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      const [type, contents] = assets.get(path);
      res.setHeader('Content-Type', type);
      return res.end(contents);
    }
    api.app(req, res);
  }).listen(0, host);
  api.attachWebSockets(server);
  await once(server, 'listening');
  const url = 'http://' + host + ':' + server.address().port;
  api.config.corsOrigins.push(url);
  const session = await seed(url, admin, examples);
  assets.set(prefix + 'session', ['application/json', JSON.stringify(session)]);
  if (mode === 'test') {
    const { verify } = await import('./verify.mjs');
    await verify(url + prefix, examples);
    console.log(
      JSON.stringify({
        passed: examples.map((x) => x.table),
        elapsedMs: Math.round(performance.now() - begin),
      }),
    );
  } else {
    console.log('Disposable lab ready', url + prefix);
    await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
  }
} finally {
  server?.close();
  try {
    await api?.stop();
  } finally {
    if (started) await pg.stop();
  }
  await rm(dir, { recursive: true, force: true });
  process.off('exit', clean);
}
