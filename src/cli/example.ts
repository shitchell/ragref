// src/cli/example.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import {
  createExample,
  listExamples,
  updateExample,
  deleteExample,
  getExample,
} from '../core/entities/examples.js';

function ensureDb(): void {
  const config = globals.config;
  if (config === null) throw new Error('Config not loaded');
  const dbPath = resolvePath(config.database.path);
  createDatabase(dbPath, { dimensions: 384 });
}

export const exampleCommand = new Command('example')
  .description('Manage code examples');

exampleCommand
  .command('add')
  .description('Add a new code example')
  .requiredOption('--title <title>', 'Example title')
  .requiredOption('--content <content>', 'Example content')
  .option('--language <language>', 'Programming language', 'typescript')
  .option('--context <context>', 'Usage context or explanation')
  .option('--tags <tags>', 'Comma-separated tags')
  .option('--version <ver>', 'Tag example with version (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--version-scheme <scheme>', 'Version comparison scheme (semver, string, prefix)', 'semver')
  .option('--link-to <id>', 'Link new example to an existing entity')
  .action(async (opts: {
    title: string;
    content: string;
    language: string;
    context?: string;
    tags?: string;
    version: string[];
    versionScheme: string;
    linkTo?: string;
  }) => {
    ensureDb();
    const example = await createExample({
      title: opts.title,
      content: opts.content,
      language: opts.language,
      context: opts.context,
      tags: opts.tags?.split(',').map((t) => t.trim()),
      version: opts.version.length > 0 ? opts.version : undefined,
      versionScheme: opts.versionScheme,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(example, null, 2));
    } else {
      console.log(`Created: ${example.id}`);
      console.log(`  title: ${example.title}`);
      console.log(`  language: ${example.language}${example.context !== null ? ` | context: ${example.context}` : ''}`);
      if (example.tags.length > 0) {
        console.log(`  tags: ${example.tags.join(', ')}`);
      }
    }

    if (opts.linkTo !== undefined) {
      const { createEdge } = await import('../core/graph/edges.js');
      const { detectEntityType } = await import('../types/ids.js');
      const toType = detectEntityType(opts.linkTo);
      if (toType !== null) {
        const edge = createEdge({
          fromId: example.id,
          fromType: 'example',
          toId: opts.linkTo,
          toType: toType,
          relation: 'demonstrates',
        });
        if (!globals.quiet) {
          console.log(`  linked: ${example.id} \u2014[demonstrates]\u2192 ${opts.linkTo} (edge ${edge.id})`);
        }
      } else {
        console.error(`Cannot detect entity type for --link-to target: ${opts.linkTo}`);
        process.exit(1);
      }
    }
  });

exampleCommand
  .command('list')
  .description('List code examples')
  .option('--tags <tags>', 'Filter by comma-separated tags')
  .option('--language <language>', 'Filter by programming language')
  .option('--limit <n>', 'Max results', '20')
  .action((opts: {
    tags?: string;
    language?: string;
    limit: string;
  }) => {
    ensureDb();
    const examples = listExamples({
      tags: opts.tags?.split(',').map((t) => t.trim()),
      language: opts.language,
      limit: Number(opts.limit),
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(examples, null, 2));
    } else {
      if (examples.length === 0) {
        console.log('No examples found.');
        return;
      }
      for (const example of examples) {
        console.log(`[${example.language}] ${example.id} ${example.title}`);
        console.log(`  context: ${example.context ?? '(none)'} | tags: ${example.tags.join(', ') || '(none)'}`);
      }
      console.log(`\n${examples.length} example(s)`);
    }
  });

exampleCommand
  .command('update <id>')
  .description('Update a code example')
  .option('--title <title>', 'New title')
  .option('--content <content>', 'New content')
  .option('--language <language>', 'New programming language')
  .option('--context <context>', 'New usage context')
  .option('--tags <tags>', 'Replace tags (comma-separated)')
  .action(async (id: string, opts: {
    title?: string;
    content?: string;
    language?: string;
    context?: string;
    tags?: string;
  }) => {
    ensureDb();
    const updated = await updateExample(id, {
      title: opts.title,
      content: opts.content,
      language: opts.language,
      context: opts.context,
      tags: opts.tags?.split(',').map((t) => t.trim()),
    });
    if (updated === null) {
      console.error(`Example not found: ${id}`);
      process.exit(1);
    }
    if (globals.jsonOutput) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`Updated: ${updated.id}`);
      console.log(`  title: ${updated.title}`);
    }
  });

exampleCommand
  .command('delete <id>')
  .description('Delete a code example')
  .option('--yes', 'Skip confirmation')
  .action((id: string, opts: { yes?: boolean }) => {
    ensureDb();
    if (opts.yes !== true) {
      const example = getExample(id);
      if (example === null) {
        console.error(`Example not found: ${id}`);
        process.exit(1);
      }
      console.error(`Deleting: ${example.id} — "${example.title}"`);
      console.error('Pass --yes to confirm.');
      process.exit(1);
    }
    const deleted = deleteExample(id);
    if (!deleted) {
      console.error(`Example not found: ${id}`);
      process.exit(1);
    }
    if (!globals.quiet) {
      console.log(`Deleted: ${id}`);
    }
  });
