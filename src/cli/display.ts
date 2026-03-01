// src/cli/display.ts
import type { SearchResult } from '../core/search/hybrid.js';

export function formatSearchResult(result: SearchResult, verbose: boolean): string {
  const lines: string[] = [];
  const typeLabel = result.entityType === 'chunk' ? 'chunk' : result.entityType;

  lines.push(
    `[${typeLabel}] ${result.id} (${result.score.toFixed(3)}) ${result.title}`,
  );

  const meta: string[] = [];
  if (result.collectionName !== undefined) meta.push(`collection: ${result.collectionName}`);
  meta.push(`${result.contentLength.toLocaleString()} bytes`);
  if (result.confidence !== undefined) meta.push(`confidence: ${result.confidence}`);
  if (result.source !== undefined) meta.push(`source: ${result.source}`);
  if (result.language !== undefined) meta.push(`lang: ${result.language}`);
  if (meta.length > 0) lines.push(`  ${meta.join(' | ')}`);

  if (result.breadcrumb !== undefined && result.breadcrumb !== null) {
    lines.push(`  breadcrumb: ${result.breadcrumb}`);
  }

  if (result.tags.length > 0) {
    lines.push(`  tags: ${result.tags.join(', ')}`);
  }

  if (result.preview.length > 0) {
    lines.push(`  > ${result.preview}`);
  }

  return lines.join('\n');
}

export function formatSearchResults(
  results: SearchResult[],
  verbose: boolean,
  jsonOutput: boolean,
): string {
  if (jsonOutput) {
    return JSON.stringify(results, null, 2);
  }

  if (results.length === 0) {
    return 'No results found.';
  }

  return results.map((r) => formatSearchResult(r, verbose)).join('\n\n');
}
