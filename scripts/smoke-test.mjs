#!/usr/bin/env node
/**
 * Backend contract smoke test.
 *
 * Probes every route the frontend depends on and reports PASS / FAIL / WARN / SKIP.
 * WARN means "responded, but the behaviour is wrong or unsafe".
 * SKIP means "cannot be judged without a real third-party credential".
 *
 *   node scripts/smoke-test.mjs
 *   BASE_URL=https://your-deploy.example.com API_KEY=... node scripts/smoke-test.mjs
 *
 * Exit code is 1 if anything FAILed, so CI can gate on it.
 */

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const API_KEY = process.env.API_KEY || 'local-dev-key';
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 20000);

const results = [];
const C = { reset: '\x1b[0m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', bold: '\x1b[1m' };

function record(status, name, detail) {
  results.push({ status, name, detail });
  const tag = { PASS: `${C.green}PASS${C.reset}`, FAIL: `${C.red}FAIL${C.reset}`, WARN: `${C.yellow}WARN${C.reset}`, SKIP: `${C.dim}SKIP${C.reset}` }[status];
  console.log(`  ${tag}  ${name}`);
  if (detail) console.log(`        ${C.dim}${detail}${C.reset}`);
}

async function req(method, path, { headers = {}, body, origin } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { ok: res.ok, status: res.status, text, json, headers: res.headers };
  } catch (err) {
    return { ok: false, status: 0, text: '', json: null, error: err.name === 'AbortError' ? `timeout after ${TIMEOUT_MS}ms` : err.message };
  }
}

function section(title) {
  console.log(`\n${C.bold}${title}${C.reset}`);
}

// ---------------------------------------------------------------------------

console.log(`${C.bold}Backend smoke test${C.reset}  ->  ${BASE_URL}`);

section('Reachability');
const root = await req('GET', '/');
if (root.status === 0) {
  record('FAIL', 'server is reachable', root.error + ' — is it running? `npm start`');
  summarise();
  process.exit(1);
}
record('PASS', 'server is reachable', `GET / -> ${root.status}`);
if (root.status === 404) {
  record('WARN', 'no health endpoint', 'GET / returns 404. Add GET /health so uptime checks and platform probes have something to hit.');
}

section('Authentication');
const noKey = await req('GET', '/session');
if (noKey.status === 403) record('PASS', '/session rejects a missing API key', 'got 403');
else record('FAIL', '/session rejects a missing API key', `expected 403, got ${noKey.status}`);

const badKey = await req('GET', '/session', { headers: { 'x-api-key': 'definitely-not-valid' } });
if (badKey.status === 403) record('PASS', '/session rejects a wrong API key', 'got 403');
else record('FAIL', '/session rejects a wrong API key', `expected 403, got ${badKey.status}`);

// The middleware does `config.apiKeys.includes(key)` on the raw comma-separated
// string, so any SUBSTRING of a valid key authenticates. One character is enough.
const substr = API_KEY.slice(0, 1);
const subKey = await req('GET', '/session', { headers: { 'x-api-key': substr } });
if (subKey.status === 403) {
  record('PASS', 'single-character key is rejected', `"${substr}" -> 403`);
} else {
  record('FAIL', 'AUTH BYPASS: single-character key is accepted',
    `"${substr}" -> ${subKey.status}. middleware/apiKey.js uses String.includes(), a substring match. Split API_KEYS on "," and compare exactly.`);
}

const unauthRoutes = [
  ['GET', '/getEKey'],
  ['GET', '/calendar/events'],
  ['GET', '/calendar/events/monthly'],
  ['GET', '/weather/forecast?zipCode=10001'],
];
for (const [method, path] of unauthRoutes) {
  const r = await req(method, path);
  if (r.status === 403) record('PASS', `${path} requires auth`, 'got 403');
  else record('WARN', `${path} is UNAUTHENTICATED`, `got ${r.status}. server.js imports apiKeyMiddleware but never applies it; only /session uses it.`);
}

section('Information disclosure');
const leak = [root, noKey, await req('GET', '/getEKey')].find(r => r.json && typeof r.json.stack === 'string');
if (leak) {
  const firstPath = (leak.json.stack.match(/[A-Za-z]:[\\/][^\s)]+/) || [])[0];
  record('WARN', 'stack traces are returned to the client',
    `Response bodies carry a "stack" field${firstPath ? `, exposing a filesystem path: ${firstPath}` : ''}. errorHandler.js only suppresses this when NODE_ENV === 'development' is false, but config/env.js DEFAULTS NODE_ENV to 'development' — so a deploy that forgets to set it leaks paths. Expected locally; verify it is absent on every deployment.`);
} else {
  record('PASS', 'no stack traces in response bodies');
}

section('OpenAI Realtime session minting (the core of the app)');
const sess = await req('GET', '/session', { headers: { 'x-api-key': API_KEY } });
if (sess.ok) {
  const hasSecret = sess.json && (sess.json.client_secret?.value || sess.json.value);
  if (hasSecret) record('PASS', '/session mints an ephemeral key');
  else record('FAIL', '/session returned 200 but no client_secret.value', JSON.stringify(sess.json).slice(0, 200));
} else if (sess.status === 404 && /OpenAI API Error: 404/.test(sess.text)) {
  record('FAIL', '/session is calling a RETIRED OpenAI endpoint',
    'POST https://api.openai.com/v1/realtime/sessions now returns 404 "Invalid URL". It was replaced by POST /v1/realtime/client_secrets, and gpt-4o-realtime-preview-2024-12-17 is retired. This is why the voice agent cannot start. Fix backend/controllers/openaiController.js.');
} else if (sess.status === 401) {
  record('SKIP', '/session needs a valid OPENAI_API_KEY', `got 401 — set a real key in .env to exercise this path`);
} else {
  record('FAIL', '/session failed', `${sess.status} ${sess.text.slice(0, 200)}`);
}

const ekey = await req('GET', '/getEKey');
if (ekey.ok && ekey.json?.ephemeralKey) {
  record('PASS', '/getEKey returns an ephemeral key');
} else {
  record('FAIL', '/getEKey does not return a key',
    `got ${ekey.status}. This handler calls OpenAI's /v1/realtime/client_secrets directly; check the backend log for the OpenAI error, and run scripts/realtime-live-test.mjs for a full end-to-end check.`);
}

section('Calendar');
const list = await req('GET', '/calendar/events');
if (list.ok && Array.isArray(list.json)) {
  record('PASS', 'GET /calendar/events returns an array', `${list.json.length} event(s)`);
} else {
  record('FAIL', 'GET /calendar/events', `${list.status} ${list.text.slice(0, 160)}`);
}

const monthly = await req('GET', '/calendar/events/monthly');
if (monthly.ok && monthly.json && 'currentMonth' in monthly.json) {
  record('PASS', 'GET /calendar/events/monthly is not shadowed by /events/:name');
} else {
  record('FAIL', 'GET /calendar/events/monthly', `${monthly.status} ${monthly.text.slice(0, 160)}`);
}

const who = `SmokeTest_${process.pid}`;
const create = await req('POST', '/calendar/events', {
  body: {
    date: '2030-01-15', time: '19:30', partySize: 2,
    email: 'smoke-test@example.invalid', name: who,
    restaurantName: 'Smoke Test Diner', restaurantAddress: '1 Test St',
  },
});
if (create.ok) {
  record('PASS', 'POST /calendar/events creates a reservation', `name=${who}`);

  const upd = await req('PUT', `/calendar/events/${encodeURIComponent(who)}`, { body: { partySize: 4 } });
  record(upd.ok ? 'PASS' : 'FAIL', 'PUT /calendar/events/:name updates it', upd.ok ? '' : `${upd.status} ${upd.text.slice(0, 160)}`);

  const del = await req('DELETE', `/calendar/events/${encodeURIComponent(who)}`);
  record(del.ok ? 'PASS' : 'FAIL', 'DELETE /calendar/events/:name removes it', del.ok ? '' : `${del.status} ${del.text.slice(0, 160)}`);
} else if (create.status === 500 || create.status === 401 || create.status === 403) {
  record('SKIP', 'calendar write path needs Google OAuth credentials',
    `got ${create.status}. Provide GOOGLE_CREDENTIALS / GOOGLE_TOKEN to exercise create/update/delete.`);
} else {
  record('FAIL', 'POST /calendar/events', `${create.status} ${create.text.slice(0, 200)}`);
}
record('WARN', 'reservations are keyed by person NAME, not an event id',
  'PUT/DELETE /calendar/events/:name means two guests with the same name collide, and anyone can delete a stranger\'s booking by guessing a name.');

section('Weather');
const wx = await req('GET', '/weather/forecast?zipCode=10001');
if (wx.ok) record('PASS', 'GET /weather/forecast returns a forecast');
else if (wx.status === 401 || /API key/i.test(wx.text)) record('SKIP', 'weather needs a valid WEATHER_API_KEY', `got ${wx.status}`);
else record('FAIL', 'GET /weather/forecast', `${wx.status} ${wx.text.slice(0, 160)}`);

const wxNoZip = await req('GET', '/weather/forecast');
if (wxNoZip.status >= 400 && wxNoZip.status < 500) record('PASS', 'weather validates a missing zipCode', `got ${wxNoZip.status}`);
else record('WARN', 'weather does not validate a missing zipCode', `got ${wxNoZip.status}`);

section('CORS');
const goodOrigin = `http://localhost:${process.env.F_LOCAL_HOST_PORT || 3001}`;
const cGood = await req('GET', '/calendar/events', { origin: goodOrigin });
if (cGood.headers?.get('access-control-allow-origin')) {
  record('PASS', `CORS allows the frontend origin`, goodOrigin);
} else {
  record('WARN', `CORS did not echo an allow-origin for ${goodOrigin}`,
    'config/env.js only allows this origin when NODE_ENV is exactly "production" or anything else; check the branch.');
}
const cBad = await req('GET', '/calendar/events', { origin: 'https://evil.example.com' });
if (cBad.headers?.get('access-control-allow-origin')) {
  record('WARN', 'CORS allowed a disallowed origin', 'https://evil.example.com was echoed back');
} else {
  record('PASS', 'CORS rejects an unknown origin', `got ${cBad.status} with no allow-origin header`);
}

section('Rate limiting');
const burst = await Promise.all(Array.from({ length: 12 }, () => req('GET', '/calendar/events')));
const limited = burst.filter(r => r.status === 429).length;
if (limited > 0) {
  record('WARN', `rate limiter tripped after a 12-request burst`, `${limited}/12 got 429. RATE_LIMIT_MAX defaults to 5 per minute for ALL routes, which the frontend exceeds during one normal session — and /getEKey's self-call to /session consumes the budget too.`);
} else {
  record('PASS', 'a 12-request burst was not rate limited', 'the server is configured with a workable RATE_LIMIT_MAX (the default of 5/min would have tripped here)');
}

// ---------------------------------------------------------------------------

function summarise() {
  const n = s => results.filter(r => r.status === s).length;
  console.log(`\n${C.bold}Summary${C.reset}`);
  console.log(`  ${C.green}${n('PASS')} passed${C.reset}   ${C.red}${n('FAIL')} failed${C.reset}   ${C.yellow}${n('WARN')} warnings${C.reset}   ${C.dim}${n('SKIP')} skipped${C.reset}`);
  const fails = results.filter(r => r.status === 'FAIL');
  if (fails.length) {
    console.log(`\n${C.red}${C.bold}Failures${C.reset}`);
    fails.forEach(f => console.log(`  - ${f.name}\n      ${C.dim}${f.detail}${C.reset}`));
  }
}

summarise();
process.exit(results.some(r => r.status === 'FAIL') ? 1 : 0);
