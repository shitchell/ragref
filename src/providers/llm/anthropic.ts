import type { LLMProvider } from './interface.js';

export class AnthropicLLMProvider implements LLMProvider {
  readonly modelId: string;

  constructor(_apiKey?: string, model?: string) {
    this.modelId = model ?? 'claude-haiku-4-5-20251001';
  }

  async generate(_prompt: string): Promise<string> {
    throw new Error(
      'Anthropic LLM provider not yet configured. Install @anthropic-ai/sdk and set api_keys.anthropic in config.',
    );
  }
}
