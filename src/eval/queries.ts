// src/eval/queries.ts
import { z } from 'zod';
import * as fs from 'node:fs';

export const GoldQuerySchema = z.object({
  id: z.string().min(1),
  query: z.string().min(1),
  expectedKeywords: z.array(z.array(z.string().min(1)).min(1)).min(1),
  expectedCount: z.number().int().positive().optional(),
  tags: z.array(z.string()).optional(),
});
export type GoldQuery = z.infer<typeof GoldQuerySchema>;

const GoldQueryArraySchema = z.array(GoldQuerySchema).min(1);

/**
 * Load and validate gold queries from a JSON file.
 * Throws on invalid format or duplicate IDs.
 */
export function loadGoldQueries(filePath: string): GoldQuery[] {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
  const queries = GoldQueryArraySchema.parse(raw);

  // Check for duplicate IDs
  const seen = new Set<string>();
  for (const q of queries) {
    if (seen.has(q.id)) {
      throw new Error(`Duplicate query ID: ${q.id}`);
    }
    seen.add(q.id);
  }

  return queries;
}

/**
 * Check if all keywords in a group appear in the text (case-insensitive).
 */
export function matchesKeywordGroup(keywords: string[], text: string): boolean {
  const lower = text.toLowerCase();
  return keywords.every((kw) => lower.includes(kw.toLowerCase()));
}

/**
 * Check if a search result is a gold match for a query.
 * Combines title + content for matching. Returns which group matched.
 */
export function isGoldResult(
  query: Pick<GoldQuery, 'expectedKeywords'>,
  title: string,
  content: string,
): { isGold: boolean; matchedGroup?: number } {
  const combined = `${title} ${content}`;
  for (let i = 0; i < query.expectedKeywords.length; i++) {
    if (matchesKeywordGroup(query.expectedKeywords[i]!, combined)) {
      return { isGold: true, matchedGroup: i };
    }
  }
  return { isGold: false };
}
