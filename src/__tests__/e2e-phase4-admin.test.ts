// src/__tests__/e2e-phase4-admin.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { ProfileSchema } from '../config/schema.js';
import { hashProfile } from '../config/profiles.js';
import { reEmbed } from '../core/admin/re-embed.js';
import {
  listCollections,
  getCollectionInfo,
  pruneCollection,
  detectProfileDrift,
} from '../core/admin/collections.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 4 E2E: admin workflow', () => {
  let tmpDir: string;
  let docsDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p4-admin-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full admin workflow: ingest, list, info, prune, drift, re-embed', async () => {
    // ── 1. Setup: ingest 2 docs with version '1.0.0' and tag 'test' ──

    const file1 = path.join(docsDir, 'equipment-setup.md');
    fs.writeFileSync(
      file1,
      [
        '# Equipment Setup Guide',
        '',
        '## Installation',
        '',
        'Mount the vibration sensor on the bearing housing.',
        'Torque the mounting bolts to 25 Nm.',
        '',
        '## Calibration',
        '',
        'Run the auto-calibration routine from the setup menu.',
        'Verify the baseline reading is within 0.5 mm/s.',
      ].join('\n'),
    );

    const file2 = path.join(docsDir, 'maintenance-procedures.md');
    fs.writeFileSync(
      file2,
      [
        '# Maintenance Procedures',
        '',
        '## Routine Inspection',
        '',
        'Inspect all rotating equipment monthly.',
        'Check oil levels, belt tension, and alignment.',
        '',
        '## Corrective Maintenance',
        '',
        'Replace worn bearings using the press-fit procedure.',
        'Document all replacements in the maintenance log.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    const ingestResult = await ingestDirectory({
      docsDir,
      collectionName: 'admin-test',
      profile,
      tags: ['test'],
      version: '1.0.0',
      versionScheme: 'semver',
    });

    expect(ingestResult.documentsIngested).toBe(2);
    expect(ingestResult.errors).toHaveLength(0);
    expect(ingestResult.totalChunks).toBeGreaterThan(0);

    // ── 2. List collections: verify 1 collection with 2 docs ─────────

    const collections = listCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]?.name).toBe('admin-test');
    expect(collections[0]?.documentCount).toBe(2);

    // ── 3. Get collection info: verify versions and tags ──────────────

    const info = getCollectionInfo('admin-test');
    expect(info).not.toBeNull();
    expect(info!.documentCount).toBe(2);
    expect(info!.versions).toContain('1.0.0');
    expect(info!.tags).toContain('test');
    expect(info!.formats.length).toBeGreaterThan(0);
    expect(info!.totalContentLength).toBeGreaterThan(0);

    // ── 4. Prune (all files exist): pruned=0, remaining=2 ────────────

    const pruneAllExist = pruneCollection('admin-test', docsDir);
    expect(pruneAllExist.pruned).toBe(0);
    expect(pruneAllExist.remaining).toBe(2);
    expect(pruneAllExist.prunedPaths).toHaveLength(0);

    // ── 5. Delete a file + prune: pruned=1, remaining=1 ──────────────

    fs.unlinkSync(file2);

    const pruneAfterDelete = pruneCollection('admin-test', docsDir);
    expect(pruneAfterDelete.pruned).toBe(1);
    expect(pruneAfterDelete.remaining).toBe(1);
    expect(pruneAfterDelete.prunedPaths).toHaveLength(1);

    // Verify remaining collection state
    const infoAfterPrune = getCollectionInfo('admin-test');
    expect(infoAfterPrune).not.toBeNull();
    expect(infoAfterPrune!.documentCount).toBe(1);

    // ── 6. Drift detection: compute hash, call detectProfileDrift ─────

    const profileHash = hashProfile(profile);
    expect(typeof profileHash).toBe('string');
    expect(profileHash.length).toBeGreaterThan(0);

    const driftResult = detectProfileDrift('admin-test', profileHash);
    expect(driftResult.collectionName).toBe('admin-test');
    expect(typeof driftResult.drifted).toBe('boolean');
    expect(driftResult.currentHash).toBe(profileHash);
    // storedHash may be null (collection was created without explicit profile hash)
    // but the interface should work regardless
    expect('storedHash' in driftResult).toBe(true);
    expect('storedProfileName' in driftResult).toBe(true);

    // Verify drift detection with a different hash reports drift
    const fakeDriftResult = detectProfileDrift('admin-test', 'completely-different-hash');
    expect(fakeDriftResult.drifted).toBe(true);
    expect(fakeDriftResult.currentHash).toBe('completely-different-hash');

    // ── 7. Re-embed: re-embed remaining docs, verify counts ──────────

    const reEmbedResult = await reEmbed({
      embeddingProvider: 'local',
      collectionName: 'admin-test',
    });

    expect(reEmbedResult.documents).toBeGreaterThan(0);
    expect(reEmbedResult.chunks).toBeGreaterThan(0);
    expect(reEmbedResult.failed).toBe(0);
    // Refs and examples are skipped when filtering by collection
    expect(reEmbedResult.refs).toBe(0);
    expect(reEmbedResult.examples).toBe(0);
  }, 120_000);
});
