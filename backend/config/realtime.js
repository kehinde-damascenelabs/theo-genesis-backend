/**
 * Single source of truth for the OpenAI Realtime (speech-to-speech) setup.
 *
 * To move to a different model, change OPENAI_REALTIME_MODEL in .env (or the
 * DEFAULT_MODEL below). Nothing else in either repository names a model: the
 * browser never picks one, because the model is baked into the short-lived
 * ephemeral key this backend mints (see openaiController.js).
 *
 * Pricing source: https://developers.openai.com/api/docs/pricing (verified
 * 2026-12-01). Prices are USD per 1,000,000 tokens. They are only used to
 * ESTIMATE cost from the `usage` object OpenAI returns with each response; the
 * OpenAI dashboard is the billing source of truth.
 */

export const DEFAULT_MODEL = 'gpt-realtime-2.1-mini';

export const PRICING_PER_MILLION_TOKENS = {
  'gpt-realtime-2.1-mini': {
    text: { input: 0.6, cachedInput: 0.06, output: 2.4 },
    audio: { input: 10, cachedInput: 0.3, output: 20 },
  },
  'gpt-realtime-2.1': {
    text: { input: 4, cachedInput: 0.4, output: 24 },
    audio: { input: 32, cachedInput: 0.4, output: 64 },
  },
  'gpt-realtime-mini': {
    text: { input: 0.6, cachedInput: 0.06, output: 2.4 },
    audio: { input: 10, cachedInput: 0.3, output: 20 },
  },
  'gpt-realtime': {
    text: { input: 4, cachedInput: 0.4, output: 16 },
    audio: { input: 32, cachedInput: 0.4, output: 64 },
  },
};

/** Transcription of the caller's speech is billed separately from the model. */
export const TRANSCRIPTION_PRICE_PER_MINUTE = {
  'gpt-4o-mini-transcribe': 0.003,
  'gpt-4o-transcribe': 0.006,
  'whisper-1': 0.006,
};

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Read lazily so tests (and .env changes at boot) are always honoured. */
export function getRealtimeSettings() {
  return {
    model: process.env.OPENAI_REALTIME_MODEL || DEFAULT_MODEL,
    voice: process.env.OPENAI_REALTIME_VOICE || 'ash',
    transcriptionModel:
      process.env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-4o-mini-transcribe',
    // Ephemeral key must be USED within this window; it is not a session cap.
    clientSecretTtlSeconds: intFromEnv('REALTIME_CLIENT_SECRET_TTL_SECONDS', 60),
    // Enforced by the browser client: hang up after this long with no speech.
    idleTimeoutMs: intFromEnv('REALTIME_IDLE_TIMEOUT_MS', 2 * 60 * 1000),
    // Enforced by the browser client: hard ceiling on one conversation.
    maxSessionMs: intFromEnv('REALTIME_MAX_SESSION_MS', 15 * 60 * 1000),
    // Browser-side cap on how many ephemeral keys one IP may mint per minute.
    mintRateLimitPerMinute: intFromEnv('REALTIME_MINT_RATE_LIMIT', 10),
    // Server-side cap on voice sessions started per UTC day, across everyone.
    dailyMintLimit: intFromEnv('REALTIME_DAILY_MINT_LIMIT', 150),
  };
}

/**
 * Body for POST /v1/realtime/client_secrets (GA shape).
 * Tools and the demo script (`instructions`) are sent by the browser with a
 * session.update after connecting, so that they can stay next to the UI code.
 */
export function buildClientSecretRequest(instructions) {
  const s = getRealtimeSettings();
  return {
    expires_after: { anchor: 'created_at', seconds: s.clientSecretTtlSeconds },
    session: {
      type: 'realtime',
      model: s.model,
      ...(instructions ? { instructions } : {}),
      audio: {
        input: {
          transcription: { model: s.transcriptionModel },
          turn_detection: {
            type: 'server_vad',
            threshold: 0.75,
            prefix_padding_ms: 300,
            silence_duration_ms: 1000,
            create_response: true,
            interrupt_response: true,
          },
        },
        output: { voice: s.voice },
      },
    },
  };
}
