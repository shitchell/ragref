// src/cli/config.ts
import { Command } from 'commander';
import { globals } from './globals.js';

/**
 * Traverse a config object using a dot-separated key path.
 * Returns `undefined` for nonexistent paths.
 */
export function getConfigValue(
  config: Record<string, unknown>,
  keyPath: string,
): unknown {
  const parts = keyPath.split('.');
  let current: unknown = config;

  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

/**
 * Format a config value for human-readable CLI output.
 *
 * - Strings are returned as-is
 * - Numbers and booleans use String()
 * - Objects and arrays use JSON.stringify with 2-space indent
 */
export function formatConfigValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

// ── CLI command group ─────────────────────────────────────────────────

export const configCommand = new Command('config')
  .description('Inspect and manage ragref configuration');

configCommand
  .command('show')
  .description('Print the full resolved configuration as JSON')
  .action(() => {
    const config = globals.config;
    if (config === null) {
      console.error('Config not loaded');
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(config, null, 2));
  });

configCommand
  .command('get <path>')
  .description('Print a single config value by dot-separated path')
  .action((keyPath: string) => {
    const config = globals.config;
    if (config === null) {
      console.error('Config not loaded');
      process.exitCode = 1;
      return;
    }

    const value = getConfigValue(config as unknown as Record<string, unknown>, keyPath);

    if (value === undefined) {
      console.error(`Config key not found: ${keyPath}`);
      process.exitCode = 1;
      return;
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(value));
    } else {
      console.log(formatConfigValue(value));
    }
  });
