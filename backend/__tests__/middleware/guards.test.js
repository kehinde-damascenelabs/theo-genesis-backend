import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  requireAllowedOrigin,
  dailyMintCap,
  resetDailyMintCap,
} from '../../middleware/guards.js';
import { getAllowedOrigins } from '../../config/origins.js';

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const makeApp = (...mw) => {
  const app = express();
  app.get('/x', ...mw, (req, res) => res.json({ ok: true }));
  return app;
};

describe('getAllowedOrigins', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('allows only the local frontend outside production', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.F_LOCAL_HOST_PORT;
    expect(getAllowedOrigins()).toEqual(['http://localhost:3001']);
  });

  it('reads production origins from CORS_ALLOWED_ORIGINS, trimming slashes', () => {
    process.env.NODE_ENV = 'production';
    process.env.CORS_ALLOWED_ORIGINS = 'https://a.vercel.app/, https://b.example.com';
    expect(getAllowedOrigins()).toEqual([
      'https://a.vercel.app',
      'https://b.example.com',
      'http://localhost:3001',
    ]);
  });
});

describe('requireAllowedOrigin', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.com';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('lets the allowed origin through', async () => {
    const res = await request(makeApp(requireAllowedOrigin))
      .get('/x')
      .set('Origin', 'https://app.example.com');
    expect(res.status).toBe(200);
  });

  it('rejects other origins and requests with no Origin in production', async () => {
    const app = makeApp(requireAllowedOrigin);
    expect((await request(app).get('/x').set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await request(app).get('/x')).status).toBe(403);
  });

  it('does nothing outside production', async () => {
    process.env.NODE_ENV = 'test';
    expect((await request(makeApp(requireAllowedOrigin)).get('/x')).status).toBe(200);
  });
});

describe('dailyMintCap', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    resetDailyMintCap();
    process.env.REALTIME_DAILY_MINT_LIMIT = '2';
  });
  afterEach(() => {
    process.env = { ...saved };
    resetDailyMintCap();
  });

  it('allows up to the limit then returns 429', async () => {
    const app = makeApp(dailyMintCap);
    expect((await request(app).get('/x')).status).toBe(200);
    expect((await request(app).get('/x')).status).toBe(200);
    const blocked = await request(app).get('/x');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/daily limit/i);
  });
});
