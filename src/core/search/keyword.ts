// src/core/search/keyword.ts
import type { SearchConfig } from '../../config/schema.js';

export interface KeywordTarget {
  title: string;
  content: string;
  tags: string[];
}

/**
 * Compute keyword match score for a query against a target entity.
 * Returns a normalized score (0+) based on term hits in title/tags/content.
 */
export function keywordScore(
  query: string,
  target: KeywordTarget,
  config: SearchConfig,
): number {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 0;

  const titleLower = target.title.toLowerCase();
  const contentLower = target.content.slice(0, 500).toLowerCase();
  const tagsLower = target.tags.map((t) => t.toLowerCase());

  let totalScore = 0;

  for (const term of terms) {
    let termScore = 0;

    if (titleLower.includes(term)) {
      termScore += config.keyword_title_weight;
    }

    if (tagsLower.some((tag) => tag.includes(term))) {
      termScore += config.keyword_tag_weight;
    }

    if (contentLower.includes(term)) {
      termScore += config.keyword_content_weight;
    }

    totalScore += termScore;
  }

  return totalScore / terms.length;
}
