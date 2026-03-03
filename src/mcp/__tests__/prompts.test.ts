// src/mcp/__tests__/prompts.test.ts
import { describe, it, expect } from 'vitest';
import {
  handleResearchPrompt,
  handleDocumentPatternPrompt,
  handleDocumentExamplePrompt,
} from '../prompts.js';

describe('MCP prompts', () => {
  // ── research ──────────────────────────────────────────────────────

  describe('handleResearchPrompt', () => {
    it('returns well-formed message with topic included', () => {
      const result = handleResearchPrompt({ topic: 'work order completion' });

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]!.role).toBe('user');
      expect(result.messages[0]!.content).toEqual(
        expect.objectContaining({ type: 'text' }),
      );

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('work order completion');
      expect(text).toContain('ref_search');
      expect(text).toContain('search');
      expect(text).toContain('show');
      expect(text).toContain('ref_add');
    });

    it('includes collection filter when provided', () => {
      const result = handleResearchPrompt({
        topic: 'asset hierarchy',
        collection: 'as9-docs',
      });

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('as9-docs');
      expect(text).toContain('asset hierarchy');
    });

    it('omits collection clause when not provided', () => {
      const result = handleResearchPrompt({ topic: 'selectors' });

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).not.toContain('Filter all searches to collection');
    });
  });

  // ── document-pattern ──────────────────────────────────────────────

  describe('handleDocumentPatternPrompt', () => {
    it('includes title and content in the message', () => {
      const result = handleDocumentPatternPrompt({
        title: 'Modal race condition',
        content: 'Use Promise.all with waitForResponse before clicking.',
      });

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]!.role).toBe('user');

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('Modal race condition');
      expect(text).toContain('Use Promise.all with waitForResponse before clicking.');
      expect(text).toContain('ref_add');
      expect(text).toContain('graph_link');
    });

    it('includes guidance on confidence and source', () => {
      const result = handleDocumentPatternPrompt({
        title: 'Test pattern',
        content: 'Test content',
      });

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('confidence');
      expect(text).toContain('source');
    });
  });

  // ── document-example ──────────────────────────────────────────────

  describe('handleDocumentExamplePrompt', () => {
    it('includes title and content in the message', () => {
      const result = handleDocumentExamplePrompt({
        title: 'Click with response wait',
        content: 'await Promise.all([page.waitForResponse(...), button.click()]);',
      });

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]!.role).toBe('user');

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('Click with response wait');
      expect(text).toContain('await Promise.all');
      expect(text).toContain('example_add');
      expect(text).toContain('graph_link');
    });

    it('defaults language to typescript', () => {
      const result = handleDocumentExamplePrompt({
        title: 'Default lang',
        content: 'const x = 1;',
      });

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('Language: typescript');
      expect(text).toContain('```typescript');
    });

    it('uses provided language', () => {
      const result = handleDocumentExamplePrompt({
        title: 'Python example',
        content: 'x = 1',
        language: 'python',
      });

      const text = (result.messages[0]!.content as { type: 'text'; text: string }).text;
      expect(text).toContain('Language: python');
      expect(text).toContain('```python');
    });
  });
});
