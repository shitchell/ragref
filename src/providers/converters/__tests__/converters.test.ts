// src/providers/converters/__tests__/converters.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { detectFormat, createConverter } from '../index.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('detectFormat', () => {
  it('detects .md as markdown', () => {
    expect(detectFormat('docs/guide.md')).toBe('markdown');
  });

  it('detects .txt as text', () => {
    expect(detectFormat('readme.txt')).toBe('text');
  });

  it('detects .html as html', () => {
    expect(detectFormat('page.html')).toBe('html');
  });

  it('detects .htm as html', () => {
    expect(detectFormat('page.htm')).toBe('html');
  });

  it('detects .pdf as pdf', () => {
    expect(detectFormat('manual.pdf')).toBe('pdf');
  });

  it('defaults to text for unknown extensions', () => {
    expect(detectFormat('file.xyz')).toBe('text');
  });
});

describe('text converter', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-conv-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reads plain text files', async () => {
    const filePath = path.join(tmpDir, 'test.txt');
    fs.writeFileSync(filePath, 'Hello, world!\nSecond line.');

    const converter = await createConverter('text');
    const result = await converter.convert(filePath);

    expect(result.text).toBe('Hello, world!\nSecond line.');
    expect(result.title).toBeNull();
    expect(result.links).toEqual([]);
  });
});

describe('markdown converter', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-conv-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reads markdown and extracts title from first h1', async () => {
    const filePath = path.join(tmpDir, 'test.md');
    fs.writeFileSync(
      filePath,
      '# My Document\n\nSome content here.\n\n## Section 2\n\nMore content.',
    );

    const converter = await createConverter('markdown');
    const result = await converter.convert(filePath);

    expect(result.title).toBe('My Document');
    expect(result.text).toContain('Some content here.');
  });

  it('extracts markdown links', async () => {
    const filePath = path.join(tmpDir, 'test.md');
    fs.writeFileSync(
      filePath,
      'See [other doc](./other.md) and [section](./guide.md#install).\n\nAlso [external](https://example.com).',
    );

    const converter = await createConverter('markdown');
    const result = await converter.convert(filePath);

    // Should extract local links, skip external
    expect(result.links).toHaveLength(2);
    expect(result.links[0]).toEqual({
      path: './other.md',
      fragment: null,
      text: 'other doc',
    });
    expect(result.links[1]).toEqual({
      path: './guide.md',
      fragment: 'install',
      text: 'section',
    });
  });

  it('extracts frontmatter metadata', async () => {
    const filePath = path.join(tmpDir, 'test.md');
    fs.writeFileSync(
      filePath,
      '---\ntitle: Front Title\ntags: [a, b]\n---\n\n# Heading\n\nContent.',
    );

    const converter = await createConverter('markdown');
    const result = await converter.convert(filePath);

    expect(result.title).toBe('Front Title');
    expect(result.metadata).toHaveProperty('tags');
    // Frontmatter stripped from text
    expect(result.text).not.toContain('---');
  });
});
