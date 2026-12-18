declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (opts: {
            client_id: string;
            callback: (res: { credential?: string }) => void;
          }) => void;
          renderButton: (
            el: HTMLElement,
            opts: Record<string, unknown>
          ) => void;
        };
      };
    };
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
    };
  }
}

export const GOOGLE_GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
export const GOOGLE_GSI_SCRIPT_ID = 'google-gsi-sdk';
export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
export const TURNSTILE_SCRIPT_ID = 'cf-turnstile-sdk';

const scriptPromiseCache = new Map<string, Promise<void>>();

export function loadExternalScript(src: string, id: string): Promise<void> {
  const cached = scriptPromiseCache.get(id);
  if (cached) {
    return cached;
  }

  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(id) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
      } else {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener(
          'error',
          () => {
            scriptPromiseCache.delete(id);
            reject(new Error(`Failed to load ${src}`));
          },
          { once: true }
        );
      }
      return;
    }

    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => {
      script.dataset.loaded = 'true';
      resolve();
    });
    script.addEventListener('error', () => {
      scriptPromiseCache.delete(id);
      reject(new Error(`Failed to load ${src}`));
    });
    document.head.appendChild(script);
  });

  scriptPromiseCache.set(id, promise);
  return promise;
}
