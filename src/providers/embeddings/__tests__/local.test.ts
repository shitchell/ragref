// src/providers/embeddings/__tests__/local.test.ts
import { describe, it, expect } from 'vitest';
import { LocalEmbeddingProvider } from '../local.js';

describe('LocalEmbeddingProvider', () => {
  // These tests are slow (model loading) — mark appropriately
  it('reports correct model ID and dimensions', () => {
    const provider = new LocalEmbeddingProvider();
    expect(provider.modelId).toBe('Xenova/all-MiniLM-L6-v2');
    expect(provider.dimensions).toBe(384);
  });

  it('generates embeddings of correct dimensionality', async () => {
    const provider = new LocalEmbeddingProvider();
    const embedding = await provider.embed('hello world');
    expect(embedding).toHaveLength(384);
    expect(typeof embedding[0]).toBe('number');
  }, 60_000);

  it('generates different embeddings for different texts', async () => {
    const provider = new LocalEmbeddingProvider();
    const emb1 = await provider.embed('cats are great');
    const emb2 = await provider.embed('database optimization techniques');
    // Should not be identical
    expect(emb1).not.toEqual(emb2);
  }, 60_000);

  it('batch embeds multiple texts', async () => {
    const provider = new LocalEmbeddingProvider();
    const embeddings = await provider.embedBatch([
      'first text',
      'second text',
      'third text',
    ]);
    expect(embeddings).toHaveLength(3);
    expect(embeddings[0]).toHaveLength(384);
  }, 60_000);
});
