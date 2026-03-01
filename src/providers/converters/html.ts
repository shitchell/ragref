// src/providers/converters/html.ts
import * as fs from 'node:fs/promises';
import TurndownService from 'turndown';
// @ts-expect-error — turndown-plugin-gfm has no type declarations
import { gfm } from 'turndown-plugin-gfm';
import type { Converter, ConvertedDoc, ConverterOptions, ExtractedLink } from './interface.js';

const ANCHOR_REGEX = /<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
const TITLE_TAG_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;
const H1_TAG_REGEX = /<h1[^>]*>([\s\S]*?)<\/h1>/i;
const STRIP_TAGS = /<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi;

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
}

function extractLinksFromHtml(html: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  let match;

  while ((match = ANCHOR_REGEX.exec(html)) !== null) {
    const href = match[1];
    const text = match[2];
    if (href === undefined || text === undefined) continue;

    // Skip external/special URLs
    if (
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('javascript:')
    ) {
      continue;
    }

    // Skip empty href
    if (href === '') continue;

    const cleanText = stripHtmlTags(text);
    const hashIndex = href.indexOf('#');
    if (hashIndex === -1) {
      links.push({ path: href, fragment: null, text: cleanText });
    } else {
      const pathPart = href.slice(0, hashIndex);
      if (pathPart === '') {
        // Pure fragment — references current document, skip
        continue;
      }
      links.push({
        path: pathPart,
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

    // Extract links before stripping tags
    const links = extractLinksFromHtml(html);

    // Extract title: prefer <h1> over <title>
    let title: string | null = null;
    const titleMatch = TITLE_TAG_REGEX.exec(html);
    if (titleMatch?.[1] !== undefined) {
      title = stripHtmlTags(titleMatch[1]).trim();
    }

    const h1Match = H1_TAG_REGEX.exec(html);
    if (h1Match?.[1] !== undefined) {
      title = stripHtmlTags(h1Match[1]).trim();
    }

    // Strip script, style, noscript tags before conversion
    html = html.replace(STRIP_TAGS, '');

    // Configure Turndown
    const turndown = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
    });
    turndown.use(gfm as TurndownService.Plugin);

    // Remove images (they don't contribute to text content)
    turndown.addRule('removeImages', {
      filter: 'img',
      replacement: () => '',
    });

    let text = turndown.turndown(html).trim();

    // Plain text mode: strip markdown formatting
    if (options?.outputFormat === 'plain') {
      text = text
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/\*(.*?)\*/g, '$1')
        .replace(/__(.*?)__/g, '$1')
        .replace(/_(.*?)_/g, '$1')
        .replace(/`(.*?)`/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*\d+\.\s+/gm, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^\|.*\|$/gm, (match) => {
          // Convert table row to space-separated values
          return match.replace(/^\||\|$/g, '').split('|').map(s => s.trim()).filter(Boolean).join('  ');
        })
        .replace(/^\s*[-|: ]+\s*$/gm, '');  // Remove separator rows like | --- | --- |
    }

    // Normalize empty title to null
    if (title !== null && title.length === 0) {
      title = null;
    }

    return { text, title, links, metadata: {} };
  }
}
