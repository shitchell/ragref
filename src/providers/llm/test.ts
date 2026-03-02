import type { LLMProvider } from './interface.js';

/**
 * Deterministic test provider for unit testing.
 * Returns a canned summary based on input length.
 */
export class TestLLMProvider implements LLMProvider {
  readonly modelId = 'test';

  async generate(prompt: string): Promise<string> {
    const sectionMatch = /Section:\s*([\s\S]*)$/i.exec(prompt);
    const content = sectionMatch?.[1]?.trim() ?? prompt;
    const words = content.split(/\s+/).slice(0, 10).join(' ');
    return `Summary: ${words}`;
  }

  async generateBatch(prompts: string[]): Promise<string[]> {
    const results: string[] = [];
    for (const prompt of prompts) {
      results.push(await this.generate(prompt));
    }
    return results;
  }
}
