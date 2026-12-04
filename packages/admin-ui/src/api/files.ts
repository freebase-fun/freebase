import { apiFetchBlob, apiRequest, apiUploadMultipart, buildApiUrl } from './client';
import { listRecords, type ListRecordsParams } from './records';
import type { ListResponse, SingleResponse, SystemFileRecord } from './types';

export function listFiles(
  params: ListRecordsParams = {},
): Promise<ListResponse<SystemFileRecord>> {
  return listRecords<SystemFileRecord>('/system/files', {
    ...params,
    sort: params.sort ?? '-created_at',
  });
}

export async function uploadFile(input: {
  file: File;
  title?: string;
  metadata?: Record<string, unknown>;
}): Promise<SystemFileRecord> {
  const formData = new FormData();
  formData.append('file', input.file);
  if (input.title !== undefined && input.title.trim().length > 0) {
    formData.append('title', input.title.trim());
  }
  if (input.metadata !== undefined) {
    formData.append('metadata', JSON.stringify(input.metadata));
  }
  const res = await apiUploadMultipart<SingleResponse<SystemFileRecord>>(
    '/system/files/upload',
    formData,
  );
  return res.data;
}

export async function updateFileMetadata(
  id: string,
  patch: {
    title?: string | null;
    original_filename?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<SystemFileRecord> {
  const res = await apiRequest<SingleResponse<SystemFileRecord>>(
    `/system/files/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: patch,
    },
  );
  return res.data;
}

export async function deleteFile(id: string): Promise<SystemFileRecord> {
  const res = await apiRequest<SingleResponse<SystemFileRecord>>(
    `/system/files/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
  return res.data;
}

export function fetchFileContentBlob(id: string, download = false): Promise<Blob> {
  return apiFetchBlob(
    `/system/files/${encodeURIComponent(id)}/content`,
    download ? { download: true } : undefined,
  );
}

export function getFileContentStreamUrl(id: string): string {
  return buildApiUrl(`/system/files/${encodeURIComponent(id)}/content`);
}
