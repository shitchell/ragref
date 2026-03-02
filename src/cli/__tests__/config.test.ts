// src/cli/__tests__/config.test.ts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import { loadConfig } from '../../config/loader.js';
import { getConfigValue, formatConfigValue, setConfigValue, resetConfigValue, listProfiles } from '../config.js';
import type { RagrefConfig } from '../../config/schema.js';

describe('getConfigValue', () => {
  it('gets a top-level key (search)', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'search');
    expect(result).toEqual(DEFAULT_CONFIG.search);
  });

  it('gets a nested key with dot notation (search.sigmoid_steepness = 6.0)', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'search.sigmoid_steepness');
    expect(result).toBe(6.0);
  });

  it('gets database.path', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'database.path');
    expect(result).toBe('~/.config/ragref/ragref.db');
  });

  it('returns undefined for nonexistent path', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'no.such.key');
    expect(result).toBeUndefined();
  });
});

describe('formatConfigValue', () => {
  it('formats number values', () => {
    expect(formatConfigValue(6.0)).toBe('6');
    expect(formatConfigValue(3.14)).toBe('3.14');
    expect(formatConfigValue(0)).toBe('0');
  });

  it('formats string values', () => {
    expect(formatConfigValue('hello')).toBe('hello');
    expect(formatConfigValue('')).toBe('');
  });

  it('formats boolean values', () => {
    expect(formatConfigValue(true)).toBe('true');
    expect(formatConfigValue(false)).toBe('false');
  });

  it('formats objects as JSON', () => {
    const obj = { a: 1, b: 'two' };
    expect(formatConfigValue(obj)).toBe(JSON.stringify(obj, null, 2));

    const arr = [1, 2, 3];
    expect(formatConfigValue(arr)).toBe(JSON.stringify(arr, null, 2));
  });
});

describe('config set', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-config-set-'));
    configPath = path.join(tmpDir, 'config.yaml');
    // Write a minimal config so loadConfig can read it
    fs.writeFileSync(configPath, '', 'utf-8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sets a numeric value', () => {
    // Default sigmoid_steepness is 6.0; set it to 8.0
    setConfigValue(configPath, 'search.sigmoid_steepness', '8.0');
    const config = loadConfig(configPath);
    expect(config.search.sigmoid_steepness).toBe(8.0);
  });

  it('sets a boolean value', () => {
    // Default summaries.lazy_on_search is false; set to true
    setConfigValue(configPath, 'summaries.lazy_on_search', 'true');
    const config = loadConfig(configPath);
    expect(config.summaries.lazy_on_search).toBe(true);
  });

  it('sets a string value', () => {
    setConfigValue(configPath, 'database.path', '/tmp/custom.db');
    const config = loadConfig(configPath);
    expect(config.database.path).toBe('/tmp/custom.db');
  });

  it('rejects unknown key paths', () => {
    expect(() => setConfigValue(configPath, 'nonexistent.key', 'value')).toThrow();
  });
});

describe('config reset', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-config-reset-'));
    configPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(configPath, '', 'utf-8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resets a value to schema default', () => {
    // Set sigmoid_steepness to 99, then reset it back to default (6.0)
    setConfigValue(configPath, 'search.sigmoid_steepness', '99');
    const modified = loadConfig(configPath);
    expect(modified.search.sigmoid_steepness).toBe(99);

    resetConfigValue(configPath, 'search.sigmoid_steepness');
    const reset = loadConfig(configPath);
    expect(reset.search.sigmoid_steepness).toBe(6.0);
  });
});

describe('listProfiles', () => {
  it('returns empty array when no profiles configured', () => {
    const result = listProfiles(DEFAULT_CONFIG);
    expect(result).toEqual([]);
  });

  it('returns profile summaries when profiles exist', () => {
    const config: RagrefConfig = {
      ...DEFAULT_CONFIG,
      profiles: {
        'as-docs': {
          chunking: {
            strategy: 'header',
            header_split_levels: [2, 3],
            delimiter_pattern: '^---+$',
            min_chunk_tokens: 100,
            max_chunk_tokens: 800,
            fixed_chunk_tokens: 500,
            fixed_overlap_tokens: 50,
            max_chunking_depth: 3,
            token_estimation: 'chars_div_4',
          },
          embedding: {
            provider: 'ollama',
            model: 'mxbai-embed-large-v1',
          },
          conversion: {
            output_format: 'markdown',
            strip_boilerplate: false,
          },
          summaries: {
            enabled: true,
            provider: 'anthropic',
            model: 'claude-haiku-4-5-20251001',
            prompt_template: 'Summarize: {content}',
          },
        },
      },
    };

    const result = listProfiles(config);
    expect(result).toEqual([
      {
        name: 'as-docs',
        chunkingStrategy: 'header',
        embeddingProvider: 'ollama',
        embeddingModel: 'mxbai-embed-large-v1',
        summariesEnabled: true,
      },
    ]);
  });
});
