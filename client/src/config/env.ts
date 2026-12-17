export interface ClientEnv {
  apiBaseUrl: string;
  googleClientId: string;
  turnstileSiteKey: string;
  cloudinaryCloudName: string;
  eventName: string;
  eventDatesPlaceholder: string;
}

export function normalizeApiBaseUrl(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim().replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : 'http://localhost:5000/api';
}

export const clientEnv: ClientEnv = {
  apiBaseUrl: normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL),
  googleClientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim(),
  turnstileSiteKey: (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '').trim(),
  cloudinaryCloudName: (import.meta.env.VITE_CLOUDINARY_CLOUD_NAME ?? '').trim(),
  eventName: (import.meta.env.VITE_EVENT_NAME ?? '').trim() || 'Ayodhya Mahotsav',
  eventDatesPlaceholder:
    (import.meta.env.VITE_EVENT_DATES_PLACEHOLDER ?? '').trim() ||
    '18 December 2026 – 6 January 2027 (IST)',
};
