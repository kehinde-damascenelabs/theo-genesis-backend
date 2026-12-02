/**
 * OpenAI controller: mints short-lived Realtime credentials for the browser.
 *
 * The permanent OPENAI_API_KEY never leaves this process. The browser gets an
 * ephemeral key (`ek_...`) that expires after REALTIME_CLIENT_SECRET_TTL_SECONDS
 * and is bound to the model/voice/VAD settings chosen in config/realtime.js.
 */
import { ApiError } from '../middleware/errorHandler.js';
import logger from '../utils/logger.js';
import config from '../config/env.js';
import { buildClientSecretRequest, getRealtimeSettings } from '../config/realtime.js';
import usageTracker from '../services/usageTracker.js';

// Baseline script baked into the minted session. The browser sends its own
// (demo-specific) instructions with a session.update right after connecting.
import { agentPrompt } from '../utils/agentPrompt.js';

const CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';

/**
 * Ask OpenAI for an ephemeral client secret. Throws ApiError with a message a
 * person can act on (the raw OpenAI error text is not secret).
 */
export async function requestClientSecret() {
  let response;
  try {
    response = await fetch(CLIENT_SECRETS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.openAIKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildClientSecretRequest(agentPrompt)),
    });
  } catch (networkError) {
    logger.error('Could not reach OpenAI', { error: networkError.message });
    throw new ApiError(
      `Could not reach OpenAI to start a voice session (${networkError.message}). Check the server's internet connection.`,
      503
    );
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const detail = errorData?.error?.message || response.statusText;
    logger.error('OpenAI API error', {
      status: response.status,
      statusText: response.statusText,
      data: errorData,
    });

    if (response.status === 401) {
      throw new ApiError(
        'OpenAI rejected the server API key (401). Check OPENAI_API_KEY in the backend .env.',
        502
      );
    }
    if (response.status === 429) {
      throw new ApiError(`OpenAI rate limit or quota reached: ${detail}`, 429);
    }
    throw new ApiError(
      `OpenAI could not create a Realtime session (${response.status}): ${detail}`,
      502
    );
  }

  const data = await response.json();
  if (!data?.value) {
    logger.error('Ephemeral key missing from OpenAI response');
    throw new ApiError('OpenAI response did not include an ephemeral key', 502);
  }
  return data;
}

/**
 * GET /session  (requires x-api-key)
 * Returns OpenAI's raw client_secrets response: { value, expires_at, session }.
 */
export async function createSession(req, res, next) {
  try {
    logger.info('Creating new OpenAI Realtime session');
    const data = await requestClientSecret();
    logger.info('OpenAI session created successfully', {
      model: data.session?.model,
    });
    res.json(data);
  } catch (error) {
    logger.error('Failed to create OpenAI session', { error: error.message });
    next(error);
  }
}

/**
 * GET /getEKey  (what the frontend calls)
 * Returns only what the browser needs. Never includes the permanent key.
 */
export async function getEphemeralKey(req, res, next) {
  try {
    logger.info('Fetching ephemeral key');
    const data = await requestClientSecret();
    const settings = getRealtimeSettings();

    logger.info('Ephemeral key fetched successfully', {
      model: data.session?.model || settings.model,
    });
    res.json({
      ephemeralKey: data.value,
      expiresAt: data.expires_at,
      model: data.session?.model || settings.model,
      idleTimeoutMs: settings.idleTimeoutMs,
      maxSessionMs: settings.maxSessionMs,
    });
  } catch (error) {
    logger.error('Error fetching ephemeral key', { error: error.message });
    next(error);
  }
}

/**
 * POST /realtime/usage
 * The browser reports the `usage` block of each response.done event so cost
 * can be monitored. Contains token counts only: no audio, text or credentials.
 */
export function recordUsage(req, res, next) {
  try {
    const { usage, model } = req.body || {};
    const result = usageTracker.record(usage, model || getRealtimeSettings().model);
    if (!result) {
      return next(new ApiError('Body must include a usage object with token counts', 400));
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
}

/** GET /realtime/usage - running totals since the server started. */
export function getUsageSummary(req, res) {
  res.json(usageTracker.summary());
}
