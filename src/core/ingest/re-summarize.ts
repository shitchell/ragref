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
  failed: number;
}

export async function reSummarize(
  options: ReSummarizeOptions,
): Promise<ReSummarizeResult> {
  const db = getDatabase();
  const { summaryConfig } = options;
  const currentPromptHash = computePromptHash(summaryConfig.prompt_template);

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

  // Count total chunks in scope (with only collection filter) for skip calculation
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
    return { summarized: 0, skipped: total, failed: 0 };
  }

  const provider = await createLLMProvider(summaryConfig.provider, {
    model: summaryConfig.model,
  });

  const updateStmt = db.prepare(
    'UPDATE chunks SET summary = ?, summary_model = ?, summary_prompt_hash = ? WHERE id = ?',
  );

  let summarized = 0;
  let failed = 0;

  if (provider.generateBatch !== undefined) {
    // Batch generation path
    const prompts = chunks.map((c) =>
      summaryConfig.prompt_template.replace('{content}', c.content),
    );
    try {
      const summaries = await provider.generateBatch(prompts);
      for (let i = 0; i < chunks.length; i++) {
        const summary = summaries[i];
        const chunk = chunks[i];
        if (summary !== undefined && chunk !== undefined) {
          updateStmt.run(summary, provider.modelId, currentPromptHash, chunk.id);
          summarized++;
        } else {
          failed++;
        }
      }
    } catch {
      // Batch failed entirely -- fall through to serial path
      failed = 0;
      summarized = 0;
      for (const chunk of chunks) {
        try {
          const prompt = summaryConfig.prompt_template.replace('{content}', chunk.content);
          const summary = await provider.generate(prompt);
          updateStmt.run(summary, provider.modelId, currentPromptHash, chunk.id);
          summarized++;
        } catch {
          failed++;
        }
      }
    }
  } else {
    // Serial generation path with per-chunk error handling
    for (const chunk of chunks) {
      try {
        const prompt = summaryConfig.prompt_template.replace('{content}', chunk.content);
        const summary = await provider.generate(prompt);
        updateStmt.run(summary, provider.modelId, currentPromptHash, chunk.id);
        summarized++;
      } catch {
        failed++;
      }
    }
  }

  return { summarized, skipped: total - summarized - failed, failed };
}
