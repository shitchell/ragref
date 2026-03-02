// src/config/loader.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import yaml from 'js-yaml';
import { RagrefConfigSchema, type RagrefConfig } from './schema.js';
import { DEFAULT_CONFIG } from './defaults.js';

/**
 * Resolve ~ and environment variables in a string.
 */
function resolveEnvVars(value: string): string {
  // Replace ${VAR_NAME} with environment variable values
  return value.replace(/\$\{([^}]+)\}/g, (_match, varName: string) => {
    return process.env[varName] ?? '';
  });
}

/**
 * Recursively resolve environment variables in all string values.
 */
function resolveEnvVarsDeep(obj: unknown): unknown {
  if (typeof obj === 'string') return resolveEnvVars(obj);
  if (Array.isArray(obj)) return obj.map(resolveEnvVarsDeep);
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = resolveEnvVarsDeep(value);
    }
    return result;
  }
  return obj;
}

/**
 * Resolve ~ to home directory in a path string.
 */
export function resolvePath(p: string): string {
  if (p.startsWith('~/')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/**
 * Deep merge source into target (source wins on conflicts).
 */
function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const targetValue = result[key];
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      targetValue !== null &&
      typeof targetValue === 'object' &&
      !Array.isArray(targetValue)
    ) {
      result[key] = deepMerge(
        targetValue as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Load config from YAML file, merge over defaults, validate with Zod.
 */
export function loadConfig(configPath?: string): RagrefConfig {
  const resolvedPath = configPath
    ? resolvePath(configPath)
    : resolvePath('~/.config/ragref/config.yaml');

  let userConfig: Record<string, unknown> = {};

  if (fs.existsSync(resolvedPath)) {
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = yaml.load(raw);
    if (parsed !== null && typeof parsed === 'object') {
      userConfig = resolveEnvVarsDeep(parsed) as Record<string, unknown>;
    }
  }

  const merged = deepMerge(
    DEFAULT_CONFIG as unknown as Record<string, unknown>,
    userConfig,
  );

  return RagrefConfigSchema.parse(merged);
}

/**
 * Apply -c key=value overrides to a config object.
 * Dot-path notation: search.default_limit=20
 */
export function applyOverrides(
  config: RagrefConfig,
  overrides: string[],
): RagrefConfig {
  const obj = structuredClone(config) as Record<string, unknown>;

  for (const override of overrides) {
    const eqIndex = override.indexOf('=');
    if (eqIndex === -1) {
      throw new Error(`Invalid override format: "${override}" (expected key=value)`);
    }

    const keyPath = override.slice(0, eqIndex);
    const rawValue = override.slice(eqIndex + 1);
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
  }

  return RagrefConfigSchema.parse(obj);
}

/**
 * Resolve the full config: load from file, apply overrides, resolve DB path.
 */
export function resolveConfig(options: {
  configPath?: string;
  overrides?: string[];
  dbPath?: string;
}): RagrefConfig {
  let config = loadConfig(options.configPath);

  if (options.overrides !== undefined && options.overrides.length > 0) {
    config = applyOverrides(config, options.overrides);
  }

  if (options.dbPath !== undefined) {
    config = { ...config, database: { ...config.database, path: options.dbPath } };
  }

  return config;
}

/**
 * Write a config object to a YAML file.
 */
export function writeConfig(configPath: string, config: Record<string, unknown>): void {
  const yamlStr = yaml.dump(config, { indent: 2, lineWidth: 120, noRefs: true, sortKeys: false });
  fs.writeFileSync(configPath, yamlStr, 'utf-8');
}

/**
 * Get the default config directory path.
 */
export function getConfigDir(): string {
  return resolvePath('~/.config/ragref');
}
