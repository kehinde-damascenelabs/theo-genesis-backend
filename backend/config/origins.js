/**
 * Which browser origins may call this API.
 *
 * Kept free of imports (and of the required-env-var check in env.js) so that
 * routes and tests can use it on their own. Read lazily, so values loaded from
 * .env or the hosting platform are honoured.
 *
 * Production: CORS_ALLOWED_ORIGINS (comma-separated, e.g. your Vercel URL),
 * plus http://localhost:3001 for local development against a deployed backend.
 * Otherwise: only the local frontend port.
 */
export function getAllowedOrigins() {
  if (process.env.NODE_ENV === 'production') {
    const configured = (process.env.CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((o) => o.trim().replace(/\/$/, ''))
      .filter(Boolean);
    return [...configured, 'http://localhost:3001'];
  }
  return [`http://localhost:${process.env.F_LOCAL_HOST_PORT || 3001}`];
}
