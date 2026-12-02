# Theo Genesis — Backend

Express backend for [theo-genesis-frontend](https://github.com/kehinde-damascenelabs/theo-genesis-frontend), a
browser-based voice agent prototype for restaurant scheduling. This service mints OpenAI Realtime API session
credentials and exposes the calendar, weather, and audio-archiving tools the agent calls during a conversation.

This was an early, pre-company prototype exploring what became [Theo](https://github.com/kehinde-damascenelabs),
Damascene Labs' AI voice platform. It predates the company and is not under active development — kept public as a
reference for the WebRTC + OpenAI Realtime integration pattern it implements.

## Architecture

The frontend never talks to OpenAI directly with a long-lived secret. Instead:

1. Browser calls `GET /getEKey` on this server.
2. This server calls OpenAI's Realtime API with the server-side `OPENAI_API_KEY` and gets back a short-lived
   ephemeral key.
3. The browser uses that ephemeral key to negotiate a WebRTC session straight to OpenAI — audio never round-trips
   through this backend.
4. During the call, OpenAI issues tool calls (check the weather, book a table) back to the browser, which forwards
   them to this backend's `/calendar` and `/weather` routes.

```
Browser  --GET /getEKey-->  This backend  --POST /v1/realtime/client_secrets-->  OpenAI
Browser  <--ephemeral key-------------------------------------------------------
Browser  ===================== WebRTC (audio) =====================>  OpenAI
Browser  --tool call (book table, check weather)-->  This backend  --> Google Calendar / weather API
```

## Routes

| Route | Purpose | Auth |
|---|---|---|
| `GET /session` | Mint an OpenAI Realtime session | `x-api-key` |
| `GET /getEKey` | Mint an ephemeral key plus the model name and idle/max-duration limits (what the frontend actually calls). Rate limited per IP. | none |
| `POST /realtime/usage` | Frontend reports the token `usage` of each AI response; returns an estimated dollar cost | none |
| `GET /realtime/usage` | Running token and cost totals since the server started (counts only, no audio or text) | none |
| `GET /calendar/events` | List reservations | none |
| `POST /calendar/events` | Create a reservation | none |
| `PUT /calendar/events/:name` | Update a reservation, keyed by guest name | none |
| `DELETE /calendar/events/:name` | Cancel a reservation, keyed by guest name | none |
| `GET /calendar/events/monthly` | Prev/current/next month buckets | none |
| `GET /weather/forecast?zipCode=` | Weather lookup | none |
| `POST /audio/save-audio-transcript` | Archive a session recording to S3 | none |

Only `/session` currently checks the API key. This is a known gap — see **Known issues** below.

## Voice model and configuration

All voice settings live in one file, [`backend/config/realtime.js`](backend/config/realtime.js), and can be
overridden in `.env` (see `.env.example`). Nothing else in either repository names a model: the browser receives an
ephemeral key that is already tied to the model chosen here.

| Setting | Default | Notes |
|---|---|---|
| `OPENAI_REALTIME_MODEL` | `gpt-realtime-2.1-mini` | Native speech-to-speech. Replaces the retired `gpt-4o-realtime-preview-2024-12-17`. |
| `OPENAI_REALTIME_VOICE` | `ash` | Same voice as before. |
| `OPENAI_TRANSCRIPTION_MODEL` | `gpt-4o-mini-transcribe` | Text of what the caller said (shown in the transcript panel). Half the price of the old `whisper-1`. |
| `REALTIME_IDLE_TIMEOUT_MS` | `120000` | The browser hangs up after this long with no speech. |
| `REALTIME_MAX_SESSION_MS` | `900000` | Hard cap of 15 minutes per conversation. |
| `REALTIME_CLIENT_SECRET_TTL_SECONDS` | `60` | How long a minted key can still be used to start a call. |
| `REALTIME_MINT_RATE_LIMIT` | `10` | Keys minted per IP per minute. |

**Changing the model:** set `OPENAI_REALTIME_MODEL` (or edit `DEFAULT_MODEL`) and restart. If you pick a model that is
not in `PRICING_PER_MILLION_TOKENS`, everything works but cost estimates show `null` until you add its prices.

Verified 2026-12-01 against <https://developers.openai.com/api/docs/pricing>: `gpt-realtime-2.1-mini` costs
$10 / $0.30 cached / $20 per 1M **audio** tokens (in / cached in / out) and $0.60 / $0.06 / $2.40 per 1M text tokens.
The previous model, `gpt-4o-realtime-preview`, is listed by OpenAI as shut down; it was $40 / $2.50 / $80 for audio.

### Estimated cost of a conversation

Measured with the browser end-to-end test (`E2E_SCENARIO=soak`, frontend repo): one continuous conversation,
about 9.75 minutes, 22 scripted turns, 28 AI responses, token usage as reported by OpenAI and priced with the table
above. The scripted AI is chatty (it speaks most of every minute), so treat these as a realistic upper range: a normal
call with pauses and short answers costs less because silence is not billed.

| Conversation length | Estimated cost | Basis |
|---|---|---|
| 1 minute | about $0.02 | measured ($0.023 at 63 s) |
| 5 minutes | about $0.11 | measured ($0.106 at 292 s) |
| 10 minutes | about $0.22 | measured ($0.216 at 585 s) |
| 60 minutes | about $1.4 to $1.8 | **extrapolated**, see below |

Assumptions: the cost is dominated by the AI's spoken output (about 20 tokens per second at $20 per million, so
$0.024 per minute of AI speech). Re-sending the growing conversation history made the second half of the measured run
cost only about 4% more than the first half (about 109 extra input tokens per response, roughly 92% of input billed at cached
prices). The 60-minute range projects that growth forward at 2.8 responses per minute, from the cached rate (low end)
up to `$0.30/M` for all history (high end). Prompt caching is best-effort: if it misses, input is billed at full price
and long calls cost more. Caller transcription is billed separately by OpenAI (about $0.003 per minute of caller speech
with `gpt-4o-mini-transcribe`) and is **not** in the numbers above. With the default 15-minute cap, a 60-minute figure
only applies if you raise `REALTIME_MAX_SESSION_MS`. The OpenAI dashboard remains the source of truth for billing.

**Savings:** audio is billed at $10/$20 per million tokens instead of $32/$64 on `gpt-realtime-2.1` (about 69% less)
and instead of $40/$80 on the retired preview model (about 75% less).

## Local setup

```bash
npm install
cp .env.example .env   # fill in real values — see comments in the file
npm start              # -> http://localhost:3000
```

The server throws on boot if `API_KEYS` or `OPENAI_API_KEY` is missing. Everything else in `.env.example` is
optional per-feature: without `WEATHER_API_KEY` the weather tool 401s, without `GOOGLE_CREDENTIALS`/`GOOGLE_TOKEN`
calendar writes 500, without the `AWS_*` vars audio archiving fails.

This backend must run alongside the frontend for anything end-to-end. See
[theo-genesis-frontend](https://github.com/kehinde-damascenelabs/theo-genesis-frontend)'s README for the paired
setup, and this repo's `scripts/smoke-test.mjs` for an automated pass over every route above.

## Testing

```bash
npm test                                                   # unit tests, no network, free
node --env-file=.env scripts/realtime-live-test.mjs        # LIVE check against OpenAI (a cent or two)
```

`npm test` mocks every outbound `fetch`, so on its own it can pass while the real OpenAI service has moved on (that is
exactly how the retired endpoint went unnoticed). **`scripts/realtime-live-test.mjs` is the check that matters.** With
the backend running, it mints a key through `/getEKey`, opens a real Realtime session, speaks two turns of synthetic
speech (generated with OpenAI TTS), and confirms OpenAI transcribed them and answered with audio, that usage is
reported, that a bad key is rejected with a clear error and that a nonexistent model is refused with a readable
message. The frontend repo's `npm run test:e2e` then proves the same thing through the real browser UI.
`scripts/smoke-test.mjs` still covers the non-voice routes.

## Known issues

- **Fixed 2026-12-01:** the voice agent could not start a conversation because `POST /v1/realtime/sessions` and the
  `gpt-4o-realtime-preview-2024-12-17` model had been retired by OpenAI (the endpoint returned `404 Invalid URL`).
  The backend now uses `POST /v1/realtime/client_secrets` with the GA request shape, and `/getEKey` calls OpenAI
  directly instead of calling this server's own `/session` over HTTP.
- **There is no user login.** The API-key check (`x-api-key`, exact match since 2026-12-02) protects only `/session`.
  The routes the browser itself calls (`/getEKey`, `/realtime/usage`, `/calendar/*`, `/weather/*`, `/audio/*`) cannot
  carry a secret, because anything in a browser bundle is public. They are protected by abuse limits instead:
  in production they accept only the origins listed in `CORS_ALLOWED_ORIGINS` (others get 403), are rate limited per
  IP (`RATE_LIMIT_MAX`, `REALTIME_MINT_RATE_LIMIT`), and voice sessions are capped per day across all users
  (`REALTIME_DAILY_MINT_LIMIT`, default 150, about $50/day worst case at the 15-minute cap). A script that forges an
  `Origin` header can still use the API within those limits, so a public deployment that matters needs real
  authentication or CAPTCHA in front of it. Make sure `NODE_ENV=production` is set on the host.
- **Idle/maximum-duration limits are enforced by the browser**, because audio goes straight from the browser to
  OpenAI. A modified client could ignore them; the 60-second key lifetime only limits when a call can *start*.
- **Fixed 2026-12-02:** the API-key check was a substring match. `API_KEYS` is now split on commas and compared exactly.
- **Reservations are keyed by guest name**, not an event ID, so two guests with the same name collide and a
  `DELETE` can cancel the wrong booking.
- **State is in-memory.** A restart of the process loses the ability to edit or cancel any reservation made before
  the restart, since lookups depend on a runtime-only ID assigned by this server, not one shared with the calendar
  provider.

## Deployment

Previously deployed on Railway. That deployment has been inactive since November 2025 (idle timeout on a free
tier) and currently returns `502` on every route — it needs to be redeployed, not just restarted. The OpenAI
endpoint fix above is in this code; the deployed copy does not have it.
