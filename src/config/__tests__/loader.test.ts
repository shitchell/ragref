// src/config/__tests__/loader.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadConfig, resolveConfig, applyOverrides } from '../loader.js';
import { DEFAULT_CONFIG } from '../defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('DEFAULT_CONFIG', () => {
  it('has all required top-level keys', () => {
    expect(DEFAULT_CONFIG.search).toBeDefined();
    expect(DEFAULT_CONFIG.display).toBeDefined();
    expect(DEFAULT_CONFIG.summaries).toBeDefined();
    expect(DEFAULT_CONFIG.database).toBeDefined();
  });

  it('has sensible search defaults', () => {
    expect(DEFAULT_CONFIG.search.sigmoid_steepness).toBe(6.0);
    expect(DEFAULT_CONFIG.search.sigmoid_center).toBe(1.15);
    expect(DEFAULT_CONFIG.search.default_limit).toBe(10);
  });

  it('has remote block disabled by default', () => {
    expect(DEFAULT_CONFIG.remote).toBeDefined();
    expect(DEFAULT_CONFIG.remote.enabled).toBe(false);
    expect(DEFAULT_CONFIG.remote.timeout_ms).toBe(15000);
  });
});

describe('remote config', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-remote-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses remote block from yaml with env interpolation', () => {
    process.env['RAGREF_REMOTE_TEST_TOKEN'] = 'abc-123';
    const configPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(
      configPath,
      'remote:\n  enabled: true\n  url: https://example.invalid\n  token: ${RAGREF_REMOTE_TEST_TOKEN}\n  timeout_ms: 30000\n',
    );
    const config = loadConfig(configPath);
    expect(config.remote.enabled).toBe(true);
    expect(config.remote.url).toBe('https://example.invalid');
    expect(config.remote.token).toBe('abc-123');
    expect(config.remote.timeout_ms).toBe(30000);
    delete process.env['RAGREF_REMOTE_TEST_TOKEN'];
  });
});

describe('applyOverrides', () => {
  it('applies dot-path overrides to config', () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const result = applyOverrides(config, [
      'search.default_limit=20',
      'display.preview_length=200',
    ]);
    expect(result.search.default_limit).toBe(20);
    expect(result.display.preview_length).toBe(200);
  });

  it('throws on invalid key path', () => {
    const config = structuredClone(DEFAULT_CONFIG);
    expect(() =>
      applyOverrides(config, ['nonexistent.key=value']),
    ).toThrow();
  });
});

describe('loadConfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns defaults when no config file exists', () => {
    const config = loadConfig(path.join(tmpDir, 'nonexistent.yaml'));
    expect(config.search.default_limit).toBe(DEFAULT_CONFIG.search.default_limit);
  });

  it('merges user config over defaults', () => {
    const configPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(
      configPath,
      'search:\n  default_limit: 25\n',
    );
    const config = loadConfig(configPath);
    expect(config.search.default_limit).toBe(25);
    // Other defaults preserved
    expect(config.search.sigmoid_steepness).toBe(6.0);
  });

  it('resolves environment variable references', () => {
    process.env['RAGREF_TEST_KEY'] = 'test-api-key';
    const configPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(
      configPath,
      'api_keys:\n  openai: ${RAGREF_TEST_KEY}\n',
    );
    const config = loadConfig(configPath);
    expect(config.api_keys?.openai).toBe('test-api-key');
    delete process.env['RAGREF_TEST_KEY'];
  });
});
