import { describe, expect, it } from 'vitest';
import { clientEnv, normalizeApiBaseUrl } from '../src/config/env';

describe('Client environment helpers', () => {
  it('defaults to localhost /api when env variable is blank', () => {
    expect(normalizeApiBaseUrl(undefined)).toBe('http://localhost:5000/api');
    expect(normalizeApiBaseUrl('   ')).toBe('http://localhost:5000/api');
  });

  it('strips trailing slashes from configured API URL including relative proxy paths', () => {
    expect(normalizeApiBaseUrl('https://api.example.com/api///')).toBe(
      'https://api.example.com/api'
    );
    expect(normalizeApiBaseUrl('/api///')).toBe('/api');
  });

  it('exposes safe public integration keys and event defaults on clientEnv', () => {
    expect(typeof clientEnv.googleClientId).toBe('string');
    expect(typeof clientEnv.turnstileSiteKey).toBe('string');
    expect(typeof clientEnv.cloudinaryCloudName).toBe('string');
    expect(clientEnv.eventName).toBe('Ayodhya Mahotsav');
    expect(clientEnv.eventDatesPlaceholder).toContain('2026');
  });
});
