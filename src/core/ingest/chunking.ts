// src/core/ingest/chunking.ts
import type { ChunkingConfig } from '../../config/schema.js';

export interface Chunk {
  index: number;
  content: string;
  title: string | null;
  breadcrumb: string | null;
  startLine: number;
  endLine: number;
  tokenCount: number;
  sections: string[];
  strategy: string;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function detectStrategy(
  text: string,
  config: ChunkingConfig,
): 'headers' | 'delimiter' | 'fixed' | 'single' {
  const tokens = estimateTokens(text);

  // Check for structural markers first — structure takes priority over size.
  // Count headers at configured split levels
  const headerPattern = config.header_split_levels
    .map((level) => `^${'#'.repeat(level)} `)
    .join('|');
  if (headerPattern.length > 0) {
    const headerRegex = new RegExp(headerPattern, 'gm');
    const headerCount = (text.match(headerRegex) ?? []).length;
    if (headerCount >= 3) return 'headers';
  }

  // Count delimiters
  const delimiterRegex = new RegExp(config.delimiter_pattern, 'gm');
  const delimiterCount = (text.match(delimiterRegex) ?? []).length;
  if (delimiterCount >= 3) return 'delimiter';

  // No structural markers — fall back on size
  return tokens < config.min_chunk_tokens * 2 ? 'single' : 'fixed';
}

function extractSectionsFromContent(content: string): string[] {
  const sections: string[] = [];
  const headerRegex = /^#{1,6} (.+)$/gm;
  let match;
  while ((match = headerRegex.exec(content)) !== null) {
    if (match[1] !== undefined) {
      sections.push(match[1].trim());
    }
  }
  return sections;
}

function chunkByHeaders(text: string, config: ChunkingConfig): Chunk[] {
  const lines = text.split('\n');
  const splitLevels = new Set(config.header_split_levels);
  const chunks: Chunk[] = [];

  // Track header hierarchy for breadcrumbs.
  // The stack holds all headers in the current path. For split-level headers,
  // the most recent entry is the current chunk's own header. For non-split
  // headers, entries are kept for parent context but stay inside the chunk.
  const headerStack: Array<{ level: number; title: string }> = [];
  let currentLines: string[] = [];
  let currentTitle: string | null = null;
  let currentStartLine = 0;

  function buildBreadcrumb(): string | null {
    const crumbs = headerStack.map((h) => h.title);
    return crumbs.length > 0 ? crumbs.join(' > ') : null;
  }

  function flushChunk(endLine: number): void {
    const content = currentLines.join('\n').trim();
    if (content.length === 0) return;

    // Build breadcrumb from the header stack at flush time
    const breadcrumb = buildBreadcrumb();

    chunks.push({
      index: chunks.length,
      content,
      title: currentTitle,
      breadcrumb,
      startLine: currentStartLine,
      endLine,
      tokenCount: estimateTokens(content),
      sections: extractSectionsFromContent(content),
      strategy: 'headers',
    });
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const headerMatch = /^(#{1,6}) (.+)$/.exec(line);

    if (headerMatch !== null) {
      const level = headerMatch[1]?.length ?? 0;
      const title = headerMatch[2]?.trim() ?? '';

      if (splitLevels.has(level)) {
        // Flush previous chunk
        flushChunk(i - 1);
        currentLines = [line];
        currentTitle = title;
        currentStartLine = i;

        // Update header stack: pop entries at same or deeper level
        while (headerStack.length > 0) {
          const top = headerStack[headerStack.length - 1];
          if (top !== undefined && top.level >= level) {
            headerStack.pop();
          } else {
            break;
          }
        }
        // Push this header onto the stack (it forms the current breadcrumb path)
        headerStack.push({ level, title });
      } else {
        // Non-split header: update stack for hierarchy tracking but keep in chunk
        while (headerStack.length > 0) {
          const top = headerStack[headerStack.length - 1];
          if (top !== undefined && top.level >= level) {
            headerStack.pop();
          } else {
            break;
          }
        }
        headerStack.push({ level, title });
        currentLines.push(line);
      }
    } else {
      currentLines.push(line);
    }
  }

  // Flush final chunk
  flushChunk(lines.length - 1);

  return chunks;
}

function chunkByDelimiter(text: string, config: ChunkingConfig): Chunk[] {
  const regex = new RegExp(config.delimiter_pattern, 'gm');
  const parts = text.split(regex);
  const chunks: Chunk[] = [];
  let lineOffset = 0;

  for (const part of parts) {
    const content = part.trim();
    if (content.length === 0) {
      lineOffset += (part.match(/\n/g) ?? []).length + 1;
      continue;
    }

    const lineCount = (content.match(/\n/g) ?? []).length;
    chunks.push({
      index: chunks.length,
      content,
      title: null,
      breadcrumb: null,
      startLine: lineOffset,
      endLine: lineOffset + lineCount,
      tokenCount: estimateTokens(content),
      sections: extractSectionsFromContent(content),
      strategy: 'delimiter',
    });
    lineOffset += lineCount + 2; // +2 for delimiter line + newline
  }

  return chunks;
}

function chunkFixed(text: string, config: ChunkingConfig): Chunk[] {
  const maxChars = config.fixed_chunk_tokens * 4;
  const overlapChars = config.fixed_overlap_tokens * 4;
  const chunks: Chunk[] = [];

  // Split into words to handle both multi-line and single-line content.
  // We track line numbers by counting newlines in the consumed portion.
  let pos = 0;

  while (pos < text.length) {
    // Determine the end of this chunk (up to maxChars from pos)
    let end = Math.min(pos + maxChars, text.length);

    // If we're not at the end of the text, try to break at a word boundary
    if (end < text.length) {
      // Look backward for a whitespace boundary
      const searchStart = Math.max(pos, end - 100);
      let boundary = -1;
      for (let i = end; i >= searchStart; i--) {
        if (text[i] === ' ' || text[i] === '\n' || text[i] === '\t') {
          boundary = i;
          break;
        }
      }
      if (boundary > pos) {
        end = boundary;
      }
    }

    const content = text.slice(pos, end).trim();
    if (content.length > 0) {
      const startLine = countNewlines(text, 0, pos);
      const endLine = countNewlines(text, 0, end);
      chunks.push({
        index: chunks.length,
        content,
        title: null,
        breadcrumb: null,
        startLine,
        endLine,
        tokenCount: estimateTokens(content),
        sections: extractSectionsFromContent(content),
        strategy: 'fixed',
      });
    }

    // Advance position, accounting for overlap
    const advance = end - pos - overlapChars;
    pos += Math.max(advance, 1); // Always advance at least 1 to avoid infinite loops
  }

  return chunks;
}

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  const limit = Math.min(to, text.length);
  for (let i = from; i < limit; i++) {
    if (text[i] === '\n') count++;
  }
  return count;
}

function handleOversized(chunks: Chunk[], config: ChunkingConfig, depth = 0): Chunk[] {
  if (depth >= config.max_chunking_depth) return chunks;

  const result: Chunk[] = [];
  for (const chunk of chunks) {
    if (chunk.tokenCount > config.max_chunk_tokens) {
      // Sub-split using fixed strategy
      const subChunks = chunkFixed(chunk.content, {
        ...config,
        fixed_chunk_tokens: config.max_chunk_tokens,
        fixed_overlap_tokens: Math.min(50, config.max_chunk_tokens / 10),
      });

      // Adjust line numbers relative to parent
      for (const sub of subChunks) {
        sub.startLine += chunk.startLine;
        sub.endLine += chunk.startLine;
        sub.title = chunk.title;
        sub.breadcrumb = chunk.breadcrumb;
      }

      result.push(...handleOversized(subChunks, config, depth + 1));
    } else {
      result.push(chunk);
    }
  }

  return result;
}

function handleUndersized(chunks: Chunk[], config: ChunkingConfig): Chunk[] {
  if (chunks.length <= 1) return chunks;

  const result: Chunk[] = [];
  let pending: Chunk | null = null;

  for (const chunk of chunks) {
    if (pending === null) {
      pending = chunk;
      continue;
    }

    const combinedTokens: number = pending.tokenCount + chunk.tokenCount;
    // Only merge if: pending is undersized, combined fits, and we're not crossing
    // titled chunk boundaries (header-based chunks should preserve their structure)
    const crossesTitleBoundary = chunk.title !== null && chunk.title !== pending.title;
    if (
      combinedTokens <= config.max_chunk_tokens
      && pending.tokenCount < config.min_chunk_tokens
      && !crossesTitleBoundary
    ) {
      // Merge
      pending = {
        ...pending,
        content: pending.content + '\n\n' + chunk.content,
        endLine: chunk.endLine,
        tokenCount: combinedTokens,
        sections: [...pending.sections, ...chunk.sections],
      };
    } else {
      result.push(pending);
      pending = chunk;
    }
  }

  if (pending !== null) result.push(pending);

  // Re-index
  for (let i = 0; i < result.length; i++) {
    const chunk = result[i];
    if (chunk !== undefined) chunk.index = i;
  }

  return result;
}

/**
 * Main entry point: chunk a document's text content.
 */
export function chunkDocument(text: string, config: ChunkingConfig): Chunk[] {
  const strategy = config.strategy === 'auto'
    ? detectStrategy(text, config)
    : config.strategy;

  let chunks: Chunk[];

  switch (strategy) {
    case 'single':
      chunks = [{
        index: 0,
        content: text,
        title: null,
        breadcrumb: null,
        startLine: 0,
        endLine: (text.match(/\n/g) ?? []).length,
        tokenCount: estimateTokens(text),
        sections: extractSectionsFromContent(text),
        strategy: 'single',
      }];
      break;
    case 'headers':
      chunks = chunkByHeaders(text, config);
      break;
    case 'delimiter':
      chunks = chunkByDelimiter(text, config);
      break;
    case 'fixed':
      chunks = chunkFixed(text, config);
      break;
    default:
      chunks = chunkFixed(text, config);
  }

  // Post-processing (skip for single)
  if (strategy !== 'single') {
    chunks = handleOversized(chunks, config);
    chunks = handleUndersized(chunks, config);
  }

  return chunks;
}

