import type { LLMProvider } from './interface.js';

export class OpenAILLMProvider implements LLMProvider {
  readonly modelId = 'gpt-4o-mini';

  async generate(_prompt: string): Promise<string> {
    throw new Error(
      'OpenAI LLM provider not yet implemented. Install openai package and configure api_keys.openai.',
    );
  }
}
