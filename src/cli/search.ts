// src/cli/search.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { resolveProfile } from '../config/profiles.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { formatSearchResults } from './display.js';
import type { SummaryProfileConfig } from '../config/schema.js';

export const searchCommand = new Command('search')
  .description('Search the knowledge base')
  .argument('<query>', 'Search query')
  .option('--type <type>', 'Filter by type: doc, chunk, ref, example, all', 'all')
  .option('--collection <name>', 'Filter by collection')
  .option('--version <ver>', 'Filter/score by version')
  .option('--tags <tags>', 'Filter by tags', (val: string) => val.split(','))
  .option('--limit <n>', 'Max results', (val: string) => parseInt(val, 10))
  .option('-g, --grouped', 'Group chunks under parent documents')
  .option('--no-preview', 'Omit previews')
  .action(async (query: string, opts: {
    type: string;
    collection?: string;
    version?: string;
    tags?: string[];
    limit?: number;
    grouped?: boolean;
    preview?: boolean;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const limit = opts.limit ?? config.search.default_limit;

    const typeFilter = opts.type as 'doc' | 'chunk' | 'ref' | 'example' | 'all';

    // Resolve summary profile for lazy generation if enabled
    let summaryProfile: SummaryProfileConfig | undefined;
    if (config.summaries.lazy_on_search) {
      const { profile } = resolveProfile(config, {
        collectionName: opts.collection ?? 'default',
      });
      summaryProfile = profile.summaries;
    }

    const results = await hybridSearch({
      query,
      limit,
      searchConfig: config.search,
      displayConfig: config.display,
      collectionFilter: opts.collection,
      typeFilter,
      tagFilter: opts.tags,
      summariesConfig: config.summaries,
      summaryProfile,
      queryVersion: opts.version,
    });

    console.log(formatSearchResults(results, globals.verbose, globals.jsonOutput));
  });
