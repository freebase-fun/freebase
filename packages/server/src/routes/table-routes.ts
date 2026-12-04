import type { Request, Response, Router } from 'express';
import { Router as createExpressRouter } from 'express';
import type { AccessGate } from '../access/access-gate.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type { ServerPlugin } from '../plugins/server-plugin.js';
import {
  compileFilterToSql,
  executeAggregateQuery,
  executeGetByIdQuery,
  executeListQuery,
} from '../query-engine/index.js';
import type { SchemaRegistry, TableSchema } from '../schema/schema-types.js';
import type { StorageAdapter } from '../storage/storage-types.js';
import { executeFilterDelete, executeSingleWrite } from '../write-engine/index.js';

export function createDynamicTableHandlers(deps: TableRouteDependencies): TableHandlers {
  const resolveQueryParams = (req: Request) => {
    assertNoLegacyQueryParams(req.query);

    const select = readStringOrArrayQuery(req.query.select);
    const filter = readSingleStringQuery(req.query.filter, 'filter');
    const sort = readCommaJoinedQuery(req.query.sort);
    const limit = readOptionalIntQuery(req.query.limit, 'limit');
    const offset = readOptionalIntQuery(req.query.offset, 'offset');
    const after = readSingleStringQuery(req.query.after, 'after');
    const include = readSingleStringQuery(req.query.include, 'include');
    const count = readOptionalBoolQuery(req.query.count, 'count');
    const aggregate = readSingleStringQuery(req.query.aggregate, 'aggregate');
    const groupBy = readStringOrArrayQuery(req.query.groupBy);

    return {
      select,
      filter,
      sort,
      limit,
      offset,
      after,
      include,
      count,
      aggregate,
      groupBy,
    };
  };

  return {
    async listOrAggregate(
      req: Request,
      res: Response,
      table: TableSchema,
    ): Promise<void> {
      const schemaRegistry = deps.getSchemaRegistry();

      const result = await deps.dbClient.withTimeout(async (trx) => {
        const accessDecision = await deps.accessGate.authorizeTableAction(
          req.actor,
          table.name,
          'read',
          trx,
        );
        if (!accessDecision.allowed) {
          throw new AppError('NOT_FOUND');
        }

        const params = resolveQueryParams(req);

        if (params.aggregate !== undefined) {
          return executeAggregateQuery({
            db: trx,
            schemaRegistry,
            accessGate: deps.accessGate,
            config: deps.config,
            actor: req.actor,
            table,
            accessDecision,
            aggregate: params.aggregate,
            groupBy: params.groupBy,
            filter: params.filter,
            limit: params.limit,
            offset: params.offset,
          });
        }

        return executeListQuery({
          db: trx,
          schemaRegistry,
          accessGate: deps.accessGate,
          config: deps.config,
          actor: req.actor,
          table,
          accessDecision,
          select: params.select,
          filter: params.filter,
          sort: params.sort,
          limit: params.limit,
          offset: params.offset,
          after: params.after,
          include: params.include,
          count: params.count,
        });
      });

      res.status(200).json(result);
    },

    async getById(
      req: Request,
      res: Response,
      table: TableSchema,
      id: string,
    ): Promise<void> {
      const schemaRegistry = deps.getSchemaRegistry();

      const record = await deps.dbClient.withTimeout(async (trx) => {
        const accessDecision = await deps.accessGate.authorizeTableAction(
          req.actor,
          table.name,
          'read',
          trx,
        );
        if (!accessDecision.allowed) {
          throw new AppError('NOT_FOUND');
        }

        assertNoLegacyQueryParams(req.query);

        const select = readStringOrArrayQuery(req.query.select);
        const include = readSingleStringQuery(req.query.include, 'include');

        return executeGetByIdQuery({
          db: trx,
          schemaRegistry,
          accessGate: deps.accessGate,
          config: deps.config,
          actor: req.actor,
          table,
          accessDecision,
          id,
          select,
          include,
        });
      });

      res.status(200).json({ data: record });
    },

    async create(req: Request, res: Response, table: TableSchema): Promise<void> {
      const writeCtx = {
        schemaRegistry: deps.getSchemaRegistry(),
        accessGate: deps.accessGate,
        actor: req.actor,
        compileFilter: compileFilterToSql,
        maxNestingDepth: deps.config.maxNestingDepth,
        storageAdapter: deps.storageAdapter,
      };
      const record = await executeSingleWrite(
        deps.dbClient,
        {
          action: 'create',
          table: table.name,
          data: req.body as Record<string, unknown>,
        },
        writeCtx,
        deps.plugins,
      );

      res.status(201).json({ data: record });
    },

    async update(
      req: Request,
      res: Response,
      table: TableSchema,
      id: string,
    ): Promise<void> {
      const writeCtx = {
        schemaRegistry: deps.getSchemaRegistry(),
        accessGate: deps.accessGate,
        actor: req.actor,
        compileFilter: compileFilterToSql,
        maxNestingDepth: deps.config.maxNestingDepth,
        storageAdapter: deps.storageAdapter,
      };
      const record = await executeSingleWrite(
        deps.dbClient,
        {
          action: 'update',
          table: table.name,
          id,
          data: req.body as Record<string, unknown>,
        },
        writeCtx,
        deps.plugins,
      );

      res.status(200).json({ data: record });
    },

    async remove(
      req: Request,
      res: Response,
      table: TableSchema,
      id: string,
    ): Promise<void> {
      const writeCtx = {
        schemaRegistry: deps.getSchemaRegistry(),
        accessGate: deps.accessGate,
        actor: req.actor,
        compileFilter: compileFilterToSql,
        maxNestingDepth: deps.config.maxNestingDepth,
        storageAdapter: deps.storageAdapter,
      };
      const record = await executeSingleWrite(
        deps.dbClient,
        {
          action: 'delete',
          table: table.name,
          id,
        },
        writeCtx,
        deps.plugins,
      );

      res.status(200).json({ data: record });
    },

    async removeByFilter(req: Request, res: Response, table: TableSchema): Promise<void> {
      if (req.query.filter !== undefined && typeof req.query.filter !== 'string') {
        const decision = await deps.accessGate.authorizeTableAction(
          req.actor,
          table.name,
          'delete',
        );
        if (!decision.allowed) {
          throw new AppError('NOT_FOUND');
        }
        if (table.isView) {
          throw new AppError('READ_ONLY_VIEW', `View "${table.name}" is read-only`);
        }
      }

      const rawFilter = getOptionalStringQueryParam(req.query.filter, 'filter');
      const writeCtx = {
        schemaRegistry: deps.getSchemaRegistry(),
        accessGate: deps.accessGate,
        actor: req.actor,
        compileFilter: compileFilterToSql,
        maxNestingDepth: deps.config.maxNestingDepth,
        storageAdapter: deps.storageAdapter,
      };
      const outcome = await executeFilterDelete(
        deps.dbClient,
        {
          table: table.name,
          filter: rawFilter,
        },
        writeCtx,
        { plugins: deps.plugins },
      );

      res.status(200).json({
        data: outcome.records,
        meta: { deleted_count: outcome.deletedCount },
      });
    },
  };
}

export function createUserTableRouter(
  deps: TableRouteDependencies,
  handlers: TableHandlers,
): Router {
  const router = createExpressRouter();

  const resolveUserTable = (slug: string, method: string): TableSchema => {
    if (slug.toLowerCase().startsWith('system_')) {
      if (method !== 'GET') {
        throw new AppError(
          'RESERVED_TABLE',
          'system_ tables are reserved by the platform and mounted under /system',
        );
      }
      throw new AppError('NOT_FOUND');
    }

    const table = deps.getSchemaRegistry().userRouteMap.get(slug);
    if (!table || table.isInternal) {
      throw new AppError('NOT_FOUND');
    }
    return table;
  };

  router.get('/:table', async (req, res) => {
    const table = resolveUserTable(req.params.table, req.method);
    await handlers.listOrAggregate(req, res, table);
  });

  router.post('/:table', async (req, res) => {
    const table = resolveUserTable(req.params.table, req.method);
    await handlers.create(req, res, table);
  });

  router.delete('/:table', async (req, res) => {
    const table = resolveUserTable(req.params.table, 'write');
    await handlers.removeByFilter(req, res, table);
  });

  router.get('/:table/:id', async (req, res) => {
    const table = resolveUserTable(req.params.table, req.method);
    await handlers.getById(req, res, table, req.params.id);
  });

  router.patch('/:table/:id', async (req, res) => {
    const table = resolveUserTable(req.params.table, req.method);
    await handlers.update(req, res, table, req.params.id);
  });

  router.delete('/:table/:id', async (req, res) => {
    const table = resolveUserTable(req.params.table, req.method);
    await handlers.remove(req, res, table, req.params.id);
  });

  return router;
}

function assertNoLegacyQueryParams(query: Request['query']): void {
  if (query.fields !== undefined) {
    throw new AppError(
      'BAD_REQUEST',
      'Query parameter "fields" has been renamed to "select"',
    );
  }
  if (query.deep !== undefined) {
    throw new AppError(
      'BAD_REQUEST',
      'Query parameter "deep" has been renamed to "include"',
    );
  }
  if (query.meta !== undefined) {
    throw new AppError(
      'BAD_REQUEST',
      'Query parameter "meta" has been removed; "meta.next_cursor" is returned automatically and total count uses "count=true"',
    );
  }
}

function getOptionalStringQueryParam(
  raw: unknown,
  paramName: string,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === 'string') {
    return raw;
  }
  throw new AppError(
    'BAD_REQUEST',
    `Query parameter "${paramName}" must be a single string`,
  );
}

function readSingleStringQuery(raw: unknown, paramName: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (Array.isArray(raw)) {
    throw new AppError(
      'BAD_REQUEST',
      `Duplicate query parameter "${paramName}" is not allowed`,
    );
  }
  if (typeof raw === 'string') {
    return raw;
  }
  throw new AppError(
    'BAD_REQUEST',
    `Query parameter "${paramName}" must be a single string`,
  );
}

function readStringOrArrayQuery(raw: unknown): string | string[] | undefined {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw)) {
    const strings = raw.filter((item): item is string => typeof item === 'string');
    return strings.length > 0 ? strings : undefined;
  }
  return undefined;
}

function readCommaJoinedQuery(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw)) {
    const strings = raw.filter((item): item is string => typeof item === 'string');
    return strings.length > 0 ? strings.join(',') : undefined;
  }
  return undefined;
}

function readOptionalIntQuery(raw: unknown, paramName: string): number | undefined {
  const str = readSingleStringQuery(raw, paramName);
  if (str === undefined || str === '') {
    return undefined;
  }
  if (!/^-?\d+$/.test(str.trim())) {
    throw new AppError(
      'BAD_REQUEST',
      `Query parameter "${paramName}" must be an integer`,
    );
  }
  return Number.parseInt(str, 10);
}

function readOptionalBoolQuery(raw: unknown, paramName: string): boolean | undefined {
  const str = readSingleStringQuery(raw, paramName);
  if (str === undefined || str === '') {
    return undefined;
  }
  const normalized = str.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new AppError(
    'BAD_REQUEST',
    `Query parameter "${paramName}" must be "true" or "false"`,
  );
}

export interface TableRouteDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: ServerConfig;
  getSchemaRegistry: () => SchemaRegistry;
  plugins: ServerPlugin[];
  storageAdapter?: StorageAdapter;
}

export interface TableHandlers {
  listOrAggregate: (req: Request, res: Response, table: TableSchema) => Promise<void>;
  getById: (req: Request, res: Response, table: TableSchema, id: string) => Promise<void>;
  create: (req: Request, res: Response, table: TableSchema) => Promise<void>;
  update: (req: Request, res: Response, table: TableSchema, id: string) => Promise<void>;
  remove: (req: Request, res: Response, table: TableSchema, id: string) => Promise<void>;
  removeByFilter: (req: Request, res: Response, table: TableSchema) => Promise<void>;
}
