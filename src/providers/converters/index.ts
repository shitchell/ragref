// src/providers/converters/index.ts
export * from './interface.js';

import type { Converter } from './interface.js';

const FORMAT_MAP: Record<string, string> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.text': 'text',
  '.html': 'html',
  '.htm': 'html',
  '.pdf': 'pdf',
};

export function detectFormat(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return FORMAT_MAP[ext] ?? 'text';
}

type ConverterFactory = () => Promise<Converter>;

const registry: Record<string, ConverterFactory> = {
  text: async () => {
    const { TextConverter } = await import('./text.js');
    return new TextConverter();
  },
  markdown: async () => {
    const { MarkdownConverter } = await import('./markdown.js');
    return new MarkdownConverter();
  },
  html: async () => {
    // Stub — Phase 3
    throw new Error('HTML converter not yet implemented. Convert to markdown first.');
  },
  pdf: async () => {
    // Stub — Phase 3
    throw new Error('PDF converter not yet implemented.');
  },
};

export async function createConverter(format: string): Promise<Converter> {
  const factory = registry[format];
  if (factory === undefined) {
    throw new Error(
      `Unknown format: "${format}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory();
}
