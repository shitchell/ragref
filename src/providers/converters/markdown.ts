// src/providers/converters/markdown.ts
import * as fs from 'node:fs/promises';
import type { Converter, ConvertedDoc, ExtractedLink } from './interface.js';

// Regex for markdown links: [text](path) or [text](path#fragment)
const LINK_REGEX = /\[([^\]]+)\]\(([^)]+)\)/g;

// Regex for YAML frontmatter
const FRONTMATTER_REGEX = /^---\n([\s\S]*?)\n---\n/;

/**
 * Extract local (non-http) links from markdown content.
 */
function extractLinks(content: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  let match;

  while ((match = LINK_REGEX.exec(content)) !== null) {
    const text = match[1];
    const href = match[2];
    if (text === undefined || href === undefined) continue;

    // Skip external URLs
    if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) {
      continue;
    }

    const hashIndex = href.indexOf('#');
    if (hashIndex === -1) {
      links.push({ path: href, fragment: null, text });
    } else {
      links.push({
        path: href.slice(0, hashIndex) || href,
        fragment: href.slice(hashIndex + 1),
        text,
      });
    }
  }

  return links;
}

/**
 * Parse simple YAML frontmatter (key: value pairs, arrays).
 * Intentionally minimal — not a full YAML parser.
 */
function parseFrontmatter(raw: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const line of raw.split('\n')) {
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;
    const key = line.slice(0, colonIndex).trim();
    let value: unknown = line.slice(colonIndex + 1).trim();

    // Simple array detection: [a, b, c]
    if (typeof value === 'string' && value.startsWith('[') && value.endsWith(']')) {
      value = value
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim());
    }

    result[key] = value;
  }
  return result;
}

export class MarkdownConverter implements Converter {
  readonly formats = ['markdown', 'md'];

  async convert(filePath: string): Promise<ConvertedDoc> {
    let text = await fs.readFile(filePath, 'utf-8');
    let title: string | null = null;
    const metadata: Record<string, unknown> = {};

    // Extract frontmatter
    const fmMatch = FRONTMATTER_REGEX.exec(text);
    if (fmMatch?.[1] !== undefined) {
      const fm = parseFrontmatter(fmMatch[1]);
      Object.assign(metadata, fm);
      if (typeof fm['title'] === 'string') {
        title = fm['title'];
      }
      text = text.slice(fmMatch[0].length);
    }

    // Extract title from first h1 if not in frontmatter
    if (title === null) {
      const h1Match = /^# (.+)$/m.exec(text);
      if (h1Match?.[1] !== undefined) {
        title = h1Match[1];
      }
    }

    // Extract links
    const links = extractLinks(text);

    return { text, title, links, metadata };
  }
}
