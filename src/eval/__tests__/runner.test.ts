// src/eval/__tests__/runner.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../core/db/connection.js';
import { ingestDirectory } from '../../core/ingest/pipeline.js';
import { ProfileSchema } from '../../config/schema.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import { runEval } from '../runner.js';
import type { GoldQuery } from '../queries.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('runEval', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-runner-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    // Ensure collection exists
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    // Create and ingest test documents
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    fs.writeFileSync(
      path.join(docsDir, 'authentication.md'),
      [
        '# Authentication Guide',
        '',
        '## Login Process',
        '',
        'To log in, enter your username and password on the login page.',
        'Click the Sign In button to authenticate your credentials.',
        '',
        '## Password Reset',
        '',
        'If you forgot your password, click the Forgot Password link.',
        'An email will be sent with reset instructions.',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(docsDir, 'database.md'),
      [
        '# Database Administration',
        '',
        '## Backup Procedures',
        '',
        'Run the backup script daily. Backups are stored in /opt/backups.',
        'Verify backup integrity with the check command.',
        '',
        '## Restore Process',
        '',
        'To restore from backup, stop the service first.',
        'Then run the restore command with the backup file path.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    await ingestDirectory({
      docsDir,
      collectionName: 'test',
      profile,
      glob: '**/*.md',
    });
  }, 120_000);

  afterAll(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns recall > 0 for a gold query that matches ingested content', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'how do I log in',
        expectedKeywords: [['authentication', 'login']],
        tags: ['topic:auth'],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      configName: 'test-config',
    });

    expect(result.scoreboard.queryCount).toBe(1);
    expect(result.scoreboard.recallAt[5]).toBeGreaterThan(0);
    expect(result.details).toHaveLength(1);
    expect(result.details[0]!.queryId).toBe('Q001');
    expect(result.details[0]!.recallAt[5]).toBeGreaterThan(0);
  }, 120_000);

  it('returns recall = 0 for a gold query that does NOT match any content', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q002',
        query: 'how to configure kubernetes pods',
        // These keywords won't appear in any ingested doc
        expectedKeywords: [['kubernetes', 'pod', 'container']],
        tags: ['topic:k8s'],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      configName: 'test-config',
    });

    expect(result.scoreboard.queryCount).toBe(1);
    // No results should match the gold keywords
    expect(result.details[0]!.recallAt[5]).toBe(0);
    expect(result.scoreboard.mrr).toBe(0);
  }, 120_000);

  it('computes correct scoreboard with mixed matching and non-matching queries', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'how do I log in to the system',
        expectedKeywords: [['authentication', 'login']],
        tags: ['difficulty:easy'],
      },
      {
        id: 'Q002',
        query: 'quantum flux capacitor wiring diagram',
        expectedKeywords: [['quantum', 'flux', 'capacitor']],
        tags: ['difficulty:impossible'],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      configName: 'mixed-test',
    });

    expect(result.scoreboard.queryCount).toBe(2);
    expect(result.scoreboard.configName).toBe('mixed-test');
    expect(result.details).toHaveLength(2);

    // First query should have recall > 0, second should have recall = 0
    const matchingDetail = result.details.find((d) => d.queryId === 'Q001');
    const nonMatchingDetail = result.details.find((d) => d.queryId === 'Q002');
    expect(matchingDetail).toBeDefined();
    expect(nonMatchingDetail).toBeDefined();
    expect(matchingDetail!.recallAt[5]).toBeGreaterThan(0);
    expect(nonMatchingDetail!.recallAt[5]).toBe(0);
  }, 120_000);

  it('records retrieval time >= 0 for each query', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'backup and restore database',
        expectedKeywords: [['database', 'backup']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(result.details[0]!.retrievalTimeMs).toBeGreaterThanOrEqual(0);
    expect(result.scoreboard.totalRetrievalTimeMs).toBeGreaterThanOrEqual(0);
  }, 120_000);

  it('saves results to JSON when resultsDir is provided', async () => {
    const resultsDir = path.join(tmpDir, 'eval-results');

    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'authentication login process',
        expectedKeywords: [['authentication', 'login']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      configName: 'save-test',
      resultsDir,
      queryFile: '/path/to/queries.json',
    });

    expect(result.savedPath).toBeDefined();
    expect(fs.existsSync(result.savedPath!)).toBe(true);

    // Verify the saved file contains valid JSON with scoreboard
    const raw = JSON.parse(fs.readFileSync(result.savedPath!, 'utf-8')) as Record<string, unknown>;
    expect(raw['configName']).toBe('save-test');
    expect(raw['scoreboard']).toBeDefined();
    expect(raw['results']).toBeDefined();
  }, 120_000);

  it('does NOT save results when resultsDir is not provided', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'password reset',
        expectedKeywords: [['password', 'reset']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(result.savedPath).toBeUndefined();
  }, 120_000);

  it('respects the limit option for search results', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'authentication login',
        expectedKeywords: [['authentication', 'login']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      limit: 2,
    });

    // topResults should have at most `limit` entries
    expect(result.details[0]!.topResults.length).toBeLessThanOrEqual(2);
  }, 120_000);

  it('passes collectionFilter through to search', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'authentication login',
        expectedKeywords: [['authentication', 'login']],
      },
    ];

    // Filter by a non-existent collection — should get zero results / zero recall
    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      collectionFilter: 'nonexistent-collection',
    });

    expect(result.details[0]!.topResults).toHaveLength(0);
    expect(result.details[0]!.recallAt[5]).toBe(0);
  }, 120_000);

  it('uses expectedCount as denominator when set on query', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'authentication login process',
        expectedKeywords: [['authentication', 'login']],
        expectedCount: 5, // We expect 5 gold docs, but only 1 is ingested
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    // With expectedCount=5, recall@5 should be at most 1/5 = 0.2
    // since only 1 document matches the keywords
    expect(result.details[0]!.recallAt[5]).toBeLessThanOrEqual(0.2);
    expect(result.details[0]!.recallAt[5]).toBeGreaterThan(0);
  }, 120_000);

  it('populates topResults with isGold flags and matchedKeywordGroup', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'how do I log in',
        expectedKeywords: [['authentication', 'login']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    const detail = result.details[0]!;
    expect(detail.topResults.length).toBeGreaterThan(0);

    // At least one result should be gold
    const goldResults = detail.topResults.filter((r) => r.isGold);
    expect(goldResults.length).toBeGreaterThan(0);

    // Gold results should have matchedKeywordGroup defined
    for (const gold of goldResults) {
      expect(gold.matchedKeywordGroup).toBeDefined();
      expect(typeof gold.matchedKeywordGroup).toBe('number');
    }

    // Non-gold results should not have matchedKeywordGroup
    const nonGoldResults = detail.topResults.filter((r) => !r.isGold);
    for (const nonGold of nonGoldResults) {
      expect(nonGold.matchedKeywordGroup).toBeUndefined();
    }
  }, 120_000);

  it('defaults configName to "default" when not provided', async () => {
    const queries: GoldQuery[] = [
      {
        id: 'Q001',
        query: 'authentication',
        expectedKeywords: [['authentication']],
      },
    ];

    const result = await runEval({
      queries,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(result.scoreboard.configName).toBe('default');
  }, 120_000);
});
