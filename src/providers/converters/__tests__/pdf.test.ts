// src/providers/converters/__tests__/pdf.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PdfConverter } from '../pdf.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * Build a minimal valid PDF with correct xref offsets.
 * Uses Type1 Helvetica (built-in, no embedding needed).
 */
function buildPdf(options: { text: string; title: string | null }): Buffer {
  const { text, title } = options;
  const parts: Buffer[] = [];
  let pos = 0;

  function write(s: string): void {
    const buf = Buffer.from(s);
    parts.push(buf);
    pos += buf.length;
  }

  function currentPos(): number {
    return pos;
  }

  const offsets: Record<number, number> = {};

  write('%PDF-1.4\n');

  // Catalog (obj 1)
  offsets[1] = currentPos();
  write('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Pages (obj 2)
  offsets[2] = currentPos();
  write('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // Page (obj 3)
  offsets[3] = currentPos();
  write(
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
  );

  // Contents (obj 4)
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  offsets[4] = currentPos();
  write(
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream\nendobj\n`,
  );

  // Font (obj 5)
  offsets[5] = currentPos();
  write('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  let totalObj = 6;

  if (title !== null) {
    offsets[6] = currentPos();
    write(`6 0 obj\n<< /Title (${title}) >>\nendobj\n`);
    totalObj = 7;
  }

  // xref table
  const xrefPos = currentPos();
  write(`xref\n0 ${totalObj}\n`);
  write('0000000000 65535 f \r\n');
  for (let i = 1; i < totalObj; i++) {
    const offset = offsets[i];
    if (offset === undefined) throw new Error(`Missing offset for object ${i}`);
    write(`${String(offset).padStart(10, '0')} 00000 n \r\n`);
  }

  let trailer = `trailer\n<< /Size ${totalObj} /Root 1 0 R`;
  if (title !== null) trailer += ' /Info 6 0 R';
  trailer += ' >>\n';
  write(trailer);
  write(`startxref\n${xrefPos}\n%%EOF\n`);

  return Buffer.concat(parts);
}

describe('PdfConverter', () => {
  let tmpDir: string;
  const converter = new PdfConverter();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-pdf-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writePdfFile(name: string, buf: Buffer): string {
    const filePath = path.join(tmpDir, name);
    fs.writeFileSync(filePath, buf);
    return filePath;
  }

  it('reports pdf format', () => {
    expect(converter.formats).toEqual(['pdf']);
  });

  it('extracts text from a PDF', async () => {
    const pdf = buildPdf({ text: 'Hello PDF World', title: null });
    const filePath = writePdfFile('hello.pdf', pdf);

    const result = await converter.convert(filePath);
    expect(result.text).toContain('Hello PDF World');
    expect(result.links).toEqual([]);
  });

  it('extracts title from PDF Info dictionary', async () => {
    const pdf = buildPdf({ text: 'Some content', title: 'Test Document Title' });
    const filePath = writePdfFile('titled.pdf', pdf);

    const result = await converter.convert(filePath);
    expect(result.title).toBe('Test Document Title');
  });

  it('falls back to first non-empty line as title when Info has no Title', async () => {
    const pdf = buildPdf({ text: 'First Line Content', title: null });
    const filePath = writePdfFile('no-title.pdf', pdf);

    const result = await converter.convert(filePath);
    // Should use first non-empty line as fallback title
    expect(result.title).toBe('First Line Content');
  });

  it('returns empty links array (no link extraction from PDFs)', async () => {
    const pdf = buildPdf({ text: 'Visit example.com for details', title: null });
    const filePath = writePdfFile('links.pdf', pdf);

    const result = await converter.convert(filePath);
    expect(result.links).toEqual([]);
  });

  it('returns empty metadata object', async () => {
    const pdf = buildPdf({ text: 'Metadata test', title: null });
    const filePath = writePdfFile('meta.pdf', pdf);

    const result = await converter.convert(filePath);
    expect(result.metadata).toEqual({});
  });

  it('handles PDF loaded from fixture file', async () => {
    // Use the pre-generated fixture
    const fixturePath = path.join(
      __dirname,
      'fixtures',
      'sample.pdf',
    );
    // Skip if fixture doesn't exist (CI without fixtures)
    if (!fs.existsSync(fixturePath)) return;

    const result = await converter.convert(fixturePath);
    expect(result.text).toContain('Hello PDF World');
    expect(result.title).toBe('Test Document Title');
    expect(result.links).toEqual([]);
  });

  it('trims extracted text', async () => {
    const pdf = buildPdf({ text: 'Trimmed content', title: null });
    const filePath = writePdfFile('trim.pdf', pdf);

    const result = await converter.convert(filePath);
    // Text should not have leading/trailing whitespace
    expect(result.text).toBe(result.text.trim());
  });

  it('truncates fallback title to 200 characters', async () => {
    const longText = 'A'.repeat(300);
    const pdf = buildPdf({ text: longText, title: null });
    const filePath = writePdfFile('long.pdf', pdf);

    const result = await converter.convert(filePath);
    if (result.title !== null) {
      expect(result.title.length).toBeLessThanOrEqual(200);
    }
  });
});
