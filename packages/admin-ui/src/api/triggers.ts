import { apiRequest } from './client';
import { listRecords } from './records';
import type {
  EndpointAuthMode,
  EndpointMode,
  SingleResponse,
  SystemJobRecord,
  SystemTriggerRecord,
  TriggerKind,
  TriggerRunAs,
} from './types';

export interface CreateTriggerInput {
  name: string;
  slug?: string | null;
  enabled?: boolean;
  kind: TriggerKind;
  table_name?: string | null;
  actions?: string[] | null;
  filter?: Record<string, unknown> | null;
  watch_columns?: string[] | null;
  cron?: string | null;
  endpoint_auth?: EndpointAuthMode;
  endpoint_mode?: EndpointMode;
  webhook_secret?: string;
  run_as?: TriggerRunAs;
  run_as_user_id?: string | null;
  run_as_user_env?: string | null;
  token_ttl_seconds?: number;
  target_url: string;
  signing_secret: string;
  max_attempts?: number;
  timeout_ms?: number;
}

export type UpdateTriggerInput = Partial<CreateTriggerInput>;

export async function listTriggers(): Promise<SystemTriggerRecord[]> {
  const res = await listRecords<SystemTriggerRecord>('/system/triggers', {
    sort: '-created_at',
    limit: 200,
  });
  return res.data;
}

export async function createTrigger(
  input: CreateTriggerInput,
): Promise<SystemTriggerRecord> {
  const res = await apiRequest<SingleResponse<SystemTriggerRecord>>('/system/triggers', {
    method: 'POST',
    body: input,
  });
  return res.data;
}

export async function updateTrigger(
  id: string,
  patch: UpdateTriggerInput,
): Promise<SystemTriggerRecord> {
  const res = await apiRequest<SingleResponse<SystemTriggerRecord>>(
    `/system/triggers/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: patch,
    },
  );
  return res.data;
}

export async function deleteTrigger(id: string): Promise<void> {
  await apiRequest<unknown>(`/system/triggers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listJobs(triggerId?: string): Promise<SystemJobRecord[]> {
  const filter = triggerId ? { trigger_id: { _equals: triggerId } } : undefined;
  const res = await listRecords<SystemJobRecord>('/system/jobs', {
    filter,
    sort: '-created_at',
    limit: 100,
  });
  return res.data;
}

export async function retryJob(id: string): Promise<SystemJobRecord> {
  const res = await apiRequest<SingleResponse<SystemJobRecord>>(
    `/system/jobs/${encodeURIComponent(id)}/retry`,
    {
      method: 'POST',
    },
  );
  return res.data;
}

export async function deleteJob(id: string): Promise<void> {
  await apiRequest<unknown>(`/system/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
