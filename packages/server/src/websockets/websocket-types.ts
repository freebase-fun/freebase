import type { Server } from 'node:http';
import type { AccessGate } from '../access/access-gate.js';
import type { AuthResolver } from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import type { ErrorCode } from '../errors/app-error.js';
import type { ServerPlugin } from '../plugins/server-plugin.js';
import type { SchemaRegistry } from '../schema/schema-types.js';
import type { BearerTokenVerifier } from '../system-access/bearer-token-verifier.js';

export const WEBSOCKET_UPGRADE_PATH = '/system/websockets';
export const WEBSOCKET_CLOSE_UNAUTHORIZED = 4401;
export const WEBSOCKET_CLOSE_GOING_AWAY = 1001;
export const WEBSOCKET_MAX_CLIENT_PAYLOAD_BYTES = 256 * 1024;

export type WebSocketUnsubscribeReason =
  'client' | 'table_disabled' | 'websockets_disabled' | 'permission_revoked';

export interface WebSocketAuthClientMessage {
  type: 'auth';
  token: string;
}

export interface WebSocketSubscribeClientMessage {
  type: 'subscribe';
  id: string;
  table: string;
  columns?: string[];
  filter?: Record<string, unknown> | null;
}

export interface WebSocketUnsubscribeClientMessage {
  type: 'unsubscribe';
  id: string;
}

export interface WebSocketPingClientMessage {
  type: 'ping';
}

export type WebSocketClientMessage =
  | WebSocketAuthClientMessage
  | WebSocketSubscribeClientMessage
  | WebSocketUnsubscribeClientMessage
  | WebSocketPingClientMessage;

export interface WebSocketAuthServerMessage {
  type: 'auth';
  status: 'ok';
  user_id: string;
}

export interface WebSocketSubscribedServerMessage {
  type: 'subscribed';
  id: string;
  table: string;
}

export interface WebSocketUnsubscribedServerMessage {
  type: 'unsubscribed';
  id: string;
  reason: WebSocketUnsubscribeReason;
}

export interface WebSocketEventServerMessage {
  type: 'event';
  id: string;
  table: string;
  action: 'create' | 'update' | 'delete';
  data: Record<string, unknown>;
}

export interface WebSocketPongServerMessage {
  type: 'pong';
}

export interface WebSocketErrorServerMessage {
  type: 'error';
  id?: string;
  code: ErrorCode;
  message: string;
}

export type WebSocketServerMessage =
  | WebSocketAuthServerMessage
  | WebSocketSubscribedServerMessage
  | WebSocketUnsubscribedServerMessage
  | WebSocketEventServerMessage
  | WebSocketPongServerMessage
  | WebSocketErrorServerMessage;

export interface WebSocketHubDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: ServerConfig;
  getSchemaRegistry: () => SchemaRegistry;
  bearerTokenVerifier?: BearerTokenVerifier;
  customAuthResolver?: AuthResolver;
}

export interface WebSocketHub {
  readonly plugin: ServerPlugin;
  initialize(): Promise<void>;
  attachServer(server: Server): void;
  close(): Promise<void>;
  getActiveConnectionCount(): number;
}
