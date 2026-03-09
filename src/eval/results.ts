// src/eval/results.ts

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Scoreboard } from './scorer.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueryResultDetail {
  queryId: string;
  query: string;
  tags: string[];
  retrievalTimeMs: number;
  recallAt: Record<number, number>;
  mrr: number;
  topResults: Array<{
    id: string;
    entityType: string;
    score: number;
    isGold: boolean;
    matchedKeywordGroup?: number;
  }>;
}

export interface EvalRunResult {
  id: string;
  configName: string;
  timestamp: string;
  queryFile: string;
  searchConfig: Record<string, unknown>;
  profileName?: string;
  profileHash?: string;
  results: QueryResultDetail[];
  scoreboard: Scoreboard;
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

/**
 * Save eval results to a JSON file. Creates the results directory if needed.
 * Returns the absolute file path.
 *
 * File naming: `<timestamp>_<configName>.json`
 * - Timestamp colons and dots are replaced with dashes for filesystem safety.
 * - Config name non-alphanumeric/dash/underscore chars are replaced with underscores.
 */
export function saveResult(result: EvalRunResult, resultsDir: string): string {
  const absDir = path.resolve(resultsDir);
  fs.mkdirSync(absDir, { recursive: true });

  const safeTimestamp = result.timestamp.replace(/[:.]/g, '-');
  const safeName = result.configName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeTimestamp}_${safeName}.json`;
  const filePath = path.join(absDir, fileName);

  fs.writeFileSync(filePath, JSON.stringify(result, null, 2));
  return filePath;
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

/**
 * Load an eval result from a JSON file.
 * Performs lightweight shape validation on top-level fields.
 */
export function loadResult(filePath: string): EvalRunResult {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('id' in raw) ||
    !('configName' in raw) ||
    !('scoreboard' in raw) ||
    !('results' in raw)
  ) {
    throw new Error(
      `Invalid eval result file: missing required fields (id, configName, scoreboard, results)`,
    );
  }
  return raw as EvalRunResult;
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/**
 * List all result files in a directory, sorted by timestamp (newest first).
 * Returns absolute file paths. Returns empty array if directory does not exist.
 */
export function listResults(resultsDir: string): string[] {
  const absDir = path.resolve(resultsDir);
  if (!fs.existsSync(absDir)) return [];

  return fs
    .readdirSync(absDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .map((f) => path.join(absDir, f));
}
