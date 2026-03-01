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
    expect(result).toBe('Summary: Tell me about work orders.');
  });

  it('test provider extracts content after Section: marker', async () => {
    const provider = await createLLMProvider('test');
    const result = await provider.generate('Summarize this.\nSection: Alpha Beta Gamma Delta');
    expect(result).toBe('Summary: Alpha Beta Gamma Delta');
  });

  it('test provider supports batch generation', async () => {
    const provider = await createLLMProvider('test');
    const results = await provider.generateBatch!(['prompt 1', 'prompt 2']);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatch(/^Summary:/);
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
