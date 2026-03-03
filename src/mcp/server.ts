// src/mcp/server.ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const SERVER_INSTRUCTIONS = `ragref is a knowledge base for AI agents and humans.

## Entity Types

- **Quick Reference** — curated knowledge nuggets: gotchas, workflows, patterns, lessons learned. These are the most valuable entities — distilled knowledge from prior agents' discoveries.
- **Document** — ingested source files (HTML, PDF, markdown). The raw corpus.
- **Chunk** — a piece of a document. What search returns. Inherits parent doc's versions and tags.
- **Example** — reusable code snippets with language and context metadata.
- **Edge** — typed relationship between any two entities.
- **Collection** — logical grouping of documents (e.g., as9-work-management).

## Knowledge Hierarchy

1. **Quick References FIRST** — check these before docs. They contain curated lessons from prior agents that aren't obvious from documentation.
2. **Documents second** — comprehensive but noisy raw corpus.
3. **Examples third** — reusable code patterns.

## Contributing Back

If you discover something non-obvious during research — a gotcha, a workflow quirk, an undocumented behavior — add it as a quick reference with ref_add so future agents don't have to rediscover it. This is how institutional knowledge accumulates.`;

export function createRagrefMcpServer(): McpServer {
  return new McpServer(
    {
      name: 'ragref',
      version: '0.1.0',
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );
}

export { SERVER_INSTRUCTIONS };
