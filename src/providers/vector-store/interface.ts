// src/providers/vector-store/interface.ts
export interface VectorSearchResult {
  id: string;
  distance: number;
}

export interface VectorStore {
  findNearest(
    table: string,
    idColumn: string,
    embedding: number[],
    limit: number,
  ): Promise<VectorSearchResult[]>;

  upsert(
    table: string,
    idColumn: string,
    id: string,
    embedding: number[],
  ): Promise<void>;

  delete(table: string, idColumn: string, id: string): Promise<void>;
}
