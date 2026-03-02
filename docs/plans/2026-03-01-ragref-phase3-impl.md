# ragref Phase 3: Converters + Summaries — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add HTML and PDF converters so ragref can ingest real documentation, add an LLM provider layer so ragref can generate chunk summaries, and wire summary generation into ingest, search, and admin workflows. After Phase 3, `ragref ingest` handles HTML/PDF files natively, `--generate-summaries` populates chunk summaries via LLM, lazy search summaries work, and `ragref admin re-summarize` refreshes stale summaries.

**Architecture:** Two new converters in `src/providers/converters/` (replacing existing stubs), a new `src/providers/llm/` directory with interface + registry + Anthropic implementation (+ stubs for openai/ollama), a summary generation module in `src/core/ingest/summaries.ts`, pipeline integration threading the `generateSummaries` flag through CLI → pipeline → LLM, and lazy summary generation wired into hybrid search.

**Tech Stack:** Same as Phase 1/2 — TypeScript strict, better-sqlite3 + sqlite-vec, Zod, Commander.js, vitest. New deps: turndown + turndown-plugin-gfm (HTML→markdown), pdf-parse (PDF→text), @anthropic-ai/sdk (LLM summaries).

**Design doc:** `docs/plans/2026-03-01-ragref-design.md`

**Phase 1 completed:** Project scaffolding, types, config, database, vector store, embeddings, converters (text/markdown), chunking, ingest pipeline, keyword scoring, scoring, hybrid search, CLI, E2E.

**Phase 2 completed:** REF/EXP entity CRUD + CLI, graph edge CRUD + CLI, link extraction, link boosting, unified search. 146 tests passing.

**Scope — Phase 3 only:**
- Task 1: HTML converter (turndown + turndown-plugin-gfm)
- Task 2: PDF converter (pdf-parse)
- Task 3: LLM provider interface, registry, and test provider
- Task 4: Anthropic LLM provider
- Task 5: Summary generation in ingest pipeline
- Task 6: Lazy summary generation on search
- Task 7: `ragref admin re-summarize` command
- Task 8: E2E test + public API updates

**Deferred to later phases:**
- Phase 4: Version scoring, `ragref admin re-embed`, collection management, `ragref config` CLI
- Phase 5: MCP server
- Phase 6: Eval harness

---

## Task 1: HTML Converter

**Files:**
- Create: `ragref/src/providers/converters/html.ts`
- Modify: `ragref/src/providers/converters/index.ts` (replace stub)
- Test: `ragref/src/providers/converters/__tests__/html.test.ts`

**Step 1: Install dependencies**

```bash
cd ragref && npm install turndown turndown-plugin-gfm && npm install -D @types/turndown
```

**Step 2: Write the failing tests**

```typescript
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
    // Should extract local links, skip external
    expect(result.links.length).toBeGreaterThanOrEqual(2);
    expect(result.links.some((l) => l.path === './other.html')).toBe(true);
    expect(result.links.some((l) => l.fragment === 'install')).toBe(true);
    // External link should be excluded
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
    // GFM tables use pipe syntax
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
    // Plain output should strip markdown formatting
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
```

**Step 3: Run tests to verify they fail**

```bash
cd ragref && npx vitest run src/providers/converters/__tests__/html.test.ts
```

Expected: FAIL — module not found.

**Step 4: Implement HtmlConverter**

```typescript
// src/providers/converters/html.ts
import * as fs from 'node:fs/promises';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { Converter, ConvertedDoc, ConverterOptions, ExtractedLink } from './interface.js';

// Regex for extracting links from HTML <a> tags before turndown strips them
const ANCHOR_REGEX = /<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

// Regex for extracting <title> content
const TITLE_TAG_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;

// Regex for extracting first <h1> content
const H1_TAG_REGEX = /<h1[^>]*>([\s\S]*?)<\/h1>/i;

// Tags to strip entirely (content and tags)
const STRIP_TAGS = /<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi;

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
}

/**
 * Extract local links from raw HTML before conversion.
 */
function extractLinksFromHtml(html: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  let match;

  while ((match = ANCHOR_REGEX.exec(html)) !== null) {
    const href = match[1];
    const text = match[2];
    if (href === undefined || text === undefined) continue;

    // Skip external URLs
    if (
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('javascript:')
    ) {
      continue;
    }

    const cleanText = stripHtmlTags(text);
    const hashIndex = href.indexOf('#');
    if (hashIndex === -1) {
      links.push({ path: href, fragment: null, text: cleanText });
    } else {
      links.push({
        path: href.slice(0, hashIndex) || href,
        fragment: href.slice(hashIndex + 1),
        text: cleanText,
      });
    }
  }

  return links;
}

export class HtmlConverter implements Converter {
  readonly formats = ['html', 'htm'];

  async convert(filePath: string, options?: ConverterOptions): Promise<ConvertedDoc> {
    let html = await fs.readFile(filePath, 'utf-8');

    // Extract links before stripping
    const links = extractLinksFromHtml(html);

    // Extract title from <title> tag (fallback)
    let title: string | null = null;
    const titleMatch = TITLE_TAG_REGEX.exec(html);
    if (titleMatch?.[1] !== undefined) {
      title = stripHtmlTags(titleMatch[1]).trim();
    }

    // Extract title from first <h1> (preferred over <title>)
    const h1Match = H1_TAG_REGEX.exec(html);
    if (h1Match?.[1] !== undefined) {
      title = stripHtmlTags(h1Match[1]).trim();
    }

    // Strip script, style, noscript tags
    html = html.replace(STRIP_TAGS, '');

    // Convert HTML to markdown
    const turndown = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
    });
    turndown.use(gfm);

    // Remove images (they don't contribute to text search)
    turndown.addRule('removeImages', {
      filter: 'img',
      replacement: () => '',
    });

    let text = turndown.turndown(html).trim();

    // If plain text requested, strip markdown formatting
    if (options?.outputFormat === 'plain') {
      text = text
        .replace(/\*\*(.*?)\*\*/g, '$1')  // bold
        .replace(/\*(.*?)\*/g, '$1')        // italic
        .replace(/__(.*?)__/g, '$1')        // bold alt
        .replace(/_(.*?)_/g, '$1')          // italic alt
        .replace(/`(.*?)`/g, '$1')          // inline code
        .replace(/^#{1,6}\s+/gm, '')        // headings
        .replace(/^\s*[-*+]\s+/gm, '')      // list markers
        .replace(/^\s*\d+\.\s+/gm, '')      // numbered lists
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'); // links
    }

    // Null out empty titles
    if (title !== null && title.length === 0) {
      title = null;
    }

    return { text, title, links, metadata: {} };
  }
}
```

**Step 5: Replace stub in converter registry**

In `src/providers/converters/index.ts`, replace the html stub:

```typescript
html: async () => {
  const { HtmlConverter } = await import('./html.js');
  return new HtmlConverter();
},
```

**Step 6: Run tests**

```bash
cd ragref && npx vitest run src/providers/converters/__tests__/html.test.ts
```

Expected: All PASS.

**Step 7: Run full suite + typecheck**

```bash
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 8: Commit**

```bash
git add src/providers/converters/ package.json package-lock.json
git commit -m "feat: HTML converter — turndown + GFM tables, link extraction, plain text mode"
```

---

## Task 2: PDF Converter

**Files:**
- Create: `ragref/src/providers/converters/pdf.ts`
- Modify: `ragref/src/providers/converters/index.ts` (replace stub)
- Test: `ragref/src/providers/converters/__tests__/pdf.test.ts`

**Step 1: Install dependency**

```bash
cd ragref && npm install pdf-parse
```

Note: `pdf-parse` does not have `@types/pdf-parse` on npm. Create a minimal type declaration if needed in `src/providers/converters/pdf-parse.d.ts`.

**Step 2: Write the failing tests**

```typescript
// src/providers/converters/__tests__/pdf.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PdfConverter } from '../pdf.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('PdfConverter', () => {
  let tmpDir: string;
  const converter = new PdfConverter();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-pdf-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports pdf format', () => {
    expect(converter.formats).toEqual(['pdf']);
  });

  it('extracts text from a PDF buffer', async () => {
    // Create a minimal test PDF — pdf-parse expects a real PDF buffer.
    // Use a minimal valid PDF (the simplest possible valid PDF).
    const minimalPdf = Buffer.from(
      '%PDF-1.0\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj ' +
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj ' +
      '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj ' +
      '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj ' +
      '4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 100 700 Td (Hello PDF World) Tj ET\nendstream\nendobj ' +
      'xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000306 00000 n \n0000000244 00000 n \n' +
      'trailer<</Size 6/Root 1 0 R>>\nstartxref\n400\n%%EOF',
    );
    const filePath = path.join(tmpDir, 'test.pdf');
    fs.writeFileSync(filePath, minimalPdf);

    const result = await converter.convert(filePath);
    expect(result.text).toContain('Hello PDF World');
    expect(result.links).toEqual([]);
  });

  it('returns empty links array (no link extraction from PDFs)', async () => {
    // PDF link extraction is unreliable; we return empty
    const minimalPdf = Buffer.from(
      '%PDF-1.0\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj ' +
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj ' +
      '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Resources<<>>>>endobj ' +
      'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n' +
      'trailer<</Size 4/Root 1 0 R>>\nstartxref\n200\n%%EOF',
    );
    const filePath = path.join(tmpDir, 'empty.pdf');
    fs.writeFileSync(filePath, minimalPdf);

    const result = await converter.convert(filePath);
    expect(result.links).toEqual([]);
  });
});
```

Note: PDF testing with minimal buffers can be fragile. The implementer should create valid test PDFs or use a small real PDF fixture. If the minimal PDF approach fails, create a fixture file `src/providers/converters/__tests__/fixtures/sample.pdf` with actual content.

**Step 3: Implement PdfConverter**

```typescript
// src/providers/converters/pdf.ts
import * as fs from 'node:fs/promises';
import type { Converter, ConvertedDoc, ConverterOptions } from './interface.js';

export class PdfConverter implements Converter {
  readonly formats = ['pdf'];

  async convert(filePath: string, _options?: ConverterOptions): Promise<ConvertedDoc> {
    const buffer = await fs.readFile(filePath);

    // Lazy-load pdf-parse (heavy dependency)
    const pdfParse = (await import('pdf-parse')).default;
    const data = await pdfParse(buffer);

    const text = data.text.trim();

    // Extract title from PDF metadata if available
    let title: string | null = null;
    if (data.info?.['Title'] !== undefined && typeof data.info['Title'] === 'string') {
      title = data.info['Title'];
    }

    // Fallback: use first non-empty line as title
    if (title === null || title.length === 0) {
      const firstLine = text.split('\n').find((line) => line.trim().length > 0);
      if (firstLine !== undefined) {
        title = firstLine.trim().slice(0, 200);
      }
    }

    // No link extraction from PDFs (unreliable)
    return { text, title, links: [], metadata: {} };
  }
}
```

If `pdf-parse` doesn't ship types, create a declaration:

```typescript
// src/providers/converters/pdf-parse.d.ts
declare module 'pdf-parse' {
  interface PdfData {
    numpages: number;
    numrender: number;
    info: Record<string, unknown>;
    metadata: unknown;
    version: string;
    text: string;
  }
  export default function pdfParse(buffer: Buffer): Promise<PdfData>;
}
```

**Step 4: Replace stub in converter registry**

In `src/providers/converters/index.ts`, replace the pdf stub:

```typescript
pdf: async () => {
  const { PdfConverter } = await import('./pdf.js');
  return new PdfConverter();
},
```

**Step 5: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/providers/converters/__tests__/pdf.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 6: Commit**

```bash
git add src/providers/converters/ package.json package-lock.json
git commit -m "feat: PDF converter — pdf-parse text extraction with metadata title"
```

---

## Task 3: LLM Provider Interface, Registry, and Test Provider

**Files:**
- Create: `ragref/src/providers/llm/interface.ts`
- Create: `ragref/src/providers/llm/index.ts`
- Create: `ragref/src/providers/llm/test.ts`
- Create: `ragref/src/providers/llm/openai.ts` (stub)
- Create: `ragref/src/providers/llm/ollama.ts` (stub)
- Test: `ragref/src/providers/llm/__tests__/registry.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/providers/llm/__tests__/registry.test.ts
import { describe, it, expect } from 'vitest';
import { createLLMProvider } from '../index.js';

describe('LLM Provider Registry', () => {
  it('creates a test provider', async () => {
    const provider = await createLLMProvider('test');
    expect(provider.modelId).toBe('test');
  });

  it('test provider generates deterministic response', async () => {
    const provider = await createLLMProvider('test');
    const result = await provider.generate('Tell me about work orders.');
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('test provider supports batch generation', async () => {
    const provider = await createLLMProvider('test');
    if (provider.generateBatch !== undefined) {
      const results = await provider.generateBatch(['prompt 1', 'prompt 2']);
      expect(results).toHaveLength(2);
    }
  });

  it('throws for unknown provider', async () => {
    await expect(createLLMProvider('nonexistent')).rejects.toThrow('Unknown LLM provider');
  });

  it('openai stub throws not-implemented', async () => {
    const provider = await createLLMProvider('openai');
    await expect(provider.generate('test')).rejects.toThrow();
  });

  it('ollama stub throws not-implemented', async () => {
    const provider = await createLLMProvider('ollama');
    await expect(provider.generate('test')).rejects.toThrow();
  });
});
```

**Step 2: Implement the interface**

```typescript
// src/providers/llm/interface.ts

/**
 * LLM provider for text generation (summaries, etc.)
 */
export interface LLMProvider {
  readonly modelId: string;
  generate(prompt: string): Promise<string>;
  generateBatch?(prompts: string[]): Promise<string[]>;
}
```

**Step 3: Implement the test provider**

```typescript
// src/providers/llm/test.ts
import type { LLMProvider } from './interface.js';

/**
 * Deterministic test provider for unit testing.
 * Returns a canned summary based on input length.
 */
export class TestLLMProvider implements LLMProvider {
  readonly modelId = 'test';

  async generate(prompt: string): Promise<string> {
    // Extract content from the prompt template (after "Section: ")
    const sectionMatch = /Section:\s*([\s\S]*)$/i.exec(prompt);
    const content = sectionMatch?.[1]?.trim() ?? prompt;
    const words = content.split(/\s+/).slice(0, 10).join(' ');
    return `Summary: ${words}`;
  }

  async generateBatch(prompts: string[]): Promise<string[]> {
    const results: string[] = [];
    for (const prompt of prompts) {
      results.push(await this.generate(prompt));
    }
    return results;
  }
}
```

**Step 4: Implement stubs for openai and ollama**

```typescript
// src/providers/llm/openai.ts
import type { LLMProvider } from './interface.js';

export class OpenAILLMProvider implements LLMProvider {
  readonly modelId = 'gpt-4o-mini';

  async generate(_prompt: string): Promise<string> {
    throw new Error('OpenAI LLM provider not yet implemented. Install openai package and configure api_keys.openai.');
  }
}
```

```typescript
// src/providers/llm/ollama.ts
import type { LLMProvider } from './interface.js';

export class OllamaLLMProvider implements LLMProvider {
  readonly modelId = 'llama3.2';

  async generate(_prompt: string): Promise<string> {
    throw new Error('Ollama LLM provider not yet implemented.');
  }
}
```

**Step 5: Implement the registry**

```typescript
// src/providers/llm/index.ts
export * from './interface.js';

import type { LLMProvider } from './interface.js';

type ProviderFactory = () => Promise<LLMProvider>;

const registry: Record<string, ProviderFactory> = {
  test: async () => {
    const { TestLLMProvider } = await import('./test.js');
    return new TestLLMProvider();
  },
  anthropic: async () => {
    const { AnthropicLLMProvider } = await import('./anthropic.js');
    return new AnthropicLLMProvider();
  },
  openai: async () => {
    const { OpenAILLMProvider } = await import('./openai.js');
    return new OpenAILLMProvider();
  },
  ollama: async () => {
    const { OllamaLLMProvider } = await import('./ollama.js');
    return new OllamaLLMProvider();
  },
};

export async function createLLMProvider(name: string): Promise<LLMProvider> {
  const factory = registry[name];
  if (factory === undefined) {
    throw new Error(
      `Unknown LLM provider: "${name}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory();
}
```

Note: The `anthropic` entry will fail until Task 4 creates the file. Either:
(a) Create an `anthropic.ts` stub in this task (recommended, keeps the registry honest)
(b) Or defer the registry entry to Task 4

Recommended: create `anthropic.ts` as a stub in this task, then replace with real implementation in Task 4.

```typescript
// src/providers/llm/anthropic.ts (stub — replaced in Task 4)
import type { LLMProvider } from './interface.js';

export class AnthropicLLMProvider implements LLMProvider {
  readonly modelId = 'claude-haiku-4-5-20251001';

  async generate(_prompt: string): Promise<string> {
    throw new Error(
      'Anthropic LLM provider not yet configured. Install @anthropic-ai/sdk and set api_keys.anthropic in config.',
    );
  }
}
```

**Step 6: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/providers/llm/__tests__/registry.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 7: Commit**

```bash
git add src/providers/llm/
git commit -m "feat: LLM provider interface, registry, and test provider"
```

---

## Task 4: Anthropic LLM Provider

**Files:**
- Modify: `ragref/src/providers/llm/anthropic.ts` (replace stub)
- Test: `ragref/src/providers/llm/__tests__/anthropic.test.ts`

**Step 1: Install dependency**

```bash
cd ragref && npm install @anthropic-ai/sdk
```

**Step 2: Write the tests**

```typescript
// src/providers/llm/__tests__/anthropic.test.ts
import { describe, it, expect } from 'vitest';
import { AnthropicLLMProvider } from '../anthropic.js';

describe('AnthropicLLMProvider', () => {
  it('reports correct model ID', () => {
    const provider = new AnthropicLLMProvider('fake-key');
    expect(provider.modelId).toBe('claude-haiku-4-5-20251001');
  });

  it('accepts custom model', () => {
    const provider = new AnthropicLLMProvider('fake-key', 'claude-sonnet-4-5-20250514');
    expect(provider.modelId).toBe('claude-sonnet-4-5-20250514');
  });

  // Live API test — skipped unless ANTHROPIC_API_KEY is set
  const apiKey = process.env['ANTHROPIC_API_KEY'];
  const liveDescribe = apiKey !== undefined ? describe : describe.skip;

  liveDescribe('live API', () => {
    it('generates a response', async () => {
      const provider = new AnthropicLLMProvider(apiKey!);
      const result = await provider.generate('Say "hello" and nothing else.');
      expect(result.toLowerCase()).toContain('hello');
    }, 30_000);
  });
});
```

**Step 3: Implement AnthropicLLMProvider**

```typescript
// src/providers/llm/anthropic.ts
import Anthropic from '@anthropic-ai/sdk';
import type { LLMProvider } from './interface.js';

export class AnthropicLLMProvider implements LLMProvider {
  readonly modelId: string;
  private readonly client: Anthropic;

  constructor(apiKey?: string, model?: string) {
    this.modelId = model ?? 'claude-haiku-4-5-20251001';
    this.client = new Anthropic({
      apiKey: apiKey ?? process.env['ANTHROPIC_API_KEY'],
    });
  }

  async generate(prompt: string): Promise<string> {
    const response = await this.client.messages.create({
      model: this.modelId,
      max_tokens: 256,
      messages: [{ role: 'user', content: prompt }],
    });

    // Extract text from the response
    const textBlock = response.content.find((block) => block.type === 'text');
    if (textBlock === undefined || textBlock.type !== 'text') {
      throw new Error('Anthropic returned no text content');
    }
    return textBlock.text;
  }

  async generateBatch(prompts: string[]): Promise<string[]> {
    // Sequential for now — could use Promise.all with rate limiting later
    const results: string[] = [];
    for (const prompt of prompts) {
      results.push(await this.generate(prompt));
    }
    return results;
  }
}
```

**Step 4: Update the registry to pass API key**

The registry in `src/providers/llm/index.ts` needs to support passing config. Update the factory to accept an optional config parameter:

```typescript
// Updated index.ts — createLLMProvider now accepts optional config
export async function createLLMProvider(
  name: string,
  config?: { apiKey?: string; model?: string },
): Promise<LLMProvider> {
  const factory = registry[name];
  if (factory === undefined) {
    throw new Error(
      `Unknown LLM provider: "${name}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory(config);
}
```

Update the anthropic factory:

```typescript
anthropic: async (config) => {
  const { AnthropicLLMProvider } = await import('./anthropic.js');
  return new AnthropicLLMProvider(config?.apiKey, config?.model);
},
```

Update the ProviderFactory type:

```typescript
type ProviderFactory = (config?: { apiKey?: string; model?: string }) => Promise<LLMProvider>;
```

**Step 5: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/providers/llm/__tests__/anthropic.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 6: Commit**

```bash
git add src/providers/llm/ package.json package-lock.json
git commit -m "feat: Anthropic LLM provider — Claude Haiku for summary generation"
```

---

## Task 5: Summary Generation in Ingest Pipeline

**Files:**
- Create: `ragref/src/core/ingest/summaries.ts`
- Modify: `ragref/src/core/ingest/pipeline.ts` (add generateSummaries to options, call summary generation)
- Modify: `ragref/src/core/ingest/index.ts` (add barrel export)
- Modify: `ragref/src/cli/ingest.ts` (thread --generate-summaries flag)
- Test: `ragref/src/core/ingest/__tests__/summaries.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/core/ingest/__tests__/summaries.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateChunkSummaries, computePromptHash } from '../summaries.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { generateDocId, generateChunkId } from '../../../types/ids.js';
import { SummaryProfileConfigSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Summary generation', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-summaries-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = dbPath + suffix;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  });

  it('computes deterministic prompt hash', () => {
    const hash1 = computePromptHash('Summarize: {content}');
    const hash2 = computePromptHash('Summarize: {content}');
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64); // SHA-256 hex

    const hash3 = computePromptHash('Different prompt: {content}');
    expect(hash3).not.toBe(hash1);
  });

  it('generates summaries for chunks using test provider', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    // Insert a collection and document
    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'Full content', 'hash', 'markdown');

    // Insert chunks
    const chunk0 = generateChunkId(docId, 0);
    const chunk1 = generateChunkId(docId, 1);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk0, docId, 0, 'Work orders track maintenance activities.', 'headers');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk1, docId, 1, 'Click Apply to save the work order.', 'headers');

    // Generate summaries
    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(2);
    expect(result.skipped).toBe(0);

    // Verify chunks now have summaries in DB
    const updated0 = db.prepare('SELECT summary, summary_model, summary_prompt_hash FROM chunks WHERE id = ?').get(chunk0) as Record<string, unknown>;
    expect(updated0['summary']).toBeTruthy();
    expect(updated0['summary_model']).toBe('test');
    expect(updated0['summary_prompt_hash']).toBeTruthy();

    const updated1 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk1) as Record<string, unknown>;
    expect(updated1['summary']).toBeTruthy();
  });

  it('skips chunks that already have summaries', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunkId = generateChunkId(docId, 0);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(chunkId, docId, 0, 'Content here.', 'headers', 'Existing summary', 'test', 'oldhash');

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(1);

    // Verify existing summary was NOT overwritten
    const chunk = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunkId) as Record<string, unknown>;
    expect(chunk['summary']).toBe('Existing summary');
  });
});
```

**Step 2: Implement summary generation module**

```typescript
// src/core/ingest/summaries.ts
import * as crypto from 'node:crypto';
import { getDatabase } from '../db/connection.js';
import { createLLMProvider } from '../../providers/llm/index.js';
import type { SummaryProfileConfig } from '../../config/schema.js';

export interface GenerateSummariesOptions {
  documentId: string;
  summaryConfig: SummaryProfileConfig;
  /** If true, overwrite existing summaries. Default: false (skip chunks with summaries). */
  force?: boolean;
}

export interface GenerateSummariesResult {
  summarized: number;
  skipped: number;
}

/**
 * Compute a SHA-256 hash of the prompt template for cache invalidation.
 */
export function computePromptHash(template: string): string {
  return crypto.createHash('sha256').update(template).digest('hex');
}

/**
 * Generate LLM summaries for all chunks of a document.
 * Skips chunks that already have summaries unless force=true.
 */
export async function generateChunkSummaries(
  options: GenerateSummariesOptions,
): Promise<GenerateSummariesResult> {
  const db = getDatabase();
  const { documentId, summaryConfig, force } = options;
  const promptHash = computePromptHash(summaryConfig.prompt_template);

  // Get chunks for this document
  const query = force === true
    ? 'SELECT id, content FROM chunks WHERE document_id = ? ORDER BY chunk_index'
    : 'SELECT id, content FROM chunks WHERE document_id = ? AND (summary IS NULL OR summary = \'\') ORDER BY chunk_index';

  const chunks = db.prepare(query).all(documentId) as Array<{
    id: string;
    content: string;
  }>;

  const totalChunks = (
    db.prepare('SELECT COUNT(*) as c FROM chunks WHERE document_id = ?').get(documentId) as { c: number }
  ).c;
  const skipped = totalChunks - chunks.length;

  if (chunks.length === 0) {
    return { summarized: 0, skipped };
  }

  // Create LLM provider
  const provider = await createLLMProvider(summaryConfig.provider, {
    model: summaryConfig.model,
  });

  // Generate summaries
  const updateStmt = db.prepare(
    'UPDATE chunks SET summary = ?, summary_model = ?, summary_prompt_hash = ? WHERE id = ?',
  );

  let summarized = 0;
  for (const chunk of chunks) {
    const prompt = summaryConfig.prompt_template.replace('{content}', chunk.content);
    const summary = await provider.generate(prompt);

    updateStmt.run(summary, provider.modelId, promptHash, chunk.id);
    summarized++;
  }

  return { summarized, skipped };
}
```

**Step 3: Thread generateSummaries through the pipeline**

In `src/core/ingest/pipeline.ts`, add to both option interfaces:

```typescript
// Add to IngestFileOptions:
generateSummaries?: boolean;

// Add to IngestDirectoryOptions:
generateSummaries?: boolean;
```

At the end of `ingestFile` (after link extraction, before the return), add:

```typescript
// Generate chunk summaries if requested
if (
  options.generateSummaries === true ||
  options.profile.summaries.enabled === true
) {
  const { generateChunkSummaries } = await import('./summaries.js');
  await generateChunkSummaries({
    documentId: docId,
    summaryConfig: options.profile.summaries,
  });
}
```

In `ingestDirectory`, thread the flag to `ingestFile`:

```typescript
// In the ingestFile call, add:
generateSummaries: options.generateSummaries,
```

In `src/cli/ingest.ts`, thread the flag:

```typescript
// Add to the ingestDirectory call:
generateSummaries: opts.generateSummaries,
```

**Step 4: Update barrel export**

```typescript
// src/core/ingest/index.ts — add
export * from './summaries.js';
```

**Step 5: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/ingest/__tests__/summaries.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 6: Commit**

```bash
git add src/core/ingest/ src/cli/ingest.ts
git commit -m "feat: chunk summary generation — LLM summaries at ingest with --generate-summaries"
```

---

## Task 6: Lazy Summary Generation on Search

**Files:**
- Modify: `ragref/src/core/search/hybrid.ts` (lazy summary generation)
- Test: `ragref/src/core/search/__tests__/lazy-summary.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/core/search/__tests__/lazy-summary.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import { SummaryProfileConfigSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Lazy summary generation on search', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-lazy-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    // Ingest a doc without summaries
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'guide.md'),
      '# Authentication Guide\n\nSSO is the only supported login method. SAML and OAuth are both available.',
    );
    await ingestDirectory({
      docsDir,
      collectionName: 'test',
      profile: { chunking: { strategy: 'single' } },
    });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('generates summaries lazily when lazy_on_search is true', async () => {
    const db = getDatabase();

    // Verify no summaries exist yet
    const before = db.prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL').all();
    expect(before).toHaveLength(0);

    // Search with lazy summaries enabled (test provider)
    const lazyConfig = {
      ...DEFAULT_CONFIG.summaries,
      lazy_on_search: true,
    };
    const summaryProfile = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: lazyConfig,
      summaryProfile,
    });

    expect(results.length).toBeGreaterThan(0);

    // Verify summaries were generated and stored for returned chunks
    const after = db.prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL').all() as Array<Record<string, unknown>>;
    expect(after.length).toBeGreaterThan(0);
  }, 60_000);

  it('does not generate summaries when lazy_on_search is false', async () => {
    const db = getDatabase();

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);

    // Verify no summaries were generated
    const after = db.prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL').all();
    expect(after).toHaveLength(0);
  }, 60_000);
});
```

**Step 2: Modify hybridSearch to support lazy summaries**

Add to `HybridSearchOptions`:

```typescript
summariesConfig?: SummariesRuntimeConfig;
summaryProfile?: SummaryProfileConfig;
```

Import the summary types and `generateChunkSummaries`.

In the chunk result processing, after computing the preview, add:

```typescript
// Lazy summary: generate if missing and config says to
if (
  options.summariesConfig?.lazy_on_search === true &&
  options.summaryProfile !== undefined &&
  chunkRow.summary === null
) {
  const { generateChunkSummaries } = await import('../ingest/summaries.js');
  await generateChunkSummaries({
    documentId: chunkRow.document_id as string,
    summaryConfig: options.summaryProfile,
  });
  // Re-fetch the chunk to get the new summary
  const refreshed = db.prepare('SELECT summary, content FROM chunks WHERE id = ?').get(chunkId) as Record<string, unknown>;
  if (refreshed['summary'] !== null) {
    preview = refreshed['summary'] as string;
  }
}
```

Similarly handle lazy summaries for document-level results by generating summaries for all chunks of the matched document.

**Step 3: Thread config through CLI**

In `src/cli/search.ts`, pass the summaries config to hybridSearch:

```typescript
summariesConfig: config.summaries,
summaryProfile: profile?.summaries,  // from resolved profile if available
```

**Step 4: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/search/__tests__/lazy-summary.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 5: Commit**

```bash
git add src/core/search/ src/cli/search.ts
git commit -m "feat: lazy summary generation — on-demand LLM summaries during search"
```

---

## Task 7: Admin Re-Summarize Command

**Files:**
- Create: `ragref/src/core/ingest/re-summarize.ts`
- Modify: `ragref/src/cli/admin.ts` (add re-summarize command)
- Test: `ragref/src/core/ingest/__tests__/re-summarize.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/core/ingest/__tests__/re-summarize.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { reSummarize } from '../re-summarize.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { generateDocId, generateChunkId } from '../../../types/ids.js';
import { SummaryProfileConfigSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('re-summarize', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-resumm-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = dbPath + suffix;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  });

  function insertDocWithChunks(collection: string, promptHash: string): string {
    const db = getDatabase();
    const docId = generateDocId();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run(collection);
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, collection, 'Doc', 'doc.md', 'content', 'hash', 'markdown');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(generateChunkId(docId, 0), docId, 0, 'Chunk content.', 'headers', 'Old summary', 'test', promptHash);
    return docId;
  }

  it('re-summarizes all chunks', async () => {
    const db = getDatabase();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('test-col', 'oldhash');

    const result = await reSummarize({ summaryConfig });
    expect(result.summarized).toBeGreaterThan(0);

    const chunk = db.prepare('SELECT summary, summary_prompt_hash FROM chunks').get() as Record<string, unknown>;
    expect(chunk['summary']).not.toBe('Old summary');
    expect(chunk['summary_prompt_hash']).not.toBe('oldhash');
  });

  it('filters by collection', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('col-a', 'hash1');
    insertDocWithChunks('col-b', 'hash1');

    const result = await reSummarize({ summaryConfig, collectionName: 'col-a' });
    expect(result.summarized).toBe(1);
  });

  it('re-summarizes only prompt-changed chunks when flag is set', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    const currentHash = require('node:crypto')
      .createHash('sha256')
      .update(summaryConfig.prompt_template)
      .digest('hex');

    insertDocWithChunks('test-col', currentHash); // same hash — should skip

    const result = await reSummarize({ summaryConfig, promptChangedOnly: true });
    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(1);
  });
});
```

**Step 2: Implement re-summarize module**

```typescript
// src/core/ingest/re-summarize.ts
import { getDatabase } from '../db/connection.js';
import { createLLMProvider } from '../../providers/llm/index.js';
import { computePromptHash } from './summaries.js';
import type { SummaryProfileConfig } from '../../config/schema.js';

export interface ReSummarizeOptions {
  summaryConfig: SummaryProfileConfig;
  collectionName?: string;
  promptChangedOnly?: boolean;
}

export interface ReSummarizeResult {
  summarized: number;
  skipped: number;
}

/**
 * Re-generate summaries for chunks. Optionally filter by collection
 * or only re-summarize chunks where the prompt hash has changed.
 */
export async function reSummarize(
  options: ReSummarizeOptions,
): Promise<ReSummarizeResult> {
  const db = getDatabase();
  const { summaryConfig } = options;
  const currentPromptHash = computePromptHash(summaryConfig.prompt_template);

  // Build query
  let query = `
    SELECT c.id, c.content, c.summary_prompt_hash
    FROM chunks c
    JOIN documents d ON c.document_id = d.id
  `;
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options.collectionName !== undefined) {
    conditions.push('d.collection_name = ?');
    params.push(options.collectionName);
  }

  if (options.promptChangedOnly === true) {
    conditions.push('(c.summary_prompt_hash IS NULL OR c.summary_prompt_hash != ?)');
    params.push(currentPromptHash);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY c.document_id, c.chunk_index';

  const chunks = db.prepare(query).all(...params) as Array<{
    id: string;
    content: string;
    summary_prompt_hash: string | null;
  }>;

  // Count total for skip calculation
  let totalQuery = 'SELECT COUNT(*) as c FROM chunks c JOIN documents d ON c.document_id = d.id';
  const totalConditions: string[] = [];
  const totalParams: unknown[] = [];
  if (options.collectionName !== undefined) {
    totalConditions.push('d.collection_name = ?');
    totalParams.push(options.collectionName);
  }
  if (totalConditions.length > 0) {
    totalQuery += ' WHERE ' + totalConditions.join(' AND ');
  }
  const total = (db.prepare(totalQuery).get(...totalParams) as { c: number }).c;

  if (chunks.length === 0) {
    return { summarized: 0, skipped: total };
  }

  const provider = await createLLMProvider(summaryConfig.provider, {
    model: summaryConfig.model,
  });

  const updateStmt = db.prepare(
    'UPDATE chunks SET summary = ?, summary_model = ?, summary_prompt_hash = ? WHERE id = ?',
  );

  let summarized = 0;
  for (const chunk of chunks) {
    const prompt = summaryConfig.prompt_template.replace('{content}', chunk.content);
    const summary = await provider.generate(prompt);
    updateStmt.run(summary, provider.modelId, currentPromptHash, chunk.id);
    summarized++;
  }

  return { summarized, skipped: total - summarized };
}
```

**Step 3: Add CLI command**

In `src/cli/admin.ts`, add:

```typescript
adminCommand
  .command('re-summarize')
  .description('Re-generate chunk summaries')
  .option('--collection <name>', 'Only re-summarize chunks in this collection')
  .option('--prompt-changed-only', 'Only re-summarize where prompt template has changed')
  .action(async (opts: {
    collection?: string;
    promptChangedOnly?: boolean;
  }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

    // Get summary config from the default profile or collection's profile
    const { resolveProfile } = await import('../config/profiles.js');
    const { profile } = resolveProfile(config, {
      collectionName: opts.collection,
    });

    const { reSummarize } = await import('../core/ingest/re-summarize.js');
    const result = await reSummarize({
      summaryConfig: profile.summaries,
      collectionName: opts.collection,
      promptChangedOnly: opts.promptChangedOnly,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Re-summarized: ${result.summarized} chunks`);
      console.log(`Skipped: ${result.skipped} chunks`);
    }
  });
```

**Step 4: Update barrel export**

```typescript
// src/core/ingest/index.ts — add
export * from './re-summarize.js';
```

**Step 5: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/ingest/__tests__/re-summarize.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 6: Commit**

```bash
git add src/core/ingest/ src/cli/admin.ts
git commit -m "feat: admin re-summarize — regenerate chunk summaries with prompt change detection"
```

---

## Task 8: E2E Test + Public API Updates

**Files:**
- Create: `ragref/src/__tests__/e2e-phase3.test.ts`
- Modify: `ragref/src/index.ts` (add Phase 3 exports)

**Step 1: Write the E2E test**

```typescript
// src/__tests__/e2e-phase3.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import { SummaryProfileConfigSchema } from '../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 3 E2E: converters + summaries', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p3-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests HTML files and searches across them', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'guide.html'),
      `<html><head><title>Setup Guide</title></head>
       <body>
         <h1>Installation</h1>
         <p>Install the application using the <a href="./config.html">configuration guide</a>.</p>
         <h2>Prerequisites</h2>
         <p>You need Node.js 18+ and npm installed.</p>
       </body></html>`,
    );

    const result = await ingestDirectory({
      docsDir,
      collectionName: 'test-html',
      profile: { chunking: { strategy: 'headers' } },
    });
    expect(result.documentsIngested).toBe(1);
    expect(result.errors).toHaveLength(0);

    // Search
    const searchResults = await hybridSearch({
      query: 'installation prerequisites',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(searchResults.length).toBeGreaterThan(0);
  }, 60_000);

  it('generates summaries during ingest with test provider', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'overview.md'),
      '# System Overview\n\nThis system manages work orders for maintenance tracking.\n\n## Features\n\nAutomatic scheduling, assignment, and completion tracking.',
    );

    const result = await ingestDirectory({
      docsDir,
      collectionName: 'test-summaries',
      profile: {
        chunking: { strategy: 'headers' },
        summaries: { enabled: true, provider: 'test', model: 'test' },
      },
      generateSummaries: true,
    });
    expect(result.documentsIngested).toBe(1);

    // Verify summaries were stored
    const db = getDatabase();
    const chunks = db.prepare(
      'SELECT summary, summary_model FROM chunks WHERE summary IS NOT NULL',
    ).all() as Array<Record<string, unknown>>;
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0]?.['summary_model']).toBe('test');
  }, 60_000);

  it('search preview uses summary when available', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'auth.md'),
      '# Authentication\n\nSSO login is required for all users.',
    );

    await ingestDirectory({
      docsDir,
      collectionName: 'test-preview',
      profile: {
        chunking: { strategy: 'single' },
        summaries: { enabled: true, provider: 'test', model: 'test' },
      },
      generateSummaries: true,
    });

    const results = await hybridSearch({
      query: 'SSO authentication',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(results.length).toBeGreaterThan(0);

    // Preview should come from the generated summary (starts with "Summary:")
    const chunkResult = results.find((r) => r.entityType === 'chunk' || r.entityType === 'doc');
    if (chunkResult !== undefined) {
      expect(chunkResult.preview).toMatch(/^Summary:/);
    }
  }, 60_000);
});
```

**Step 2: Update public API**

Add to `src/index.ts`:

```typescript
// LLM Providers (Phase 3)
export { createLLMProvider } from './providers/llm/index.js';
export type { LLMProvider } from './providers/llm/interface.js';

// Summary generation (Phase 3)
export { generateChunkSummaries, computePromptHash } from './core/ingest/summaries.js';
export type { GenerateSummariesOptions, GenerateSummariesResult } from './core/ingest/summaries.js';
export { reSummarize } from './core/ingest/re-summarize.js';
export type { ReSummarizeOptions, ReSummarizeResult } from './core/ingest/re-summarize.js';
```

**Step 3: Run full test suite + typecheck + build**

```bash
cd ragref && npx vitest run
cd ragref && npx tsc --noEmit
cd ragref && npx tsc
```

Expected: All tests PASS, typecheck clean, build succeeds.

**Step 4: Commit**

```bash
git add src/__tests__/e2e-phase3.test.ts src/index.ts
git commit -m "test: Phase 3 E2E test + public API exports for LLM, summaries, converters"
```

---

## Summary of Dependencies

```
Task 1: HTML Converter (no deps)
Task 2: PDF Converter (no deps)
Task 3: LLM Provider Interface + Registry (no deps)
Task 4: Anthropic LLM Provider (depends on 3)
Task 5: Summary Generation in Ingest (depends on 3)
Task 6: Lazy Summary on Search (depends on 5)
Task 7: Admin Re-Summarize (depends on 5)
Task 8: E2E + Public API (depends on all)
```

Tasks 1, 2, and 3 can run in parallel. Task 4 requires 3. Tasks 5 requires 3. Tasks 6 and 7 require 5. Task 8 is the capstone.
