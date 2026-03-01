// src/core/ingest/summaries.ts
import * as crypto from 'node:crypto';
import { getDatabase } from '../db/connection.js';
import { createLLMProvider } from '../../providers/llm/index.js';
import type { SummaryProfileConfig } from '../../config/schema.js';

export interface GenerateSummariesOptions {
  documentId: string;
  summaryConfig: SummaryProfileConfig;
  force?: boolean;
}

export interface GenerateSummariesResult {
  summarized: number;
  skipped: number;
}

export function computePromptHash(template: string): string {
  return crypto.createHash('sha256').update(template).digest('hex');
}

export async function generateChunkSummaries(
  options: GenerateSummariesOptions,
): Promise<GenerateSummariesResult> {
  const db = getDatabase();
  const { documentId, summaryConfig, force } = options;
  const promptHash = computePromptHash(summaryConfig.prompt_template);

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
    updateStmt.run(summary, provider.modelId, promptHash, chunk.id);
    summarized++;
  }

  return { summarized, skipped };
}
