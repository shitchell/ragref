// src/providers/converters/__tests__/html.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HtmlConverter } from '../html.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('HtmlConverter', () => {
  let tmpDir: string;
  const converter = new HtmlConverter();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-html-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(name: string, content: string): string {
    const filePath = path.join(tmpDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  }

  it('reports html and htm formats', () => {
    expect(converter.formats).toEqual(['html', 'htm']);
  });

  it('converts basic HTML to markdown', async () => {
    const filePath = writeFile('basic.html', `
      <html><body>
        <h1>Getting Started</h1>
        <p>This is a <strong>guide</strong> to getting started.</p>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.text).toContain('Getting Started');
    expect(result.text).toContain('**guide**');
    expect(result.title).toBe('Getting Started');
  });

  it('extracts title from <title> tag', async () => {
    const filePath = writeFile('titled.html', `
      <html><head><title>Page Title</title></head>
      <body><p>Content here.</p></body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.title).toBe('Page Title');
  });

  it('prefers <h1> over <title> for title', async () => {
    const filePath = writeFile('both.html', `
      <html><head><title>Meta Title</title></head>
      <body><h1>Content Title</h1><p>Body.</p></body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.title).toBe('Content Title');
  });

  it('extracts local links from <a> tags', async () => {
    const filePath = writeFile('links.html', `
      <html><body>
        <a href="./other.html">Other Page</a>
        <a href="guide.html#install">Install Section</a>
        <a href="https://example.com">External</a>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.links.length).toBeGreaterThanOrEqual(2);
    expect(result.links.some((l) => l.path === './other.html')).toBe(true);
    expect(result.links.some((l) => l.fragment === 'install')).toBe(true);
    expect(result.links.some((l) => l.path.startsWith('https://'))).toBe(false);
  });

  it('converts tables using GFM plugin', async () => {
    const filePath = writeFile('table.html', `
      <html><body>
        <table>
          <thead><tr><th>Name</th><th>Value</th></tr></thead>
          <tbody><tr><td>Alpha</td><td>1</td></tr></tbody>
        </table>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.text).toContain('Name');
    expect(result.text).toContain('Alpha');
    expect(result.text).toContain('|');
  });

  it('outputs plain text when outputFormat is plain', async () => {
    const filePath = writeFile('plain.html', `
      <html><body>
        <h1>Title</h1>
        <p>This is <strong>bold</strong> and <em>italic</em>.</p>
      </body></html>
    `);
    const result = await converter.convert(filePath, { outputFormat: 'plain' });
    expect(result.text).not.toContain('**');
    expect(result.text).not.toContain('_');
    expect(result.text).toContain('bold');
    expect(result.text).toContain('italic');
  });

  it('handles empty HTML gracefully', async () => {
    const filePath = writeFile('empty.html', '<html><body></body></html>');
    const result = await converter.convert(filePath);
    expect(result.title).toBeNull();
    expect(result.links).toEqual([]);
  });

  it('skips anchor-only fragment links', async () => {
    const filePath = writeFile('fragment.html', `
      <html><body>
        <a href="#section">Jump to section</a>
        <a href="other.html#section">Other page section</a>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    // Pure fragment link should be skipped, only the cross-file link should remain
    expect(result.links).toHaveLength(1);
    expect(result.links[0]!.path).toBe('other.html');
    expect(result.links[0]!.fragment).toBe('section');
  });

  it('skips empty href links', async () => {
    const filePath = writeFile('empty-href.html', `
      <html><body>
        <a href="">Empty Link</a>
        <a href="real.html">Real Link</a>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.links).toHaveLength(1);
    expect(result.links[0]!.path).toBe('real.html');
  });

  it('strips GFM table markup in plain text mode', async () => {
    const filePath = writeFile('table-plain.html', `
      <html><body>
        <table>
          <thead><tr><th>Name</th><th>Value</th></tr></thead>
          <tbody><tr><td>Alpha</td><td>1</td></tr></tbody>
        </table>
      </body></html>
    `);
    const result = await converter.convert(filePath, { outputFormat: 'plain' });
    expect(result.text).toContain('Name');
    expect(result.text).toContain('Alpha');
    expect(result.text).not.toContain('|');
  });

  it('strips <script> and <style> tags', async () => {
    const filePath = writeFile('scripted.html', `
      <html><body>
        <style>.foo { color: red; }</style>
        <script>alert('xss')</script>
        <p>Actual content.</p>
      </body></html>
    `);
    const result = await converter.convert(filePath);
    expect(result.text).toContain('Actual content');
    expect(result.text).not.toContain('alert');
    expect(result.text).not.toContain('.foo');
  });
});
