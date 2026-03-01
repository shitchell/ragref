// src/providers/vector-store/sqlite-vec.ts
import type Database from 'better-sqlite3';
import type { VectorStore, VectorSearchResult } from './interface.js';

export class SqliteVecStore implements VectorStore {
  constructor(private readonly db: Database.Database) {}

  async findNearest(
    table: string,
    idColumn: string,
    embedding: number[],
    limit: number,
  ): Promise<VectorSearchResult[]> {
    const rows = this.db
      .prepare(
        `SELECT ${idColumn} as id, distance
         FROM ${table}
         WHERE embedding MATCH ?
         ORDER BY distance
         LIMIT ?`,
      )
      .all(
        new Float32Array(embedding) as unknown as Buffer,
        limit,
      ) as Array<{ id: string; distance: number }>;

    return rows;
  }

  async upsert(
    table: string,
    idColumn: string,
    id: string,
    embedding: number[],
  ): Promise<void> {
    // sqlite-vec doesn't support ON CONFLICT for virtual tables,
    // so delete first then insert
    this.db
      .prepare(`DELETE FROM ${table} WHERE ${idColumn} = ?`)
      .run(id);

    this.db
      .prepare(
        `INSERT INTO ${table} (${idColumn}, embedding) VALUES (?, ?)`,
      )
      .run(id, new Float32Array(embedding) as unknown as Buffer);
  }

  async delete(table: string, idColumn: string, id: string): Promise<void> {
    this.db
      .prepare(`DELETE FROM ${table} WHERE ${idColumn} = ?`)
      .run(id);
  }
}
