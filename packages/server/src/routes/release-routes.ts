import { Router as createExpressRouter, type Request, type Router } from 'express';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import {
  applyReleaseSnapshot,
  computeReleasePlan,
  exportReleaseSnapshot,
  ReleaseError,
  validateReleaseSnapshot,
} from '../releases/index.js';

export interface ReleaseRouteDependencies {
  dbClient: DatabaseClient;
  config: ServerConfig;
  refreshSchema: () => Promise<unknown>;
  reloadWebsocketsState?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

export function createReleaseRouter(deps: ReleaseRouteDependencies): Router {
  const router = createExpressRouter();

  const requireAdmin = (req: Request): void => {
    if (!req.actor.isAdmin) {
      throw new AppError('NOT_FOUND');
    }
  };

  router.get('/snapshot', async (req, res) => {
    requireAdmin(req);
    const { snapshot, warnings } = await exportReleaseSnapshot(
      deps.dbClient.db,
      deps.config.databaseSchema,
    );
    res.status(200).json({ data: snapshot, warnings });
  });

  router.post('/plan', async (req, res) => {
    requireAdmin(req);
    const body = ensureObjectBody(req.body);
    if (!Object.prototype.hasOwnProperty.call(body, 'snapshot')) {
      throw new ReleaseError(
        400,
        'INVALID_SNAPSHOT',
        'Request body must include "snapshot"',
      );
    }

    const desired = validateReleaseSnapshot(body.snapshot);
    const { snapshot: current } = await exportReleaseSnapshot(
      deps.dbClient.db,
      deps.config.databaseSchema,
    );
    const plan = computeReleasePlan(current, desired, deps.env ?? process.env);
    res.status(200).json({ data: plan });
  });

  router.post('/apply', async (req, res) => {
    requireAdmin(req);
    const body = ensureObjectBody(req.body);
    if (!Object.prototype.hasOwnProperty.call(body, 'snapshot')) {
      throw new ReleaseError(
        400,
        'INVALID_SNAPSHOT',
        'Request body must include "snapshot"',
      );
    }

    let expectedPlanHash: string | undefined;
    if (body.expectedPlanHash !== undefined) {
      if (
        typeof body.expectedPlanHash !== 'string' ||
        body.expectedPlanHash.length === 0
      ) {
        throw new AppError(
          'BAD_REQUEST',
          'Field "expectedPlanHash" must be a non-empty string',
        );
      }
      expectedPlanHash = body.expectedPlanHash;
    }

    let allowDestructive: boolean | undefined;
    if (body.allowDestructive !== undefined) {
      if (typeof body.allowDestructive !== 'boolean') {
        throw new AppError('BAD_REQUEST', 'Field "allowDestructive" must be a boolean');
      }
      allowDestructive = body.allowDestructive;
    }

    const result = await applyReleaseSnapshot({
      dbClient: deps.dbClient,
      schemaName: deps.config.databaseSchema,
      desiredSnapshot: body.snapshot,
      expectedPlanHash,
      allowDestructive,
      env: deps.env ?? process.env,
      refreshSchema: deps.refreshSchema,
      reloadWebsocketsState: deps.reloadWebsocketsState,
    });

    res.status(200).json({ data: result });
  });

  return router;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ensureObjectBody(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) {
    throw new AppError('BAD_REQUEST', 'Request body must be a JSON object');
  }
  return body;
}
