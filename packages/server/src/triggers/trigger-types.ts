import type { IncomingHttpHeaders } from 'node:http';
import type { AccessGate } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { DatabaseClient, KyselyExecutor } from '../db/database-types.js';
import type { ServerPlugin } from '../plugins/server-plugin.js';
import type { SchemaRegistry } from '../schema/schema-types.js';
import type { DnsLookupFn } from '../security/ssrf-guard.js';

export type TriggerKind = 'data' | 'auth' | 'schedule' | 'endpoint';

export type EndpointAuthMode = 'public' | 'authenticated' | 'policy' | 'secret';

export type EndpointExecutionMode = 'async' | 'sync';

export type TriggerRunAsMode = 'actor' | 'user' | 'none';

export type TriggerJobStatus = 'pending' | 'running' | 'completed' | 'failed';

export type OutboundEventType =
  | 'data.create'
  | 'data.update'
  | 'data.delete'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.password_reset'
  | 'schedule.tick'
  | 'endpoint.invoke';

export interface AuthTriggerEvent {
  action: 'login' | 'logout' | 'password_reset';
  userId: string;
  userKind: 'human' | 'ai';
  isAdmin: boolean;
}

export interface OutboundTriggerEnvelope {
  id: string;
  event: OutboundEventType;
  occurred_at: string;
  trigger: {
    id: string;
    name: string;
    slug: string | null;
    kind: TriggerKind;
  };
  actor: {
    id: string | null;
    kind: 'human' | 'ai' | null;
  };
  auth: {
    freebase_url: string;
    user_id: string;
    token: string;
    expires_at: string;
  } | null;
  data: Record<string, unknown>;
}

export interface SystemTriggerRow {
  id: string;
  name: string;
  slug: string | null;
  enabled: boolean;
  kind: TriggerKind;
  table_name: string | null;
  actions: string[] | null;
  filter: Record<string, unknown> | null;
  watch_columns: string[] | null;
  cron: string | null;
  endpoint_auth: EndpointAuthMode;
  endpoint_mode: EndpointExecutionMode;
  webhook_secret_hash: string | null;
  webhook_secret_env: string | null;
  run_as: TriggerRunAsMode;
  run_as_user_id: string | null;
  run_as_user_env: string | null;
  token_ttl_seconds: number;
  target_url: string;
  signing_secret: string;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  consecutive_failures: number;
  paused_at: string | null;
  disabled_reason: string | null;
  max_attempts: number;
  timeout_ms: number;
  last_scheduled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SystemJobRow {
  id: string;
  trigger_id: string;
  status: TriggerJobStatus;
  event_type: OutboundEventType;
  actor_user_id: string | null;
  target_user_id: string | null;
  trigger_depth: number;
  trigger_chain: string[];
  payload: Record<string, unknown>;
  response_body: unknown;
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  locked_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface SystemJobAttemptRow {
  id: string;
  job_id: string;
  attempt_number: number;
  status_code: number | null;
  duration_ms: number;
  error: string | null;
  response_body: unknown;
  started_at: string;
  finished_at: string;
}

export type TriggerStatsWindow = '24h' | '7d' | '30d';

export interface TriggerHealthStats {
  trigger_id: string;
  last_fired_at: string | null;
  success_count: number;
  failed_count: number;
  success_rate: number | null;
  avg_duration_ms: number | null;
}

export type PingTriggerMode = 'ping' | 'sample';

export interface PingTriggerOptions {
  mode?: PingTriggerMode;
}

export interface PingTriggerResult {
  ok: boolean;
  status_code: number | null;
  duration_ms: number;
  response_body: unknown;
  error?: string;
}

export interface InvokeAutomationInput {
  idOrSlug: string;
  actor: RequestActor;
  body?: unknown;
  query?: Record<string, unknown>;
  headers?: IncomingHttpHeaders | Record<string, string | string[] | undefined>;
  enforceAutomationPolicy?: boolean;
}

export interface InvokeAutomationAsyncData {
  job_id: string;
  status: 'pending';
}

export interface InvokeAutomationSyncData {
  job_id: string;
  status: 'completed';
  result: unknown;
}

export type InvokeAutomationResult =
  | {
      httpStatus: 202;
      data: InvokeAutomationAsyncData;
    }
  | {
      httpStatus: 200;
      data: InvokeAutomationSyncData;
    };

export interface TriggerServiceConfig {
  port: number;
  databaseSchema: string;
  jwtSecret: string;
  enableSystemTables: boolean;
  maxNestingDepth?: number;
  freebasePublicUrl?: string;
  triggersWorkerEnabled: boolean;
  triggersPollIntervalMs: number;
  triggersConcurrency: number;
  triggersStaleLockMs: number;
  triggersMaxChainDepth: number;
  triggersAllowPrivateTargets?: boolean;
  triggersStatsFlushIntervalMs?: number;
  triggersCircuitBreakerThreshold?: number;
}

export interface TriggerServiceDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: TriggerServiceConfig;
  getSchemaRegistry: () => SchemaRegistry;
  fetchImpl?: typeof fetch;
  dnsLookupImpl?: DnsLookupFn;
  now?: () => Date;
  onError?: (err: unknown) => void;
}

export interface TriggerService {
  readonly plugin: ServerPlugin;
  start(): void;
  stop(): Promise<void>;
  wake(): void;
  runTickNow(now?: Date): Promise<void>;
  validateTriggerWritePayload(
    trx: KyselyExecutor,
    mode: 'create' | 'update',
    payload: Record<string, unknown>,
    existingTrigger?: Partial<SystemTriggerRow> | Record<string, unknown> | null,
  ): Promise<void>;
  handleAuthEventInTransaction(
    trx: KyselyExecutor,
    event: AuthTriggerEvent,
  ): Promise<void>;
  handleAfterAuthCommit(event?: AuthTriggerEvent): void;
  invokeAutomation(input: InvokeAutomationInput): Promise<InvokeAutomationResult>;
  retryJob(actor: RequestActor, jobId: string): Promise<SystemJobRow>;
  getJobAttempts(actor: RequestActor, jobId: string): Promise<SystemJobAttemptRow[]>;
  getTriggerStatsAll(
    actor: RequestActor,
    window?: string,
  ): Promise<TriggerHealthStats[]>;
  getTriggerStatsById(
    actor: RequestActor,
    triggerId: string,
    window?: string,
  ): Promise<TriggerHealthStats>;
  pingTrigger(
    actor: RequestActor,
    triggerId: string,
    options?: PingTriggerOptions,
  ): Promise<PingTriggerResult>;
  flushStatsNow(): Promise<void>;
}
