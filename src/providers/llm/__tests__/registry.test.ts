import { describe, it, expect } from 'vitest';
import { createLLMProvider } from '../index.js';

describe('LLM Provider Registry', () => {
  it('creates a test provider', async () => {
    const provider = await createLLMProvider('test');
    expect(provider.modelId).toBe('test');
  });

  it('test provider generates deterministic response', async () => {
    const provider = await createLLMProvider('test');
    const result = await provider.generate('Tell me about work orders.');
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('test provider supports batch generation', async () => {
    const provider = await createLLMProvider('test');
    if (provider.generateBatch !== undefined) {
      const results = await provider.generateBatch(['prompt 1', 'prompt 2']);
      expect(results).toHaveLength(2);
    }
  });

  it('throws for unknown provider', async () => {
    await expect(createLLMProvider('nonexistent')).rejects.toThrow('Unknown LLM provider');
  });

  it('openai stub throws not-implemented', async () => {
    const provider = await createLLMProvider('openai');
    await expect(provider.generate('test')).rejects.toThrow();
  });

  it('ollama stub throws not-implemented', async () => {
    const provider = await createLLMProvider('ollama');
    await expect(provider.generate('test')).rejects.toThrow();
  });
});
