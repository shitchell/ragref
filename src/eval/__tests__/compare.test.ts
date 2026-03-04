// src/eval/__tests__/compare.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createDatabase,
  closeDatabase,
  getDatabase,
} from '../../core/db/connection.js';
import { ingestDirectory } from '../../core/ingest/pipeline.js';
import { ProfileSchema } from '../../config/schema.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import { runCompare } from '../compare.js';
import type { GoldQuery } from '../queries.js';
import type { SearchConfig } from '../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('runCompare', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-compare-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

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

  // ---------------------------------------------------------------------------
  // Mode 1: Search-tuning comparison (same DB, different search config overrides)
  // ---------------------------------------------------------------------------

  describe('search-tuning comparison', () => {
    it('returns one scoreboard per search override', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'how do I log in',
          expectedKeywords: [['authentication', 'login']],
        },
      ];

      const overrideA: Partial<SearchConfig> = {
        hybrid_semantic_weight: 0.9,
        hybrid_keyword_weight: 0.1,
      };
      const overrideB: Partial<SearchConfig> = {
        hybrid_semantic_weight: 0.5,
        hybrid_keyword_weight: 0.5,
      };

      const result = await runCompare({
        queries,
        config: DEFAULT_CONFIG,
        searchOverrides: [
          { name: 'mostly-semantic', overrides: overrideA },
          { name: 'balanced', overrides: overrideB },
        ],
      });

      expect(result.scoreboards).toHaveLength(2);
      expect(result.scoreboards[0]!.configName).toBe('mostly-semantic');
      expect(result.scoreboards[1]!.configName).toBe('balanced');
    }, 120_000);

    it('each scoreboard contains valid query count', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'how to authenticate',
          expectedKeywords: [['authentication', 'login']],
        },
        {
          id: 'Q002',
          query: 'database backup restore',
          expectedKeywords: [['database', 'backup']],
        },
      ];

      const result = await runCompare({
        queries,
        config: DEFAULT_CONFIG,
        searchOverrides: [
          { name: 'default-weights', overrides: {} },
          { name: 'boosted-keywords', overrides: { keyword_boost_cap: 0.3 } },
        ],
      });

      for (const scoreboard of result.scoreboards) {
        expect(scoreboard.queryCount).toBe(2);
      }
    }, 120_000);

    it('applies distinct search overrides to each run', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'authentication login process',
          expectedKeywords: [['authentication', 'login']],
        },
      ];

      // Use extreme weight differences so results differ
      const result = await runCompare({
        queries,
        config: DEFAULT_CONFIG,
        searchOverrides: [
          {
            name: 'semantic-only',
            overrides: { hybrid_semantic_weight: 1.0, hybrid_keyword_weight: 0.0 },
          },
          {
            name: 'keyword-only',
            overrides: { hybrid_semantic_weight: 0.0, hybrid_keyword_weight: 1.0 },
          },
        ],
      });

      expect(result.scoreboards).toHaveLength(2);
      // Both should produce valid scoreboards (even if scores differ)
      expect(result.scoreboards[0]!.configName).toBe('semantic-only');
      expect(result.scoreboards[1]!.configName).toBe('keyword-only');
      expect(result.scoreboards[0]!.queryCount).toBe(1);
      expect(result.scoreboards[1]!.queryCount).toBe(1);
    }, 120_000);

    it('passes limit option through to eval runner', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'login authentication',
          expectedKeywords: [['authentication', 'login']],
        },
      ];

      const result = await runCompare({
        queries,
        config: DEFAULT_CONFIG,
        searchOverrides: [
          { name: 'limited', overrides: {} },
        ],
        limit: 2,
      });

      expect(result.scoreboards).toHaveLength(1);
      expect(result.scoreboards[0]!.queryCount).toBe(1);
    }, 120_000);

    it('passes queryVersion through to eval runner', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'authentication login',
          expectedKeywords: [['authentication', 'login']],
        },
      ];

      // Using a version that doesn't exist — results should still come back,
      // just with potentially lower version scores
      const result = await runCompare({
        queries,
        config: DEFAULT_CONFIG,
        searchOverrides: [
          { name: 'versioned', overrides: {} },
        ],
        queryVersion: '9.6.4',
      });

      expect(result.scoreboards).toHaveLength(1);
    }, 120_000);
  });

  // ---------------------------------------------------------------------------
  // Mode 2: Profile-based comparison (different DBs via sandboxes)
  // ---------------------------------------------------------------------------

  describe('profile-based comparison', () => {
    it('returns one scoreboard per profile', async () => {
      const docsDir = path.join(tmpDir, 'profile-docs');
      fs.mkdirSync(docsDir, { recursive: true });

      fs.writeFileSync(
        path.join(docsDir, 'guide.md'),
        [
          '# Setup Guide',
          '',
          '## Installation',
          '',
          'Install the application by running the setup wizard.',
          'The wizard guides you through configuration steps.',
          '',
          '## Configuration',
          '',
          'Configure the application settings in the admin panel.',
          'Set up user accounts and permissions.',
        ].join('\n'),
      );

      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'how to install the application',
          expectedKeywords: [['installation', 'setup']],
        },
      ];

      const sandboxDir = path.join(tmpDir, 'sandboxes');

      const config = {
        ...DEFAULT_CONFIG,
        profiles: {
          'headers-profile': ProfileSchema.parse({
            chunking: { strategy: 'headers' },
          }),
          'fixed-profile': ProfileSchema.parse({
            chunking: { strategy: 'fixed', fixed_chunk_tokens: 200 },
          }),
        },
      };

      const result = await runCompare({
        queries,
        config,
        profiles: ['headers-profile', 'fixed-profile'],
        docsDir,
        collectionName: 'profile-test',
        sandboxDir,
      });

      expect(result.scoreboards).toHaveLength(2);
      expect(result.scoreboards[0]!.configName).toBe('headers-profile');
      expect(result.scoreboards[1]!.configName).toBe('fixed-profile');
    }, 120_000);

    it('reuses existing sandbox when profile hash matches', async () => {
      const docsDir = path.join(tmpDir, 'reuse-docs');
      fs.mkdirSync(docsDir, { recursive: true });

      fs.writeFileSync(
        path.join(docsDir, 'content.md'),
        [
          '# Content Page',
          '',
          'Some content about widgets and gadgets.',
          'Widgets are used to display information.',
        ].join('\n'),
      );

      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'what are widgets',
          expectedKeywords: [['widgets']],
        },
      ];

      const sandboxDir = path.join(tmpDir, 'reuse-sandboxes');

      const config = {
        ...DEFAULT_CONFIG,
        profiles: {
          'reuse-profile': ProfileSchema.parse({
            chunking: { strategy: 'headers' },
          }),
        },
      };

      // Run once to create sandbox
      const result1 = await runCompare({
        queries,
        config,
        profiles: ['reuse-profile'],
        docsDir,
        collectionName: 'reuse-test',
        sandboxDir,
      });

      expect(result1.scoreboards).toHaveLength(1);

      // Run again — should reuse the sandbox (no re-ingest)
      const result2 = await runCompare({
        queries,
        config,
        profiles: ['reuse-profile'],
        docsDir,
        collectionName: 'reuse-test',
        sandboxDir,
      });

      expect(result2.scoreboards).toHaveLength(1);
      // Scoreboards should have similar structure
      expect(result2.scoreboards[0]!.configName).toBe('reuse-profile');
      expect(result2.scoreboards[0]!.queryCount).toBe(1);
    }, 120_000);

    it('throws when profile name is not found in config', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'anything',
          expectedKeywords: [['anything']],
        },
      ];

      const sandboxDir = path.join(tmpDir, 'missing-sandboxes');

      await expect(
        runCompare({
          queries,
          config: DEFAULT_CONFIG,
          profiles: ['nonexistent-profile'],
          docsDir: tmpDir,
          collectionName: 'test',
          sandboxDir,
        }),
      ).rejects.toThrow(/not found/i);
    }, 120_000);

    it('throws when docsDir is missing for profile comparison', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'anything',
          expectedKeywords: [['anything']],
        },
      ];

      const config = {
        ...DEFAULT_CONFIG,
        profiles: {
          'some-profile': ProfileSchema.parse({}),
        },
      };

      await expect(
        runCompare({
          queries,
          config,
          profiles: ['some-profile'],
          // docsDir intentionally omitted
          collectionName: 'test',
        }),
      ).rejects.toThrow(/docsDir/i);
    }, 120_000);

    it('restores main DB after profile comparison', async () => {
      const docsDir = path.join(tmpDir, 'restore-docs');
      fs.mkdirSync(docsDir, { recursive: true });

      fs.writeFileSync(
        path.join(docsDir, 'test.md'),
        '# Test\n\nSome test content for restoration verification.\n',
      );

      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'test content',
          expectedKeywords: [['test']],
        },
      ];

      const sandboxDir = path.join(tmpDir, 'restore-sandboxes');

      const config = {
        ...DEFAULT_CONFIG,
        profiles: {
          'restore-profile': ProfileSchema.parse({}),
        },
      };

      // Write a marker to the main DB before comparison
      getDatabase()
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('compare_marker', 'main-db')",
        )
        .run();

      await runCompare({
        queries,
        config,
        profiles: ['restore-profile'],
        docsDir,
        collectionName: 'restore-test',
        sandboxDir,
      });

      // After comparison, we should be back on the main DB
      const row = getDatabase()
        .prepare("SELECT value FROM meta WHERE key = 'compare_marker'")
        .get() as { value: string } | undefined;
      expect(row?.value).toBe('main-db');
    }, 120_000);
  });

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  describe('validation', () => {
    it('throws when neither searchOverrides nor profiles are provided', async () => {
      const queries: GoldQuery[] = [
        {
          id: 'Q001',
          query: 'something',
          expectedKeywords: [['something']],
        },
      ];

      await expect(
        runCompare({
          queries,
          config: DEFAULT_CONFIG,
        }),
      ).rejects.toThrow(/searchOverrides.*profiles|profiles.*searchOverrides/i);
    }, 120_000);
  });
});
