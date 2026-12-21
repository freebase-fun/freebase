import { apiRequest } from './client';
import { listRecords } from './records';
import type {
  EndpointAuthMode,
  EndpointMode,
  JobAttemptRecord,
  JobStatus,
  PingTriggerMode,
  PingTriggerResult,
  SingleResponse,
  SystemJobRecord,
  SystemTriggerPresetRecord,
  SystemTriggerRecord,
  TriggerHealthStats,
  TriggerKind,
  TriggerRunAs,
  TriggerStatsWindow,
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
  custom_headers?: Record<string, string> | null;
  payload_template?: Record<string, unknown> | null;
  max_attempts?: number;
  timeout_ms?: number;
}

export type UpdateTriggerInput = Partial<CreateTriggerInput> & {
  paused_at?: null;
};

export interface CreateTriggerPresetInput {
  slug: string;
  name: string;
  description?: string;
  kind: TriggerKind;
  default_trigger_name?: string | null;
  target_url_placeholder?: string | null;
  custom_headers?: Record<string, string> | null;
  payload_template?: Record<string, unknown> | null;
  helper_note?: string | null;
  sort_order?: number;
}

export async function listTriggerPresets(): Promise<SystemTriggerPresetRecord[]> {
  const res = await listRecords<SystemTriggerPresetRecord>('/system/trigger_presets', {
    sort: 'sort_order,name',
    limit: 200,
  });
  return res.data;
}

export async function createTriggerPreset(
  input: CreateTriggerPresetInput,
): Promise<SystemTriggerPresetRecord> {
  const res = await apiRequest<SingleResponse<SystemTriggerPresetRecord>>(
    '/system/trigger_presets',
    {
      method: 'POST',
      body: input,
    },
  );
  return res.data;
}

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

export async function resumeTrigger(id: string): Promise<SystemTriggerRecord> {
  return updateTrigger(id, { paused_at: null });
}

export async function deleteTrigger(id: string): Promise<void> {
  await apiRequest<unknown>(`/system/triggers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export interface ListJobsParams {
  triggerId?: string;
  status?: JobStatus;
  filter?: Record<string, unknown> | null;
  limit?: number;
  cursor?: string | null;
  sort?: string;
  count?: boolean;
}

export interface ListJobsResult {
  data: SystemJobRecord[];
  nextCursor: string | null;
  total?: number;
}

export async function pingTrigger(
  triggerId: string,
  mode: PingTriggerMode = 'ping',
): Promise<PingTriggerResult> {
  const res = await apiRequest<SingleResponse<PingTriggerResult>>(
    `/system/triggers/${encodeURIComponent(triggerId)}/ping`,
    {
      method: 'POST',
      body: { mode },
    },
  );
  return res.data;
}

export async function getTriggerStats(
  window: TriggerStatsWindow = '24h',
): Promise<TriggerHealthStats[]> {
  const res = await apiRequest<SingleResponse<TriggerHealthStats[]>>(
    '/system/triggers/stats',
    {
      query: { window },
    },
  );
  return res.data;
}

export async function getTriggerStat(
  triggerId: string,
  window: TriggerStatsWindow = '24h',
): Promise<TriggerHealthStats> {
  const res = await apiRequest<SingleResponse<TriggerHealthStats>>(
    `/system/triggers/${encodeURIComponent(triggerId)}/stats`,
    {
      query: { window },
    },
  );
  return res.data;
}

export async function listJobAttempts(jobId: string): Promise<JobAttemptRecord[]> {
  const res = await apiRequest<SingleResponse<JobAttemptRecord[]>>(
    `/system/jobs/${encodeURIComponent(jobId)}/attempts`,
  );
  return res.data;
}

export async function listJobs(params: ListJobsParams = {}): Promise<ListJobsResult> {
  const clauses: Record<string, unknown>[] = [];
  if (params.triggerId) {
    clauses.push({ trigger_id: { _equals: params.triggerId } });
  }
  if (params.status) {
    clauses.push({ status: { _equals: params.status } });
  }
  if (params.filter && Object.keys(params.filter).length > 0) {
    clauses.push(params.filter);
  }
  const filter =
    clauses.length === 0
      ? undefined
      : clauses.length === 1
        ? clauses[0]
        : { _and: clauses };

  const res = await listRecords<SystemJobRecord>('/system/jobs', {
    filter,
    sort: params.sort ?? '-created_at',
    limit: params.limit ?? 50,
    after: params.cursor ?? undefined,
    count: params.count,
  });

  const rawTotal = res.meta?.total_count;
  const total =
    typeof rawTotal === 'number'
      ? rawTotal
      : typeof rawTotal === 'string' &&
          rawTotal.length > 0 &&
          !Number.isNaN(Number(rawTotal))
        ? Number(rawTotal)
        : undefined;

  return {
    data: res.data,
    nextCursor: res.meta?.next_cursor ?? null,
    total,
  };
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

export async function retryJobsByIds(ids: readonly string[]): Promise<SystemJobRecord[]> {
  return Promise.all(ids.map((id) => retryJob(id)));
}

export async function deleteJob(id: string): Promise<void> {
  await apiRequest<unknown>(`/system/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function deleteJobsByIds(ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map((id) => deleteJob(id)));
}

export const deleteJobs = deleteJobsByIds;
