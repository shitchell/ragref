// src/cli/index.ts — updated with all commands
import { Command } from 'commander';
import { resolveConfig } from '../config/loader.js';
import { globals } from './globals.js';
import { adminCommand } from './admin.js';
import { ingestCommand } from './ingest.js';
import { searchCommand } from './search.js';
import { showCommand } from './show.js';
import { refCommand } from './ref.js';
import { exampleCommand } from './example.js';
import { graphCommand } from './graph.js';
import { configCommand } from './config.js';
import { evalCommand } from './eval.js';
import { serveCommand } from './serve.js';

const program = new Command();

program
  .name('ragref')
  .description('Knowledge base for AI agents and humans')
  .version('0.1.0', '-V, --app-version')
  .option('-c <overrides...>', 'Config overrides (key=value)')
  .option('--db <path>', 'Override database path')
  .option('--verbose', 'Verbose output', false)
  .option('--json', 'JSON output', false)
  .option('--quiet', 'Suppress non-essential output', false)
  .option('--remote <url>', 'Override remote server URL (also activates remote dispatch even when remote.enabled=false)')
  .option('--token <token>', 'Override remote bearer token (also activates remote dispatch even when remote.enabled=false)')
  .option('--local', 'Force local execution (ignore remote config and any --remote/--token flags)', false)
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts() as {
      c?: string[];
      db?: string;
      verbose?: boolean;
      json?: boolean;
      quiet?: boolean;
      remote?: string;
      token?: string;
      local?: boolean;
    };

    globals.config = resolveConfig({
      overrides: opts.c,
      dbPath: opts.db,
    });
    globals.verbose = opts.verbose ?? false;
    globals.jsonOutput = opts.json ?? false;
    globals.quiet = opts.quiet ?? false;
    globals.remoteOverride = opts.remote;
    globals.tokenOverride = opts.token;
    globals.forceLocal = opts.local ?? false;
  });

program.addCommand(adminCommand);
program.addCommand(ingestCommand);
program.addCommand(searchCommand);
program.addCommand(showCommand);
program.addCommand(refCommand);
program.addCommand(exampleCommand);
program.addCommand(graphCommand);
program.addCommand(configCommand);
program.addCommand(evalCommand);
program.addCommand(serveCommand);

export { program };

if (process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts')) {
  program.parse();
}
