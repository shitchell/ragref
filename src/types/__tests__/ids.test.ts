import { describe, it, expect } from 'vitest';
import {
  generateDocId,
  generateRefId,
  generateExpId,
  generateChunkId,
  parseChunkId,
  detectEntityType,
  isChunkId,
  type DocId,
  type ChunkId,
} from '../ids.js';

describe('ID generation', () => {
  it('generates DOC-prefixed IDs', () => {
    const id = generateDocId();
    expect(id).toMatch(/^DOC[0-9A-Z]{26}$/);
  });

  it('generates REF-prefixed IDs', () => {
    const id = generateRefId();
    expect(id).toMatch(/^REF[0-9A-Z]{26}$/);
  });

  it('generates EXP-prefixed IDs', () => {
    const id = generateExpId();
    expect(id).toMatch(/^EXP[0-9A-Z]{26}$/);
  });

  it('generates unique IDs', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateDocId()));
    expect(ids.size).toBe(100);
  });
});

describe('chunk IDs', () => {
  it('generates chunk ID from doc ID + index', () => {
    const docId = 'DOC01JC5NXXXXXXXXXXXXXXXXXX' as DocId;
    const chunkId = generateChunkId(docId, 3);
    expect(chunkId).toBe('DOC01JC5NXXXXXXXXXXXXXXXXXX.3');
  });

  it('parses chunk ID back to doc ID + index', () => {
    const chunkId = 'DOC01JC5NXXXXXXXXXXXXXXXXXX.3' as ChunkId;
    const parsed = parseChunkId(chunkId);
    expect(parsed).toEqual({
      documentId: 'DOC01JC5NXXXXXXXXXXXXXXXXXX',
      chunkIndex: 3,
    });
  });

  it('returns null for invalid chunk ID', () => {
    expect(parseChunkId('DOC01JC5N' as ChunkId)).toBeNull();
    expect(parseChunkId('DOC01JC5N.abc' as ChunkId)).toBeNull();
    expect(parseChunkId('DOC01JC5N.-1' as ChunkId)).toBeNull();
  });

  it('detects chunk IDs', () => {
    expect(isChunkId('DOC01JC5NXXXXXXXXXXXXXXXXXX.3')).toBe(true);
    expect(isChunkId('DOC01JC5NXXXXXXXXXXXXXXXXXX')).toBe(false);
    expect(isChunkId('REF01JC5NXXXXXXXXXXXXXXXXXX')).toBe(false);
  });
});

describe('detectEntityType', () => {
  it('detects DOC type', () => {
    expect(detectEntityType('DOC01JC5NXXXXXXXXXXXXXXXXXX')).toBe('doc');
  });

  it('detects chunk type from DOC prefix + dot', () => {
    expect(detectEntityType('DOC01JC5NXXXXXXXXXXXXXXXXXX.3')).toBe('chunk');
  });

  it('detects REF type', () => {
    expect(detectEntityType('REF01JC5NXXXXXXXXXXXXXXXXXX')).toBe('ref');
  });

  it('detects EXP type', () => {
    expect(detectEntityType('EXP01JC5NXXXXXXXXXXXXXXXXXX')).toBe('example');
  });

  it('returns null for unknown prefix', () => {
    expect(detectEntityType('UNKNOWN123')).toBeNull();
  });
});
