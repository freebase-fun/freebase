import { apiRequest } from './client';
import { listRecords } from './records';
import type {
  HealthResponse,
  SingleResponse,
  SystemSettingsRecord,
  SystemTableSwitchRecord,
} from './types';

export async function fetchSettings(): Promise<SystemSettingsRecord> {
  const res = await apiRequest<SingleResponse<SystemSettingsRecord>>('/system/settings');
  return res.data;
}

export async function updateSettings(
  patch: Partial<SystemSettingsRecord>,
): Promise<SystemSettingsRecord> {
  const res = await apiRequest<SingleResponse<SystemSettingsRecord>>('/system/settings', {
    method: 'PATCH',
    body: patch,
  });
  return res.data;
}

export async function listTableSwitches(): Promise<SystemTableSwitchRecord[]> {
  const res = await listRecords<SystemTableSwitchRecord>('/system/tables', {
    sort: 'name',
  });
  return res.data;
}

export async function updateTableSwitch(
  id: string,
  websocketsEnabled: boolean,
): Promise<SystemTableSwitchRecord> {
  const res = await apiRequest<SingleResponse<SystemTableSwitchRecord>>(
    `/system/tables/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: { websockets_enabled: websocketsEnabled },
    },
  );
  return res.data;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await apiRequest<SingleResponse<HealthResponse>>('/system/health');
  return res.data;
}
