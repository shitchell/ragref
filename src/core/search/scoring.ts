// src/core/search/scoring.ts
import type { SearchConfig } from '../../config/schema.js';

/**
 * Convert cosine distance (0-2, lower=closer) to a 0-1 score using sigmoid.
 */
export function distanceToScore(distance: number, config: SearchConfig): number {
  return 1.0 / (1.0 + Math.exp(config.sigmoid_steepness * (distance - config.sigmoid_center)));
}

export interface ComputeScoreOptions {
  distance: number;
  keywordScore: number;
  isChunk: boolean;
  searchConfig: SearchConfig;
  versionMultiplier?: number;
  /** Additive boost from graph edges — applied after the main score is clamped to [0,1]. */
  linkBoost?: number;
}

/**
 * Compute final search score combining semantic distance, keyword boost,
 * version scoring, and chunk specificity.
 */
export function computeScore(options: ComputeScoreOptions): number {
  const { distance, keywordScore: kwScore, isChunk, searchConfig: config } = options;
  const versionMult = options.versionMultiplier ?? 1.0;

  const baseScore = distanceToScore(distance, config);
  const keywordBoost = Math.min(config.keyword_boost_cap, kwScore * config.keyword_boost_scale);
  const specificityMult = isChunk ? config.chunk_specificity_boost : 1.0;

  const mainScore = Math.min(1.0, (baseScore + keywordBoost) * versionMult * specificityMult);
  const linkAdd = options.linkBoost ?? 0;
  return mainScore + linkAdd;
}
