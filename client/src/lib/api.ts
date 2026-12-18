import axios, { type InternalAxiosRequestConfig } from 'axios';
import { clientEnv } from '../config/env';

export const apiClient = axios.create({
  baseURL: clientEnv.apiBaseUrl,
  withCredentials: true,
  timeout: 10000,
});

let cachedCsrfToken: string | null = null;
let csrfPromise: Promise<string> | null = null;

export async function ensureCsrfToken(forceRefresh = false): Promise<string> {
  if (cachedCsrfToken && !forceRefresh) {
    return cachedCsrfToken;
  }
  if (!csrfPromise || forceRefresh) {
    csrfPromise = apiClient
      .get<{ ok: boolean; csrfToken: string }>('/auth/csrf')
      .then((res) => {
        cachedCsrfToken = res.data.csrfToken;
        return res.data.csrfToken;
      })
      .finally(() => {
        csrfPromise = null;
      });
  }
  return csrfPromise;
}

export function clearCachedCsrfToken(): void {
  cachedCsrfToken = null;
}

const MUTATING_METHODS = new Set(['post', 'put', 'patch', 'delete']);

apiClient.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  const method = (config.method ?? 'get').toLowerCase();
  if (MUTATING_METHODS.has(method)) {
    const token = await ensureCsrfToken();
    config.headers.set('X-CSRF-Token', token);
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (!axios.isAxiosError(error) || !error.config) {
      return Promise.reject(error);
    }

    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _csrfRetried?: boolean;
    };
    const errCode = (error.response?.data as { error?: { code?: string } } | undefined)
      ?.error?.code;

    if (
      error.response?.status === 403 &&
      (errCode === 'CSRF_TOKEN_MISSING' || errCode === 'CSRF_TOKEN_INVALID') &&
      !originalRequest._csrfRetried
    ) {
      originalRequest._csrfRetried = true;
      const freshToken = await ensureCsrfToken(true);
      originalRequest.headers.set('X-CSRF-Token', freshToken);
      return apiClient.request(originalRequest);
    }

    if (
      error.response?.status === 403 &&
      (errCode === 'CSRF_TOKEN_MISSING' || errCode === 'CSRF_TOKEN_INVALID') &&
      originalRequest._csrfRetried
    ) {
      const payload = error.response.data as
        | { error?: { code?: string; message?: string } }
        | undefined;
      if (payload?.error) {
        payload.error.message =
          'Security verification cookie could not be confirmed by your browser. Please ensure cookies are allowed for this site, refresh the page, and try again.';
      }
    }

    return Promise.reject(error);
  }
);

export interface ApiErrorPayload {
  ok?: false;
  error?: {
    code?: string;
    message?: string;
    issues?: Array<{ path: string; message: string }>;
  };
}

export function getApiErrorCode(err: unknown): string | null {
  if (axios.isAxiosError<ApiErrorPayload>(err)) {
    return err.response?.data?.error?.code ?? null;
  }
  return null;
}

export function getApiErrorMessage(
  err: unknown,
  fallback = 'An unexpected request error occurred. Please retry.'
): string {
  if (axios.isAxiosError<ApiErrorPayload>(err)) {
    const payload = err.response?.data?.error;
    if (payload?.issues && payload.issues.length > 0) {
      return payload.issues.map((i) => i.message).join(' ');
    }
    if (payload?.message) {
      return payload.message;
    }
    if (err.code === 'ERR_NETWORK') {
      return 'Unable to connect to the backend server. Please check your connection and try again.';
    }
    return err.message || fallback;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export function formatIstDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function istDateStartIso(dateStr: string): string | undefined {
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  return new Date(`${trimmed}T00:00:00.000+05:30`).toISOString();
}

export function istDateEndIso(dateStr: string): string | undefined {
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  return new Date(`${trimmed}T23:59:59.999+05:30`).toISOString();
}

export interface ApiHealthPayload {
  ok: boolean;
  status: 'ok' | 'degraded';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
  database: {
    status: string;
    readyState: number;
  };
  integrations: {
    cloudinaryConfigured: boolean;
    turnstileConfigured: boolean;
    googleOAuthConfigured?: boolean;
    voterVerificationMode: string;
  };
}

export interface HealthCheckResult {
  httpStatus: number | null;
  reachable: boolean;
  payload: ApiHealthPayload | null;
  errorMessage: string | null;
}

export async function fetchApiHealth(): Promise<HealthCheckResult> {
  try {
    const response = await apiClient.get<ApiHealthPayload>('/health', {
      validateStatus: (status) => status === 200 || status === 503,
    });

    return {
      httpStatus: response.status,
      reachable: true,
      payload: response.data,
      errorMessage: null,
    };
  } catch (error) {
    const message =
      axios.isAxiosError(error) && error.message
        ? error.message
        : 'Unable to reach backend API.';

    return {
      httpStatus: null,
      reachable: false,
      payload: null,
      errorMessage: message,
    };
  }
}
