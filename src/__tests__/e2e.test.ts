// src/__tests__/e2e.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('ragref end-to-end', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    // Ensure collection exists
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests docs and retrieves relevant results', async () => {
    // Create test docs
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
        'Click the Sign In button to authenticate.',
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

    // Ingest
    const ingestResult = await ingestDirectory({
      docsDir,
      collectionName: 'test',
      profile,
      glob: '**/*.md',
    });

    expect(ingestResult.documentsIngested).toBe(2);
    expect(ingestResult.totalChunks).toBeGreaterThan(0);

    // Search for authentication
    const authResults = await hybridSearch({
      query: 'how do I log in',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(authResults.length).toBeGreaterThan(0);
    const topResult = authResults[0];
    expect(topResult).toBeDefined();
    // The authentication doc should be more relevant than database doc
    expect(topResult?.title).toContain('Authentication');

    // Search for database
    const dbResults = await hybridSearch({
      query: 'backup and restore database',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(dbResults.length).toBeGreaterThan(0);
    const topDbResult = dbResults[0];
    expect(topDbResult?.title).toContain('Database');

    // Verify search result fields
    for (const result of authResults) {
      expect(result.id).toBeTruthy();
      expect(result.score).toBeGreaterThan(0);
      expect(result.contentLength).toBeGreaterThan(0);
      expect(result.preview.length).toBeGreaterThan(0);
    }
  }, 120_000);
});
