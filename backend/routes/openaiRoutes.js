/**
 * OpenAI routes
 * Defines all endpoints related to OpenAI functionality
 */
import express from 'express';
import rateLimit from 'express-rate-limit';
import { getRealtimeSettings } from '../config/realtime.js';
import {
  createSession,
  getEphemeralKey,
  recordUsage,
  getUsageSummary,
} from '../controllers/openaiController.js';
import apiKeyMiddleware from '../middleware/apiKey.js';
import { dailyMintCap } from '../middleware/guards.js';

const router = express.Router();

// Every minted ephemeral key can start a billable Realtime session, so minting
// gets its own, stricter per-IP cap on top of the global limiter.
const mintLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: () => getRealtimeSettings().mintRateLimitPerMinute,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many voice sessions started from this IP. Please wait a minute.' },
  skip: () => process.env.NODE_ENV === 'test',
});

/**
 * @api {get} /session Create a session with OpenAI
 * @apiHeader {String} x-api-key API key for authentication
 * @apiSuccess {Object} session OpenAI client_secrets response ({ value, expires_at, session })
 */
router.get('/session', apiKeyMiddleware, mintLimiter, dailyMintCap, createSession);

/**
 * @api {get} /getEKey Get an ephemeral key
 * @apiSuccess {Object} body { ephemeralKey, expiresAt, model, idleTimeoutMs, maxSessionMs }
 */
router.get('/getEKey', mintLimiter, dailyMintCap, getEphemeralKey);

/** Token usage reporting / cost estimate (no secrets, no audio). */
router.post('/realtime/usage', recordUsage);
router.get('/realtime/usage', getUsageSummary);

export default router;
