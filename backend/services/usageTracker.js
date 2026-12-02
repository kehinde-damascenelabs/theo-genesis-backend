/**
 * In-memory estimate of Realtime API spend, built from the `usage` object that
 * OpenAI attaches to every response.done event. Resets when the server restarts.
 * It stores token counts and dollar estimates only - never audio or transcripts.
 */
import logger from '../utils/logger.js';
import { PRICING_PER_MILLION_TOKENS } from '../config/realtime.js';

const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/** Estimated USD for one `usage` block, or null if the model has no price entry. */
export function estimateCost(usage, model) {
  const price = PRICING_PER_MILLION_TOKENS[model];
  if (!price || !usage) return null;

  const inDetails = usage.input_token_details || {};
  const outDetails = usage.output_token_details || {};
  const cachedDetails = inDetails.cached_tokens_details || {};

  const audioIn = num(inDetails.audio_tokens);
  const textIn = num(inDetails.text_tokens);
  const cachedAudio = Math.min(num(cachedDetails.audio_tokens), audioIn);
  const cachedText = Math.min(
    cachedDetails.text_tokens !== undefined
      ? num(cachedDetails.text_tokens)
      : num(inDetails.cached_tokens) - cachedAudio,
    textIn
  );
  const audioOut = num(outDetails.audio_tokens);
  const textOut = num(outDetails.text_tokens);

  const dollars =
    ((audioIn - cachedAudio) * price.audio.input +
      cachedAudio * price.audio.cachedInput +
      audioOut * price.audio.output +
      (textIn - Math.max(cachedText, 0)) * price.text.input +
      Math.max(cachedText, 0) * price.text.cachedInput +
      textOut * price.text.output) /
    1_000_000;
  return Number(dollars.toFixed(6));
}

const emptyBucket = () => ({
  responses: 0,
  inputTokens: 0,
  outputTokens: 0,
  inputAudioTokens: 0,
  inputTextTokens: 0,
  cachedInputTokens: 0,
  outputAudioTokens: 0,
  outputTextTokens: 0,
  estimatedCostUsd: 0,
});

class UsageTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.totals = emptyBucket();
    this.byModel = {};
    this.since = new Date().toISOString();
  }

  record(usage, model) {
    if (!usage || typeof usage !== 'object' || !Number.isFinite(usage.total_tokens)) {
      return null;
    }
    const cost = estimateCost(usage, model);
    const bucket = (this.byModel[model] ||= emptyBucket());
    const inD = usage.input_token_details || {};
    const outD = usage.output_token_details || {};
    for (const target of [this.totals, bucket]) {
      target.responses += 1;
      target.inputTokens += num(usage.input_tokens);
      target.outputTokens += num(usage.output_tokens);
      target.inputAudioTokens += num(inD.audio_tokens);
      target.inputTextTokens += num(inD.text_tokens);
      target.cachedInputTokens += num(inD.cached_tokens);
      target.outputAudioTokens += num(outD.audio_tokens);
      target.outputTextTokens += num(outD.text_tokens);
      target.estimatedCostUsd = Number((target.estimatedCostUsd + (cost || 0)).toFixed(6));
    }
    logger.info('Realtime usage', {
      model,
      inputTokens: num(usage.input_tokens),
      outputTokens: num(usage.output_tokens),
      estimatedCostUsd: cost,
    });
    return { estimatedCostUsd: cost, totalEstimatedCostUsd: this.totals.estimatedCostUsd };
  }

  summary() {
    return {
      since: this.since,
      note: 'Estimate from token usage reported by clients; OpenAI billing is authoritative.',
      totals: this.totals,
      byModel: this.byModel,
    };
  }
}

export default new UsageTracker();
