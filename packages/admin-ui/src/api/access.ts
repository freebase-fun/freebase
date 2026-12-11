import { apiRequest } from './client';
import { listRecords, type ListRecordsParams } from './records';
import type {
  ListResponse,
  MintApiTokenResponse,
  PolicyRuleDefinition,
  SingleResponse,
  SystemApiTokenRecord,
  SystemPolicyRecord,
  SystemRolePolicyRecord,
  SystemRoleRecord,
  SystemUserPolicyRecord,
  SystemUserRecord,
  SystemUserRoleRecord,
} from './types';

export function listUsers(
  params: ListRecordsParams = {},
): Promise<ListResponse<SystemUserRecord>> {
  return listRecords<SystemUserRecord>('/system/users', {
    ...params,
    sort: params.sort ?? '-created_at',
  });
}

export async function createUser(input: {
  email?: string | null;
  password?: string;
  kind: 'human' | 'ai';
  is_admin?: boolean;
  status?: 'active' | 'suspended';
}): Promise<SystemUserRecord> {
  const res = await apiRequest<SingleResponse<SystemUserRecord>>('/system/users', {
    method: 'POST',
    body: input,
  });
  return res.data;
}

export async function updateUser(
  id: string,
  patch: {
    email?: string | null;
    password?: string;
    is_admin?: boolean;
    status?: 'active' | 'suspended';
    avatar_file_id?: string | null;
  },
): Promise<SystemUserRecord> {
  const res = await apiRequest<SingleResponse<SystemUserRecord>>(
    `/system/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: patch,
    },
  );
  return res.data;
}

export async function deleteUser(id: string): Promise<SystemUserRecord> {
  const res = await apiRequest<SingleResponse<SystemUserRecord>>(
    `/system/users/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listRoles(): Promise<SystemRoleRecord[]> {
  const res = await listRecords<SystemRoleRecord>('/system/roles', {
    sort: 'name',
  });
  return res.data;
}

export async function createRole(input: {
  name: string;
  description?: string | null;
}): Promise<SystemRoleRecord> {
  const res = await apiRequest<SingleResponse<SystemRoleRecord>>('/system/roles', {
    method: 'POST',
    body: input,
  });
  return res.data;
}

export async function deleteRole(id: string): Promise<SystemRoleRecord> {
  const res = await apiRequest<SingleResponse<SystemRoleRecord>>(
    `/system/roles/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listPolicies(): Promise<SystemPolicyRecord[]> {
  const res = await listRecords<SystemPolicyRecord>('/system/policies', {
    sort: 'name',
  });
  return res.data;
}

export async function createPolicy(input: {
  name: string;
  description?: string | null;
  rules: PolicyRuleDefinition[];
}): Promise<SystemPolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemPolicyRecord>>('/system/policies', {
    method: 'POST',
    body: input,
  });
  return res.data;
}

export async function updatePolicy(
  id: string,
  patch: {
    name?: string;
    description?: string | null;
    rules?: PolicyRuleDefinition[];
  },
): Promise<SystemPolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemPolicyRecord>>(
    `/system/policies/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: patch,
    },
  );
  return res.data;
}

export async function deletePolicy(id: string): Promise<SystemPolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemPolicyRecord>>(
    `/system/policies/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listRolePolicies(): Promise<SystemRolePolicyRecord[]> {
  const res = await listRecords<SystemRolePolicyRecord>('/system/role_policies');
  return res.data;
}

export async function attachPolicyToRole(
  roleId: string,
  policyId: string,
): Promise<SystemRolePolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemRolePolicyRecord>>(
    '/system/role_policies',
    {
      method: 'POST',
      body: { role_id: roleId, policy_id: policyId },
    },
  );
  return res.data;
}

export async function detachPolicyFromRole(
  rolePolicyId: string,
): Promise<SystemRolePolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemRolePolicyRecord>>(
    `/system/role_policies/${encodeURIComponent(rolePolicyId)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listUserRoles(userId?: string): Promise<SystemUserRoleRecord[]> {
  const res = await listRecords<SystemUserRoleRecord>('/system/user_roles', {
    filter: userId ? { user_id: { _equals: userId } } : undefined,
  });
  return res.data;
}

export async function assignRoleToUser(
  userId: string,
  roleId: string,
): Promise<SystemUserRoleRecord> {
  const res = await apiRequest<SingleResponse<SystemUserRoleRecord>>(
    '/system/user_roles',
    {
      method: 'POST',
      body: { user_id: userId, role_id: roleId },
    },
  );
  return res.data;
}

export async function removeUserRole(userRoleId: string): Promise<SystemUserRoleRecord> {
  const res = await apiRequest<SingleResponse<SystemUserRoleRecord>>(
    `/system/user_roles/${encodeURIComponent(userRoleId)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listUserPolicies(
  userId?: string,
): Promise<SystemUserPolicyRecord[]> {
  const res = await listRecords<SystemUserPolicyRecord>('/system/user_policies', {
    filter: userId ? { user_id: { _equals: userId } } : undefined,
  });
  return res.data;
}

export async function assignPolicyToUser(
  userId: string,
  policyId: string,
): Promise<SystemUserPolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemUserPolicyRecord>>(
    '/system/user_policies',
    {
      method: 'POST',
      body: { user_id: userId, policy_id: policyId },
    },
  );
  return res.data;
}

export async function removeUserPolicy(
  userPolicyId: string,
): Promise<SystemUserPolicyRecord> {
  const res = await apiRequest<SingleResponse<SystemUserPolicyRecord>>(
    `/system/user_policies/${encodeURIComponent(userPolicyId)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export async function listApiTokens(userId?: string): Promise<SystemApiTokenRecord[]> {
  const res = await listRecords<SystemApiTokenRecord>('/system/api_tokens', {
    sort: '-created_at',
    filter: userId ? { user_id: { _equals: userId } } : undefined,
  });
  return res.data;
}

export async function mintApiToken(input: {
  user_id?: string;
  name: string;
  expires_in_seconds?: number;
}): Promise<MintApiTokenResponse> {
  const res = await apiRequest<SingleResponse<MintApiTokenResponse>>(
    '/system/api_tokens',
    {
      method: 'POST',
      body: input,
    },
  );
  return res.data;
}

export async function revokeApiToken(id: string): Promise<SystemApiTokenRecord> {
  const res = await apiRequest<SingleResponse<SystemApiTokenRecord>>(
    `/system/api_tokens/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  return res.data;
}
