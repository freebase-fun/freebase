import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler, notFoundHandler } from '../middleware/error-handler.js';
import { createStudioRouter, type StudioRouteOptions } from './studio-routes.js';

function createTestApp(options: StudioRouteOptions): Express {
  const app = express();
  app.use('/system/studio', createStudioRouter(options));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('createStudioRouter', () => {
  let tempRoot: string;
  let studioDir: string;

  const indexHtml =
    '<!doctype html><html><body><div id="root">Freebase Studio</div></body></html>';
  const appJs = 'console.log("freebase-studio");';

  beforeAll(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'freebase-studio-test-'));
    studioDir = path.join(tempRoot, 'dist');
    mkdirSync(path.join(studioDir, 'assets'), { recursive: true });
    writeFileSync(path.join(studioDir, 'index.html'), indexHtml, 'utf8');
    writeFileSync(path.join(studioDir, 'assets', 'app-abc123.js'), appJs, 'utf8');
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('redirects GET /system/studio to /system/studio/ and preserves query params', async () => {
    const app = createTestApp({ studioDistDir: studioDir });

    const bareRes = await request(app).get('/system/studio');
    expect(bareRes.status).toBe(302);
    expect(bareRes.headers.location).toBe('/system/studio/');

    const queryRes = await request(app).get('/system/studio?token=abc&next=/data');
    expect(queryRes.status).toBe(302);
    expect(queryRes.headers.location).toBe('/system/studio/?token=abc&next=/data');
  });

  it('serves index.html with Cache-Control: no-cache at GET /system/studio/', async () => {
    const app = createTestApp({ studioDistDir: studioDir });

    const res = await request(app).get('/system/studio/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/i);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toBe(indexHtml);
  });

  it('serves index.html as SPA fallback for client-side routes', async () => {
    const app = createTestApp({ studioDistDir: studioDir });

    for (const routePath of [
      '/system/studio/login',
      '/system/studio/data',
      '/system/studio/schema/users',
    ]) {
      const res = await request(app).get(routePath);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/i);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.text).toBe(indexHtml);
    }
  });

  it('serves static assets with immutable cache headers', async () => {
    const app = createTestApp({ studioDistDir: studioDir });

    const res = await request(app).get('/system/studio/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/i);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.text).toBe(appJs);
  });

  it('returns 404 for missing static assets instead of serving index.html', async () => {
    const app = createTestApp({ studioDistDir: studioDir });

    const missingAssetRes = await request(app).get('/system/studio/assets/missing.js');
    expect(missingAssetRes.status).toBe(404);
    expect(missingAssetRes.headers['content-type']).toMatch(/application\/json/i);
    expect(missingAssetRes.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
      },
    });

    const missingIconRes = await request(app).get('/system/studio/favicon.ico');
    expect(missingIconRes.status).toBe(404);
    expect(missingIconRes.headers['content-type']).toMatch(/application\/json/i);
  });

  it('supports STUDIO_DIST_DIR environment variable override', async () => {
    const app = createTestApp({ env: { STUDIO_DIST_DIR: studioDir } });

    const res = await request(app).get('/system/studio/');
    expect(res.status).toBe(200);
    expect(res.text).toBe(indexHtml);
  });

  it('returns 404 without throwing when studioDistDir is missing', async () => {
    const missingDir = path.join(tempRoot, 'does-not-exist');
    const app = createTestApp({ studioDistDir: missingDir });

    const rootRes = await request(app).get('/system/studio');
    expect(rootRes.status).toBe(404);

    const slashRes = await request(app).get('/system/studio/');
    expect(slashRes.status).toBe(404);

    const routeRes = await request(app).get('/system/studio/login');
    expect(routeRes.status).toBe(404);
  });
});
