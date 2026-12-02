#!/usr/bin/env node
/**
 * LIVE Realtime API check (spends a few cents of real OpenAI credit).
 *
 * What it proves, end to end, against the real OpenAI service:
 *   1. The running backend mints an ephemeral key (GET /getEKey) for the configured model.
 *   2. That key opens a real Realtime session over WebSocket.
 *   3. Synthetic speech (generated with OpenAI TTS, so no microphone is needed) is
 *      accepted, transcribed, and answered with AUDIO - for two turns in one session.
 *   4. Token usage comes back and is turned into an estimated cost.
 *   5. Failure modes produce clear errors (bad key, nonexistent model).
 *
 * Usage (backend must be running; the permanent key is read from the backend's .env):
 *   node --env-file=.env scripts/realtime-live-test.mjs [http://localhost:3000]
 */
import { estimateCost } from '../backend/services/usageTracker.js';

const BASE = process.argv[2] || 'http://localhost:3000';
const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
};

/** Text -> raw 24 kHz 16-bit mono PCM using OpenAI TTS. */
async function synthesize(text) {
  const r = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm' }),
  });
  if (!r.ok) throw new Error(`TTS failed: ${r.status} ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}

const silence = (ms) => Buffer.alloc((24000 * 2 * ms) / 1000);

/** Stream PCM into the session in ~100 ms chunks, like a live microphone would. */
function sendAudio(ws, pcm) {
  const chunk = 24000 * 2 * 0.1;
  for (let i = 0; i < pcm.length; i += chunk) {
    ws.send(JSON.stringify({
      type: 'input_audio_buffer.append',
      audio: pcm.subarray(i, i + chunk).toString('base64'),
    }));
  }
}

function openSession(ephemeralKey, model) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, [
      'realtime',
      `openai-insecure-api-key.${ephemeralKey}`,
    ]);
    const events = [];
    const waiters = [];
    ws.addEventListener('message', (m) => {
      const e = JSON.parse(m.data);
      events.push(e);
      for (const w of [...waiters]) if (w.test(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); }
    });
    ws.addEventListener('error', () => reject(new Error('WebSocket error (handshake rejected?)')));
    ws.addEventListener('close', (c) => reject(new Error(`WebSocket closed ${c.code} ${c.reason}`)));
    ws.addEventListener('open', () => {
      const waitFor = (test, ms = 45000) => new Promise((res, rej) => {
        const hit = events.find(test);
        if (hit) return res(hit);
        const w = { test, resolve: res };
        waiters.push(w);
        setTimeout(() => rej(new Error('timeout waiting for event')), ms);
      });
      resolve({ ws, events, waitFor });
    });
  });
}

async function main() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set (use --env-file=.env)');

  // 1. Mint through the real backend.
  const mint = await fetch(`${BASE}/getEKey`);
  const body = await mint.json();
  record('Backend mints ephemeral key', mint.ok && body.ephemeralKey?.startsWith('ek_'), `HTTP ${mint.status}`);
  record('Response excludes permanent key', !JSON.stringify(body).includes(process.env.OPENAI_API_KEY));
  const model = body.model;
  record('Configured model is gpt-realtime-2.1-mini', model === 'gpt-realtime-2.1-mini', model);

  // 2. Open a real session with that key.
  const { ws, events, waitFor } = await openSession(body.ephemeralKey, model);
  await waitFor((e) => e.type === 'session.created');
  record('Realtime session opens with ephemeral key', true);
  ws.send(JSON.stringify({
    type: 'session.update',
    session: {
      type: 'realtime',
      instructions: 'You are a concise restaurant host. Answer in one short sentence.',
      output_modalities: ['audio'],
    },
  }));
  await waitFor((e) => e.type === 'session.updated');
  record('session.update accepted (GA schema)', true);

  // 3. Two spoken turns on one session.
  const turns = ['Hi there. What kind of food do you serve?', 'Great. And are you open on Sunday?'];
  const usages = [];
  for (const [i, text] of turns.entries()) {
    const from = events.length;
    const pcm = Buffer.concat([await synthesize(text), silence(1800)]);
    sendAudio(ws, pcm);
    const done = await waitFor((e) => e.type === 'response.done' && events.indexOf(e) >= from);
    const slice = events.slice(from);
    const audioChunks = slice.filter((e) => e.type === 'response.output_audio.delta');
    const audioBytes = audioChunks.reduce((n, e) => n + Buffer.from(e.delta, 'base64').length, 0);
    const heard = slice.find((e) => e.type === 'conversation.item.input_audio_transcription.completed');
    const said = slice.find((e) => e.type === 'response.output_audio_transcript.done');
    record(`Turn ${i + 1}: OpenAI heard the speech`, !!heard?.transcript, JSON.stringify(heard?.transcript));
    record(`Turn ${i + 1}: AI replied with audio`, audioBytes > 4800 && done.response.status === 'completed',
      `${audioChunks.length} chunks, ${(audioBytes / 48000).toFixed(1)}s of audio; said ${JSON.stringify(said?.transcript)}`);
    usages.push(done.response.usage);
  }

  // 4. Cost.
  const total = usages.reduce((a, u) => a + (estimateCost(u, model) || 0), 0);
  record('Usage reported and costed', usages.every((u) => u?.total_tokens > 0), `estimated $${total.toFixed(5)} for 2 turns`);
  await fetch(`${BASE}/realtime/usage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usage: usages[1], model }),
  });
  ws.close();

  // 5. Failure modes.
  try {
    // OpenAI may accept the socket and then send an `error` event, or refuse the handshake.
    const { waitFor: w } = await openSession('ek_not_a_real_key', model);
    const err = await w((e) => e.type === 'error' || e.type === 'session.created', 8000);
    record('Bad key is rejected with a clear error', err.type === 'error', err.error?.message || err.type);
  } catch (e) {
    record('Bad key is rejected with a clear error', true, e.message);
  }
  const bogus = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: { type: 'realtime', model: 'gpt-realtime-does-not-exist' } }),
  });
  const bogusBody = await bogus.json().catch(() => ({}));
  record('Nonexistent model is refused with a readable message', !bogus.ok && !!bogusBody?.error?.message,
    `HTTP ${bogus.status}: ${bogusBody?.error?.message}`);
}

main()
  .catch((e) => record('Unexpected error', false, e.stack || e.message))
  .finally(() => {
    const failed = results.filter((r) => !r.pass);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
  });
