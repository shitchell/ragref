import { ulid } from 'ulid';

// Branded types — nominal typing for IDs
export type DocId = string & { readonly __brand: 'DocId' };
export type ChunkId = string & { readonly __brand: 'ChunkId' };
export type RefId = string & { readonly __brand: 'RefId' };
export type ExpId = string & { readonly __brand: 'ExpId' };
export type EntityId = DocId | ChunkId | RefId | ExpId;

// ID generation
export function generateDocId(): DocId {
  return `DOC${ulid()}` as DocId;
}

export function generateRefId(): RefId {
  return `REF${ulid()}` as RefId;
}

export function generateExpId(): ExpId {
  return `EXP${ulid()}` as ExpId;
}

export function generateChunkId(documentId: DocId, chunkIndex: number): ChunkId {
  return `${documentId}.${chunkIndex}` as ChunkId;
}

// Chunk ID parsing
export interface ParsedChunkId {
  documentId: DocId;
  chunkIndex: number;
}

export function parseChunkId(chunkId: ChunkId): ParsedChunkId | null {
  const dotIndex = chunkId.lastIndexOf('.');
  if (dotIndex === -1) return null;

  const documentId = chunkId.slice(0, dotIndex);
  const indexStr = chunkId.slice(dotIndex + 1);
  const chunkIndex = Number(indexStr);

  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return null;
  if (!documentId.startsWith('DOC')) return null;

  return { documentId: documentId as DocId, chunkIndex };
}

// ID detection
export function isChunkId(id: string): id is ChunkId {
  return id.startsWith('DOC') && id.includes('.');
}

export function detectEntityType(
  id: string,
): 'doc' | 'chunk' | 'ref' | 'example' | null {
  if (id.startsWith('DOC') && id.includes('.')) return 'chunk';
  if (id.startsWith('DOC')) return 'doc';
  if (id.startsWith('REF')) return 'ref';
  if (id.startsWith('EXP')) return 'example';
  return null;
}
