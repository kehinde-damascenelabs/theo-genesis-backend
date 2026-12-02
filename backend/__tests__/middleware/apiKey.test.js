import { vi, describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../config/env.js', () => ({
  default: { apiKeys: ['key-one-abcdef', 'key-two-ghijkl'] },
}));

import apiKeyMiddleware from '../../middleware/apiKey.js';

const app = express();
app.get('/x', apiKeyMiddleware, (req, res) => res.json({ ok: true }));

describe('apiKeyMiddleware', () => {
  it('accepts each configured key exactly', async () => {
    expect((await request(app).get('/x').set('x-api-key', 'key-one-abcdef')).status).toBe(200);
    expect((await request(app).get('/x').set('x-api-key', 'key-two-ghijkl')).status).toBe(200);
  });

  it('rejects missing and wrong keys', async () => {
    expect((await request(app).get('/x')).status).toBe(403);
    expect((await request(app).get('/x').set('x-api-key', 'nope')).status).toBe(403);
  });

  it('rejects substrings of a configured key (the old String.includes bypass)', async () => {
    for (const k of ['k', 'key', 'one', 'abcdef', 'key-one', 'key-one-abcdef,key-two-ghijkl']) {
      expect((await request(app).get('/x').set('x-api-key', k)).status).toBe(403);
    }
  });
});
