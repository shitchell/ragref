export type { EmbeddingProvider } from './interface.js';

import type { EmbeddingProvider } from './interface.js';

type ProviderFactory = () => Promise<EmbeddingProvider>;

const registry: Record<string, ProviderFactory> = {
  local: async () => {
    const { LocalEmbeddingProvider } = await import('./local.js');
    return new LocalEmbeddingProvider();
  },
  openai: async () => {
    const { OpenAIEmbeddingProvider } = await import('./openai.js');
    return new OpenAIEmbeddingProvider();
  },
};

export async function createEmbeddingProvider(
  name: string,
): Promise<EmbeddingProvider> {
  const factory = registry[name];
  if (factory === undefined) {
    throw new Error(
      `Unknown embedding provider: "${name}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory();
}
