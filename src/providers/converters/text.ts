// src/providers/converters/text.ts
import * as fs from 'node:fs/promises';
import type { Converter, ConvertedDoc } from './interface.js';

export class TextConverter implements Converter {
  readonly formats = ['text', 'txt'];

  async convert(filePath: string): Promise<ConvertedDoc> {
    const text = await fs.readFile(filePath, 'utf-8');
    return {
      text,
      title: null,
      links: [],
      metadata: {},
    };
  }
}
