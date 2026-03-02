// src/cli/ref.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import {
  createRef,
  listRefs,
  updateRef,
  deleteRef,
  getRef,
} from '../core/entities/refs.js';
import type { ConfidenceLevel, SourceType } from '../types/enums.js';

function ensureDb(): void {
  const config = globals.config;
  if (config === null) throw new Error('Config not loaded');
  const dbPath = resolvePath(config.database.path);
  createDatabase(dbPath, { dimensions: 384 });
}

export const refCommand = new Command('ref')
  .description('Manage quick references');

refCommand
  .command('add')
  .description('Add a new quick reference')
  .requiredOption('--title <title>', 'Reference title')
  .requiredOption('--content <content>', 'Reference content')
  .option('--tags <tags>', 'Comma-separated tags')
  .option(
    '--confidence <level>',
    'Confidence level (very-low|low|medium|high|very-high)',
    'medium',
  )
  .option(
    '--source <source>',
    'Source type (tested|documented|observed|inferred|hearsay)',
    'inferred',
  )
  .option('--version <ver>', 'Tag ref with version (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--version-scheme <scheme>', 'Version comparison scheme (semver, string, prefix)', 'semver')
  .option('--link-to <id>', 'Link new ref to an existing entity')
  .action(async (opts: {
    title: string;
    content: string;
    tags?: string;
    confidence: string;
    source: string;
    version: string[];
    versionScheme: string;
    linkTo?: string;
  }) => {
    ensureDb();
    const ref = await createRef({
      title: opts.title,
      content: opts.content,
      tags: opts.tags?.split(',').map((t) => t.trim()),
      confidence: opts.confidence as ConfidenceLevel,
      source: opts.source as SourceType,
      version: opts.version.length > 0 ? opts.version : undefined,
      versionScheme: opts.versionScheme,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(ref, null, 2));
    } else {
      console.log(`Created: ${ref.id}`);
      console.log(`  title: ${ref.title}`);
      console.log(`  confidence: ${ref.confidence} | source: ${ref.source}`);
      if (ref.tags.length > 0) {
        console.log(`  tags: ${ref.tags.join(', ')}`);
      }
    }

    if (opts.linkTo !== undefined) {
      const { createEdge } = await import('../core/graph/edges.js');
      const { detectEntityType } = await import('../types/ids.js');
      const toType = detectEntityType(opts.linkTo);
      if (toType !== null) {
        const edge = createEdge({
          fromId: ref.id,
          fromType: 'ref',
          toId: opts.linkTo,
          toType: toType,
          relation: 'references',
        });
        if (!globals.quiet) {
          console.log(`  linked: ${ref.id} \u2014[references]\u2192 ${opts.linkTo} (edge ${edge.id})`);
        }
      } else {
        console.error(`Cannot detect entity type for --link-to target: ${opts.linkTo}`);
        process.exit(1);
      }
    }
  });

refCommand
  .command('list')
  .description('List quick references')
  .option('--tags <tags>', 'Filter by comma-separated tags')
  .option('--confidence-min <level>', 'Minimum confidence level')
  .option('--limit <n>', 'Max results', '20')
  .action((opts: {
    tags?: string;
    confidenceMin?: string;
    limit: string;
  }) => {
    ensureDb();
    const refs = listRefs({
      tags: opts.tags?.split(',').map((t) => t.trim()),
      confidenceMin: opts.confidenceMin as ConfidenceLevel | undefined,
      limit: Number(opts.limit),
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(refs, null, 2));
    } else {
      if (refs.length === 0) {
        console.log('No refs found.');
        return;
      }
      for (const ref of refs) {
        console.log(`[${ref.confidence}] ${ref.id} ${ref.title}`);
        console.log(`  source: ${ref.source} | tags: ${ref.tags.join(', ') || '(none)'}`);
      }
      console.log(`\n${refs.length} ref(s)`);
    }
  });

refCommand
  .command('update <id>')
  .description('Update a quick reference')
  .option('--title <title>', 'New title')
  .option('--content <content>', 'New content')
  .option('--tags <tags>', 'Replace tags (comma-separated)')
  .option('--confidence <level>', 'New confidence level')
  .option('--source <source>', 'New source type')
  .action(async (id: string, opts: {
    title?: string;
    content?: string;
    tags?: string;
    confidence?: string;
    source?: string;
  }) => {
    ensureDb();
    const updated = await updateRef(id, {
      title: opts.title,
      content: opts.content,
      tags: opts.tags?.split(',').map((t) => t.trim()),
      confidence: opts.confidence as ConfidenceLevel | undefined,
      source: opts.source as SourceType | undefined,
    });
    if (updated === null) {
      console.error(`Ref not found: ${id}`);
      process.exit(1);
    }
    if (globals.jsonOutput) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`Updated: ${updated.id}`);
      console.log(`  title: ${updated.title}`);
    }
  });

refCommand
  .command('delete <id>')
  .description('Delete a quick reference')
  .option('--yes', 'Skip confirmation')
  .action((id: string, opts: { yes?: boolean }) => {
    ensureDb();
    if (opts.yes !== true) {
      const ref = getRef(id);
      if (ref === null) {
        console.error(`Ref not found: ${id}`);
        process.exit(1);
      }
      console.error(`Deleting: ${ref.id} — "${ref.title}"`);
      console.error('Pass --yes to confirm.');
      process.exit(1);
    }
    const deleted = deleteRef(id);
    if (!deleted) {
      console.error(`Ref not found: ${id}`);
      process.exit(1);
    }
    if (!globals.quiet) {
      console.log(`Deleted: ${id}`);
    }
  });
