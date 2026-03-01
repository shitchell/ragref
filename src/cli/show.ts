// src/cli/show.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase, getDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { detectEntityType } from '../types/ids.js';

export const showCommand = new Command('show')
  .description('Show a specific entity by ID')
  .argument('<id>', 'Entity ID (type detected from prefix)')
  .option('--with-related', 'Show related entities')
  .option('--with-chunks', 'For docs: show all chunks')
  .action((id: string, opts: { withRelated?: boolean; withChunks?: boolean }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });
    const db = getDatabase();

    const entityType = detectEntityType(id);

    let entity: Record<string, unknown> | undefined;

    switch (entityType) {
      case 'doc':
        entity = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
        break;
      case 'chunk':
        entity = db.prepare('SELECT * FROM chunks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
        break;
      case 'ref':
        entity = db.prepare('SELECT * FROM refs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
        break;
      case 'example':
        entity = db.prepare('SELECT * FROM examples WHERE id = ?').get(id) as Record<string, unknown> | undefined;
        break;
      default:
        console.error(`Unknown entity type for ID: ${id}`);
        process.exit(1);
    }

    if (entity === undefined) {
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
