import Anthropic from '@anthropic-ai/sdk';
import type { LLMProvider } from './interface.js';

export class AnthropicLLMProvider implements LLMProvider {
  readonly modelId: string;
  private readonly client: Anthropic;

  constructor(apiKey?: string, model?: string) {
    this.modelId = model ?? 'claude-haiku-4-5-20251001';
    this.client = new Anthropic({
      apiKey: apiKey ?? process.env['ANTHROPIC_API_KEY'],
    });
  }

  async generate(prompt: string): Promise<string> {
    const response = await this.client.messages.create({
      model: this.modelId,
      max_tokens: 256,
      messages: [{ role: 'user', content: prompt }],
    });

    const textBlock = response.content.find((block) => block.type === 'text');
    if (textBlock === undefined || textBlock.type !== 'text') {
      throw new Error('Anthropic returned no text content');
    }
    return textBlock.text;
  }

  async generateBatch(prompts: string[]): Promise<string[]> {
    // Sequential for now — could use Promise.all with rate limiting later
    const results: string[] = [];
    for (const prompt of prompts) {
      results.push(await this.generate(prompt));
    }
    return results;
  }
}
