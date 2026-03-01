import type { EmbeddingProvider } from './interface.js';

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = 'text-embedding-3-small';
  readonly dimensions = 1536;

  async embed(_text: string): Promise<number[]> {
    throw new Error('OpenAI embedding provider not yet implemented. Use --provider local.');
  }

  async embedBatch(_texts: string[]): Promise<number[][]> {
    throw new Error('OpenAI embedding provider not yet implemented. Use --provider local.');
  }
}
