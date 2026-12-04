import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Router as createExpressRouter, type Router } from 'express';

const STATIC_ASSET_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.map',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.json',
  '.txt',
  '.xml',
  '.wasm',
  '.webmanifest',
]);

export interface StudioRouteOptions {
  studioDistDir?: string;
  env?: NodeJS.ProcessEnv;
}

export function resolveStudioDistDir(options: StudioRouteOptions = {}): string | null {
  if (options.studioDistDir !== undefined) {
    const explicit = options.studioDistDir.trim();
    if (explicit.length === 0) {
      return null;
    }
    const resolved = path.resolve(explicit);
    return hasIndexHtml(resolved) ? resolved : null;
  }

  const envDir = (options.env ?? process.env).STUDIO_DIST_DIR?.trim();
  if (envDir) {
    const resolved = path.resolve(envDir);
    return hasIndexHtml(resolved) ? resolved : null;
  }

  const currentModuleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentModuleDir, '../../studio'),
    path.resolve(currentModuleDir, '../../../admin-ui/dist'),
    path.resolve(currentModuleDir, '../../../../packages/admin-ui/dist'),
  ];

  for (const candidate of candidates) {
    if (hasIndexHtml(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function createStudioRouter(options: StudioRouteOptions = {}): Router {
  const router = createExpressRouter();
  const studioDistDir = resolveStudioDistDir(options);

  if (!studioDistDir) {
    return router;
  }

  const indexHtmlPath = path.join(studioDistDir, 'index.html');
  const assetsDir = path.join(studioDistDir, 'assets');

  // Redirect exact mount path without trailing slash (e.g. /system/studio -> /system/studio/)
  // so relative URLs and client-side basepath routing work cleanly.
  router.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/') {
      const queryIndex = req.originalUrl.indexOf('?');
      const originalPath =
        queryIndex === -1 ? req.originalUrl : req.originalUrl.slice(0, queryIndex);
      if (!originalPath.endsWith('/')) {
        const rawQuery = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);
        res.redirect(302, `${req.baseUrl}/${rawQuery}`);
        return;
      }
    }
    next();
  });

  router.use(
    express.static(studioDistDir, {
      index: false,
      fallthrough: true,
      setHeaders: (res, filePath) => {
        if (isPathWithinDir(filePath, assetsDir)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (path.resolve(filePath) === path.resolve(indexHtmlPath)) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }

    if (isStaticAssetPath(req.path)) {
      next();
      return;
    }

    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtmlPath, (err) => {
      if (err) {
        next(err);
      }
    });
  });

  return router;
}

function hasIndexHtml(dir: string): boolean {
  return existsSync(path.join(dir, 'index.html'));
}

function isPathWithinDir(filePath: string, dir: string): boolean {
  const relative = path.relative(dir, filePath);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function isStaticAssetPath(reqPath: string): boolean {
  if (reqPath === '/assets' || reqPath.startsWith('/assets/')) {
    return true;
  }
  const ext = path.posix.extname(reqPath).toLowerCase();
  return ext.length > 0 && STATIC_ASSET_EXTENSIONS.has(ext);
}
