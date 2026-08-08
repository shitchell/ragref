// src/cli/serve.ts — `ragref serve` (design D1/D2 — REST + auth)
import { Command } from 'commander';
import { globals } from './globals.js';
import { resolvePath } from '../config/loader.js';
import { createDatabase } from '../core/db/connection.js';
import { startServer } from '../server/index.js';
import { resolveServerToken } from '../server/auth.js';

interface ServeOptions {
  host: string;
  port: string;
  db?: string;
  tokenEnv: string;
  tokenFile?: string;
  logLevel: string;
}

export const serveCommand = new Command('serve')
  .description('Run the ragref HTTP server')
  .option('--host <host>', 'Bind host', '127.0.0.1')
  .option('--port <port>', 'Bind port', '8080')
  .option('--db <path>', 'Override database path')
  .option('--token-env <name>', 'Env var holding the bearer token', 'RAGREF_AUTH_TOKEN')
  .option('--token-file <path>', 'File containing the bearer token (overrides env)')
  .option('--log-level <level>', 'Log level (error|warn|info|debug)', 'info')
  .action(async (opts: ServeOptions) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const port = Number.parseInt(opts.port, 10);
    if (!Number.isFinite(port) || port < 0 || port > 65535) {
      console.error(`Invalid --port: ${opts.port}`);
      process.exit(1);
    }

    const dbPath = resolvePath(opts.db ?? config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    const token = resolveServerToken({
      tokenEnv: opts.tokenEnv,
      tokenFile: opts.tokenFile,
    });
    if (token === null) {
      console.error(
        `No bearer token configured. Set $${opts.tokenEnv} or pass --token-file <path>.`,
      );
      process.exit(1);
    }

    const handle = await startServer({
      host: opts.host,
      port,
      token,
      config,
      version: '0.1.0',
    });

    if (!globals.quiet) {
      console.error(`ragref server listening on ${handle.url}`);
      console.error(`  db: ${dbPath}`);
      console.error(`  log-level: ${opts.logLevel}`);
    }

    const shutdown = (signal: string) => {
      if (!globals.quiet) {
        console.error(`received ${signal}, shutting down`);
      }
      void handle.close().then(() => process.exit(0));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  });
