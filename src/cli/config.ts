// src/cli/config.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { loadConfig, resolvePath, writeConfig } from '../config/loader.js';
import type { RagrefConfig } from '../config/schema.js';
import { RagrefConfigSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';

// ── Profile listing ───────────────────────────────────────────────────

export interface ProfileSummary {
  name: string;
  chunkingStrategy: string;
  embeddingProvider: string;
  embeddingModel: string;
  summariesEnabled: boolean;
}

/**
 * Extract a summary of each configured ingestion profile.
 * Returns an empty array when no profiles are configured.
 */
export function listProfiles(config: RagrefConfig): ProfileSummary[] {
  return Object.entries(config.profiles).map(([name, profile]) => ({
    name,
    chunkingStrategy: profile.chunking.strategy,
    embeddingProvider: profile.embedding.provider,
    embeddingModel: profile.embedding.model,
    summariesEnabled: profile.summaries.enabled,
  }));
}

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

/**
 * Set a config value by dot-separated key path, coercing to the existing type.
 * Writes the updated config back to the YAML file.
 */
export function setConfigValue(configPath: string, keyPath: string, rawValue: string): void {
  const config = loadConfig(configPath);
  const obj = structuredClone(config) as Record<string, unknown>;

  const parts = keyPath.split('.');

  // Navigate to parent
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part === undefined) throw new Error(`Invalid key path: "${keyPath}"`);
    const next = current[part];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      throw new Error(`Invalid config key path: "${keyPath}"`);
    }
    current = next as Record<string, unknown>;
  }

  const lastPart = parts[parts.length - 1];
  if (lastPart === undefined || !(lastPart in current)) {
    throw new Error(`Unknown config key: "${keyPath}"`);
  }

  // Coerce value to match existing type
  const existing = current[lastPart];
  if (typeof existing === 'number') {
    current[lastPart] = Number(rawValue);
  } else if (typeof existing === 'boolean') {
    current[lastPart] = rawValue === 'true';
  } else {
    current[lastPart] = rawValue;
  }

  // Validate through Zod
  RagrefConfigSchema.parse(obj);

  // Write back
  writeConfig(configPath, obj);
}

/**
 * Reset a config value to its schema default.
 */
export function resetConfigValue(configPath: string, keyPath: string): void {
  const defaultValue = getConfigValue(
    DEFAULT_CONFIG as unknown as Record<string, unknown>,
    keyPath,
  );

  if (defaultValue === undefined) {
    throw new Error(`Unknown config key: "${keyPath}"`);
  }

  setConfigValue(configPath, keyPath, String(defaultValue));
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

configCommand
  .command('set <path> <value>')
  .description('Set a config value by dot-separated path')
  .action((keyPath: string, rawValue: string) => {
    const configPath = resolvePath('~/.config/ragref/config.yaml');
    try {
      setConfigValue(configPath, keyPath, rawValue);
      if (!globals.quiet) {
        console.log(`Set ${keyPath} = ${rawValue}`);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

configCommand
  .command('reset <path>')
  .description('Reset a config value to its schema default')
  .action((keyPath: string) => {
    const configPath = resolvePath('~/.config/ragref/config.yaml');
    try {
      const defaultValue = getConfigValue(
        DEFAULT_CONFIG as unknown as Record<string, unknown>,
        keyPath,
      );
      if (defaultValue === undefined) {
        throw new Error(`Unknown config key: "${keyPath}"`);
      }
      resetConfigValue(configPath, keyPath);
      if (!globals.quiet) {
        console.log(`Reset ${keyPath} = ${formatConfigValue(defaultValue)}`);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

configCommand
  .command('profiles')
  .description('List all configured ingestion profiles')
  .action(() => {
    const config = globals.config;
    if (config === null) {
      console.error('Config not loaded');
      process.exitCode = 1;
      return;
    }

    const profiles = listProfiles(config);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(profiles, null, 2));
      return;
    }

    if (profiles.length === 0) {
      console.log('No custom profiles configured. Using defaults.');
      return;
    }

    for (const p of profiles) {
      console.log(`${p.name}:`);
      console.log(`  Chunking strategy: ${p.chunkingStrategy}`);
      console.log(`  Embedding: ${p.embeddingProvider}/${p.embeddingModel}`);
      console.log(`  Summaries: ${p.summariesEnabled ? 'enabled' : 'disabled'}`);
    }
  });
