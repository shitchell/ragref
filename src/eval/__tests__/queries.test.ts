import { describe, it, expect } from 'vitest';
import { loadGoldQueries, matchesKeywordGroup, isGoldResult, GoldQuerySchema } from '../queries.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('GoldQuerySchema', () => {
  it('validates a well-formed gold query', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'How to create a work order',
      expectedKeywords: [['work order', 'create']],
      tags: ['difficulty:easy'],
    });
    expect(result.success).toBe(true);
  });

  it('rejects missing required fields', () => {
    const result = GoldQuerySchema.safeParse({ id: 'QRY001' });
    expect(result.success).toBe(false);
  });

  it('rejects empty expectedKeywords', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'test',
      expectedKeywords: [],
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty keyword group', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'test',
      expectedKeywords: [[]],
    });
    expect(result.success).toBe(false);
  });
});

describe('matchesKeywordGroup', () => {
  it('matches when all keywords present in content', () => {
    expect(matchesKeywordGroup(
      ['work order', 'create'],
      'How to Create a Work Order in the system',
    )).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(matchesKeywordGroup(
      ['WORK ORDER'],
      'work order details',
    )).toBe(true);
  });

  it('fails when any keyword missing', () => {
    expect(matchesKeywordGroup(
      ['work order', 'delete'],
      'How to create a work order',
    )).toBe(false);
  });
});

describe('isGoldResult', () => {
  const query = {
    id: 'QRY001',
    query: 'test',
    expectedKeywords: [
      ['work order', 'create'],
      ['WO', 'new', 'header'],
    ],
  };

  it('matches first keyword group', () => {
    const result = isGoldResult(query, 'Title', 'Steps to create a work order');
    expect(result.isGold).toBe(true);
    expect(result.matchedGroup).toBe(0);
  });

  it('matches second keyword group', () => {
    const result = isGoldResult(query, 'New WO Header', 'Fill in the new WO header fields');
    expect(result.isGold).toBe(true);
    expect(result.matchedGroup).toBe(1);
  });

  it('checks title and content together', () => {
    // "work order" in title, "create" in content
    const result = isGoldResult(query, 'Work Order', 'Steps to create one');
    expect(result.isGold).toBe(true);
  });

  it('returns not gold when no group matches', () => {
    const result = isGoldResult(query, 'Equipment', 'Tag out procedure');
    expect(result.isGold).toBe(false);
    expect(result.matchedGroup).toBeUndefined();
  });
});

describe('loadGoldQueries', () => {
  it('loads and validates a gold query file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'queries.json');
    fs.writeFileSync(filePath, JSON.stringify([
      {
        id: 'QRY001',
        query: 'How to create a work order',
        expectedKeywords: [['work order', 'create']],
        tags: ['difficulty:easy'],
      },
    ]));

    const queries = loadGoldQueries(filePath);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.id).toBe('QRY001');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws on invalid query file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(filePath, JSON.stringify([{ id: 'QRY001' }]));

    expect(() => loadGoldQueries(filePath)).toThrow();

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws on duplicate query IDs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'dup.json');
    fs.writeFileSync(filePath, JSON.stringify([
      { id: 'QRY001', query: 'a', expectedKeywords: [['x']] },
      { id: 'QRY001', query: 'b', expectedKeywords: [['y']] },
    ]));

    expect(() => loadGoldQueries(filePath)).toThrow(/duplicate/i);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
