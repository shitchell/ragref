import { describe, it, expect } from 'vitest';
import { AnthropicLLMProvider } from '../anthropic.js';

describe('AnthropicLLMProvider', () => {
  it('reports correct model ID', () => {
    const provider = new AnthropicLLMProvider('fake-key');
    expect(provider.modelId).toBe('claude-haiku-4-5-20251001');
  });

  it('accepts custom model', () => {
    const provider = new AnthropicLLMProvider('fake-key', 'claude-sonnet-4-5-20250514');
    expect(provider.modelId).toBe('claude-sonnet-4-5-20250514');
  });

  // Live API test — skipped unless ANTHROPIC_API_KEY is set
  const apiKey = process.env['ANTHROPIC_API_KEY'];
  const liveDescribe = apiKey !== undefined ? describe : describe.skip;

  liveDescribe('live API', () => {
    it('generates a response', async () => {
      const provider = new AnthropicLLMProvider(apiKey!);
      const result = await provider.generate('Say "hello" and nothing else.');
      expect(result.toLowerCase()).toContain('hello');
    }, 30_000);
  });
});
