// src/cli/admin.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';

function ensureDb(): void {
  const config = globals.config;
  if (config === null) throw new Error('Config not loaded');
  const dbPath = resolvePath(config.database.path);
  createDatabase(dbPath, { dimensions: 384 });
}

export const adminCommand = new Command('admin')
  .description('Database and system management');

adminCommand
  .command('init')
  .description('Initialize the ragref database')
  .action(() => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    // Default to 384 dims for local embeddings
    createDatabase(dbPath, { dimensions: 384 });

    if (!globals.quiet) {
      console.error(`Database initialized at: ${dbPath}`);
    }
  });

adminCommand
  .command('stats')
  .description('Show knowledge base statistics')
  .action(() => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    const db = createDatabase(dbPath, { dimensions: 384 });

    const counts = {
      collections: (db.prepare('SELECT COUNT(*) as c FROM collections').get() as { c: number }).c,
      documents: (db.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c,
      chunks: (db.prepare('SELECT COUNT(*) as c FROM chunks').get() as { c: number }).c,
      refs: (db.prepare('SELECT COUNT(*) as c FROM refs').get() as { c: number }).c,
      examples: (db.prepare('SELECT COUNT(*) as c FROM examples').get() as { c: number }).c,
      edges: (db.prepare('SELECT COUNT(*) as c FROM edges').get() as { c: number }).c,
    };

    if (globals.jsonOutput) {
      console.log(JSON.stringify(counts, null, 2));
    } else {
      console.log('ragref statistics:');
      for (const [key, value] of Object.entries(counts)) {
        console.log(`  ${key}: ${value}`);
      }
    }
  });

adminCommand
  .command('re-summarize')
  .description('Re-generate chunk summaries')
  .option('--collection <name>', 'Only re-summarize chunks in this collection')
  .option('--prompt-changed-only', 'Only re-summarize where prompt template has changed')
  .action(async (opts: {
    collection?: string;
    promptChangedOnly?: boolean;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const { resolveProfile } = await import('../config/profiles.js');
    const { profile } = resolveProfile(config, {
      collectionName: opts.collection ?? 'default',
    });

    const { reSummarize } = await import('../core/ingest/re-summarize.js');
    const result = await reSummarize({
      summaryConfig: profile.summaries,
      collectionName: opts.collection,
      promptChangedOnly: opts.promptChangedOnly,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Re-summarized: ${result.summarized} chunks`);
      if (result.failed > 0) {
        console.log(`Failed: ${result.failed} chunks`);
      }
      console.log(`Skipped: ${result.skipped} chunks`);
    }
  });

adminCommand
  .command('re-embed')
  .description('Re-embed all entities with a specified embedding provider')
  .option('--provider <name>', 'Embedding provider name', 'local')
  .option('--collection <name>', 'Only re-embed documents/chunks in this collection')
  .action(async (opts: {
    provider: string;
    collection?: string;
  }) => {
    ensureDb();

    const { reEmbed } = await import('../core/admin/re-embed.js');
    const result = await reEmbed({
      embeddingProvider: opts.provider,
      collectionName: opts.collection,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('Re-embed complete:');
      console.log(`  documents: ${result.documents}`);
      console.log(`  chunks: ${result.chunks}`);
      console.log(`  refs: ${result.refs}`);
      console.log(`  examples: ${result.examples}`);
      if (result.failed > 0) {
        console.log(`  failed: ${result.failed}`);
      }
    }
  });

// ── Collection management ─────────────────────────────────────────

const collectionCommand = adminCommand
  .command('collection')
  .description('Manage collections (list, info)');

collectionCommand
  .command('list')
  .description('List all collections with document and chunk counts')
  .action(async () => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');
    const { dispatchListCollections, resolveRemote } = await import('../client/dispatch.js');
    const ctx = {
      config,
      remoteOverride: globals.remoteOverride,
      tokenOverride: globals.tokenOverride,
      forceLocal: globals.forceLocal,
    };
    if (resolveRemote(ctx) === null) ensureDb();
    const collections = await dispatchListCollections(ctx);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(collections, null, 2));
    } else {
      if (collections.length === 0) {
        console.log('No collections found.');
      } else {
        console.log('Collections:');
        for (const c of collections) {
          console.log(`  ${c.name}  (${c.documentCount} docs, ${c.chunkCount} chunks)`);
        }
      }
    }
  });

collectionCommand
  .command('info')
  .argument('<name>', 'Collection name')
  .description('Show detailed info for a collection')
  .action(async (name: string) => {
    ensureDb();
    const { getCollectionInfo } = await import('../core/admin/collections.js');
    const info = getCollectionInfo(name);

    if (info === null) {
      if (globals.jsonOutput) {
        console.log('null');
      } else {
        console.error(`Collection "${name}" not found.`);
      }
      process.exitCode = 1;
      return;
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(info, null, 2));
    } else {
      console.log(`Collection: ${info.name}`);
      console.log(`  Documents:      ${info.documentCount}`);
      console.log(`  Chunks:         ${info.chunkCount}`);
      console.log(`  Content length: ${info.totalContentLength}`);
      console.log(`  Formats:        ${info.formats.join(', ') || '(none)'}`);
      console.log(`  Versions:       ${info.versions.join(', ') || '(none)'}`);
      console.log(`  Tags:           ${info.tags.join(', ') || '(none)'}`);
      console.log(`  Profile:        ${info.profileName ?? '(none)'}`);
      console.log(`  Created:        ${info.createdAt}`);
    }
  });

collectionCommand
  .command('prune')
  .argument('<name>', 'Collection name')
  .requiredOption('--docs-dir <path>', 'Root directory where source files were ingested from')
  .option('--dry-run', 'Report what would be pruned without deleting')
  .description('Remove documents whose source files no longer exist on disk')
  .action(async (name: string, opts: { docsDir: string; dryRun?: boolean }) => {
    ensureDb();
    const { pruneCollection } = await import('../core/admin/collections.js');
    const resolvedDocsDir = resolvePath(opts.docsDir);
    const result = pruneCollection(name, resolvedDocsDir, {
      dryRun: opts.dryRun,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (opts.dryRun === true) {
        console.log(`Dry run — would prune ${result.pruned} document(s), ${result.remaining} remaining.`);
      } else {
        console.log(`Pruned ${result.pruned} document(s), ${result.remaining} remaining.`);
      }
      if (result.prunedPaths.length > 0 && !globals.quiet) {
        for (const p of result.prunedPaths) {
          console.log(`  - ${p}`);
        }
      }
    }
  });

collectionCommand
  .command('drift')
  .argument('<name>', 'Collection name')
  .option('--profile <profile>', 'Profile name to compare against')
  .description('Detect if a collection\'s ingestion profile has drifted from the current config')
  .action(async (name: string, opts: { profile?: string }) => {
    ensureDb();
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const { resolveProfile, hashProfile } = await import('../config/profiles.js');
    const { profileHash } = resolveProfile(config, {
      profileName: opts.profile,
      collectionName: name,
    });

    const { detectProfileDrift } = await import('../core/admin/collections.js');
    const result = detectProfileDrift(name, profileHash);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (result.drifted) {
        console.log('DRIFT DETECTED');
        if (!globals.quiet) {
          console.log(`  Collection:    ${result.collectionName}`);
          console.log(`  Stored hash:   ${result.storedHash ?? '(none)'}`);
          console.log(`  Current hash:  ${result.currentHash}`);
          console.log(`  Stored profile: ${result.storedProfileName ?? '(none)'}`);
        }
      } else {
        console.log('No drift detected');
      }
    }
  });

// ── Version management ────────────────────────────────────────────

const versionCommand = adminCommand
  .command('version')
  .description('Manage entity versions (works with DOC_*, REF_*, EXP_* IDs)');

versionCommand
  .command('list')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .description('List versions for an entity')
  .action(async (entityId: string) => {
    ensureDb();
    const { listVersions } = await import('../core/admin/versions.js');
    const versions = listVersions(entityId);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(versions, null, 2));
    } else {
      if (versions.length === 0) {
        console.log('No versions found.');
      } else {
        console.log(`Versions for ${entityId}:`);
        for (const v of versions) {
          console.log(`  ${v.version}  (${v.version_scheme})`);
        }
      }
    }
  });

versionCommand
  .command('add')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .argument('<version>', 'Version string')
  .option('--scheme <scheme>', 'Version scheme', 'semver')
  .description('Add a version to an entity')
  .action(async (entityId: string, version: string, opts: { scheme: string }) => {
    ensureDb();
    const { addVersion } = await import('../core/admin/versions.js');
    addVersion(entityId, version, opts.scheme);

    if (!globals.quiet) {
      console.log(`Added version ${version} (${opts.scheme}) to ${entityId}`);
    }
  });

versionCommand
  .command('remove')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .argument('<version>', 'Version to remove')
  .description('Remove a version from an entity')
  .action(async (entityId: string, version: string) => {
    ensureDb();
    const { removeVersion } = await import('../core/admin/versions.js');
    removeVersion(entityId, version);

    if (!globals.quiet) {
      console.log(`Removed version ${version} from ${entityId}`);
    }
  });

versionCommand
  .command('set-scheme')
  .argument('<collection>', 'Collection name')
  .argument('<scheme>', 'New version scheme')
  .description('Bulk-update version scheme for all documents in a collection')
  .action(async (collection: string, scheme: string) => {
    ensureDb();
    const { setVersionScheme } = await import('../core/admin/versions.js');
    const result = setVersionScheme(collection, scheme);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Updated ${result.updated} version record(s) to scheme "${scheme}"`);
    }
  });
