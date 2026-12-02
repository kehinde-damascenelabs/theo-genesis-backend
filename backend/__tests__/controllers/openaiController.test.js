import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createSession,
  getEphemeralKey,
  recordUsage,
  getUsageSummary,
} from '../../controllers/openaiController.js';
import { ApiError } from '../../middleware/errorHandler.js';
import logger from '../../utils/logger.js';
import usageTracker from '../../services/usageTracker.js';

// Mock fetch globally
global.fetch = vi.fn();

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../config/env.js', () => ({
  default: { openAIKey: 'mock-openai-key', environment: 'test', apiKeys: 'mock-api-key' },
}));

vi.mock('../../utils/agentPrompt.js', () => ({ agentPrompt: 'Test agent prompt' }));

const okSecret = (overrides = {}) => ({
  ok: true,
  json: vi.fn().mockResolvedValue({
    value: 'ek_mock',
    expires_at: 1796155762,
    session: { model: 'gpt-realtime-2.1-mini' },
    ...overrides,
  }),
});

describe('OpenAI Controller', () => {
  let req;
  let res;
  let next;

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.OPENAI_REALTIME_MODEL;
    req = {};
    res = { json: vi.fn() };
    next = vi.fn();
    global.fetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENAI_REALTIME_MODEL;
  });

  describe('createSession', () => {
    it('mints a GA client secret using the centralized model config', async () => {
      global.fetch.mockResolvedValue(okSecret());

      await createSession(req, res, next);

      expect(global.fetch).toHaveBeenCalledWith(
        'https://api.openai.com/v1/realtime/client_secrets',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer mock-openai-key',
            'Content-Type': 'application/json',
          }),
        })
      );

      const body = JSON.parse(global.fetch.mock.calls[0][1].body);
      expect(body.session.type).toBe('realtime');
      expect(body.session.model).toBe('gpt-realtime-2.1-mini');
      expect(body.session.instructions).toBe('Test agent prompt');
      expect(body.session.audio.output.voice).toBe('ash');
      expect(body.session.audio.input.turn_detection.type).toBe('server_vad');
      expect(body.session.audio.input.transcription.model).toBe('gpt-4o-mini-transcribe');
      expect(body.expires_after).toEqual({ anchor: 'created_at', seconds: 60 });
      // Retired beta fields must not come back.
      expect(body.model).toBeUndefined();
      expect(body.voice).toBeUndefined();

      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ value: 'ek_mock' }));
      expect(next).not.toHaveBeenCalled();
    });

    it('honours OPENAI_REALTIME_MODEL so upgrades need one setting', async () => {
      process.env.OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1';
      global.fetch.mockResolvedValue(okSecret());

      await createSession(req, res, next);

      const body = JSON.parse(global.fetch.mock.calls[0][1].body);
      expect(body.session.model).toBe('gpt-realtime-2.1');
    });

    it('explains a rejected server API key (401) without leaking the key', async () => {
      global.fetch.mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: vi.fn().mockResolvedValue({ error: { message: 'Incorrect API key provided' } }),
      });

      await createSession(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(ApiError);
      expect(err.message).toContain('OPENAI_API_KEY');
      expect(err.message).not.toContain('mock-openai-key');
      expect(err.statusCode).toBe(502);
    });

    it('passes OpenAI quota / rate-limit errors through as 429', async () => {
      global.fetch.mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        json: vi.fn().mockResolvedValue({ error: { message: 'You exceeded your quota' } }),
      });

      await createSession(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(429);
      expect(err.message).toContain('You exceeded your quota');
    });

    it('surfaces OpenAI 404/400 detail (e.g. model not available)', async () => {
      global.fetch.mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: vi.fn().mockResolvedValue({ error: { message: 'The model does not exist' } }),
      });

      await createSession(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(ApiError);
      expect(err.message).toContain('404');
      expect(err.message).toContain('The model does not exist');
    });

    it('handles non-JSON error bodies', async () => {
      global.fetch.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
      });

      await createSession(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(ApiError));
      expect(next.mock.calls[0][0].message).toContain('Internal Server Error');
    });

    it('reports network failures as 503 with a useful message', async () => {
      global.fetch.mockRejectedValue(new Error('getaddrinfo ENOTFOUND api.openai.com'));

      await createSession(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(ApiError);
      expect(err.statusCode).toBe(503);
      expect(err.message).toContain('Could not reach OpenAI');
    });
  });

  describe('getEphemeralKey', () => {
    it('returns only browser-safe fields and calls OpenAI directly (no self-HTTP hop)', async () => {
      global.fetch.mockResolvedValue(okSecret());

      await getEphemeralKey(req, res, next);

      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/realtime/client_secrets');
      const payload = res.json.mock.calls[0][0];
      expect(payload).toEqual({
        ephemeralKey: 'ek_mock',
        expiresAt: 1796155762,
        model: 'gpt-realtime-2.1-mini',
        idleTimeoutMs: 120000,
        maxSessionMs: 900000,
      });
      expect(JSON.stringify(payload)).not.toContain('mock-openai-key');
      expect(next).not.toHaveBeenCalled();
    });

    it('fails clearly when OpenAI omits the ephemeral key', async () => {
      global.fetch.mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({}) });

      await getEphemeralKey(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(ApiError);
      expect(err.message).toContain('ephemeral key');
      expect(res.json).not.toHaveBeenCalled();
    });

    it('propagates upstream errors', async () => {
      global.fetch.mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: vi.fn().mockResolvedValue({}),
      });

      await getEphemeralKey(req, res, next);

      expect(next.mock.calls[0][0]).toBeInstanceOf(ApiError);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('usage reporting', () => {
    beforeEach(() => usageTracker.reset());

    it('records a usage block and returns an estimated cost', () => {
      req = {
        body: {
          model: 'gpt-realtime-2.1-mini',
          usage: {
            total_tokens: 2000,
            input_tokens: 1000,
            output_tokens: 1000,
            input_token_details: { audio_tokens: 1000, text_tokens: 0 },
            output_token_details: { audio_tokens: 1000, text_tokens: 0 },
          },
        },
      };

      recordUsage(req, res, next);

      // 1000 audio-in @ $10/M + 1000 audio-out @ $20/M = $0.03
      expect(res.json).toHaveBeenCalledWith({
        estimatedCostUsd: 0.03,
        totalEstimatedCostUsd: 0.03,
      });
      getUsageSummary(req, res);
      expect(res.json.mock.calls[1][0].totals.responses).toBe(1);
    });

    it('rejects a body with no usage', () => {
      req = { body: {} };
      recordUsage(req, res, next);
      expect(next.mock.calls[0][0].statusCode).toBe(400);
    });
  });
});
