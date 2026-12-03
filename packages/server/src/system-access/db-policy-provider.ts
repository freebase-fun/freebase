import type { Request } from 'express';
import { sql } from 'kysely';
import {
  INTERNAL_SYSTEM_TABLES,
  type PolicyProvider,
  type PolicyRule,
  type SystemAction,
  type TableAction,
} from '../access/access-gate.js';
import {
  createAnonymousActor,
  type AuthResolver,
  type RequestActor,
} from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient, KyselyExecutor } from '../db/database-types.js';
import {
  createBearerTokenVerifier,
  DEFAULT_JWT_SECRET,
  extractBearerTokenFromHeader,
  isUuid,
  type BearerTokenVerifier,
  type ExternalTokenVerifier,
} from './bearer-token-verifier.js';

export function createJwtAuthResolver(
  dbClient: DatabaseClient,
  config: JwtAuthResolverConfig,
): AuthResolver {
  const verifier =
    config.bearerTokenVerifier ??
    createBearerTokenVerifier({
      dbClient,
      databaseSchema: config.databaseSchema,
      jwtSecret: config.jwtSecret,
      externalTokenVerifier: config.externalTokenVerifier,
    });

  return {
    async resolveActor(req: Request): Promise<RequestActor> {
      const token = extractBearerTokenFromHeader(getRequestAuthorizationHeader(req));
      if (token === null) {
        return createAnonymousActor();
      }

      const verified = await verifier.verifyBearerToken(token);
      return verified.actor;
    },
  };
}

export function createDatabasePolicyProvider(
  dbClient: DatabaseClient,
  schemaOrOptions: string | DatabasePolicyProviderOptions = 'public',
): DatabasePolicyProvider {
  const schema =
    typeof schemaOrOptions === 'string'
      ? schemaOrOptions
      : (schemaOrOptions.schemaName ?? schemaOrOptions.databaseSchema ?? 'public');
  const jwtSecret =
    typeof schemaOrOptions === 'string'
      ? (process.env.JWT_SECRET ?? DEFAULT_JWT_SECRET)
      : (schemaOrOptions.jwtSecret ?? process.env.JWT_SECRET ?? DEFAULT_JWT_SECRET);
  const bearerTokenVerifier =
    typeof schemaOrOptions === 'string' ? undefined : schemaOrOptions.bearerTokenVerifier;
  const externalTokenVerifier =
    typeof schemaOrOptions === 'string'
      ? undefined
      : schemaOrOptions.externalTokenVerifier;

  const authResolver = createJwtAuthResolver(dbClient, {
    databaseSchema: schema,
    jwtSecret,
    bearerTokenVerifier,
    externalTokenVerifier,
  });

  return {
    resolveActor(req: Request) {
      return authResolver.resolveActor(req);
    },

    async getRulesForActor(
      actor: RequestActor,
      table: string,
      action: TableAction,
      executor?: KyselyExecutor,
    ): Promise<PolicyRule[]> {
      if (INTERNAL_SYSTEM_TABLES.has(table.toLowerCase())) {
        return [];
      }

      const runQuery = <T>(fn: (exec: KyselyExecutor) => Promise<T>): Promise<T> =>
        executor ? fn(executor) : dbClient.withTimeout((trx) => fn(trx));

      let rows: PolicyRulesRow[];

      if (!actor.userId) {
        const publicPolicies = await runQuery((exec) => {
          return sql<PolicyRulesRow>`
            SELECT DISTINCT p.id, p.rules
            FROM ${sql.id(schema, 'system_roles')} r
            INNER JOIN ${sql.id(schema, 'system_role_policies')} rp
              ON rp.role_id = r.id
            INNER JOIN ${sql.id(schema, 'system_policies')} p
              ON p.id = rp.policy_id
            WHERE r.name = 'public'
          `.execute(exec);
        });
        rows = publicPolicies.rows;
      } else {
        if (!isUuid(actor.userId)) {
          return [];
        }

        const userPolicies = await runQuery((exec) => {
          return sql<PolicyRulesRow>`
            SELECT DISTINCT p.id, p.rules
            FROM ${sql.id(schema, 'system_users')} u
            INNER JOIN (
              SELECT ur.user_id, rp.policy_id
              FROM ${sql.id(schema, 'system_user_roles')} ur
              INNER JOIN ${sql.id(schema, 'system_role_policies')} rp
                ON rp.role_id = ur.role_id
              UNION
              SELECT up.user_id, up.policy_id
              FROM ${sql.id(schema, 'system_user_policies')} up
              UNION
              SELECT ${actor.userId}::uuid AS user_id, rp.policy_id
              FROM ${sql.id(schema, 'system_roles')} r
              INNER JOIN ${sql.id(schema, 'system_role_policies')} rp
                ON rp.role_id = r.id
              WHERE r.name = 'public'
            ) grants ON grants.user_id = u.id
            INNER JOIN ${sql.id(schema, 'system_policies')} p
              ON p.id = grants.policy_id
            WHERE u.id = ${actor.userId}::uuid
              AND u.status = 'active'
          `.execute(exec);
        });
        rows = userPolicies.rows;
      }

      const matchedRules: PolicyRule[] = [];
      for (const row of rows) {
        const rawEntries = parsePolicyRulesJson(row.rules);
        for (const entry of rawEntries) {
          const mapped = toMatchingPolicyRule(entry, table, action);
          if (mapped) {
            matchedRules.push(mapped);
          }
        }
      }

      return matchedRules;
    },

    async canPerformSystemAction(
      actor: RequestActor,
      action: SystemAction,
      executor?: KyselyExecutor,
    ): Promise<boolean> {
      if (action === 'health' || action === 'openapi') {
        return true;
      }

      if (actor.isAdmin) {
        return true;
      }

      if (action === 'schema:refresh' || action === 'schema:manage') {
        return false;
      }

      const actionName: string = action;
      if (actionName !== 'batch') {
        return false;
      }

      const runQuery = <T>(fn: (exec: KyselyExecutor) => Promise<T>): Promise<T> =>
        executor ? fn(executor) : dbClient.withTimeout((trx) => fn(trx));

      if (actor.userId) {
        if (!isUuid(actor.userId)) {
          return false;
        }
        const activeCheck = await runQuery((exec) => {
          return sql<{ id: string }>`
            SELECT id
            FROM ${sql.id(schema, 'system_users')}
            WHERE id = ${actor.userId}::uuid
              AND status = 'active'
            LIMIT 1
          `.execute(exec);
        });
        return activeCheck.rows.length > 0;
      }

      const publicRoleCheck = await runQuery((exec) => {
        return sql<{ id: string }>`
          SELECT r.id
          FROM ${sql.id(schema, 'system_roles')} r
          INNER JOIN ${sql.id(schema, 'system_role_policies')} rp
            ON rp.role_id = r.id
          WHERE r.name = 'public'
          LIMIT 1
        `.execute(exec);
      });
      return publicRoleCheck.rows.length > 0;
    },
  };
}

function getRequestAuthorizationHeader(req: {
  headers?: Request['headers'];
}): string | string[] | undefined {
  return req.headers?.authorization;
}

function parsePolicyRulesJson(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toMatchingPolicyRule(
  rawRule: unknown,
  targetTable: string,
  targetAction: TableAction,
): PolicyRule | null {
  if (typeof rawRule !== 'object' || rawRule === null || Array.isArray(rawRule)) {
    return null;
  }

  const candidate = rawRule as Record<string, unknown>;
  const ruleTable = candidate.table;
  const ruleAction = candidate.action;

  if (typeof ruleTable !== 'string' || (ruleTable !== targetTable && ruleTable !== '*')) {
    return null;
  }

  if (ruleTable === '*' && targetTable.toLowerCase().startsWith('system_')) {
    return null;
  }

  if (
    typeof ruleAction !== 'string' ||
    (ruleAction !== targetAction && ruleAction !== '*')
  ) {
    return null;
  }

  let columns: '*' | string[];
  if (candidate.columns === '*') {
    columns = '*';
  } else if (Array.isArray(candidate.columns)) {
    columns = candidate.columns.filter(
      (item): item is string => typeof item === 'string' && item.length > 0,
    );
  } else {
    return null;
  }

  if (Array.isArray(columns) && columns.length === 0) {
    return null;
  }

  if (
    candidate.rowFilter !== undefined &&
    candidate.rowFilter !== null &&
    !isRuleFilterValue(candidate.rowFilter)
  ) {
    return null;
  }

  if (
    candidate.checkFilter !== undefined &&
    candidate.checkFilter !== null &&
    !isRuleFilterValue(candidate.checkFilter)
  ) {
    return null;
  }

  const rowFilter = isRuleFilterValue(candidate.rowFilter)
    ? candidate.rowFilter
    : undefined;
  const explicitCheckFilter = isRuleFilterValue(candidate.checkFilter)
    ? candidate.checkFilter
    : undefined;
  const checkFilter =
    ruleAction === '*' &&
    targetAction === 'create' &&
    candidate.checkFilter === undefined &&
    rowFilter !== undefined
      ? rowFilter
      : explicitCheckFilter;

  return {
    table: targetTable,
    action: targetAction,
    columns,
    ...(rowFilter !== undefined ? { rowFilter } : {}),
    ...(checkFilter !== undefined ? { checkFilter } : {}),
  };
}

function isRuleFilterValue(value: unknown): value is Record<string, unknown> | null {
  if (value === null) {
    return true;
  }
  return typeof value === 'object' && !Array.isArray(value);
}

export interface JwtAuthResolverConfig extends Partial<
  Pick<ServerConfig, 'databaseSchema' | 'jwtSecret'>
> {
  bearerTokenVerifier?: BearerTokenVerifier;
  externalTokenVerifier?: ExternalTokenVerifier;
}

export interface DatabasePolicyProviderOptions {
  schemaName?: string;
  databaseSchema?: string;
  jwtSecret?: string;
  bearerTokenVerifier?: BearerTokenVerifier;
  externalTokenVerifier?: ExternalTokenVerifier;
}

export interface DatabasePolicyProvider extends PolicyProvider, AuthResolver {}

interface PolicyRulesRow {
  id: string;
  rules: unknown;
}
