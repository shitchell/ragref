// src/mcp/prompts.ts — MCP prompt handlers + registration
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';

// ── Prompt handlers ─────────────────────────────────────────────────

/**
 * Guide an agent through a research workflow:
 * search refs first, then docs, then read full content, then contribute back.
 */
export function handleResearchPrompt(args: {
  topic: string;
  collection?: string;
}): GetPromptResult {
  const collectionClause = args.collection !== undefined
    ? `\n- Filter all searches to collection: "${args.collection}"`
    : '';

  const text = `Research the topic: "${args.topic}"
${collectionClause}
Follow this workflow:

1. **Search quick references first** — use the ref_search tool with query "${args.topic}". Quick refs contain curated lessons from prior agents that aren't obvious from documentation.

2. **Search documents** — use the search tool with query "${args.topic}" to find relevant documentation chunks. If results are sparse, try broadening or rephrasing the query.

3. **Read full content** — for the most relevant results, use the show tool with each entity ID to read the complete content. Don't rely solely on search snippets.

4. **Synthesize findings** — combine information from refs and docs. Cite source entity IDs (e.g., REF01JM..., DOC01JM...) so the user can verify.

5. **Contribute back** — if you discover something non-obvious during this research (a gotcha, an undocumented behavior, a workflow quirk), add it as a quick reference using ref_add with relevant tags. This is how institutional knowledge accumulates.`;

  return {
    messages: [
      {
        role: 'user',
        content: { type: 'text', text },
      },
    ],
  };
}

/**
 * Guide an agent through creating a quick reference for a pattern, rule, or gotcha.
 */
export function handleDocumentPatternPrompt(args: {
  title: string;
  content: string;
}): GetPromptResult {
  const text = `Document a pattern as a quick reference.

Title: "${args.title}"
Content: "${args.content}"

Follow this workflow:

1. **Validate this is a genuine insight** — a good quick reference captures knowledge that isn't immediately obvious from the source documentation. It should be a gotcha, a workflow pattern, a non-obvious rule, or a lesson learned. If this is just restating what the docs already say clearly, it may not need a separate ref.

2. **Create the reference** — use ref_add with:
   - title: "${args.title}"
   - content: "${args.content}"
   - Add relevant tags for categorization (e.g., the subsystem, technology, or concept area)
   - Set confidence to "high" if verified through testing, "medium" if inferred from documentation, "low" if uncertain
   - Set source to "tested" if confirmed empirically, "documented" if from official docs, "inferred" if derived from analysis

3. **Connect to related entities** — use the search tool to find related refs, docs, or examples. Then use graph_link to create edges between the new ref and related entities (e.g., relation "related_to", "derived_from", or "documents").`;

  return {
    messages: [
      {
        role: 'user',
        content: { type: 'text', text },
      },
    ],
  };
}

/**
 * Guide an agent through creating a reusable code example.
 */
export function handleDocumentExamplePrompt(args: {
  title: string;
  content: string;
  language?: string;
}): GetPromptResult {
  const language = args.language ?? 'typescript';

  const text = `Document a reusable code example.

Title: "${args.title}"
Language: ${language}
Content:
\`\`\`${language}
${args.content}
\`\`\`

Follow this workflow:

1. **Validate the example** — a good code example should be:
   - Self-contained: it should work on its own or with clearly stated prerequisites
   - Reusable: it demonstrates a pattern that applies beyond this specific case
   - Well-structured: clear variable names, comments where needed

2. **Create the example** — use example_add with:
   - title: "${args.title}"
   - content: the code content above
   - language: "${language}"
   - Add relevant tags for categorization (e.g., the API, library, or pattern name)
   - Add context explaining when and why to use this example

3. **Connect to related entities** — use the search tool to find related refs or docs that this example demonstrates. Then use graph_link to create edges (e.g., relation "demonstrates" from the example to a ref, or "related_to" for similar examples).`;

  return {
    messages: [
      {
        role: 'user',
        content: { type: 'text', text },
      },
    ],
  };
}

// ── Registration ────────────────────────────────────────────────────

/**
 * Register all MCP prompts on the server.
 */
export function registerPrompts(server: McpServer): void {
  server.prompt(
    'research',
    'Search ragref for information, starting with quick references, then documents. Contribute back if you discover something new.',
    {
      topic: z.string().describe('The topic to research'),
      collection: z.string().optional().describe('Optional collection to filter searches to'),
    },
    (args) => handleResearchPrompt(args),
  );

  server.prompt(
    'document-pattern',
    'Create a quick reference capturing a pattern, rule, or gotcha.',
    {
      title: z.string().describe('Short descriptive title for the pattern'),
      content: z.string().describe('The pattern content — the insight, rule, or gotcha'),
    },
    (args) => handleDocumentPatternPrompt(args),
  );

  server.prompt(
    'document-example',
    'Create a reusable code example with metadata.',
    {
      title: z.string().describe('Short descriptive title for the example'),
      content: z.string().describe('The example code'),
      language: z.string().optional().describe('Programming language (default: typescript)'),
    },
    (args) => handleDocumentExamplePrompt(args),
  );
}
