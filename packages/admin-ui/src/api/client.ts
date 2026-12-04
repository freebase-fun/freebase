import { queryClient } from '../query-client';
import { useAuthStore } from '../state/auth-store';
import type { ApiErrorDetail, RefreshResponse, SingleResponse } from './types';

const rawEnvUrl: unknown = import.meta.env.VITE_FREEBASE_URL;
export const FREEBASE_BASE_URL =
  typeof rawEnvUrl === 'string' && rawEnvUrl.trim().length > 0
    ? rawEnvUrl.trim().replace(/\/+$/, '')
    : '';

export class FreebaseApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(status: number, error: ApiErrorDetail) {
    super(error.message);
    this.name = 'FreebaseApiError';
    this.status = status;
    this.code = error.code;
    this.details = error.details;
  }

  public get conflictRowCount(): number | null {
    const raw = this.details?.rowCount;
    return typeof raw === 'number' ? raw : null;
  }
}

function forceSignOutAndClearCache(): void {
  useAuthStore.getState().clearSession();
  queryClient.clear();
}

let activeRefreshPromise: Promise<string | null> | null = null;

async function rotateAccessToken(): Promise<string | null> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  const refreshToken = useAuthStore.getState().refreshToken;
  if (!refreshToken) {
    forceSignOutAndClearCache();
    return null;
  }

  activeRefreshPromise = (async () => {
    try {
      const response = await fetch(buildApiUrl('/system/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (!response.ok) {
        forceSignOutAndClearCache();
        return null;
      }

      const payload = (await response.json()) as SingleResponse<RefreshResponse>;
      useAuthStore.getState().updateTokens(payload.data);
      return payload.data.access_token;
    } catch {
      forceSignOutAndClearCache();
      return null;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

async function parseErrorResponse(response: Response): Promise<FreebaseApiError> {
  try {
    const body = (await response.json()) as { error?: ApiErrorDetail };
    if (body.error && typeof body.error.message === 'string') {
      return new FreebaseApiError(response.status, body.error);
    }
  } catch {
    // Fall back to HTTP status text
  }
  return new FreebaseApiError(response.status, {
    code: `HTTP_${response.status}`,
    message: response.statusText || `Request failed (${response.status})`,
  });
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  skipAuth?: boolean;
}

export function buildApiUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined>,
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const fullTarget = `${FREEBASE_BASE_URL}${normalizedPath}`;
  const fallbackOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const url =
    FREEBASE_BASE_URL === '' || FREEBASE_BASE_URL.startsWith('/')
      ? new URL(fullTarget, fallbackOrigin)
      : new URL(fullTarget);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { method = 'GET', body, query, skipAuth = false } = options;
  const url = buildApiUrl(path, query);

  const performFetch = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (!skipAuth && token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  const currentToken = skipAuth ? null : useAuthStore.getState().accessToken;
  let response = await performFetch(currentToken);

  if (response.status === 401 && !skipAuth) {
    const nextToken = await rotateAccessToken();
    if (nextToken) {
      response = await performFetch(nextToken);
    } else {
      forceSignOutAndClearCache();
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export async function apiUploadMultipart<T>(
  path: string,
  formData: FormData,
): Promise<T> {
  const url = buildApiUrl(path);

  const performUpload = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, {
      method: 'POST',
      headers,
      body: formData,
    });
  };

  let response = await performUpload(useAuthStore.getState().accessToken);

  if (response.status === 401) {
    const nextToken = await rotateAccessToken();
    if (nextToken) {
      response = await performUpload(nextToken);
    } else {
      forceSignOutAndClearCache();
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as T;
}

export async function apiFetchBlob(
  path: string,
  query?: Record<string, string | number | boolean | undefined>,
): Promise<Blob> {
  const url = buildApiUrl(path, query);

  const performFetch = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, { method: 'GET', headers });
  };

  let response = await performFetch(useAuthStore.getState().accessToken);

  if (response.status === 401) {
    const nextToken = await rotateAccessToken();
    if (nextToken) {
      response = await performFetch(nextToken);
    } else {
      forceSignOutAndClearCache();
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return response.blob();
}
