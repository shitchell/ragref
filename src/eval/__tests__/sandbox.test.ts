// src/eval/__tests__/sandbox.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../core/db/connection.js';
import {
  getSandboxPath,
  sandboxExists,
  createSandbox,
  swapToSandbox,
} from '../sandbox.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('sandbox manager', () => {
  let tmpDir: string;
  let mainDbPath: string;

  afterEach(() => {
    closeDatabase();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // getSandboxPath
  // -------------------------------------------------------------------------

  describe('getSandboxPath', () => {
    it('returns default sandbox directory when no sandboxDir is given', () => {
      const result = getSandboxPath('abc123');
      expect(result).toBe(path.join('.eval/sandboxes', 'abc123'));
    });

    it('uses custom sandboxDir when provided', () => {
      const result = getSandboxPath('abc123', '/tmp/my-sandboxes');
      expect(result).toBe(path.join('/tmp/my-sandboxes', 'abc123'));
    });
  });

  // -------------------------------------------------------------------------
  // sandboxExists
  // -------------------------------------------------------------------------

  describe('sandboxExists', () => {
    it('returns false for unknown profile hash', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      expect(sandboxExists('nonexistent', tmpDir)).toBe(false);
    });

    it('returns true after sandbox is created and DB file exists', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      const dbPath = createSandbox('hash123', tmpDir);

      // createSandbox only creates the directory + returns path — DB file
      // doesn't exist until createDatabase is called. Verify that:
      expect(sandboxExists('hash123', tmpDir)).toBe(false);

      // Now actually create the DB
      createDatabase(dbPath, { dimensions: 384 });
      closeDatabase();

      expect(sandboxExists('hash123', tmpDir)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // createSandbox
  // -------------------------------------------------------------------------

  describe('createSandbox', () => {
    it('creates directory and returns DB path', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      const dbPath = createSandbox('profileA', tmpDir);

      expect(dbPath).toBe(path.join(tmpDir, 'profileA', 'ragref.db'));

      // Directory should exist
      const sandboxDir = path.dirname(dbPath);
      expect(fs.existsSync(sandboxDir)).toBe(true);
    });

    it('is idempotent — calling twice does not error', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      const dbPath1 = createSandbox('profileA', tmpDir);
      const dbPath2 = createSandbox('profileA', tmpDir);
      expect(dbPath1).toBe(dbPath2);
    });
  });

  // -------------------------------------------------------------------------
  // swapToSandbox + restore
  // -------------------------------------------------------------------------

  describe('swapToSandbox', () => {
    it('swaps to sandbox DB — getDatabase returns sandbox connection', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));

      // Set up a main DB
      mainDbPath = path.join(tmpDir, 'main.db');
      createDatabase(mainDbPath, { dimensions: 384 });
      const mainDb = getDatabase();

      // Write a marker row to main DB
      mainDb
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('test_marker', 'main')",
        )
        .run();

      // Create sandbox DB
      const sandboxDbPath = createSandbox('swap-test', tmpDir);

      // Swap to sandbox
      const { restore } = swapToSandbox(sandboxDbPath, 384);

      // getDatabase() should now return the sandbox DB (no test_marker row)
      const sandboxDb = getDatabase();
      const row = sandboxDb
        .prepare("SELECT value FROM meta WHERE key = 'test_marker'")
        .get() as { value: string } | undefined;
      expect(row).toBeUndefined();

      // Write a marker to sandbox
      sandboxDb
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('test_marker', 'sandbox')",
        )
        .run();

      // Restore original DB
      restore(mainDbPath, 384);

      // getDatabase() should now return the main DB
      const restoredDb = getDatabase();
      const mainRow = restoredDb
        .prepare("SELECT value FROM meta WHERE key = 'test_marker'")
        .get() as { value: string } | undefined;
      expect(mainRow?.value).toBe('main');
    });

    it('sandbox DB is a fully functional ragref database', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      mainDbPath = path.join(tmpDir, 'main.db');
      createDatabase(mainDbPath, { dimensions: 384 });

      const sandboxDbPath = createSandbox('functional-test', tmpDir);
      const { restore } = swapToSandbox(sandboxDbPath, 384);

      // Verify the sandbox DB has the standard ragref tables
      const sandboxDb = getDatabase();
      const tables = sandboxDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      const tableNames = tables.map((t) => t.name);

      expect(tableNames).toContain('collections');
      expect(tableNames).toContain('documents');
      expect(tableNames).toContain('chunks');
      expect(tableNames).toContain('meta');

      restore(mainDbPath, 384);
    });

    it('restore function closes sandbox and reopens main DB', () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-sandbox-'));
      mainDbPath = path.join(tmpDir, 'main.db');
      createDatabase(mainDbPath, { dimensions: 384 });

      // Insert something into main
      getDatabase()
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('restore_check', 'yes')",
        )
        .run();

      const sandboxDbPath = createSandbox('restore-test', tmpDir);
      const { restore } = swapToSandbox(sandboxDbPath, 384);

      // In sandbox — no restore_check row
      const inSandbox = getDatabase()
        .prepare("SELECT value FROM meta WHERE key = 'restore_check'")
        .get() as { value: string } | undefined;
      expect(inSandbox).toBeUndefined();

      // Restore
      restore(mainDbPath, 384);

      // Back in main — restore_check row should be there
      const inMain = getDatabase()
        .prepare("SELECT value FROM meta WHERE key = 'restore_check'")
        .get() as { value: string } | undefined;
      expect(inMain?.value).toBe('yes');
    });
  });
});
