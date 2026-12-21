export interface ApiErrorDetail {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface SingleResponse<T> {
  data: T;
}

export interface ListMeta {
  total_count?: number | string;
  next_cursor?: string | null;
}

export interface ListResponse<T> {
  data: T[];
  meta?: ListMeta;
}

export interface AuthUser {
  id: string;
  email: string | null;
  kind: 'human' | 'ai';
  is_admin: boolean;
}

export interface LoginResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: AuthUser;
}

export interface RefreshResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export type OAuthProviderName = 'google' | 'github';

export interface AuthConfigResponse {
  signup_mode: 'invite_only' | 'open';
  signup_enabled: boolean;
  oauth_providers: OAuthProviderName[];
  email_configured: boolean;
}

export type ManagedFieldType =
  | 'text'
  | 'uuid'
  | 'integer'
  | 'bigint'
  | 'numeric'
  | 'boolean'
  | 'jsonb'
  | 'timestamptz'
  | 'date'
  | 'enum';

export type ManagedPrimaryKeyKind = 'bigint' | 'uuid';

export type ForeignKeyDeleteAction =
  'no_action' | 'restrict' | 'cascade' | 'set_null' | 'set_default';

export type MutableForeignKeyOnDelete = 'restrict' | 'cascade' | 'set_null';

export interface SchemaWarning {
  code: 'MISSING_FK_INDEX';
  table: string;
  columns: string[];
  referencedTable: string;
  message: string;
}

export interface ManagedColumnMetadata {
  name: string;
  type: string;
  dataType: string;
  udtName: string;
  jsonType: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  nullable: boolean;
  hasDefault: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isSystem: boolean;
  unique: boolean;
  indexed: boolean;
  isEnum: boolean;
  enumValues?: string[];
  isLargeInteger: boolean;
}

export interface ManagedForeignKeyMetadata {
  constraintName: string;
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  hasCoveringIndex: boolean;
  onDelete: ForeignKeyDeleteAction;
}

export interface ManyToOneRelation {
  kind: 'many-to-one';
  name: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
}

export interface OneToManyRelation {
  kind: 'one-to-many';
  name: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
}

export interface ManyToManyRelation {
  kind: 'many-to-many';
  name: string;
  sourceTable: string;
  sourceColumn: string;
  junctionTable: string;
  junctionSourceColumn: string;
  junctionTargetColumn: string;
  targetTable: string;
  targetColumn: string;
}

export interface PolymorphicRelation {
  kind: 'polymorphic';
  name: string;
  sourceTable: string;
  typeColumn: string;
  keyColumn: string;
  allowedTables: string[];
}

export type RelationSchema =
  ManyToOneRelation | OneToManyRelation | ManyToManyRelation | PolymorphicRelation;

export interface TableUiConfig {
  readonlyColumns?: string[];
  [key: string]: unknown;
}

export interface ManagedTableMetadata {
  name: string;
  routePath: string;
  isSystem: boolean;
  isView: boolean;
  systemTableId?: string;
  websocketsEnabled: boolean;
  uiConfig?: TableUiConfig;
  primaryKey: string[];
  columns: ManagedColumnMetadata[];
  foreignKeys: ManagedForeignKeyMetadata[];
  relations: RelationSchema[];
}

export interface ManagedSchemaSnapshot {
  schemaName: string;
  refreshedAt: string;
  tables: ManagedTableMetadata[];
  warnings: SchemaWarning[];
}

export type FieldDefaultValueInput =
  string | number | boolean | Record<string, unknown> | unknown[] | null;

export interface CreateFieldReferenceInput {
  table: string;
  column?: string;
  onDelete?: MutableForeignKeyOnDelete;
}

export interface CreateFieldInput {
  name: string;
  type: ManagedFieldType;
  nullable?: boolean;
  defaultValue?: FieldDefaultValueInput;
  unique?: boolean;
  indexed?: boolean;
  enumValues?: string[];
  references?: CreateFieldReferenceInput;
}

export interface CreateTableRequest {
  name: string;
  primaryKey?: ManagedPrimaryKeyKind;
  timestamps?: boolean;
  columns?: CreateFieldInput[];
}

export interface UpdateFieldRequest {
  newName?: string;
  type?: ManagedFieldType;
  nullable?: boolean;
  defaultValue?: FieldDefaultValueInput;
  unique?: boolean;
  indexed?: boolean;
  enumValues?: string[];
}

export type CreateRelationshipRequest =
  | {
      kind: 'many-to-one';
      sourceTable: string;
      sourceColumn: string;
      targetTable: string;
      targetColumn?: string;
      nullable?: boolean;
      onDelete?: MutableForeignKeyOnDelete;
    }
  | {
      kind: 'many-to-many';
      sourceTable: string;
      targetTable: string;
      junctionTable?: string;
      sourceColumn?: string;
      targetColumn?: string;
    }
  | {
      kind: 'polymorphic';
      name: string;
      sourceTable: string;
      typeColumn?: string;
      keyColumn?: string;
      allowedTables: string[];
      nullable?: boolean;
    };

export interface UpdateRelationshipRequest {
  onDelete?: MutableForeignKeyOnDelete;
  allowedTables?: string[];
}

export interface SystemUserRecord extends Record<string, unknown> {
  id: string;
  email: string | null;
  kind: 'human' | 'ai';
  is_admin: boolean;
  status: 'active' | 'suspended';
  avatar_file_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SystemRoleRecord extends Record<string, unknown> {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
}

export type PolicyAction = 'read' | 'create' | 'update' | 'delete' | '*';

export interface PolicyRuleDefinition {
  table: string;
  action: PolicyAction;
  columns: '*' | string[];
  rowFilter?: Record<string, unknown> | null;
  checkFilter?: Record<string, unknown> | null;
}

export interface SystemPolicyRecord extends Record<string, unknown> {
  id: string;
  name: string;
  description: string | null;
  rules: PolicyRuleDefinition[];
  created_at: string;
}

export interface SystemRolePolicyRecord extends Record<string, unknown> {
  id: string;
  role_id: string;
  policy_id: string;
}

export interface SystemUserRoleRecord extends Record<string, unknown> {
  id: string;
  user_id: string;
  role_id: string;
}

export interface SystemUserPolicyRecord extends Record<string, unknown> {
  id: string;
  user_id: string;
  policy_id: string;
}

export interface SystemApiTokenRecord extends Record<string, unknown> {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface MintApiTokenResponse {
  token: string;
  api_token: SystemApiTokenRecord;
}

export interface SystemFileRecord extends Record<string, unknown> {
  id: string;
  storage: 'local' | 's3';
  storage_key: string;
  original_filename: string;
  title: string | null;
  mime_type: string;
  size_bytes: string;
  checksum_sha256: string;
  uploaded_by: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SystemSettingsRecord {
  websockets_enabled: boolean;
}

export interface SystemTableSwitchRecord extends Record<string, unknown> {
  id: string;
  name: string;
  websockets_enabled: boolean;
}

export interface HealthResponse {
  status: string;
  database: string;
  timestamp: string;
}

export interface SchemaRefreshResponse {
  refreshed_at: string;
  table_count: number;
  warnings: SchemaWarning[];
}

export type TriggerKind = 'data' | 'auth' | 'schedule' | 'endpoint';
export type TriggerRunAs = 'actor' | 'user' | 'none';
export type EndpointAuthMode = 'public' | 'authenticated' | 'policy' | 'secret';
export type EndpointMode = 'async' | 'sync';
export type JobStatus = 'pending' | 'running' | 'completed' | 'failed';
export type TriggerStatsWindow = '24h' | '7d' | '30d';
export type PingTriggerMode = 'ping' | 'sample';

export interface TriggerHealthStats {
  trigger_id: string;
  last_fired_at: string | null;
  success_count: number;
  failed_count: number;
  success_rate: number | null;
  avg_duration_ms: number | null;
}

export interface JobAttemptRecord {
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

export interface PingTriggerResult {
  ok: boolean;
  status_code: number | null;
  duration_ms: number;
  response_body: unknown;
  error?: string | null;
}

export interface SystemTriggerRecord extends Record<string, unknown> {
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
  endpoint_mode: EndpointMode;
  run_as: TriggerRunAs;
  run_as_user_id: string | null;
  run_as_user_env: string | null;
  token_ttl_seconds: number;
  target_url: string;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  max_attempts: number;
  timeout_ms: number;
  consecutive_failures: number;
  paused_at: string | null;
  disabled_reason: string | null;
  last_scheduled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SystemTriggerPresetRecord extends Record<string, unknown> {
  id: string;
  slug: string;
  name: string;
  description: string;
  kind: TriggerKind;
  default_trigger_name: string | null;
  target_url_placeholder: string | null;
  custom_headers: Record<string, string> | null;
  payload_template: Record<string, unknown> | null;
  helper_note: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SystemJobRecord extends Record<string, unknown> {
  id: string;
  trigger_id: string;
  status: JobStatus;
  event_type: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  trigger_depth: number;
  trigger_chain: string[];
  payload: Record<string, unknown>;
  response_body: Record<string, unknown> | null;
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  locked_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  completed_at: string | null;
  created_at: string;
}
