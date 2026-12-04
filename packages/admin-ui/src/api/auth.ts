import { apiRequest, buildApiUrl } from './client';
import type { AuthConfigResponse, LoginResponse, SingleResponse } from './types';

export async function getAuthConfig(): Promise<AuthConfigResponse> {
  const res = await apiRequest<SingleResponse<AuthConfigResponse>>(
    '/system/auth/config',
    {
      method: 'GET',
      skipAuth: true,
    },
  );
  return res.data;
}

export async function loginWithPassword(
  email: string,
  password: string,
): Promise<LoginResponse> {
  const res = await apiRequest<SingleResponse<LoginResponse>>('/system/login', {
    method: 'POST',
    body: { provider: 'password', email, password },
    skipAuth: true,
  });
  return res.data;
}

export async function loginWithMagicLink(token: string): Promise<LoginResponse> {
  const res = await apiRequest<SingleResponse<LoginResponse>>('/system/login', {
    method: 'POST',
    body: { provider: 'magic_link', token },
    skipAuth: true,
  });
  return res.data;
}

export async function loginWithOAuthCode(code: string): Promise<LoginResponse> {
  const res = await apiRequest<SingleResponse<LoginResponse>>('/system/login', {
    method: 'POST',
    body: { provider: 'oauth', code },
    skipAuth: true,
  });
  return res.data;
}

export async function requestMagicLink(
  email: string,
  redirectTo?: string,
): Promise<{ success: true }> {
  const body: Record<string, string> = { email };
  if (redirectTo) {
    body.redirect_to = redirectTo;
  }
  const res = await apiRequest<SingleResponse<{ success: true }>>(
    '/system/magic_link/request',
    {
      method: 'POST',
      body,
      skipAuth: true,
    },
  );
  return res.data;
}

export async function requestPasswordReset(email: string): Promise<{ success: true }> {
  const res = await apiRequest<SingleResponse<{ success: true }>>(
    '/system/password_reset/request',
    {
      method: 'POST',
      body: { email },
      skipAuth: true,
    },
  );
  return res.data;
}

export async function confirmPasswordReset(
  token: string,
  newPassword: string,
): Promise<{ success: true }> {
  const res = await apiRequest<SingleResponse<{ success: true }>>(
    '/system/password_reset/confirm',
    {
      method: 'POST',
      body: { token, new_password: newPassword },
      skipAuth: true,
    },
  );
  return res.data;
}

export async function logoutSession(refreshToken: string): Promise<{ success: true }> {
  const res = await apiRequest<SingleResponse<{ success: true }>>('/system/logout', {
    method: 'POST',
    body: { refresh_token: refreshToken },
    skipAuth: true,
  });
  return res.data;
}

export function getOAuthRedirectUrl(
  provider: 'google' | 'github',
  redirectTo?: string,
): string {
  return buildApiUrl(
    `/system/oauth/${provider}`,
    redirectTo ? { redirect_to: redirectTo } : undefined,
  );
}
