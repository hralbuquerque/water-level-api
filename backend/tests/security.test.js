import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';

describe('CORS', () => {
  it('allows the local Vite origins by default', async () => {
    const res = await request(buildApp({ env: {} })).get('/stations').set('Origin', 'http://localhost:5173');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('allows only the origins in CORS_ORIGINS', async () => {
    const app = buildApp({ env: { CORS_ORIGINS: 'https://water.example.com, https://other.example.com' } });
    const ok = await request(app).get('/stations').set('Origin', 'https://other.example.com');
    expect(ok.headers['access-control-allow-origin']).toBe('https://other.example.com');

    const blocked = await request(app).get('/stations').set('Origin', 'https://evil.example.net');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('rate limiting', () => {
  it('refuses requests over RATE_LIMIT per minute with 429 and a JSON error', async () => {
    const app = buildApp({ env: { RATE_LIMIT: '2' } });
    expect((await request(app).get('/stations')).status).toBe(200);
    expect((await request(app).get('/locations')).status).toBe(200);
    const res = await request(app).get('/stations');
    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/too many requests/);
    expect(res.headers.ratelimit).toBeDefined();
  });

  it('never limits /health', async () => {
    const app = buildApp({ env: { RATE_LIMIT: '1' } });
    for (let i = 0; i < 3; i++) expect((await request(app).get('/health')).status).toBe(200);
  });

  it('can be turned off with RATE_LIMIT=0', async () => {
    const app = buildApp({ env: { RATE_LIMIT: '0' } });
    for (let i = 0; i < 3; i++) expect((await request(app).get('/stations')).status).toBe(200);
  });

  it('rejects a bad RATE_LIMIT', () => {
    expect(() => buildApp({ env: { RATE_LIMIT: 'lots' } })).toThrow(/RATE_LIMIT/);
  });
});
