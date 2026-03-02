import type { LLMProvider } from './interface.js';

export class OllamaLLMProvider implements LLMProvider {
  readonly modelId = 'llama3.2';

  async generate(_prompt: string): Promise<string> {
    throw new Error('Ollama LLM provider not yet implemented.');
  }
}
