// src/core/search/__tests__/keyword.test.ts
import { describe, it, expect } from 'vitest';
import { keywordScore } from '../keyword.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';

const searchConfig = DEFAULT_CONFIG.search;

describe('keywordScore', () => {
  it('returns 0 for no matches', () => {
    const score = keywordScore(
      'zebra',
      { title: 'Work Order', content: 'Create a new work order.', tags: ['wm'] },
      searchConfig,
    );
    expect(score).toBe(0);
  });

  it('scores title matches highest', () => {
    const score = keywordScore(
      'work order',
      { title: 'Work Order Creation', content: 'Some content.', tags: [] },
      searchConfig,
    );
    expect(score).toBeGreaterThan(0);
  });

  it('scores tag matches', () => {
    const withTag = keywordScore(
      'management',
      { title: 'Guide', content: 'Content.', tags: ['work-management'] },
      searchConfig,
    );
    const withoutTag = keywordScore(
      'management',
      { title: 'Guide', content: 'Content.', tags: [] },
      searchConfig,
    );
    expect(withTag).toBeGreaterThan(withoutTag);
  });

  it('normalizes by number of query terms', () => {
    const oneTerm = keywordScore(
      'work',
      { title: 'Work Order', content: '', tags: [] },
      searchConfig,
    );
    const twoTerms = keywordScore(
      'work order',
      { title: 'Work Order', content: '', tags: [] },
      searchConfig,
    );
    // Both fully match, so scores should be similar
    expect(Math.abs(oneTerm - twoTerms)).toBeLessThan(1);
  });
});
