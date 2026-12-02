import { apiRequest } from './client';
import type { ListResponse, SingleResponse } from './types';

export interface ListRecordsParams {
  filter?: Record<string, unknown> | null;
  sort?: string;
  limit?: number;
  offset?: number;
  after?: string;
  meta?: 'total_count' | 'cursor' | 'total_count,cursor';
  fields?: string;
}

export async function listRecords<
  T extends Record<string, unknown> = Record<string, unknown>,
>(routePath: string, params: ListRecordsParams = {}): Promise<ListResponse<T>> {
  const query: Record<string, string | number | boolean | undefined> = {
    sort: params.sort,
    limit: params.limit,
    offset: params.offset,
    after: params.after,
    meta: params.meta,
    fields: params.fields,
  };

  if (params.filter && Object.keys(params.filter).length > 0) {
    query.filter = JSON.stringify(params.filter);
  }

  return apiRequest<ListResponse<T>>(routePath, { query });
}

export async function createRecord<
  T extends Record<string, unknown> = Record<string, unknown>,
>(routePath: string, data: Record<string, unknown>): Promise<T> {
  const res = await apiRequest<SingleResponse<T>>(routePath, {
    method: 'POST',
    body: data,
  });
  return res.data;
}

export async function updateRecord<
  T extends Record<string, unknown> = Record<string, unknown>,
>(routePath: string, id: string, data: Record<string, unknown>): Promise<T> {
  const res = await apiRequest<SingleResponse<T>>(
    `${routePath}/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: data,
    },
  );
  return res.data;
}

export async function deleteRecord<
  T extends Record<string, unknown> = Record<string, unknown>,
>(routePath: string, id: string): Promise<T> {
  const res = await apiRequest<SingleResponse<T>>(
    `${routePath}/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
  return res.data;
}

export async function deleteRecordsByFilter<
  T extends Record<string, unknown> = Record<string, unknown>,
>(routePath: string, filter: Record<string, unknown>): Promise<T[]> {
  const res = await apiRequest<ListResponse<T>>(routePath, {
    method: 'DELETE',
    query: {
      filter: JSON.stringify(filter),
    },
  });
  return res.data;
}
