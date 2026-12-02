/**
 * Abuse guards for a public, login-free demo backend.
 *
 * These raise the cost of abuse and cap the worst case; they are NOT user
 * authentication. A determined attacker can forge an Origin header from a script.
 */
import { getAllowedOrigins } from '../config/origins.js';
import { getRealtimeSettings } from '../config/realtime.js';
import logger from '../utils/logger.js';

/**
 * In production, only requests that name an allowed browser Origin get through.
 * Browsers always send Origin on cross-origin fetches, so the real frontend is
 * unaffected, while casual curl/bot traffic and other websites are rejected.
 * Outside production it does nothing, so local development and tests are easy.
 */
export function requireAllowedOrigin(req, res, next) {
  if (process.env.NODE_ENV !== 'production') return next();
  const origin = req.headers.origin;
  if (origin && getAllowedOrigins().includes(origin)) return next();
  logger.warn('Rejected request without an allowed Origin', { path: req.path });
  return res.status(403).json({ error: 'Forbidden: origin not allowed' });
}

let dayKey = null;
let mintedToday = 0;

/**
 * Global ceiling on voice sessions started per UTC day, across all users. This
 * is the hard bound on spend if everything else is bypassed:
 * REALTIME_DAILY_MINT_LIMIT x REALTIME_MAX_SESSION_MS x the per-minute rate.
 * Counts in memory, so it resets when the server restarts.
 */
export function dailyMintCap(req, res, next) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dayKey) {
    dayKey = today;
    mintedToday = 0;
  }
  const limit = getRealtimeSettings().dailyMintLimit;
  if (mintedToday >= limit) {
    logger.warn('Daily voice session limit reached', { limit });
    return res.status(429).json({
      error: 'The daily limit of voice sessions has been reached. Please try again tomorrow.',
    });
  }
  mintedToday += 1;
  return next();
}

/** Test helper. */
export function resetDailyMintCap() {
  dayKey = null;
  mintedToday = 0;
}
