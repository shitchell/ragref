import type { EmbeddingProvider } from './interface.js';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';

// Lazy-loaded pipeline reference (module-level singleton)
let pipelineInstance: FeatureExtractionPipeline | null = null;

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = 'Xenova/all-MiniLM-L6-v2';
  readonly dimensions = 384;

  private async getPipeline(): Promise<FeatureExtractionPipeline> {
    if (pipelineInstance === null) {
      const { pipeline } = await import('@huggingface/transformers');
      pipelineInstance = await pipeline('feature-extraction', this.modelId, {
        dtype: 'fp32',
      });
    }
    return pipelineInstance;
  }

  async embed(text: string): Promise<number[]> {
    const pipe = await this.getPipeline();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data as Float32Array);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const pipe = await this.getPipeline();
    const results: number[][] = [];
    // Process one at a time to avoid OOM on large batches
    for (const text of texts) {
      const output = await pipe(text, { pooling: 'mean', normalize: true });
      results.push(Array.from(output.data as Float32Array));
    }
    return results;
  }
}
