// src/cli/ingest.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { resolveProfile, hashProfile, cacheProfileSnapshot } from '../config/profiles.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';

export const ingestCommand = new Command('ingest')
  .description('Ingest documents into the knowledge base')
  .requiredOption('--collection <name>', 'Collection name')
  .requiredOption('--docs-dir <path>', 'Directory to ingest from')
  .option('--profile <name>', 'Ingestion profile name')
  .option('--glob <pattern>', 'File glob filter', '**/*.{md,txt,html,htm,pdf}')
  .option('--version <ver>', 'Tag docs with version (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--version-scheme <scheme>', 'Version comparison scheme (semver, string, prefix)', 'semver')
  .option('--tags <tags>', 'Comma-separated tags', (val: string) => val.split(','))
  .option('--metadata <json>', 'JSON metadata to apply')
  .option('--generate-summaries', 'Generate LLM summaries for chunks')
  .option('--prune', 'Remove entries for files no longer on disk')
  .option('--dry-run', 'Show what would be ingested')
  .action(async (opts: {
    collection: string;
    docsDir: string;
    profile?: string;
    glob: string;
    version: string[];
    versionScheme: string;
    tags?: string[];
    metadata?: string;
    generateSummaries?: boolean;
    prune?: boolean;
    dryRun?: boolean;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const { profile, profileName, profileHash } = resolveProfile(config, {
      profileName: opts.profile,
      collectionName: opts.collection,
    });

    // Cache profile snapshot
    cacheProfileSnapshot(profile, profileHash);

    if (!globals.quiet) {
      const profileLabel = profileName ?? 'defaults';
      console.error(`Ingesting into collection "${opts.collection}" with profile "${profileLabel}"`);
      console.error(`Docs dir: ${opts.docsDir}`);
      console.error(`Glob: ${opts.glob}`);
    }

    const metadata = opts.metadata !== undefined ? JSON.parse(opts.metadata) as Record<string, unknown> : undefined;

    const result = await ingestDirectory({
      docsDir: resolvePath(opts.docsDir),
      collectionName: opts.collection,
      profile,
      glob: opts.glob,
      tags: opts.tags,
      version: opts.version.length > 0 ? opts.version : undefined,
      versionScheme: opts.versionScheme,
      metadata,
      generateSummaries: opts.generateSummaries,
      prune: opts.prune,
      dryRun: opts.dryRun,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.error(`Done: ${result.documentsIngested} ingested, ${result.documentsSkipped} skipped, ${result.totalChunks} chunks`);
      if (result.errors.length > 0) {
        console.error(`Errors: ${result.errors.length}`);
        for (const err of result.errors) {
          console.error(`  ${err.filePath}: ${err.error}`);
        }
      }
    }
  });
