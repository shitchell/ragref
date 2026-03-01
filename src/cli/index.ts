// src/cli/index.ts
import { Command } from 'commander';
import { resolveConfig } from '../config/loader.js';
import { globals } from './globals.js';

const program = new Command();

program
  .name('ragref')
  .description('Knowledge base for AI agents and humans')
  .version('0.1.0')
  .option('-c <overrides...>', 'Config overrides (key=value)')
  .option('--db <path>', 'Override database path')
  .option('--verbose', 'Verbose output', false)
  .option('--json', 'JSON output', false)
  .option('--quiet', 'Suppress non-essential output', false)
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts() as {
      c?: string[];
      db?: string;
      verbose?: boolean;
      json?: boolean;
      quiet?: boolean;
    };

    globals.config = resolveConfig({
      overrides: opts.c,
      dbPath: opts.db,
    });
    globals.verbose = opts.verbose ?? false;
    globals.jsonOutput = opts.json ?? false;
    globals.quiet = opts.quiet ?? false;
  });

// Import and register subcommands
// These will be added in Task 14
// program.addCommand(ingestCommand);
// program.addCommand(searchCommand);
// program.addCommand(adminCommand);
// program.addCommand(configCommand);

export { program };

// Entry point
if (process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts')) {
  program.parse();
}
