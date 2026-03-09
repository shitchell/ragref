// src/eval/compare.ts

import { runEval } from './runner.js';
import { resolveProfile } from '../config/profiles.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { sandboxExists, createSandbox, swapToSandbox } from './sandbox.js';
import type { GoldQuery } from './queries.js';
import type { RagrefConfig, SearchConfig } from '../config/schema.js';
import type { Scoreboard } from './scorer.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CompareOptions {
  queries: GoldQuery[];
  config: RagrefConfig;
  // Profile-based comparison
  profiles?: string[];
  docsDir?: string;
  collectionName?: string;
  // Search-tuning comparison
  searchOverrides?: Array<{ name: string; overrides: Partial<SearchConfig> }>;
  // Common
  limit?: number;
  queryVersion?: string;
  sandboxDir?: string;
  resultsDir?: string;
  queryFile?: string;
  /** Embedding dimensions for sandbox DBs. Must match the active embedding model.
   *  Defaults to 384 (all-MiniLM-L6-v2). */
  dimensions?: number;
}

export interface CompareResult {
  scoreboards: Scoreboard[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Must match the active embedding model's output dimensions.
 *  384 = all-MiniLM-L6-v2, 768 = nomic-embed-text-v1.5, 1024 = mxbai-embed-large-v1. */
const DEFAULT_DIMENSIONS = 384;
const DEFAULT_COLLECTION_NAME = 'eval';

// ---------------------------------------------------------------------------
// runCompare
// ---------------------------------------------------------------------------

/**
 * Run the same gold queries under different configurations and return
 * an array of scoreboards for side-by-side comparison.
 *
 * Two modes:
 *
 * **Mode 1 — Search-tuning comparison** (same DB, different search config overrides):
 *   For each search override, call `runEval` with the modified searchConfig.
 *   No sandboxes needed — the DB stays as-is.
 *
 * **Mode 2 — Profile-based comparison** (different DBs via sandboxes):
 *   For each profile:
 *     1. Check if sandbox exists for this profile hash
 *     2. If not: create sandbox, swap to it, ingest docs, swap back
 *     3. Swap to sandbox DB
 *     4. Run eval
 *     5. Swap back to original DB
 *     6. Collect scoreboards
 */
export async function runCompare(options: CompareOptions): Promise<CompareResult> {
  const {
    queries,
    config,
    profiles,
    docsDir,
    collectionName = DEFAULT_COLLECTION_NAME,
    searchOverrides,
    limit,
    queryVersion,
    sandboxDir,
    resultsDir,
    queryFile,
    dimensions = DEFAULT_DIMENSIONS,
  } = options;

  // Validate: must provide at least one comparison mode
  if (
    (searchOverrides === undefined || searchOverrides.length === 0) &&
    (profiles === undefined || profiles.length === 0)
  ) {
    throw new Error(
      'Must provide either searchOverrides or profiles for comparison.',
    );
  }

  const scoreboards: Scoreboard[] = [];

  // -------------------------------------------------------------------------
  // Mode 1: Search-tuning comparison
  // -------------------------------------------------------------------------

  if (searchOverrides !== undefined && searchOverrides.length > 0) {
    for (const override of searchOverrides) {
      const mergedSearch: SearchConfig = {
        ...config.search,
        ...override.overrides,
      };

      const result = await runEval({
        queries,
        searchConfig: mergedSearch,
        displayConfig: config.display,
        configName: override.name,
        queryVersion,
        limit,
        resultsDir,
        queryFile,
      });

      scoreboards.push(result.scoreboard);
    }
  }

  // -------------------------------------------------------------------------
  // Mode 2: Profile-based comparison
  // -------------------------------------------------------------------------

  if (profiles !== undefined && profiles.length > 0) {
    if (docsDir === undefined) {
      throw new Error(
        'docsDir is required for profile-based comparison (need documents to ingest).',
      );
    }

    // We need the current DB path so we can restore after sandbox swaps.
    // Read it from the config's database path.
    const mainDbPath = config.database.path;

    for (const profileName of profiles) {
      // Resolve the profile from config
      const { profile, profileHash } = resolveProfile(config, {
        profileName,
        collectionName,
      });

      // Check if sandbox already exists
      const sbExists = sandboxExists(profileHash, sandboxDir);

      if (!sbExists) {
        // Create sandbox, swap to it, ingest, swap back
        const sandboxDbPath = createSandbox(profileHash, sandboxDir);
        const { restore } = swapToSandbox(sandboxDbPath, dimensions);

        try {
          await ingestDirectory({
            docsDir,
            collectionName,
            profile,
            glob: '**/*.{md,txt,html,htm,pdf}',
          });
        } finally {
          restore(mainDbPath, dimensions);
        }
      }

      // Swap to sandbox, run eval, swap back
      const sandboxDbPath = createSandbox(profileHash, sandboxDir);
      const { restore } = swapToSandbox(sandboxDbPath, dimensions);

      try {
        const result = await runEval({
          queries,
          searchConfig: config.search,
          displayConfig: config.display,
          configName: profileName,
          queryVersion,
          limit,
          resultsDir,
          queryFile,
        });

        scoreboards.push(result.scoreboard);
      } finally {
        restore(mainDbPath, dimensions);
      }
    }
  }

  return { scoreboards };
}
