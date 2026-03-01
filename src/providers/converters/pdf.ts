// src/providers/converters/pdf.ts
import * as fs from 'node:fs/promises';
import type { Converter, ConvertedDoc, ConverterOptions } from './interface.js';

export class PdfConverter implements Converter {
  readonly formats = ['pdf'];

  async convert(filePath: string, _options?: ConverterOptions): Promise<ConvertedDoc> {
    const buffer = await fs.readFile(filePath);

    // Lazy-load pdf-parse (heavy dependency — pdfjs-dist + canvas)
    const { PDFParse } = await import('pdf-parse');

    const parser = new PDFParse({ data: buffer });

    try {
      // Extract text — suppress page separator markers
      const textResult = await parser.getText({ pageJoiner: '' });

      // Join page texts with double newline, trimming each page
      const text = textResult.pages
        .map((p) => p.text.trim())
        .filter((t) => t.length > 0)
        .join('\n\n')
        .trim();

      // Extract title from PDF Info dictionary metadata
      let title: string | null = null;
      const infoResult = await parser.getInfo();

      if (
        infoResult.info !== undefined &&
        infoResult.info !== null &&
        typeof infoResult.info === 'object' &&
        'Title' in infoResult.info
      ) {
        const rawTitle: unknown = infoResult.info.Title;
        if (typeof rawTitle === 'string' && rawTitle.length > 0) {
          title = rawTitle;
        }
      }

      // Fallback: use first non-empty line as title
      if (title === null) {
        const firstLine = text.split('\n').find((line) => line.trim().length > 0);
        if (firstLine !== undefined) {
          title = firstLine.trim().slice(0, 200);
        }
      }

      // No link extraction from PDFs (unreliable across PDF generators)
      return { text, title, links: [], metadata: {} };
    } finally {
      await parser.destroy();
    }
  }
}
