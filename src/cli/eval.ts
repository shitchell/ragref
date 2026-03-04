// src/cli/eval.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { loadGoldQueries } from '../eval/queries.js';
import { runEval } from '../eval/runner.js';
import { runCompare } from '../eval/compare.js';
import { loadResult } from '../eval/results.js';
import { formatScoreboard, formatComparison } from '../eval/report.js';
import type { SearchConfig } from '../config/schema.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse `key=value` pairs into a partial SearchConfig.
 * Values are coerced to numbers (all SearchConfig fields are numeric).
 */
function parseSearchOverrides(
  pairs: string[],
): Partial<SearchConfig> {
  const result: Record<string, number> = {};
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) {
      throw new Error(`Invalid search override (expected key=value): "${pair}"`);
    }
    const key = pair.slice(0, eqIdx);
    const val = Number(pair.slice(eqIdx + 1));
    if (Number.isNaN(val)) {
      throw new Error(`Non-numeric value for search override "${key}": "${pair.slice(eqIdx + 1)}"`);
    }
    result[key] = val;
  }
  return result as Partial<SearchConfig>;
}

/**
 * Parse the `--search-overrides` flag for compare mode.
 *
 * Format: `"key=v1,v2,v3"` — the key is tested at each value.
 * Multiple overrides can be separated by spaces (repeatable option).
 * Each unique combination becomes a named config variant.
 */
function parseCompareSearchOverrides(
  raw: string[],
): Array<{ name: string; overrides: Partial<SearchConfig> }> {
  if (raw.length === 0) return [];

  // Each entry: "key=v1,v2,v3"
  const parsed: Array<{ key: string; values: number[] }> = [];
  for (const entry of raw) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx === -1) {
      throw new Error(`Invalid search override (expected key=v1,v2,...): "${entry}"`);
    }
    const key = entry.slice(0, eqIdx);
    const values = entry.slice(eqIdx + 1).split(',').map((v) => {
      const n = Number(v.trim());
      if (Number.isNaN(n)) {
        throw new Error(`Non-numeric value in search override "${key}": "${v}"`);
      }
      return n;
    });
    parsed.push({ key, values });
  }

  // Generate cartesian product of all override combinations
  const configs: Array<{ name: string; overrides: Partial<SearchConfig> }> = [];

  function cartesian(
    idx: number,
    current: Record<string, number>,
    nameParts: string[],
  ): void {
    if (idx >= parsed.length) {
      configs.push({
        name: nameParts.join(' '),
        overrides: { ...current } as Partial<SearchConfig>,
      });
      return;
    }
    const entry = parsed[idx];
    if (entry === undefined) return;
    for (const val of entry.values) {
      cartesian(
        idx + 1,
        { ...current, [entry.key]: val },
        [...nameParts, `${entry.key}=${val}`],
      );
    }
  }

  cartesian(0, {}, []);
  return configs;
}

// ---------------------------------------------------------------------------
// eval run
// ---------------------------------------------------------------------------

const evalRunCommand = new Command('run')
  .description('Run evaluation against gold queries')
  .requiredOption('--queries <path>', 'Path to gold queries JSON file')
  .option('--collection <name>', 'Filter by collection')
  .option('--version <ver>', 'Filter/score by version')
  .option('--limit <k>', 'Max results per query', (val: string) => parseInt(val, 10))
  .option('--search-override <key=value...>', 'Search config overrides (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--results-dir <path>', 'Directory to save results')
  .action(async (opts: {
    queries: string;
    collection?: string;
    version?: string;
    limit?: number;
    searchOverride: string[];
    resultsDir?: string;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const queries = loadGoldQueries(resolvePath(opts.queries));
    const searchOverrides = opts.searchOverride.length > 0
      ? parseSearchOverrides(opts.searchOverride)
      : {};

    const mergedSearch: SearchConfig = {
      ...config.search,
      ...searchOverrides,
    };

    const resultsDir = opts.resultsDir !== undefined
      ? resolvePath(opts.resultsDir)
      : undefined;

    const result = await runEval({
      queries,
      searchConfig: mergedSearch,
      displayConfig: config.display,
      configName: 'default',
      collectionFilter: opts.collection,
      queryVersion: opts.version,
      limit: opts.limit,
      resultsDir,
      queryFile: opts.queries,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify({
        scoreboard: result.scoreboard,
        details: result.details,
        savedPath: result.savedPath,
      }, null, 2));
    } else {
      console.log(formatScoreboard(result.scoreboard));
      if (result.savedPath !== undefined && !globals.quiet) {
        console.error(`\nResults saved to: ${result.savedPath}`);
      }
    }
  });

// ---------------------------------------------------------------------------
// eval compare
// ---------------------------------------------------------------------------

const evalCompareCommand = new Command('compare')
  .description('Compare evaluation across profiles or search configs')
  .requiredOption('--queries <path>', 'Path to gold queries JSON file')
  .option('--docs-dir <path>', 'Root directory of documents (required for profile comparison)')
  .option('--collection <name>', 'Collection name for profile comparison')
  .option('--profiles <names>', 'Comma-separated profile names', (val: string) => val.split(','))
  .option('--search-overrides <key=v1,v2,...>', 'Search config sweep (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--sandbox-dir <path>', 'Directory for sandbox databases')
  .option('--results-dir <path>', 'Directory to save results')
  .option('--version <ver>', 'Filter/score by version')
  .option('--limit <k>', 'Max results per query', (val: string) => parseInt(val, 10))
  .action(async (opts: {
    queries: string;
    docsDir?: string;
    collection?: string;
    profiles?: string[];
    searchOverrides: string[];
    sandboxDir?: string;
    resultsDir?: string;
    version?: string;
    limit?: number;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const queries = loadGoldQueries(resolvePath(opts.queries));

    const searchOverrides = opts.searchOverrides.length > 0
      ? parseCompareSearchOverrides(opts.searchOverrides)
      : undefined;

    const result = await runCompare({
      queries,
      config,
      profiles: opts.profiles,
      docsDir: opts.docsDir !== undefined ? resolvePath(opts.docsDir) : undefined,
      collectionName: opts.collection,
      searchOverrides,
      limit: opts.limit,
      queryVersion: opts.version,
      sandboxDir: opts.sandboxDir !== undefined ? resolvePath(opts.sandboxDir) : undefined,
      resultsDir: opts.resultsDir !== undefined ? resolvePath(opts.resultsDir) : undefined,
      queryFile: opts.queries,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result.scoreboards, null, 2));
    } else {
      console.log(formatComparison(result.scoreboards));
    }
  });

// ---------------------------------------------------------------------------
// eval report
// ---------------------------------------------------------------------------

const evalReportCommand = new Command('report')
  .description('Display a saved evaluation result')
  .argument('<result-file>', 'Path to eval result JSON file')
  .action((resultFile: string) => {
    const result = loadResult(resolvePath(resultFile));

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatScoreboard(result.scoreboard));
    }
  });

// ---------------------------------------------------------------------------
// eval (parent command)
// ---------------------------------------------------------------------------

export const evalCommand = new Command('eval')
  .description('Evaluation harness for search quality');

evalCommand.addCommand(evalRunCommand);
evalCommand.addCommand(evalCompareCommand);
evalCommand.addCommand(evalReportCommand);
