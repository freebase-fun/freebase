import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  FilterParseError,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import { sql, type Expression, type SqlBool } from 'kysely';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { isWriteOnlyColumn, type AccessDecision } from '../access/access-gate.js';
import { createAnonymousActor, type RequestActor } from '../auth/request-actor.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import type { WriteLifecycleEvent } from '../plugins/server-plugin.js';
import {
  buildJsonObjectSql,
  buildRuleMaskedColumnSql,
  columnRequiresRuleMasking,
  compileFilterToSql,
  formatColumnForJsonb,
} from '../query-engine/index.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  createBearerTokenVerifier,
  extractBearerTokenFromHeader,
} from '../system-access/bearer-token-verifier.js';
import { createExternalOidcTokenVerifier } from '../system-access/oidc-token-verifier.js';
import {
  isSystemTablesSyncedTableName,
  loadWebsocketsSystemState,
} from '../system-access/system-tables.js';
import {
  canEvaluateSubscriptionInMemory,
  evaluateRowForSubscriptionInMemory,
} from './in-memory-filter.js';
import { verifyWebSocketBearerToken } from './websocket-auth.js';
import {
  WEBSOCKET_CLOSE_GOING_AWAY,
  WEBSOCKET_CLOSE_UNAUTHORIZED,
  WEBSOCKET_MAX_CLIENT_PAYLOAD_BYTES,
  WEBSOCKET_UPGRADE_PATH,
  type WebSocketHub,
  type WebSocketHubDependencies,
  type WebSocketServerMessage,
  type WebSocketUnsubscribeReason,
} from './websocket-types.js';

const MAX_TIMER_DELAY_MS = 2_147_483_647;

const PERMISSION_SYSTEM_TABLES: ReadonlySet<string> = new Set([
  'system_roles',
  'system_policies',
  'system_role_policies',
  'system_user_roles',
  'system_user_policies',
]);

interface ActiveSubscription {
  id: string;
  table: string;
  explicitFields: readonly string[] | null;
  selectedColumns: ColumnSchema[];
  filter: FilterNode | null;
  accessDecision: AccessDecision;
  inMemoryEligible: boolean;
}

interface ClientConnection {
  ws: WebSocket;
  actor: RequestActor;
  apiTokenId: string | null;
  expiresAtMs: number | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  isAlive: boolean;
  closed: boolean;
  subscriptions: Map<string, ActiveSubscription>;
  messageQueue: Promise<void>;
}

export function createWebSocketHub(deps: WebSocketHubDependencies): WebSocketHub {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: WEBSOCKET_MAX_CLIENT_PAYLOAD_BYTES,
  });

  const sharedBearerTokenVerifier =
    deps.bearerTokenVerifier ??
    (deps.config.enableSystemTables
      ? createBearerTokenVerifier({
          dbClient: deps.dbClient,
          databaseSchema: deps.config.databaseSchema,
          jwtSecret: deps.config.jwtSecret,
          externalTokenVerifier:
            deps.config.authExternalIssuers.length > 0
              ? createExternalOidcTokenVerifier({
                  dbClient: deps.dbClient,
                  config: deps.config,
                })
              : undefined,
        })
      : undefined);

  const connections = new Set<ClientConnection>();
  const subscriptionsByTable = new Map<
    string,
    Set<{ conn: ClientConnection; sub: ActiveSubscription }>
  >();
  const attachedServers = new Map<
    Server,
    (req: IncomingMessage, socket: Duplex, head: Buffer) => void
  >();

  let globalWebsocketsEnabled = true;
  let tableWebsocketsEnabled = new Map<string, boolean>();
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let isStopping = false;
  let dispatchQueue: Promise<void> = Promise.resolve();

  const isConnClosed = (conn: ClientConnection): boolean => conn.closed;
  const isHubStopping = (): boolean => isStopping;
  const isGlobalWsEnabled = (): boolean => globalWebsocketsEnabled;

  const sendMessage = (conn: ClientConnection, msg: WebSocketServerMessage): void => {
    if (conn.closed || conn.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      conn.ws.send(JSON.stringify(msg));
    } catch {
      // Ignore send errors on closing sockets
    }
  };

  const clearExpiryTimer = (conn: ClientConnection): void => {
    if (conn.expiryTimer !== null) {
      clearTimeout(conn.expiryTimer);
      conn.expiryTimer = null;
    }
  };

  const closeConnectionUnauthorized = (conn: ClientConnection, message: string): void => {
    if (conn.closed) {
      return;
    }
    sendMessage(conn, {
      type: 'error',
      code: 'UNAUTHORIZED',
      message,
    });
    cleanupConnection(conn);
    try {
      if (
        conn.ws.readyState === WebSocket.OPEN ||
        conn.ws.readyState === WebSocket.CONNECTING
      ) {
        conn.ws.close(WEBSOCKET_CLOSE_UNAUTHORIZED, 'Unauthorized');
      }
    } catch {
      conn.ws.terminate();
    }
  };

  const scheduleExpiryTimer = (
    conn: ClientConnection,
    expiresAtMs: number | null,
  ): void => {
    clearExpiryTimer(conn);
    conn.expiresAtMs = expiresAtMs;

    if (expiresAtMs === null || conn.closed) {
      return;
    }

    const armNextTick = (): void => {
      if (conn.closed || conn.expiresAtMs === null) {
        return;
      }
      const remainingMs = conn.expiresAtMs - Date.now();
      if (remainingMs <= 0) {
        closeConnectionUnauthorized(conn, 'Access token expired');
        return;
      }
      const delayMs = Math.min(remainingMs, MAX_TIMER_DELAY_MS);
      const timer = setTimeout(() => {
        conn.expiryTimer = null;
        armNextTick();
      }, delayMs);
      timer.unref();
      conn.expiryTimer = timer;
    };

    armNextTick();
  };

  const addSubscriptionIndex = (
    conn: ClientConnection,
    sub: ActiveSubscription,
  ): void => {
    let tableSet = subscriptionsByTable.get(sub.table);
    if (!tableSet) {
      tableSet = new Set();
      subscriptionsByTable.set(sub.table, tableSet);
    }
    tableSet.add({ conn, sub });
  };

  const removeSubscription = (
    conn: ClientConnection,
    subId: string,
    reason?: WebSocketUnsubscribeReason,
  ): boolean => {
    const existing = conn.subscriptions.get(subId);
    if (!existing) {
      return false;
    }
    conn.subscriptions.delete(subId);
    const tableSet = subscriptionsByTable.get(existing.table);
    if (tableSet) {
      for (const entry of tableSet) {
        if (entry.conn === conn && entry.sub.id === subId) {
          tableSet.delete(entry);
          break;
        }
      }
      if (tableSet.size === 0) {
        subscriptionsByTable.delete(existing.table);
      }
    }

    if (reason !== undefined) {
      sendMessage(conn, {
        type: 'unsubscribed',
        id: subId,
        reason,
      });
    }
    return true;
  };

  const cleanupConnection = (conn: ClientConnection): void => {
    if (conn.closed) {
      return;
    }
    conn.closed = true;
    clearExpiryTimer(conn);
    for (const subId of Array.from(conn.subscriptions.keys())) {
      removeSubscription(conn, subId);
    }
    connections.delete(conn);
  };

  const ensureHeartbeatStarted = (): void => {
    if (heartbeatInterval !== null || isStopping) {
      return;
    }
    const timer = setInterval(() => {
      for (const conn of Array.from(connections)) {
        if (conn.closed) {
          connections.delete(conn);
          continue;
        }
        if (!conn.isAlive) {
          cleanupConnection(conn);
          conn.ws.terminate();
          continue;
        }
        conn.isAlive = false;
        try {
          if (conn.ws.readyState === WebSocket.OPEN) {
            conn.ws.ping();
          }
        } catch {
          cleanupConnection(conn);
          conn.ws.terminate();
        }
      }
    }, deps.config.websocketsHeartbeatMs);
    timer.unref();
    heartbeatInterval = timer;
  };

  const getReadableScalarColumns = (
    table: TableSchema,
    decision: AccessDecision,
  ): ColumnSchema[] => {
    if (!decision.allowed) {
      return [];
    }
    const cols: ColumnSchema[] = [];
    for (const col of table.columns.values()) {
      if (isConcealedTableColumn(table.name, col.name)) {
        continue;
      }
      if (decision.allowedFields === '*' || decision.allowedFields.has(col.name)) {
        cols.push(col);
      }
    }
    return cols;
  };

  const resolveSubscriptionColumns = (
    table: TableSchema,
    decision: AccessDecision,
    explicitFields: readonly string[] | null,
  ): ColumnSchema[] => {
    if (explicitFields === null) {
      return getReadableScalarColumns(table, decision);
    }

    const selected: ColumnSchema[] = [];
    const seen = new Set<string>();

    for (const rawField of explicitFields) {
      if (rawField === '*') {
        for (const col of getReadableScalarColumns(table, decision)) {
          if (!seen.has(col.name)) {
            seen.add(col.name);
            selected.push(col);
          }
        }
        continue;
      }

      const col = table.columns.get(rawField);
      if (
        !col ||
        isConcealedTableColumn(table.name, col.name) ||
        (decision.allowedFields !== '*' && !decision.allowedFields.has(col.name))
      ) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${rawField}" on table "${table.name}"`,
          { table: table.name, column: rawField },
        );
      }

      if (!seen.has(col.name)) {
        seen.add(col.name);
        selected.push(col);
      }
    }

    if (selected.length > deps.config.maxColumnsPerRequest) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `Requested column count (${selected.length}) exceeds maximum of ${deps.config.maxColumnsPerRequest}`,
        { maxColumnsPerRequest: deps.config.maxColumnsPerRequest },
      );
    }

    return selected;
  };

  const validateSubscriptionFilter = async (
    filter: FilterNode,
    table: TableSchema,
    actor: RequestActor,
    schemaRegistry: SchemaRegistry,
  ): Promise<void> => {
    await deps.dbClient.withTimeout(async (trx) => {
      await compileFilterToSql(filter, table, {
        schemaRegistry,
        accessGate: deps.accessGate,
        actor,
        executor: trx,
        alias: '__root',
        depth: 0,
        maxDepth: deps.config.maxNestingDepth,
        enforceFieldVisibility: true,
      });
    });
  };

  const revalidateSubscription = async (
    conn: ClientConnection,
    sub: ActiveSubscription,
    schemaRegistry: SchemaRegistry,
  ): Promise<void> => {
    if (conn.closed || !conn.subscriptions.has(sub.id)) {
      return;
    }

    if (!globalWebsocketsEnabled) {
      removeSubscription(conn, sub.id, 'websockets_disabled');
      return;
    }

    const table = schemaRegistry.tables.get(sub.table);
    if (
      !table ||
      table.isView ||
      table.isInternal ||
      !isSystemTablesSyncedTableName(table.name) ||
      tableWebsocketsEnabled.get(sub.table) !== true
    ) {
      removeSubscription(conn, sub.id, 'table_disabled');
      return;
    }

    try {
      const nextDecision = await deps.accessGate.authorizeTableAction(
        conn.actor,
        table.name,
        'read',
      );
      if (
        !nextDecision.allowed ||
        getReadableScalarColumns(table, nextDecision).length === 0
      ) {
        removeSubscription(conn, sub.id, 'permission_revoked');
        return;
      }

      const nextColumns = resolveSubscriptionColumns(
        table,
        nextDecision,
        sub.explicitFields,
      );
      if (nextColumns.length === 0) {
        removeSubscription(conn, sub.id, 'permission_revoked');
        return;
      }

      if (sub.filter !== null) {
        await validateSubscriptionFilter(sub.filter, table, conn.actor, schemaRegistry);
      }

      sub.accessDecision = nextDecision;
      sub.selectedColumns = nextColumns;
      sub.inMemoryEligible = canEvaluateSubscriptionInMemory(
        table,
        nextDecision,
        sub.filter,
      );
    } catch {
      removeSubscription(conn, sub.id, 'permission_revoked');
    }
  };

  const revalidateConnectionSubscriptions = async (
    conn: ClientConnection,
    schemaRegistry: SchemaRegistry,
  ): Promise<void> => {
    const activeSubs = Array.from(conn.subscriptions.values());
    for (const sub of activeSubs) {
      await revalidateSubscription(conn, sub, schemaRegistry);
    }
  };

  const handleClientMessage = async (
    conn: ClientConnection,
    rawData: RawData,
    isBinary: boolean,
  ): Promise<void> => {
    if (conn.closed) {
      return;
    }

    if (isBinary) {
      sendMessage(conn, {
        type: 'error',
        code: 'BAD_REQUEST',
        message: 'Binary WebSocket frames are not supported; send UTF-8 JSON',
      });
      return;
    }

    let parsed: unknown;
    try {
      const rawText = rawBufferToString(rawData);
      parsed = JSON.parse(rawText);
    } catch {
      sendMessage(conn, {
        type: 'error',
        code: 'BAD_REQUEST',
        message: 'Message must be valid JSON',
      });
      return;
    }

    if (!isPlainObject(parsed)) {
      sendMessage(conn, {
        type: 'error',
        code: 'BAD_REQUEST',
        message: 'Message must be a JSON object',
      });
      return;
    }

    const msgType = parsed.type;
    const candidateId =
      typeof parsed.id === 'string' && parsed.id.trim().length > 0
        ? parsed.id
        : undefined;

    if (msgType === 'ping') {
      sendMessage(conn, { type: 'pong' });
      return;
    }

    if (msgType === 'auth') {
      if (typeof parsed.token !== 'string' || parsed.token.trim().length === 0) {
        sendMessage(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'auth message requires a non-empty string "token"',
        });
        return;
      }

      try {
        const verified = await verifyWebSocketBearerToken(parsed.token, {
          dbClient: deps.dbClient,
          config: deps.config,
          bearerTokenVerifier: sharedBearerTokenVerifier,
          customAuthResolver: deps.customAuthResolver,
        });

        if (isConnClosed(conn)) {
          return;
        }

        conn.actor = verified.actor;
        conn.apiTokenId = verified.apiTokenId;
        scheduleExpiryTimer(conn, verified.expiresAtMs);

        await revalidateConnectionSubscriptions(conn, deps.getSchemaRegistry());

        if (!isConnClosed(conn) && verified.actor.userId) {
          sendMessage(conn, {
            type: 'auth',
            status: 'ok',
            user_id: verified.actor.userId,
          });
        }
      } catch (err) {
        const mapped = mapDatabaseError(err);
        sendMessage(conn, {
          type: 'error',
          code: mapped.code,
          message: mapped.message,
        });
      }
      return;
    }

    if (msgType === 'unsubscribe') {
      if (!candidateId) {
        sendMessage(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'unsubscribe message requires a non-empty string "id"',
        });
        return;
      }

      const removed = removeSubscription(conn, candidateId, 'client');
      if (!removed) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'NOT_FOUND',
          message: 'Resource not found',
        });
      }
      return;
    }

    if (msgType === 'subscribe') {
      if (!candidateId) {
        sendMessage(conn, {
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'subscribe message requires a non-empty string "id"',
        });
        return;
      }

      if (typeof parsed.table !== 'string' || parsed.table.trim().length === 0) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'BAD_REQUEST',
          message: 'subscribe message requires a non-empty string "table"',
        });
        return;
      }

      const targetTableName = parsed.table.trim();

      if (conn.subscriptions.has(candidateId)) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'CONFLICT',
          message: `Subscription "${candidateId}" is already active on this connection`,
        });
        return;
      }

      if (
        conn.subscriptions.size >= deps.config.websocketsMaxSubscriptionsPerConnection
      ) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'LIMIT_EXCEEDED',
          message: `Maximum subscriptions per connection (${deps.config.websocketsMaxSubscriptionsPerConnection}) exceeded`,
        });
        return;
      }

      if (Object.prototype.hasOwnProperty.call(parsed, 'fields')) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'BAD_REQUEST',
          message: 'Subscribe property "fields" has been renamed to "columns"',
        });
        return;
      }

      let explicitFields: string[] | null = null;
      if (parsed.columns !== undefined) {
        if (!Array.isArray(parsed.columns) || parsed.columns.length === 0) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'BAD_REQUEST',
            message: '"columns" must be a non-empty array of scalar column names',
          });
          return;
        }
        if (parsed.columns.length > deps.config.maxColumnsPerRequest) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'LIMIT_EXCEEDED',
            message: `Requested column count (${parsed.columns.length}) exceeds maximum of ${deps.config.maxColumnsPerRequest}`,
          });
          return;
        }
        const validatedFieldStrings: string[] = [];
        for (const item of parsed.columns) {
          if (typeof item !== 'string' || item.trim().length === 0) {
            sendMessage(conn, {
              type: 'error',
              id: candidateId,
              code: 'BAD_REQUEST',
              message: '"columns" entries must be non-empty column name strings',
            });
            return;
          }
          validatedFieldStrings.push(item.trim());
        }
        explicitFields = validatedFieldStrings;
      }

      let parsedFilter: FilterNode | null = null;
      if (parsed.filter !== undefined && parsed.filter !== null) {
        if (!isPlainObject(parsed.filter)) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'INVALID_FILTER',
            message: '"filter" must be a JSON filter object',
          });
          return;
        }
        try {
          parsedFilter = parseFilterInput(parsed.filter, {
            maxDepth: deps.config.maxNestingDepth,
          });
        } catch (err) {
          if (err instanceof FilterParseError) {
            const isLimit = err.message.includes('maximum');
            sendMessage(conn, {
              type: 'error',
              id: candidateId,
              code: isLimit ? 'LIMIT_EXCEEDED' : 'INVALID_FILTER',
              message: err.message,
            });
            return;
          }
          throw err;
        }
      }

      const schemaRegistry = deps.getSchemaRegistry();
      const tableSchema = schemaRegistry.tables.get(targetTableName);

      // Gate 1 (Admin gate): global WebSockets on AND table synced + enabled
      if (
        !globalWebsocketsEnabled ||
        !tableSchema ||
        tableSchema.isView ||
        tableSchema.isInternal ||
        !isSystemTablesSyncedTableName(tableSchema.name) ||
        tableWebsocketsEnabled.get(targetTableName) !== true
      ) {
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: 'NOT_FOUND',
          message: 'Resource not found',
        });
        return;
      }

      try {
        // Gate 2 (Policy gate): caller has live `read` access on target table
        const accessDecision = await deps.accessGate.authorizeTableAction(
          conn.actor,
          tableSchema.name,
          'read',
        );
        if (
          !accessDecision.allowed ||
          getReadableScalarColumns(tableSchema, accessDecision).length === 0
        ) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'NOT_FOUND',
            message: 'Resource not found',
          });
          return;
        }

        const selectedColumns = resolveSubscriptionColumns(
          tableSchema,
          accessDecision,
          explicitFields,
        );

        if (parsedFilter !== null) {
          await validateSubscriptionFilter(
            parsedFilter,
            tableSchema,
            conn.actor,
            schemaRegistry,
          );
        }

        if (isConnClosed(conn)) {
          return;
        }

        // Re-verify gates did not flip while awaiting DB checks
        if (
          !isGlobalWsEnabled() ||
          tableWebsocketsEnabled.get(targetTableName) !== true
        ) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'NOT_FOUND',
            message: 'Resource not found',
          });
          return;
        }

        if (conn.subscriptions.has(candidateId)) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'CONFLICT',
            message: `Subscription "${candidateId}" is already active on this connection`,
          });
          return;
        }

        if (
          conn.subscriptions.size >= deps.config.websocketsMaxSubscriptionsPerConnection
        ) {
          sendMessage(conn, {
            type: 'error',
            id: candidateId,
            code: 'LIMIT_EXCEEDED',
            message: `Maximum subscriptions per connection (${deps.config.websocketsMaxSubscriptionsPerConnection}) exceeded`,
          });
          return;
        }

        const sub: ActiveSubscription = {
          id: candidateId,
          table: targetTableName,
          explicitFields,
          selectedColumns,
          filter: parsedFilter,
          accessDecision,
          inMemoryEligible: canEvaluateSubscriptionInMemory(
            tableSchema,
            accessDecision,
            parsedFilter,
          ),
        };

        conn.subscriptions.set(candidateId, sub);
        addSubscriptionIndex(conn, sub);

        sendMessage(conn, {
          type: 'subscribed',
          id: candidateId,
          table: targetTableName,
        });
      } catch (err) {
        const mapped = mapDatabaseError(err);
        sendMessage(conn, {
          type: 'error',
          id: candidateId,
          code: mapped.code,
          message: mapped.message,
        });
      }
      return;
    }

    sendMessage(conn, {
      type: 'error',
      ...(candidateId !== undefined ? { id: candidateId } : {}),
      code: 'BAD_REQUEST',
      message: `Unsupported message type "${String(msgType)}"`,
    });
  };

  const evaluateRowForSubscriptionViaSql = async (
    table: TableSchema,
    event: WriteLifecycleEvent,
    actor: RequestActor,
    sub: ActiveSubscription,
    schemaRegistry: SchemaRegistry,
    now: Date,
  ): Promise<Record<string, unknown> | null> => {
    try {
      return await deps.dbClient.withTimeout(async (trx) => {
        const rootAlias = '__root';
        const wherePredicates: Expression<SqlBool>[] = [];

        if (sub.accessDecision.rowFilter !== null) {
          const policySql = await compileFilterToSql(
            sub.accessDecision.rowFilter,
            table,
            {
              schemaRegistry,
              accessGate: deps.accessGate,
              actor,
              executor: trx,
              alias: rootAlias,
              depth: 0,
              maxDepth: deps.config.maxNestingDepth,
              enforceFieldVisibility: false,
              now,
            },
          );
          wherePredicates.push(policySql);
        }

        if (sub.filter !== null) {
          const subFilterSql = await compileFilterToSql(sub.filter, table, {
            schemaRegistry,
            accessGate: deps.accessGate,
            actor,
            executor: trx,
            alias: rootAlias,
            depth: 0,
            maxDepth: deps.config.maxNestingDepth,
            enforceFieldVisibility: true,
            now,
          });
          wherePredicates.push(subFilterSql);
        }

        const canQueryPhysicalRowByPk =
          event.action !== 'delete' &&
          table.primaryKey.length > 0 &&
          table.primaryKey.every(
            (pk) => event.record[pk] !== undefined && event.record[pk] !== null,
          );

        if (event.action === 'delete') {
          const recordJson = JSON.stringify(event.record);
          const whereClause =
            wherePredicates.length > 0
              ? sql` WHERE ${sql.join(wherePredicates, sql` AND `)}`
              : sql``;

          const res = await sql<{ matched: number }>`
            SELECT 1 AS ${sql.id('matched')}
            FROM jsonb_populate_record(
              NULL::${sql.id(table.schemaName, table.name)},
              ${recordJson}::jsonb
            ) AS ${sql.id(rootAlias)}${whereClause}
            LIMIT 1
          `.execute(trx);

          if (res.rows.length === 0) {
            return null;
          }

          const pkPayload: Record<string, unknown> = {};
          for (const pkCol of table.primaryKey) {
            pkPayload[pkCol] = event.record[pkCol] ?? null;
          }
          return pkPayload;
        }

        const projectionEntries: Array<[string, Expression<unknown>]> = [];
        for (const col of sub.selectedColumns) {
          const rawRef = sql.id(rootAlias, col.name);
          const maskedOrRawExpr = columnRequiresRuleMasking(
            col.name,
            sub.accessDecision,
            actor.isAdmin,
          )
            ? await buildRuleMaskedColumnSql(
                rawRef,
                col.name,
                table,
                sub.accessDecision,
                {
                  schemaRegistry,
                  accessGate: deps.accessGate,
                  actor,
                  executor: trx,
                  alias: rootAlias,
                  depth: 0,
                  maxDepth: deps.config.maxNestingDepth,
                  enforceFieldVisibility: false,
                  now,
                },
              )
            : rawRef;
          projectionEntries.push([
            col.name,
            formatColumnForJsonb(rootAlias, col, maskedOrRawExpr),
          ]);
        }

        const rowJsonSql = buildJsonObjectSql(projectionEntries);

        if (canQueryPhysicalRowByPk) {
          const pkPredicates = table.primaryKey.map(
            (pk) => sql<SqlBool>`${sql.id(rootAlias, pk)} = ${event.record[pk]}`,
          );
          const allPreds = [...pkPredicates, ...wherePredicates];
          const res = await sql<{ __row: Record<string, unknown> | string }>`
            SELECT ${rowJsonSql} AS ${sql.id('__row')}
            FROM ${sql.id(table.schemaName, table.name)} AS ${sql.id(rootAlias)}
            WHERE ${sql.join(allPreds, sql` AND `)}
            LIMIT 1
          `.execute(trx);

          const first = res.rows[0];
          if (!first) {
            return null;
          }
          return extractJsonObject(first.__row);
        }

        const recordJson = JSON.stringify(event.record);
        const whereClause =
          wherePredicates.length > 0
            ? sql` WHERE ${sql.join(wherePredicates, sql` AND `)}`
            : sql``;

        const res = await sql<{ __row: Record<string, unknown> | string }>`
          SELECT ${rowJsonSql} AS ${sql.id('__row')}
          FROM jsonb_populate_record(
            NULL::${sql.id(table.schemaName, table.name)},
            ${recordJson}::jsonb
          ) AS ${sql.id(rootAlias)}${whereClause}
          LIMIT 1
        `.execute(trx);

        const first = res.rows[0];
        if (!first) {
          return null;
        }
        return extractJsonObject(first.__row);
      });
    } catch {
      return null;
    }
  };

  const processWriteEvent = async (event: WriteLifecycleEvent): Promise<void> => {
    const schemaRegistry = deps.getSchemaRegistry();

    if (event.table === 'system_settings') {
      if (typeof event.record.websockets_enabled === 'boolean') {
        globalWebsocketsEnabled = event.record.websockets_enabled;
      }
      if (!globalWebsocketsEnabled) {
        for (const conn of Array.from(connections)) {
          for (const subId of Array.from(conn.subscriptions.keys())) {
            removeSubscription(conn, subId, 'websockets_disabled');
          }
        }
      }
      return;
    }

    if (event.table === 'system_tables') {
      const targetName = event.record.name;
      const nextEnabled = event.record.websockets_enabled;
      if (typeof targetName === 'string' && typeof nextEnabled === 'boolean') {
        tableWebsocketsEnabled.set(targetName, nextEnabled);
        const tblSchema = schemaRegistry.tables.get(targetName);
        if (tblSchema) {
          tblSchema.websocketsEnabled = nextEnabled;
        }
        if (!nextEnabled) {
          const tableListeners = subscriptionsByTable.get(targetName);
          if (tableListeners) {
            for (const { conn, sub } of Array.from(tableListeners)) {
              removeSubscription(conn, sub.id, 'table_disabled');
            }
          }
        }
      }
      return;
    }

    if (event.table === 'system_users') {
      const targetUserId = typeof event.record.id === 'string' ? event.record.id : null;
      if (targetUserId) {
        if (event.action === 'delete' || event.record.status === 'suspended') {
          for (const conn of Array.from(connections)) {
            if (conn.actor.userId === targetUserId) {
              closeConnectionUnauthorized(conn, 'User account is no longer active');
            }
          }
        } else if (event.action === 'update') {
          const nextIsAdmin =
            typeof event.record.is_admin === 'boolean'
              ? event.record.is_admin
              : undefined;
          const nextKind =
            event.record.kind === 'human' || event.record.kind === 'ai'
              ? event.record.kind
              : undefined;

          for (const conn of Array.from(connections)) {
            if (conn.actor.userId === targetUserId) {
              conn.actor = {
                ...conn.actor,
                ...(nextIsAdmin !== undefined ? { isAdmin: nextIsAdmin } : {}),
                ...(nextKind !== undefined ? { userKind: nextKind } : {}),
              };
              await revalidateConnectionSubscriptions(conn, schemaRegistry);
            }
          }
        }
      }
    } else if (event.table === 'system_api_tokens') {
      const targetTokenId = typeof event.record.id === 'string' ? event.record.id : null;
      if (targetTokenId) {
        if (event.action === 'delete') {
          for (const conn of Array.from(connections)) {
            if (conn.apiTokenId === targetTokenId) {
              closeConnectionUnauthorized(conn, 'API token revoked');
            }
          }
        } else if (event.action === 'update') {
          const rawExpires = event.record.expires_at;
          const nextExpiresMs =
            typeof rawExpires === 'string'
              ? Date.parse(rawExpires)
              : rawExpires === null
                ? null
                : undefined;

          if (nextExpiresMs !== undefined) {
            for (const conn of Array.from(connections)) {
              if (conn.apiTokenId === targetTokenId) {
                scheduleExpiryTimer(
                  conn,
                  typeof nextExpiresMs === 'number' && Number.isFinite(nextExpiresMs)
                    ? nextExpiresMs
                    : null,
                );
              }
            }
          }
        }
      }
    } else if (PERMISSION_SYSTEM_TABLES.has(event.table)) {
      for (const conn of Array.from(connections)) {
        if (!conn.closed && conn.subscriptions.size > 0) {
          await revalidateConnectionSubscriptions(conn, schemaRegistry);
        }
      }
    }

    // Fast O(1) exit when WebSockets are disabled or nobody is watching this table
    if (!globalWebsocketsEnabled) {
      return;
    }

    if (tableWebsocketsEnabled.get(event.table) !== true) {
      return;
    }

    const listeners = subscriptionsByTable.get(event.table);
    if (!listeners || listeners.size === 0) {
      return;
    }

    const tableSchema = schemaRegistry.tables.get(event.table);
    if (!tableSchema || tableSchema.isInternal || tableSchema.isView) {
      return;
    }

    const now = new Date();
    const snapshotListeners = Array.from(listeners);

    for (const { conn, sub } of snapshotListeners) {
      if (conn.closed || !conn.subscriptions.has(sub.id)) {
        continue;
      }

      const payloadData = sub.inMemoryEligible
        ? evaluateRowForSubscriptionInMemory({
            table: tableSchema,
            record: event.record,
            action: event.action,
            actor: conn.actor,
            accessDecision: sub.accessDecision,
            selectedColumns: sub.selectedColumns,
            subFilter: sub.filter,
            now,
          })
        : await evaluateRowForSubscriptionViaSql(
            tableSchema,
            event,
            conn.actor,
            sub,
            schemaRegistry,
            now,
          );

      if (payloadData !== null && !isConnClosed(conn) && conn.subscriptions.has(sub.id)) {
        sendMessage(conn, {
          type: 'event',
          id: sub.id,
          table: event.table,
          action: event.action,
          data: payloadData,
        });
      }
    }
  };

  const enqueueDispatch = (fn: () => Promise<void>): Promise<void> => {
    const next = dispatchQueue.then(fn, fn);
    dispatchQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const refreshSystemStateFromDb = async (schema: SchemaRegistry): Promise<void> => {
    if (!deps.config.enableSystemTables) {
      globalWebsocketsEnabled = false;
      tableWebsocketsEnabled = new Map();
      return;
    }

    const loaded = await loadWebsocketsSystemState(
      deps.dbClient,
      deps.config.databaseSchema,
    );
    globalWebsocketsEnabled = loaded.globalWebsocketsEnabled;
    tableWebsocketsEnabled = loaded.tableWebsocketsEnabled;

    for (const [name, tbl] of schema.tables.entries()) {
      tbl.websocketsEnabled = tableWebsocketsEnabled.get(name) ?? false;
    }
  };

  const handleUpgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    socket.on('error', () => {
      // Ignore raw socket errors on aborted client handshakes
    });

    if (isStopping) {
      writeHttpUpgradeError(
        socket,
        503,
        'DATABASE_UNAVAILABLE',
        'Server is shutting down',
      );
      return;
    }

    let pathname = '/';
    try {
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      pathname = parsedUrl.pathname;
    } catch {
      writeHttpUpgradeError(socket, 400, 'BAD_REQUEST', 'Malformed request URL');
      return;
    }

    if (pathname !== WEBSOCKET_UPGRADE_PATH || !deps.config.enableSystemTables) {
      writeHttpUpgradeError(socket, 404, 'NOT_FOUND', 'Resource not found');
      return;
    }

    if (deps.config.corsOrigins !== '*') {
      const originHeader = req.headers.origin;
      const origin =
        typeof originHeader === 'string'
          ? originHeader
          : Array.isArray(originHeader)
            ? originHeader[0]
            : undefined;
      if (origin !== undefined && !deps.config.corsOrigins.includes(origin)) {
        writeHttpUpgradeError(socket, 403, 'FORBIDDEN', 'Origin is not allowed');
        return;
      }
    }

    if (connections.size >= deps.config.websocketsMaxConnections) {
      writeHttpUpgradeError(
        socket,
        503,
        'LIMIT_EXCEEDED',
        'Maximum WebSocket connections reached',
      );
      return;
    }

    let initialActor: RequestActor = createAnonymousActor();
    let initialExpiresAtMs: number | null = null;
    let initialApiTokenId: string | null = null;

    try {
      const bearerToken = extractBearerTokenFromHeader(req.headers.authorization);
      if (bearerToken !== null) {
        const verified = await verifyWebSocketBearerToken(bearerToken, {
          dbClient: deps.dbClient,
          config: deps.config,
          bearerTokenVerifier: sharedBearerTokenVerifier,
          customAuthResolver: deps.customAuthResolver,
        });
        initialActor = verified.actor;
        initialExpiresAtMs = verified.expiresAtMs;
        initialApiTokenId = verified.apiTokenId;
      }
    } catch (err) {
      const mapped = mapDatabaseError(err);
      writeHttpUpgradeError(socket, mapped.status, mapped.code, mapped.message);
      return;
    }

    if (isHubStopping() || socket.destroyed) {
      if (!socket.destroyed) {
        socket.destroy();
      }
      return;
    }

    if (connections.size >= deps.config.websocketsMaxConnections) {
      writeHttpUpgradeError(
        socket,
        503,
        'LIMIT_EXCEEDED',
        'Maximum WebSocket connections reached',
      );
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (isStopping || connections.size >= deps.config.websocketsMaxConnections) {
        ws.close(WEBSOCKET_CLOSE_GOING_AWAY, 'Server unavailable');
        return;
      }

      ensureHeartbeatStarted();

      const conn: ClientConnection = {
        ws,
        actor: initialActor,
        apiTokenId: initialApiTokenId,
        expiresAtMs: initialExpiresAtMs,
        expiryTimer: null,
        isAlive: true,
        closed: false,
        subscriptions: new Map(),
        messageQueue: Promise.resolve(),
      };

      connections.add(conn);
      scheduleExpiryTimer(conn, initialExpiresAtMs);

      ws.on('pong', () => {
        conn.isAlive = true;
      });

      ws.on('message', (data, isBinary) => {
        conn.isAlive = true;
        conn.messageQueue = conn.messageQueue
          .then(() => handleClientMessage(conn, data, isBinary))
          .catch(() => undefined);
      });

      ws.on('close', () => {
        cleanupConnection(conn);
      });

      ws.on('error', () => {
        cleanupConnection(conn);
      });
    });
  };

  return {
    plugin: {
      name: 'freebase-websockets',
      async onSchemaRefresh(nextSchema: SchemaRegistry): Promise<void> {
        await enqueueDispatch(async () => {
          await refreshSystemStateFromDb(nextSchema);

          for (const conn of Array.from(connections)) {
            if (!conn.closed && conn.subscriptions.size > 0) {
              await revalidateConnectionSubscriptions(conn, nextSchema);
            }
          }
        });
      },

      async onAfterWrite(events: WriteLifecycleEvent[]): Promise<void> {
        if (events.length === 0) {
          return;
        }
        await enqueueDispatch(async () => {
          for (const event of events) {
            await processWriteEvent(event);
          }
        });
      },
    },

    async initialize(): Promise<void> {
      await refreshSystemStateFromDb(deps.getSchemaRegistry());
    },

    attachServer(server: Server): void {
      if (attachedServers.has(server)) {
        return;
      }
      const listener = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
        void handleUpgrade(req, socket, head);
      };
      attachedServers.set(server, listener);
      server.on('upgrade', listener);
    },

    async close(): Promise<void> {
      isStopping = true;

      if (heartbeatInterval !== null) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }

      for (const [srv, listener] of attachedServers.entries()) {
        srv.off('upgrade', listener);
      }
      attachedServers.clear();

      const openSockets: WebSocket[] = [];
      for (const conn of Array.from(connections)) {
        cleanupConnection(conn);
        openSockets.push(conn.ws);
      }

      await Promise.all(
        openSockets.map(
          (ws) =>
            new Promise<void>((resolve) => {
              if (ws.readyState === WebSocket.CLOSED) {
                resolve();
                return;
              }
              const forceTimer = setTimeout(() => {
                ws.terminate();
                resolve();
              }, 50);
              forceTimer.unref();

              ws.once('close', () => {
                clearTimeout(forceTimer);
                resolve();
              });

              try {
                ws.close(WEBSOCKET_CLOSE_GOING_AWAY, 'Server shutting down');
              } catch {
                clearTimeout(forceTimer);
                ws.terminate();
                resolve();
              }
            }),
        ),
      );
    },

    getActiveConnectionCount(): number {
      return connections.size;
    },
  };
}

function isConcealedTableColumn(tableName: string, colName: string): boolean {
  if (isWriteOnlyColumn(tableName, colName)) {
    return true;
  }
  if (tableName === 'system_settings' && colName === 'id') {
    return true;
  }
  if (tableName === 'system_triggers' && colName === 'webhook_secret') {
    return true;
  }
  return tableName === 'system_users' && colName === 'password';
}

function writeHttpUpgradeError(
  socket: Duplex,
  statusCode: number,
  code: string,
  message: string,
): void {
  if (socket.destroyed || !socket.writable) {
    return;
  }

  const statusText =
    statusCode === 400
      ? 'Bad Request'
      : statusCode === 401
        ? 'Unauthorized'
        : statusCode === 403
          ? 'Forbidden'
          : statusCode === 404
            ? 'Not Found'
            : statusCode === 503
              ? 'Service Unavailable'
              : 'Error';

  const body = JSON.stringify({
    error: {
      code,
      message,
    },
  });

  const payload = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
    'Connection: close',
    '',
    body,
  ].join('\r\n');

  try {
    socket.end(payload);
  } catch {
    socket.destroy();
  }
}

function rawBufferToString(data: RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  return Buffer.from(data).toString('utf8');
}

function extractJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  }
  if (isPlainObject(raw)) {
    return raw;
  }
  return {};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
