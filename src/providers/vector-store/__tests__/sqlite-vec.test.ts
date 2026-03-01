// src/providers/vector-store/__tests__/sqlite-vec.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteVecStore } from '../sqlite-vec.js';
import { createDatabase, closeDatabase } from '../../../core/db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('SqliteVecStore', () => {
  let dbPath: string;
  let store: SqliteVecStore;

  beforeEach(() => {
    dbPath = path.join(os.tmpdir(), `ragref-vec-test-${Date.now()}.db`);
    const db = createDatabase(dbPath, { dimensions: 3 });
    store = new SqliteVecStore(db);
  });

  afterEach(() => {
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = dbPath + suffix;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  });

  it('upserts and finds nearest vectors', async () => {
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK1', [1.0, 0.0, 0.0]);
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK2', [0.0, 1.0, 0.0]);
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK3', [0.9, 0.1, 0.0]);

    const results = await store.findNearest('chunk_embeddings', 'chunk_id', [1.0, 0.0, 0.0], 2);
    expect(results).toHaveLength(2);
    expect(results[0]?.id).toBe('CHK1');
    expect(results[0]?.distance).toBeCloseTo(0, 1);
    expect(results[1]?.id).toBe('CHK3');
  });

  it('deletes vectors', async () => {
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK1', [1.0, 0.0, 0.0]);
    await store.delete('chunk_embeddings', 'chunk_id', 'CHK1');

    const results = await store.findNearest('chunk_embeddings', 'chunk_id', [1.0, 0.0, 0.0], 10);
    expect(results).toHaveLength(0);
  });

  it('upserts replace existing vectors', async () => {
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK1', [1.0, 0.0, 0.0]);
    await store.upsert('chunk_embeddings', 'chunk_id', 'CHK1', [0.0, 1.0, 0.0]);

    const results = await store.findNearest('chunk_embeddings', 'chunk_id', [0.0, 1.0, 0.0], 1);
    expect(results[0]?.id).toBe('CHK1');
    expect(results[0]?.distance).toBeCloseTo(0, 1);
  });
});
