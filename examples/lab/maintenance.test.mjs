import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('repair restores the index and lock, but refuses to hide a missing example', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lab-drift-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name);
  const run = (mode) =>
    spawnSync(process.execPath, ['maintain.mjs', mode], { cwd: dir, encoding: 'utf8' });
  for (const file of [
    'maintain.mjs',
    'catalog.mjs',
    'challenges.mjs',
    'package.json',
    'package-lock.json',
  ])
    copyFileSync(join(import.meta.dirname, file), path(file));
  const lock = JSON.parse(readFileSync(path('package-lock.json')));
  lock.packages[''].dependencies.playwright = '0.0.1';
  writeFileSync(path('package-lock.json'), JSON.stringify(lock));
  writeFileSync(path('examples.json'), '[]');
  assert.equal(run('check').status, 1);
  const repaired = run('repair');
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(run('check').status, 0);
  assert.equal(
    readFileSync(path('examples.json'), 'utf8'),
    readFileSync(join(import.meta.dirname, 'examples.json'), 'utf8'),
  );
  writeFileSync(path('examples.json'), '[]');
  const offline = spawnSync(process.execPath, ['maintain.mjs', 'repair'], {
    cwd: dir,
    env: { ...process.env, PATH: dir },
    encoding: 'utf8',
  });
  assert.equal(offline.status, 0, offline.stderr);
  assert.equal(run('check').status, 0);
  writeFileSync(path('catalog.mjs'), 'export const catalog = [];');
  const failed = run('repair');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Missing required scenario rides/);
});
