// src/core/search/preview.ts
import type { DisplayConfig } from '../../config/schema.js';

export interface PreviewTarget {
  summary: string | null;
  content: string;
}

/**
 * Get a preview string for a search result.
 *
 * Returns summary if available, otherwise first N chars of content.
 * Accepts optional query parameter for future query-aware extraction.
 */
export function getPreview(
  target: PreviewTarget,
  displayConfig: DisplayConfig,
  _query?: string,
): string {
  if (target.summary !== null && target.summary.length > 0) {
    return target.summary;
  }

  const maxLen = displayConfig.preview_length;
  if (target.content.length <= maxLen) {
    return target.content;
  }

  return target.content.slice(0, maxLen) + '...';
}
