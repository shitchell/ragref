// src/__tests__/e2e-phase4-versions.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestFile } from '../core/ingest/pipeline.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { addVersion, listVersions, setVersionScheme } from '../core/admin/versions.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 4 E2E: version scoring', () => {
  let tmpDir: string;
  let docsDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p4-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full version workflow: multi-version ingest, version-scored search, admin ops', async () => {
    // ── 1. Create and ingest a doc with multiple versions ───────────
    const filePath = path.join(docsDir, 'maintenance.md');
    fs.writeFileSync(
      filePath,
      [
        '# Maintenance Module',
        '',
        '## Work Order Creation',
        '',
        'Create work orders from the maintenance planning screen.',
        'Select the equipment, assign a craft, and set the priority.',
        '',
        '## Scheduling',
        '',
        'Use the scheduling calendar to assign work orders to dates.',
        'Drag and drop work orders onto the calendar grid.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    const ingestResult = await ingestFile({
      filePath,
      collectionName: 'test-versions',
      docsDir,
      profile,
      version: ['9.6.0', '9.6.2'],
      versionScheme: 'semver',
      tags: ['maintenance'],
    });

    expect(ingestResult.skipped).toBe(false);
    expect(ingestResult.chunkCount).toBeGreaterThan(0);

    // ── 2. Verify versions stored via listVersions ──────────────────
    const versions = listVersions(ingestResult.documentId);
    expect(versions).toHaveLength(2);
    const versionStrings = versions.map((v) => v.version).sort();
    expect(versionStrings).toEqual(['9.6.0', '9.6.2']);
    expect(versions[0]?.version_scheme).toBe('semver');

    // ── 3. Search with queryVersion: '9.6.0' — exact match ─────────
    const exactResults = await hybridSearch({
      query: 'maintenance work order creation',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.0',
    });

    expect(exactResults.length).toBeGreaterThan(0);
    // The result should have a positive score (exact version match gives multiplier 1.0)
    expect(exactResults[0]?.score).toBeGreaterThan(0);

    // ── 4. Search with disjoint version — should still return results
    //    but with lower scores due to version_disjoint multiplier ────
    const disjointResults = await hybridSearch({
      query: 'maintenance work order creation',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '8.0.0',
    });

    // With default config, version_disjoint = 0.0, so disjoint-versioned
    // results get zeroed out and may not appear. Verify the scoring logic
    // works correctly either way.
    if (disjointResults.length > 0) {
      // If results do appear, their scores should be lower than exact-match results
      const exactTopScore = exactResults[0]?.score ?? 0;
      const disjointTopScore = disjointResults[0]?.score ?? 0;
      expect(disjointTopScore).toBeLessThan(exactTopScore);
    }

    // ── 5. Search without queryVersion — no version scoring applied ─
    const unversionedResults = await hybridSearch({
      query: 'maintenance work order creation',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(unversionedResults.length).toBeGreaterThan(0);
    // Without queryVersion, multiplier is 1.0 — same as exact match
    // So scores should be comparable to exact-version results
    const unversionedTopScore = unversionedResults[0]?.score ?? 0;
    const exactTopScore = exactResults[0]?.score ?? 0;
    expect(Math.abs(unversionedTopScore - exactTopScore)).toBeLessThan(0.1);

    // ── 6. Admin: add another version ───────────────────────────────
    addVersion(ingestResult.documentId, '9.6.4');
    const updatedVersions = listVersions(ingestResult.documentId);
    expect(updatedVersions).toHaveLength(3);
    expect(updatedVersions.map((v) => v.version).sort()).toEqual([
      '9.6.0',
      '9.6.2',
      '9.6.4',
    ]);

    // ── 7. Admin: change scheme via setVersionScheme ─────────────────
    const schemeResult = setVersionScheme('test-versions', 'string');
    expect(schemeResult.updated).toBeGreaterThan(0);

    // Verify scheme changed
    const schemeVersions = listVersions(ingestResult.documentId);
    for (const v of schemeVersions) {
      expect(v.version_scheme).toBe('string');
    }

    // ── 8. Search after scheme change — string strategy uses exact match
    const stringResults = await hybridSearch({
      query: 'maintenance work order creation',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.0',
    });
    expect(stringResults.length).toBeGreaterThan(0);
  }, 60_000);

  it('version scoring differentiates close vs distant versions', async () => {
    // Ingest two docs: one versioned 9.6.0, one versioned 7.0.0
    const file1 = path.join(docsDir, 'doc-v96.md');
    fs.writeFileSync(
      file1,
      '# Pump Configuration v9.6\n\nConfigure centrifugal pump parameters for vibration monitoring.',
    );

    const file2 = path.join(docsDir, 'doc-v70.md');
    fs.writeFileSync(
      file2,
      '# Pump Configuration v7.0\n\nConfigure centrifugal pump parameters for vibration monitoring.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    const result1 = await ingestFile({
      filePath: file1,
      collectionName: 'version-compare',
      docsDir,
      profile,
      version: '9.6.0',
    });

    const result2 = await ingestFile({
      filePath: file2,
      collectionName: 'version-compare',
      docsDir,
      profile,
      version: '7.0.0',
    });

    expect(result1.skipped).toBe(false);
    expect(result2.skipped).toBe(false);

    // Search with queryVersion 9.6.2 — the 9.6.0 doc should score higher
    // because it's in the same major.minor (subset relation, multiplier 0.85)
    // vs the 7.0.0 doc which is disjoint (multiplier 0.0)
    const results = await hybridSearch({
      query: 'pump configuration vibration',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.2',
    });

    // With version_disjoint = 0.0, the v7.0.0 doc gets zeroed out entirely.
    // The v9.6.0 doc (subset of 9.6.2) should appear in results.
    // Results may be doc-level (id === documentId) or chunk-level (documentId field).
    const v96Result = results.find(
      (r) => r.id === result1.documentId || r.documentId === result1.documentId,
    );
    expect(v96Result).toBeDefined();
    expect(v96Result?.score).toBeGreaterThan(0);

    // The v7.0.0 doc should either not appear or have score 0
    const v70Result = results.find(
      (r) => r.id === result2.documentId || r.documentId === result2.documentId,
    );
    if (v70Result !== undefined) {
      expect(v70Result.score).toBe(0);
    }
  }, 60_000);
});
