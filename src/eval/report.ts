// src/eval/report.ts

import type { Scoreboard } from './scorer.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pct(value: number): string {
  return (value * 100).toFixed(1) + '%';
}

function padRight(str: string, width: number): string {
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}

function padLeft(str: string, width: number): string {
  return str.length >= width ? str : ' '.repeat(width - str.length) + str;
}

/**
 * Parse a tag into prefix and value.
 * Tags containing `:` split on the first colon.
 * Tags without `:` use the prefix `tags`.
 */
function parseTag(tag: string): { prefix: string; value: string } {
  const colonIdx = tag.indexOf(':');
  if (colonIdx === -1) {
    return { prefix: 'tags', value: tag };
  }
  return { prefix: tag.slice(0, colonIdx), value: tag.slice(colonIdx + 1) };
}

// ---------------------------------------------------------------------------
// formatScoreboard
// ---------------------------------------------------------------------------

/**
 * Formats a single Scoreboard as a terminal-friendly text table.
 *
 * Sections:
 *  1. Header with config name and query count
 *  2. Overall metrics (Recall@K for each K, MRR)
 *  3. Tag breakdowns grouped by prefix
 *  4. Retrieval time
 */
export function formatScoreboard(board: Scoreboard): string {
  const lines: string[] = [];
  const metricLabelWidth = 12;
  const metricValueWidth = 10;

  // Header
  lines.push('='.repeat(metricLabelWidth + metricValueWidth));
  lines.push(`Config: ${board.configName}  (${board.queryCount} queries)`);
  lines.push('='.repeat(metricLabelWidth + metricValueWidth));
  lines.push('');

  // Overall metrics table

  lines.push(padRight('Metric', metricLabelWidth) + padLeft('Value', metricValueWidth));
  lines.push('-'.repeat(metricLabelWidth + metricValueWidth));

  // Sort K values numerically
  const kValues = Object.keys(board.recallAt)
    .map(Number)
    .sort((a, b) => a - b);

  for (const k of kValues) {
    const value = board.recallAt[k];
    if (value !== undefined) {
      lines.push(padRight(`Recall@${k}`, metricLabelWidth) + padLeft(pct(value), metricValueWidth));
    }
  }

  lines.push(padRight('MRR', metricLabelWidth) + padLeft(pct(board.mrr), metricValueWidth));
  lines.push('');

  // Tag breakdowns grouped by prefix
  const tagEntries = Object.entries(board.byTag);
  if (tagEntries.length > 0) {
    // Group by prefix
    const groups = new Map<string, { value: string; recallAt5: number; mrr: number; queryCount: number }[]>();
    for (const [tag, breakdown] of tagEntries) {
      const { prefix, value } = parseTag(tag);
      const group = groups.get(prefix) ?? [];
      group.push({ value, ...breakdown });
      groups.set(prefix, group);
    }

    const tagLabelWidth = 16;
    const tagColWidth = 10;

    for (const [prefix, items] of groups) {
      lines.push(`[${prefix}]`);
      lines.push(
        padRight('', tagLabelWidth) +
        padLeft('Recall@5', tagColWidth) +
        padLeft('MRR', tagColWidth) +
        padLeft('Queries', tagColWidth),
      );
      lines.push('-'.repeat(tagLabelWidth + tagColWidth * 3));

      for (const item of items) {
        lines.push(
          padRight(`  ${item.value}`, tagLabelWidth) +
          padLeft(pct(item.recallAt5), tagColWidth) +
          padLeft(pct(item.mrr), tagColWidth) +
          padLeft(String(item.queryCount), tagColWidth),
        );
      }
      lines.push('');
    }
  }

  // Retrieval time
  const totalSec = board.totalRetrievalTimeMs / 1000;
  lines.push(`Total retrieval time: ${totalSec.toFixed(2)}s`);

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// formatComparison
// ---------------------------------------------------------------------------

/**
 * Formats multiple Scoreboards side-by-side for comparison.
 *
 * Shows Recall@1, @3, @5, @10, MRR for each config in columns.
 */
export function formatComparison(boards: Scoreboard[]): string {
  if (boards.length === 0) return '(no configs to compare)';

  const lines: string[] = [];

  const metricLabelWidth = 12;
  const colWidth = 16;

  // Collect all K values across all boards
  const allKs = new Set<number>();
  for (const board of boards) {
    for (const k of Object.keys(board.recallAt).map(Number)) {
      allKs.add(k);
    }
  }
  const kValues = [...allKs].sort((a, b) => a - b);

  // Header row
  lines.push(
    padRight('Metric', metricLabelWidth) +
    boards.map((b) => padLeft(b.configName, colWidth)).join(''),
  );
  lines.push('-'.repeat(metricLabelWidth + colWidth * boards.length));

  // Recall@K rows
  for (const k of kValues) {
    lines.push(
      padRight(`Recall@${k}`, metricLabelWidth) +
      boards.map((b) => {
        const value = b.recallAt[k];
        return padLeft(value !== undefined ? pct(value) : '-', colWidth);
      }).join(''),
    );
  }

  // MRR row
  lines.push(
    padRight('MRR', metricLabelWidth) +
    boards.map((b) => padLeft(pct(b.mrr), colWidth)).join(''),
  );

  // Query count row
  lines.push(
    padRight('Queries', metricLabelWidth) +
    boards.map((b) => padLeft(String(b.queryCount), colWidth)).join(''),
  );

  // Tag breakdowns — collect all tags across all boards
  const allTags = new Set<string>();
  for (const board of boards) {
    for (const tag of Object.keys(board.byTag)) {
      allTags.add(tag);
    }
  }

  if (allTags.size > 0) {
    // Group tags by prefix
    const tagsByPrefix = new Map<string, string[]>();
    for (const tag of allTags) {
      const { prefix, value } = parseTag(tag);
      const group = tagsByPrefix.get(prefix) ?? [];
      group.push(value);
      tagsByPrefix.set(prefix, group);
    }

    for (const [prefix, values] of tagsByPrefix) {
      lines.push('');
      lines.push(`[${prefix}]`);
      lines.push(
        padRight('', metricLabelWidth) +
        boards.map((b) => padLeft(b.configName, colWidth)).join(''),
      );
      lines.push('-'.repeat(metricLabelWidth + colWidth * boards.length));

      for (const value of values.sort()) {
        const fullTag = prefix === 'tags' ? value : `${prefix}:${value}`;
        lines.push(
          padRight(`  ${value} R@5`, metricLabelWidth) +
          boards.map((b) => {
            const bd = b.byTag[fullTag];
            return padLeft(bd !== undefined ? pct(bd.recallAt5) : '-', colWidth);
          }).join(''),
        );
        lines.push(
          padRight(`  ${value} MRR`, metricLabelWidth) +
          boards.map((b) => {
            const bd = b.byTag[fullTag];
            return padLeft(bd !== undefined ? pct(bd.mrr) : '-', colWidth);
          }).join(''),
        );
      }
    }
  }

  return lines.join('\n');
}
