import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import * as database from '../src/config/database.js';
import { parseEnv } from '../src/config/env.js';

describe('Environment configuration validation', () => {
  it('loads valid development defaults without MONGODB_URI', () => {
    const env = parseEnv({ NODE_ENV: 'development', PORT: '5000' });
    expect(env.nodeEnv).toBe('development');
    expect(env.isProduction).toBe(false);
    expect(env.port).toBe(5000);
    expect(env.allowedOrigins).toEqual(['http://localhost:5173']);
    expect(env.mongodbUri).toBeUndefined();
  });

  it('requires MONGODB_URI in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        CLIENT_ORIGIN: 'https://ayodhyamahotsav.netlify.app',
      })
    ).toThrow(/MONGODB_URI/);
  });

  it('rejects wildcard CORS origin in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        CLIENT_ORIGIN: '*',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/db',
      })
    ).toThrow(/Wildcard/);
  });

  it('rejects malformed MONGODB_URI protocol', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        MONGODB_URI: 'postgres://localhost:5432/db',
      })
    ).toThrow(/MONGODB_URI/);
  });

  it('requires strong cryptographic secrets in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        CLIENT_ORIGIN: 'https://ayodhyamahotsav.netlify.app',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/db',
      })
    ).toThrow(/STAFF_JWT_SECRET/);
  });
});

describe('API foundation, security headers, CORS, and /api/health', () => {
  const testEnv = parseEnv({
    NODE_ENV: 'test',
    PORT: '5000',
    CLIENT_ORIGIN: 'http://localhost:5173',
  });

  it('returns 503 degraded when MongoDB is unconfigured/disconnected', async () => {
    const app = createApp(testEnv);
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(503);
    expect(res.body.ok).toBe(false);
    expect(res.body.status).toBe('degraded');
    expect(res.body.service).toBe('ayodhya-mahotsav-api');
    expect(res.body.database.status).toBe('unconfigured');
    expect(res.body.integrations.voterVerificationMode).toBe(
      'google-oauth-sub-turnstile-and-device-risk'
    );
  });

  it('returns 200 ok when MongoDB reports connected', async () => {
    vi.spyOn(database, 'getDatabaseHealth').mockReturnValue({
      status: 'connected',
      readyState: 1,
    });

    const app = createApp(testEnv);
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.status).toBe('ok');
    expect(res.body.database).toEqual({
      status: 'connected',
      readyState: 1,
    });
  });

  it('sets Helmet security headers and hides x-powered-by', async () => {
    const app = createApp(testEnv);
    const res = await request(app).get('/api/health');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('enforces strict CORS allowlist', async () => {
    const app = createApp(testEnv);

    const allowed = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const blocked = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-site.example');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns 404 JSON on unknown routes', async () => {
    const app = createApp(testEnv);
    const res = await request(app).get('/api/nonexistent-endpoint');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      ok: false,
      error: {
        code: 'NOT_FOUND',
        message: 'The requested API endpoint does not exist.',
      },
    });
  });
});
