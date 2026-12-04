import type { AccessGate, TableAction } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import type { EmailService } from '../email/email-types.js';
import type { ServerPlugin } from '../plugins/server-plugin.js';
import type {
  PolymorphicRelationConfig,
  RelationSchema,
  SchemaRegistry,
} from '../schema/schema-types.js';
import type { StorageAdapter } from '../storage/storage-types.js';
import type { TriggerService } from '../triggers/trigger-types.js';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;

export type McpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export const DEFAULT_MCP_PROTOCOL_VERSION: McpProtocolVersion = '2025-03-26';

export const MAX_MCP_BATCH_SIZE = 50;

export const MCP_JSONRPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type McpJsonRpcId = string | number | null;

export interface McpJsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface McpJsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: McpJsonRpcId;
  result: Record<string, unknown>;
}

export interface McpJsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: McpJsonRpcId;
  error: McpJsonRpcErrorObject;
}

export type McpJsonRpcResponse = McpJsonRpcSuccessResponse | McpJsonRpcErrorResponse;

export type McpHandlePayloadResult =
  | {
      kind: 'accepted';
    }
  | {
      kind: 'json';
      statusCode: 200 | 400;
      payload: McpJsonRpcResponse | McpJsonRpcResponse[];
    };

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpToolCallTextContent {
  type: 'text';
  text: string;
}

export interface McpToolCallResult {
  content: McpToolCallTextContent[];
  isError?: boolean;
}

export interface McpAccessibleColumnInfo {
  name: string;
  type: string;
  jsonType: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  nullable: boolean;
  hasDefault: boolean;
  isPrimaryKey: boolean;
  enumValues?: string[];
}

export interface McpAccessibleTableInfo {
  name: string;
  isView: boolean;
  isSystem: boolean;
  primaryKey: string[];
  permittedActions: TableAction[];
  readableColumns: McpAccessibleColumnInfo[];
  writableColumns: string[];
  relations: RelationSchema[];
}

export interface McpServerDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: ServerConfig;
  getSchemaRegistry: () => SchemaRegistry;
  refreshSchema: () => Promise<SchemaRegistry>;
  reloadWebsocketsState?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
  storageAdapter?: StorageAdapter;
  plugins?: readonly ServerPlugin[];
  polymorphicRelations?: PolymorphicRelationConfig[];
  triggerService?: TriggerService;
  emailService?: EmailService;
}

export interface McpServer {
  handlePayload: (body: unknown, actor: RequestActor) => Promise<McpHandlePayloadResult>;
  listToolsForActor: (actor: RequestActor) => Promise<McpToolDefinition[]>;
  callToolForActor: (
    toolName: string,
    rawArgs: Record<string, unknown> | undefined,
    actor: RequestActor,
  ) => Promise<McpToolCallResult>;
}
