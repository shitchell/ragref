// src/eval/__tests__/results.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { saveResult, loadResult, listResults } from '../results.js';
import type { EvalRunResult } from '../results.js';
import type { Scoreboard } from '../scorer.js';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-results-'));
}

function makeResult(overrides: Partial<EvalRunResult> = {}): EvalRunResult {
  const scoreboard: Scoreboard = {
    configName: 'test-config',
    queryCount: 2,
    recallAt: { 1: 0.5, 3: 0.75, 5: 1.0, 10: 1.0 },
    mrr: 0.75,
    byTag: {
      'difficulty:easy': { recallAt5: 1.0, mrr: 1.0, queryCount: 1 },
      'difficulty:hard': { recallAt5: 0.5, mrr: 0.5, queryCount: 1 },
    },
    totalRetrievalTimeMs: 125,
  };

  return {
    id: 'run-001',
    configName: 'test-config',
    timestamp: '2026-03-04T12:30:00.000Z',
    queryFile: '/path/to/queries.json',
    searchConfig: { topK: 10, minScore: 0.3 },
    results: [
      {
        queryId: 'QRY001',
        query: 'How to create a work order',
        tags: ['difficulty:easy'],
        retrievalTimeMs: 50,
        recallAt: { 1: 1.0, 3: 1.0, 5: 1.0, 10: 1.0 },
        mrr: 1.0,
        topResults: [
          {
            id: 'doc-1',
            entityType: 'doc',
            score: 0.95,
            isGold: true,
            matchedKeywordGroup: 0,
          },
          {
            id: 'doc-2',
            entityType: 'ref',
            score: 0.8,
            isGold: false,
          },
        ],
      },
      {
        queryId: 'QRY002',
        query: 'Equipment maintenance schedule',
        tags: ['difficulty:hard'],
        retrievalTimeMs: 75,
        recallAt: { 1: 0.0, 3: 0.5, 5: 1.0, 10: 1.0 },
        mrr: 0.5,
        topResults: [
          {
            id: 'doc-3',
            entityType: 'doc',
            score: 0.7,
            isGold: false,
          },
          {
            id: 'doc-4',
            entityType: 'doc',
            score: 0.65,
            isGold: true,
            matchedKeywordGroup: 0,
          },
        ],
      },
    ],
    scoreboard,
    ...overrides,
  };
}

describe('saveResult', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates a JSON file with the correct naming pattern', () => {
    const result = makeResult();
    const filePath = saveResult(result, tmpDir);

    expect(fs.existsSync(filePath)).toBe(true);
    const fileName = path.basename(filePath);
    // Timestamp colons/dots replaced with dashes, then underscore, then config name
    expect(fileName).toBe('2026-03-04T12-30-00-000Z_test-config.json');
  });

  it('sanitizes unsafe characters in config name', () => {
    const result = makeResult({ configName: 'my config/v2..latest' });
    const filePath = saveResult(result, tmpDir);
    const fileName = path.basename(filePath);
    // Slashes and dots in config name should be replaced with underscores
    expect(fileName).toBe('2026-03-04T12-30-00-000Z_my_config_v2__latest.json');
  });

  it('creates the results directory if it does not exist', () => {
    const nestedDir = path.join(tmpDir, 'deep', 'nested', 'results');
    const result = makeResult();
    const filePath = saveResult(result, nestedDir);

    expect(fs.existsSync(filePath)).toBe(true);
    expect(path.dirname(filePath)).toBe(nestedDir);
  });

  it('writes valid JSON content', () => {
    const result = makeResult();
    const filePath = saveResult(result, tmpDir);
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    expect(parsed).toBeDefined();
    expect(typeof parsed).toBe('object');
  });

  it('returns the full file path', () => {
    const result = makeResult();
    const filePath = saveResult(result, tmpDir);
    expect(path.isAbsolute(filePath)).toBe(true);
    expect(filePath.startsWith(tmpDir)).toBe(true);
  });
});

describe('loadResult', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('round-trips: saved data matches loaded data', () => {
    const original = makeResult();
    const filePath = saveResult(original, tmpDir);
    const loaded = loadResult(filePath);

    expect(loaded.id).toBe(original.id);
    expect(loaded.configName).toBe(original.configName);
    expect(loaded.timestamp).toBe(original.timestamp);
    expect(loaded.queryFile).toBe(original.queryFile);
    expect(loaded.searchConfig).toEqual(original.searchConfig);
    expect(loaded.results).toEqual(original.results);
    expect(loaded.scoreboard).toEqual(original.scoreboard);
  });

  it('preserves optional fields when present', () => {
    const original = makeResult({
      profileName: 'default',
      profileHash: 'abc123def',
    });
    const filePath = saveResult(original, tmpDir);
    const loaded = loadResult(filePath);

    expect(loaded.profileName).toBe('default');
    expect(loaded.profileHash).toBe('abc123def');
  });

  it('preserves optional fields as undefined when absent', () => {
    const original = makeResult();
    // Ensure profileName and profileHash are not set
    delete (original as Record<string, unknown>)['profileName'];
    delete (original as Record<string, unknown>)['profileHash'];
    const filePath = saveResult(original, tmpDir);
    const loaded = loadResult(filePath);

    expect(loaded.profileName).toBeUndefined();
    expect(loaded.profileHash).toBeUndefined();
  });

  it('preserves topResults with optional matchedKeywordGroup', () => {
    const original = makeResult();
    const filePath = saveResult(original, tmpDir);
    const loaded = loadResult(filePath);

    // First query, first result has matchedKeywordGroup
    expect(loaded.results[0]!.topResults[0]!.matchedKeywordGroup).toBe(0);
    // First query, second result does not
    expect(loaded.results[0]!.topResults[1]!.matchedKeywordGroup).toBeUndefined();
  });
});

describe('listResults', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns empty array for non-existent directory', () => {
    const result = listResults(path.join(tmpDir, 'does-not-exist'));
    expect(result).toEqual([]);
  });

  it('returns empty array for empty directory', () => {
    const result = listResults(tmpDir);
    expect(result).toEqual([]);
  });

  it('ignores non-JSON files', () => {
    fs.writeFileSync(path.join(tmpDir, 'notes.txt'), 'not a result');
    fs.writeFileSync(path.join(tmpDir, 'data.csv'), 'a,b,c');
    const result = listResults(tmpDir);
    expect(result).toEqual([]);
  });

  it('lists result files sorted newest-first', () => {
    // Save three results with different timestamps
    const r1 = makeResult({
      id: 'run-001',
      timestamp: '2026-03-01T10:00:00.000Z',
      configName: 'alpha',
    });
    const r2 = makeResult({
      id: 'run-002',
      timestamp: '2026-03-02T10:00:00.000Z',
      configName: 'beta',
    });
    const r3 = makeResult({
      id: 'run-003',
      timestamp: '2026-03-03T10:00:00.000Z',
      configName: 'gamma',
    });

    saveResult(r1, tmpDir);
    saveResult(r2, tmpDir);
    saveResult(r3, tmpDir);

    const files = listResults(tmpDir);
    expect(files).toHaveLength(3);

    // Newest first: r3, r2, r1
    expect(path.basename(files[0]!)).toContain('2026-03-03');
    expect(path.basename(files[1]!)).toContain('2026-03-02');
    expect(path.basename(files[2]!)).toContain('2026-03-01');
  });

  it('returns absolute file paths', () => {
    const r = makeResult();
    saveResult(r, tmpDir);

    const files = listResults(tmpDir);
    expect(files).toHaveLength(1);
    expect(path.isAbsolute(files[0]!)).toBe(true);
  });

  it('handles multiple configs at the same timestamp', () => {
    const r1 = makeResult({
      id: 'run-a',
      timestamp: '2026-03-04T12:00:00.000Z',
      configName: 'config-a',
    });
    const r2 = makeResult({
      id: 'run-b',
      timestamp: '2026-03-04T12:00:00.000Z',
      configName: 'config-b',
    });

    saveResult(r1, tmpDir);
    saveResult(r2, tmpDir);

    const files = listResults(tmpDir);
    expect(files).toHaveLength(2);
  });
});
