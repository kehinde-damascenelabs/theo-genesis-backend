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
| `GET /getEKey` | Mint just the ephemeral key (what the frontend actually calls) | none |
| `GET /calendar/events` | List reservations | none |
| `POST /calendar/events` | Create a reservation | none |
| `PUT /calendar/events/:name` | Update a reservation, keyed by guest name | none |
| `DELETE /calendar/events/:name` | Cancel a reservation, keyed by guest name | none |
| `GET /calendar/events/monthly` | Prev/current/next month buckets | none |
| `GET /weather/forecast?zipCode=` | Weather lookup | none |
| `POST /audio/save-audio-transcript` | Archive a session recording to S3 | none |

Only `/session` currently checks the API key. This is a known gap — see **Known issues** below.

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
npm test
```

`npm test` passes fully, but that is currently a false signal for the app as a whole: the tests mock every outbound
`fetch`, including the call to OpenAI's session-creation endpoint, so they keep passing even though that endpoint
was retired (see below). Passing tests here confirm the routing and controller logic, not that the app can hold a
live conversation — run `scripts/smoke-test.mjs` against a running instance for that.

## Known issues

- **The voice agent cannot currently start a conversation.** `POST https://api.openai.com/v1/realtime/sessions`,
  used in `backend/controllers/openaiController.js`, was retired by OpenAI and now returns `404`. The current
  endpoint is `POST /v1/realtime/client_secrets`. The model name `gpt-4o-realtime-preview-2024-12-17` is retired
  too. This needs an update before the demo works again.
- **Most routes have no authentication.** `server.js` imports the API-key middleware but only applies it to
  `/session`. `/getEKey`, `/calendar/*`, `/weather/*`, and `/audio/*` are open to anyone who finds the URL.
- **The API-key check is a substring match**, not an exact comparison, because `API_KEYS` is read as a raw string
  and checked with `.includes()` rather than being split into a list and compared exactly.
- **Reservations are keyed by guest name**, not an event ID, so two guests with the same name collide and a
  `DELETE` can cancel the wrong booking.
- **State is in-memory.** A restart of the process loses the ability to edit or cancel any reservation made before
  the restart, since lookups depend on a runtime-only ID assigned by this server, not one shared with the calendar
  provider.

## Deployment

Previously deployed on Railway. That deployment has been inactive since November 2025 (idle timeout on a free
tier) and currently returns `502` on every route — it needs to be redeployed, not just restarted, and the OpenAI
endpoint fix above applied first.
