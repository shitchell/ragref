// src/core/search/__tests__/scoring.test.ts
import { describe, it, expect } from 'vitest';
import { distanceToScore, computeScore } from '../scoring.js';
import { getPreview } from '../preview.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';

const searchConfig = DEFAULT_CONFIG.search;

describe('distanceToScore', () => {
  it('returns high score for low distance', () => {
    const score = distanceToScore(0.5, searchConfig);
    expect(score).toBeGreaterThan(0.9);
  });

  it('returns ~0.5 at sigmoid center', () => {
    const score = distanceToScore(searchConfig.sigmoid_center, searchConfig);
    expect(score).toBeCloseTo(0.5, 1);
  });

  it('returns low score for high distance', () => {
    const score = distanceToScore(1.8, searchConfig);
    expect(score).toBeLessThan(0.1);
  });

  it('is monotonically decreasing', () => {
    const s1 = distanceToScore(0.5, searchConfig);
    const s2 = distanceToScore(1.0, searchConfig);
    const s3 = distanceToScore(1.5, searchConfig);
    expect(s1).toBeGreaterThan(s2);
    expect(s2).toBeGreaterThan(s3);
  });
});

describe('computeScore', () => {
  it('combines semantic and keyword scores', () => {
    const score = computeScore({
      distance: 0.8,
      keywordScore: 3.0,
      isChunk: false,
      searchConfig,
    });
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(1.0);
  });

  it('applies chunk specificity boost', () => {
    const withoutBoost = computeScore({
      distance: 0.8,
      keywordScore: 0,
      isChunk: false,
      searchConfig,
    });
    const withBoost = computeScore({
      distance: 0.8,
      keywordScore: 0,
      isChunk: true,
      searchConfig,
    });
    expect(withBoost).toBeGreaterThan(withoutBoost);
  });
});

describe('getPreview', () => {
  it('returns summary when available', () => {
    const preview = getPreview(
      { summary: 'This is a summary.', content: 'Long content here...' },
      DEFAULT_CONFIG.display,
    );
    expect(preview).toBe('This is a summary.');
  });

  it('falls back to first N chars of content', () => {
    const content = 'A'.repeat(300);
    const preview = getPreview(
      { summary: null, content },
      { ...DEFAULT_CONFIG.display, preview_length: 150 },
    );
    expect(preview).toHaveLength(153); // 150 + '...'
  });

  it('returns full content if shorter than preview_length', () => {
    const preview = getPreview(
      { summary: null, content: 'Short.' },
      DEFAULT_CONFIG.display,
    );
    expect(preview).toBe('Short.');
  });
});
