/**
 * LLM provider for text generation (summaries, etc.)
 */
export interface LLMProvider {
  readonly modelId: string;
  generate(prompt: string): Promise<string>;
  generateBatch?(prompts: string[]): Promise<string[]>;
}
