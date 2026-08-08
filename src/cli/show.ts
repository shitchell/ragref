// src/cli/show.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { dispatchShow, resolveRemote } from '../client/dispatch.js';

export const showCommand = new Command('show')
  .description('Show a specific entity by ID')
  .argument('<id>', 'Entity ID (type detected from prefix)')
  .option('--with-related', 'Show related entities')
  .option('--with-chunks', 'For docs: show all chunks')
  .action(async (id: string, _opts: { withRelated?: boolean; withChunks?: boolean }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const ctx = {
      config,
      remoteOverride: globals.remoteOverride,
      tokenOverride: globals.tokenOverride,
      forceLocal: globals.forceLocal,
    };

    if (resolveRemote(ctx) === null) {
      const dbPath = resolvePath(config.database.path);
      createDatabase(dbPath, { dimensions: 384 });
    }

    const entity = await dispatchShow(ctx, id);

    if (entity === null) {
      console.error(`Entity not found: ${id}`);
      process.exit(1);
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(entity, null, 2));
    } else {
      for (const [key, value] of Object.entries(entity)) {
        if (key === 'content' && typeof value === 'string' && value.length > 500 && !globals.verbose) {
          console.log(`${key}: ${value.slice(0, 500)}...`);
        } else {
          console.log(`${key}: ${String(value)}`);
        }
      }
    }
  });
