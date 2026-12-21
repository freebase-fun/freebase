import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog } from './catalog.mjs';
import { challenges } from './challenges.mjs';

process.chdir(import.meta.dirname);
const mode = process.argv[2] ?? 'check';
assert(['check', 'repair', 'update', 'reproduce'].includes(mode));
const index = [...challenges, ...catalog].map(({ table, title }) => ({
  id: table,
  title,
  command: 'node --import tsx examples/lab/run.mjs test ' + table,
}));
const ids = new Set(index.map((x) => x.id));
assert.equal(ids.size, index.length, 'Duplicate scenario ID');
for (const id of 'dispatch seats stays billing checkout channel board photos drafts rides orders tracks rentals repairs stock leave'.split(
  ' ',
))
  assert(ids.has(id), 'Missing required scenario ' + id);
for (const id of ids) assert(/^[a-z][a-z0-9_]*$/.test(id));
const format = (x) => JSON.stringify(x, null, 2) + '\n';
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifest = read('package.json');
const lock = 'package-lock.json';
const target = 'examples.json';
const scratch = mkdtempSync(join(tmpdir(), 'lab-deps-'));
try {
  if (mode === 'update' || mode === 'reproduce') {
    const tested = mode === 'reproduce' ? JSON.parse(process.env.TESTED_VERSIONS) : null;
    if (mode === 'reproduce')
      assert.deepEqual(
        Object.keys(tested).sort(),
        Object.keys(manifest.dependencies).sort(),
      );
    const cutoff = Date.now() - 7 * 86400000;
    for (const [name, pattern] of [
      ['playwright', /^1\.\d+\.\d+$/],
      ['embedded-postgres', /^17\.\d+\.\d+-beta\.\d+$/],
    ]) {
      const current = manifest.dependencies[name];
      assert(pattern.test(current), 'Review major version or release channel change');
      const published = JSON.parse(
        execFileSync('npm', ['view', name, 'time', '--json'], {
          cwd: scratch,
          encoding: 'utf8',
        }),
      );
      const eligible = Object.keys(published).filter(
        (v) => pattern.test(v) && Date.parse(published[v]) <= cutoff,
      );
      assert(eligible.length > 0);
      const next = [...eligible, current]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1);
      const selected = tested ? tested[name] : next;
      assert(
        selected === current ||
          (eligible.includes(selected) &&
            selected.localeCompare(current, 'en', { numeric: true }) > 0),
        'Invalid tested version for ' + name,
      );
      console.log(name, current, '→', selected);
      manifest.dependencies[name] = selected;
    }
  }
  const packages = existsSync(lock) && read(lock).packages;
  const matches =
    isDeepStrictEqual(packages?.['']?.dependencies, manifest.dependencies) &&
    Object.entries(manifest.dependencies).every(
      ([name, version]) => packages['node_modules/' + name]?.version === version,
    );
  if (mode === 'check') {
    assert.equal(
      readFileSync(target, 'utf8'),
      format(index),
      'Regenerate with node examples/lab/maintain.mjs repair',
    );
    assert(matches, 'Lockfile does not match the pinned versions');
  } else if (mode === 'repair' && matches) {
    writeFileSync(target, format(index));
  } else {
    writeFileSync(join(scratch, 'package.json'), format(manifest));
    if (existsSync(lock)) writeFileSync(join(scratch, lock), readFileSync(lock));
    execFileSync(
      'npm',
      ['install', '--ignore-scripts', '--package-lock-only', '--no-audit', '--no-fund'],
      { cwd: scratch, stdio: 'inherit' },
    );
    const resolved = read(join(scratch, lock));
    assert.deepEqual(resolved.packages[''].dependencies, manifest.dependencies);
    for (const [name, version] of Object.entries(manifest.dependencies))
      assert.equal(resolved.packages['node_modules/' + name].version, version);
    writeFileSync(lock, format(resolved));
    writeFileSync('package.json', format(manifest));
    writeFileSync(target, format(index));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
