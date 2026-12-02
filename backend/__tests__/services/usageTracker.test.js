import { describe, it, expect, beforeEach, vi } from 'vitest';
import usageTracker, { estimateCost } from '../../services/usageTracker.js';
import { DEFAULT_MODEL, PRICING_PER_MILLION_TOKENS } from '../../config/realtime.js';

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

describe('realtime config', () => {
  it('defaults to the cost-efficient native speech-to-speech model, which has a price entry', () => {
    expect(DEFAULT_MODEL).toBe('gpt-realtime-2.1-mini');
    expect(PRICING_PER_MILLION_TOKENS[DEFAULT_MODEL].audio).toEqual({
      input: 10,
      cachedInput: 0.3,
      output: 20,
    });
  });
});

describe('estimateCost', () => {
  it('prices audio and text tokens separately, honouring cached input', () => {
    const usage = {
      input_token_details: {
        text_tokens: 1000,
        audio_tokens: 500,
        cached_tokens: 600,
        cached_tokens_details: { text_tokens: 400, audio_tokens: 200 },
      },
      output_token_details: { text_tokens: 100, audio_tokens: 300 },
    };
    // audio in: 300*10 + 200*0.3 = 3060 ; audio out: 300*20 = 6000
    // text in: 600*0.6 + 400*0.06 = 384 ; text out: 100*2.4 = 240   (all /1e6)
    expect(estimateCost(usage, 'gpt-realtime-2.1-mini')).toBeCloseTo(0.009684, 6);
  });

  it('returns null for a model without a price entry', () => {
    expect(estimateCost({ input_token_details: {} }, 'some-future-model')).toBeNull();
  });
});

describe('usageTracker', () => {
  beforeEach(() => usageTracker.reset());

  it('accumulates totals per model', () => {
    const usage = {
      total_tokens: 20,
      input_tokens: 10,
      output_tokens: 10,
      input_token_details: { audio_tokens: 10 },
      output_token_details: { audio_tokens: 10 },
    };
    usageTracker.record(usage, 'gpt-realtime-2.1-mini');
    usageTracker.record(usage, 'gpt-realtime-2.1-mini');

    const s = usageTracker.summary();
    expect(s.totals.responses).toBe(2);
    expect(s.totals.inputTokens).toBe(20);
    expect(s.byModel['gpt-realtime-2.1-mini'].outputTokens).toBe(20);
    expect(s.totals.estimatedCostUsd).toBeCloseTo(0.0006, 6);
  });

  it('ignores malformed usage', () => {
    expect(usageTracker.record('nope', 'x')).toBeNull();
    expect(usageTracker.record({}, 'x')).toBeNull();
  });
});
