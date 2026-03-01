// src/core/ingest/__tests__/chunking.test.ts
import { describe, it, expect } from 'vitest';
import { chunkDocument, detectStrategy, type Chunk } from '../chunking.js';
import type { ChunkingConfig } from '../../../config/schema.js';

const defaultConfig: ChunkingConfig = {
  strategy: 'auto',
  header_split_levels: [2, 3],
  delimiter_pattern: '^---+$',
  min_chunk_tokens: 100,
  max_chunk_tokens: 800,
  fixed_chunk_tokens: 500,
  fixed_overlap_tokens: 50,
  max_chunking_depth: 3,
  token_estimation: 'chars_div_4',
};

describe('detectStrategy', () => {
  it('detects headers strategy when 3+ headers present', () => {
    const text = '# Title\n\n## Section 1\nContent\n\n## Section 2\nContent\n\n## Section 3\nContent';
    expect(detectStrategy(text, defaultConfig)).toBe('headers');
  });

  it('detects delimiter strategy when 3+ delimiters present', () => {
    const text = 'Block 1\n---\nBlock 2\n---\nBlock 3\n---\nBlock 4';
    // No headers, but has delimiters
    expect(detectStrategy(text, { ...defaultConfig, header_split_levels: [] })).toBe('delimiter');
  });

  it('detects single for small documents', () => {
    const text = 'Short document.';
    expect(detectStrategy(text, defaultConfig)).toBe('single');
  });

  it('falls back to fixed when no structure detected', () => {
    const text = 'A '.repeat(1000); // Long text, no headers or delimiters
    expect(detectStrategy(text, defaultConfig)).toBe('fixed');
  });
});

describe('chunkDocument', () => {
  it('returns single chunk for small documents', () => {
    const chunks = chunkDocument('Short content.', { ...defaultConfig, strategy: 'single' });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.content).toBe('Short content.');
    expect(chunks[0]?.index).toBe(0);
  });

  it('splits on headers', () => {
    const text = [
      '# Title',
      '',
      'Intro paragraph.',
      '',
      '## Section One',
      '',
      'Content for section one.',
      '',
      '## Section Two',
      '',
      'Content for section two.',
    ].join('\n');

    const chunks = chunkDocument(text, { ...defaultConfig, strategy: 'headers' });
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const sectionOne = chunks.find((c) => c.title === 'Section One');
    expect(sectionOne).toBeDefined();
    expect(sectionOne?.content).toContain('Content for section one');
    expect(sectionOne?.breadcrumb).toContain('Section One');
  });

  it('builds breadcrumbs from header hierarchy', () => {
    const text = [
      '## Parent',
      'Content.',
      '### Child',
      'More content.',
    ].join('\n');

    const chunks = chunkDocument(text, {
      ...defaultConfig,
      strategy: 'headers',
      header_split_levels: [2, 3],
    });

    const child = chunks.find((c) => c.title === 'Child');
    expect(child?.breadcrumb).toBe('Parent > Child');
  });

  it('extracts sections within chunks', () => {
    const text = [
      '## Main Section',
      'Intro.',
      '#### Sub A',
      'Content A.',
      '#### Sub B',
      'Content B.',
    ].join('\n');

    // Only splitting on h2, so h4 headers stay inside the chunk
    const chunks = chunkDocument(text, {
      ...defaultConfig,
      strategy: 'headers',
      header_split_levels: [2],
    });

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.sections).toContain('Sub A');
    expect(chunks[0]?.sections).toContain('Sub B');
  });

  it('tracks line numbers', () => {
    const text = 'Line 0\nLine 1\nLine 2\nLine 3\nLine 4';
    const chunks = chunkDocument(text, { ...defaultConfig, strategy: 'single' });
    expect(chunks[0]?.startLine).toBe(0);
    expect(chunks[0]?.endLine).toBe(4);
  });

  it('estimates token count', () => {
    const text = 'a '.repeat(200); // ~400 chars = ~100 tokens
    const chunks = chunkDocument(text, { ...defaultConfig, strategy: 'single' });
    expect(chunks[0]?.tokenCount).toBeGreaterThan(50);
    expect(chunks[0]?.tokenCount).toBeLessThan(200);
  });

  it('splits fixed-size chunks', () => {
    const text = 'word '.repeat(2000); // ~10000 chars = ~2500 tokens
    const chunks = chunkDocument(text, {
      ...defaultConfig,
      strategy: 'fixed',
      fixed_chunk_tokens: 500,
      fixed_overlap_tokens: 50,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(600); // Some tolerance
    }
  });
});
