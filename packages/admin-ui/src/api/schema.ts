import { apiRequest } from './client';
import type {
  CreateFieldInput,
  CreateRelationshipRequest,
  CreateTableRequest,
  ManagedColumnMetadata,
  ManagedSchemaSnapshot,
  ManagedTableMetadata,
  SchemaRefreshResponse,
  SingleResponse,
  UpdateFieldRequest,
  UpdateRelationshipRequest,
} from './types';

export async function fetchSchema(): Promise<ManagedSchemaSnapshot> {
  const res = await apiRequest<SingleResponse<ManagedSchemaSnapshot>>('/system/schema');
  return res.data;
}

export async function refreshSchema(): Promise<SchemaRefreshResponse> {
  const res = await apiRequest<SingleResponse<SchemaRefreshResponse>>(
    '/system/schema/refresh',
    { method: 'POST' },
  );
  return res.data;
}

export async function createTable(
  request: CreateTableRequest,
): Promise<ManagedTableMetadata> {
  const res = await apiRequest<SingleResponse<ManagedTableMetadata>>(
    '/system/schema/tables',
    {
      method: 'POST',
      body: request,
    },
  );
  return res.data;
}

export async function renameTable(
  tableName: string,
  newName: string,
): Promise<ManagedTableMetadata> {
  const res = await apiRequest<SingleResponse<ManagedTableMetadata>>(
    `/system/schema/tables/${encodeURIComponent(tableName)}`,
    {
      method: 'PATCH',
      body: { newName },
    },
  );
  return res.data;
}

export async function deleteTable(
  tableName: string,
  options: { confirmDelete?: boolean; cascade?: boolean } = {},
): Promise<{ deleted: true; table: string }> {
  const res = await apiRequest<SingleResponse<{ deleted: true; table: string }>>(
    `/system/schema/tables/${encodeURIComponent(tableName)}`,
    {
      method: 'DELETE',
      query: {
        confirmDelete: options.confirmDelete,
        cascade: options.cascade,
      },
    },
  );
  return res.data;
}

export async function createField(
  tableName: string,
  input: CreateFieldInput,
): Promise<ManagedColumnMetadata> {
  const res = await apiRequest<SingleResponse<ManagedColumnMetadata>>(
    `/system/schema/tables/${encodeURIComponent(tableName)}/columns`,
    {
      method: 'POST',
      body: input,
    },
  );
  return res.data;
}

export async function updateField(
  tableName: string,
  fieldName: string,
  request: UpdateFieldRequest,
): Promise<ManagedColumnMetadata> {
  const res = await apiRequest<SingleResponse<ManagedColumnMetadata>>(
    `/system/schema/tables/${encodeURIComponent(tableName)}/columns/${encodeURIComponent(fieldName)}`,
    {
      method: 'PATCH',
      body: request,
    },
  );
  return res.data;
}

export async function deleteField(
  tableName: string,
  fieldName: string,
  options: { confirmDelete?: boolean } = {},
): Promise<{ deleted: true; table: string; column: string }> {
  const res = await apiRequest<
    SingleResponse<{ deleted: true; table: string; column: string }>
  >(
    `/system/schema/tables/${encodeURIComponent(tableName)}/columns/${encodeURIComponent(fieldName)}`,
    {
      method: 'DELETE',
      query: {
        confirmDelete: options.confirmDelete,
      },
    },
  );
  return res.data;
}

export async function createRelationship(
  request: CreateRelationshipRequest,
): Promise<Record<string, unknown>> {
  const res = await apiRequest<SingleResponse<Record<string, unknown>>>(
    '/system/schema/relationships',
    {
      method: 'POST',
      body: request,
    },
  );
  return res.data;
}

export async function updateRelationship(
  tableName: string,
  constraintName: string,
  request: UpdateRelationshipRequest,
): Promise<Record<string, unknown>> {
  const res = await apiRequest<SingleResponse<Record<string, unknown>>>(
    `/system/schema/relationships/${encodeURIComponent(tableName)}/${encodeURIComponent(constraintName)}`,
    {
      method: 'PATCH',
      body: request,
    },
  );
  return res.data;
}

export async function deleteRelationship(
  tableName: string,
  constraintName: string,
  options: { dropColumn?: boolean; confirmDelete?: boolean } = {},
): Promise<Record<string, unknown>> {
  const res = await apiRequest<SingleResponse<Record<string, unknown>>>(
    `/system/schema/relationships/${encodeURIComponent(tableName)}/${encodeURIComponent(constraintName)}`,
    {
      method: 'DELETE',
      query: {
        dropColumn: options.dropColumn,
        confirmDelete: options.confirmDelete,
      },
    },
  );
  return res.data;
}
