// src/__tests__/e2e-phase6-eval.test.ts — Phase 6 eval harness lifecycle E2E test
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestFile } from '../core/ingest/pipeline.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import { runEval } from '../eval/runner.js';
import { runCompare } from '../eval/compare.js';
import { loadResult } from '../eval/results.js';
import { formatScoreboard, formatComparison } from '../eval/report.js';
import { matchesKeywordGroup, isGoldResult } from '../eval/queries.js';
import type { GoldQuery } from '../eval/queries.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 6 E2E: eval harness lifecycle', () => {
  let tmpDir: string;
  let docsDir: string;
  let resultsDir: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p6-eval-'));
    docsDir = path.join(tmpDir, 'docs');
    resultsDir = path.join(tmpDir, 'eval-results');
    fs.mkdirSync(docsDir);

    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    // Ensure collection exists
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('eval-test');

    // ── Ingest doc about vibration analysis ──────────────────────────
    const vibrationDoc = path.join(docsDir, 'vibration-analysis.md');
    fs.writeFileSync(
      vibrationDoc,
      [
        '# Vibration Analysis Guide',
        '',
        '## Overview',
        '',
        'Vibration analysis detects bearing faults before catastrophic failure.',
        'Sensors mounted on bearing housings measure acceleration in mm/s.',
        'Spectral analysis reveals characteristic fault frequencies.',
        '',
        '## Measurement Procedure',
        '',
        'Take baseline readings on new equipment.',
        'Compare subsequent readings against the baseline to track degradation.',
        'Alert thresholds are typically set at 2x baseline amplitude.',
      ].join('\n'),
    );

    // ── Ingest doc about work orders ─────────────────────────────────
    const workOrderDoc = path.join(docsDir, 'work-orders.md');
    fs.writeFileSync(
      workOrderDoc,
      [
        '# Work Order Management',
        '',
        '## Creating Work Orders',
        '',
        'Work orders track maintenance tasks from creation to completion.',
        'Each work order includes a priority, assigned crew, and target asset.',
        '',
        '## Completion Process',
        '',
        'Complete work orders by recording labor hours and materials used.',
        'Attach inspection reports and photos for audit trail.',
        'Supervisor approval is required before final closure.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    await ingestFile({
      filePath: vibrationDoc,
      collectionName: 'eval-test',
      docsDir,
      profile,
      tags: ['vibration', 'maintenance'],
    });

    await ingestFile({
      filePath: workOrderDoc,
      collectionName: 'eval-test',
      docsDir,
      profile,
      tags: ['work-order', 'maintenance'],
    });
  }, 120_000);

  afterAll(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full eval lifecycle: ingest, gold queries, runEval, save/load, compare, format', async () => {
    // ── 1. Define gold queries ─────────────────────────────────────────
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'how to detect bearing faults with vibration sensors',
        expectedKeywords: [['vibration', 'bearing', 'fault']],
        tags: ['topic:vibration'],
      },
      {
        id: 'Q002',
        query: 'how to complete a work order',
        expectedKeywords: [['work order', 'completion'], ['work order', 'closure']],
        tags: ['topic:work-order'],
      },
      {
        id: 'Q003',
        query: 'quantum entanglement teleportation protocol',
        expectedKeywords: [['quantum', 'entanglement', 'teleportation']],
        tags: ['topic:unrelated'],
      },
    ];

    // ── 2. Verify keyword matching helpers work ────────────────────────
    expect(matchesKeywordGroup(['vibration', 'bearing'], 'Vibration analysis detects Bearing faults')).toBe(true);
    expect(matchesKeywordGroup(['quantum', 'flux'], 'Vibration analysis')).toBe(false);

    const goldCheck = isGoldResult(
      { expectedKeywords: [['vibration', 'bearing']] },
      'Vibration Analysis Guide',
      'detects bearing faults',
    );
    expect(goldCheck.isGold).toBe(true);
    expect(goldCheck.matchedGroup).toBe(0);

    const nonGoldCheck = isGoldResult(
      { expectedKeywords: [['quantum', 'flux']] },
      'Vibration Analysis Guide',
      'detects bearing faults',
    );
    expect(nonGoldCheck.isGold).toBe(false);
    expect(nonGoldCheck.matchedGroup).toBeUndefined();

    // ── 3. Run eval ────────────────────────────────────────────────────
    const evalResult = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      configName: 'e2e-test',
      resultsDir,
      queryFile: 'inline',
    });

    // Matching queries should have recall > 0
    const vibrationDetail = evalResult.details.find((d) => d.queryId === 'Q001');
    expect(vibrationDetail).toBeDefined();
    expect(vibrationDetail!.recallAt[5]).toBeGreaterThan(0);

    const workOrderDetail = evalResult.details.find((d) => d.queryId === 'Q002');
    expect(workOrderDetail).toBeDefined();
    expect(workOrderDetail!.recallAt[5]).toBeGreaterThan(0);

    // Non-matching query should have recall = 0
    const unrelatedDetail = evalResult.details.find((d) => d.queryId === 'Q003');
    expect(unrelatedDetail).toBeDefined();
    expect(unrelatedDetail!.recallAt[5]).toBe(0);

    // Scoreboard should aggregate correctly
    expect(evalResult.scoreboard.queryCount).toBe(3);
    expect(evalResult.scoreboard.configName).toBe('e2e-test');
    expect(evalResult.scoreboard.totalRetrievalTimeMs).toBeGreaterThanOrEqual(0);

    // ── 4. Verify result saved to JSON ─────────────────────────────────
    expect(evalResult.savedPath).toBeDefined();
    expect(fs.existsSync(evalResult.savedPath!)).toBe(true);

    // ── 5. Load saved result and verify round-trip ─────────────────────
    const loaded = loadResult(evalResult.savedPath!);
    expect(loaded.configName).toBe('e2e-test');
    expect(loaded.scoreboard.queryCount).toBe(3);
    expect(loaded.results).toHaveLength(3);
    expect(loaded.scoreboard.recallAt[5]).toBe(evalResult.scoreboard.recallAt[5]);
    expect(loaded.scoreboard.mrr).toBe(evalResult.scoreboard.mrr);

    // Verify per-query details round-trip
    const loadedVibration = loaded.results.find((r) => r.queryId === 'Q001');
    expect(loadedVibration).toBeDefined();
    expect(loadedVibration!.recallAt[5]).toBe(vibrationDetail!.recallAt[5]);

    // ── 6. Run compare with two search config overrides ────────────────
    const compareResult = await runCompare({
      queries,
      config: DEFAULT_CONFIG,
      searchOverrides: [
        {
          name: 'default-weights',
          overrides: {},
        },
        {
          name: 'high-keyword',
          overrides: { hybrid_keyword_weight: 0.8 },
        },
      ],
    });

    // Verify comparison returns two scoreboards
    expect(compareResult.scoreboards).toHaveLength(2);
    expect(compareResult.scoreboards[0]!.configName).toBe('default-weights');
    expect(compareResult.scoreboards[1]!.configName).toBe('high-keyword');

    // Both should have evaluated the same number of queries
    expect(compareResult.scoreboards[0]!.queryCount).toBe(3);
    expect(compareResult.scoreboards[1]!.queryCount).toBe(3);

    // ── 7. Format scoreboard — verify non-empty ────────────────────────
    const scoreboardText = formatScoreboard(evalResult.scoreboard);
    expect(scoreboardText).toBeTruthy();
    expect(scoreboardText.length).toBeGreaterThan(0);
    expect(scoreboardText).toContain('e2e-test');
    expect(scoreboardText).toContain('Recall@5');
    expect(scoreboardText).toContain('MRR');

    // ── 8. Format comparison — verify non-empty ────────────────────────
    const comparisonText = formatComparison(compareResult.scoreboards);
    expect(comparisonText).toBeTruthy();
    expect(comparisonText.length).toBeGreaterThan(0);
    expect(comparisonText).toContain('default-weights');
    expect(comparisonText).toContain('high-keyword');
    expect(comparisonText).toContain('Recall@');
    expect(comparisonText).toContain('MRR');
  }, 120_000);
});
