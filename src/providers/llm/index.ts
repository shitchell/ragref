export type { LLMProvider } from './interface.js';

import type { LLMProvider } from './interface.js';

type ProviderFactory = (config?: { apiKey?: string; model?: string }) => Promise<LLMProvider>;

const registry: Record<string, ProviderFactory> = {
  test: async () => {
    const { TestLLMProvider } = await import('./test.js');
    return new TestLLMProvider();
  },
  anthropic: async (config) => {
    const { AnthropicLLMProvider } = await import('./anthropic.js');
    return new AnthropicLLMProvider(config?.apiKey, config?.model);
  },
  openai: async () => {
    const { OpenAILLMProvider } = await import('./openai.js');
    return new OpenAILLMProvider();
  },
  ollama: async () => {
    const { OllamaLLMProvider } = await import('./ollama.js');
    return new OllamaLLMProvider();
  },
};

export async function createLLMProvider(
  name: string,
  config?: { apiKey?: string; model?: string },
): Promise<LLMProvider> {
  const factory = registry[name];
  if (factory === undefined) {
    throw new Error(
      `Unknown LLM provider: "${name}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory(config);
}
