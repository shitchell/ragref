// src/cli/admin.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';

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
