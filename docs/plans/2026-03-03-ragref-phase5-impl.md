# ragref Phase 5: MCP Server — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Expose ragref as an MCP server with 11 tools, 3 resources, 3 prompts, dual transport (stdio + HTTP), server instructions with knowledge hierarchy, and entity type weight multipliers in search scoring.

**Architecture:** `src/mcp/` mirrors `src/cli/` — thin wrappers over existing public API. Each tool/resource/prompt handler calls the same core functions the CLI uses. MCP server is a separate entry point (`ragref-mcp`) using `@modelcontextprotocol/sdk`. Entity type weights are added to `hybridSearch` scoring alongside existing version multiplier.

**Tech Stack:** `@modelcontextprotocol/sdk` (TypeScript MCP SDK, v1.x), existing ragref stack (better-sqlite3, Zod, vitest). HTTP transport uses SDK's `StreamableHTTPServerTransport` or Express integration.

**Design doc:** `docs/plans/2026-03-03-ragref-phase5-mcp-design.md`

**Base SHA:** `2671c82` (HEAD of main)

**Current test count:** 314 passing, 1 skipped

---

## Dependency Graph

```
Task 1: Entity type weights in search scoring (no deps)
Task 2: Install SDK + server scaffold (no deps)
Task 3: Core read tools — search, show, related, collections, stats (depends on 1, 2)
Task 4: CRUD tools — ref_add, ref_search, example_add, example_search, ingest_file, graph_link (depends on 2)
Task 5: Resources — collections list, collection detail, entity show (depends on 2)
Task 6: Prompts + server instructions (depends on 2)
Task 7: HTTP transport (depends on 3)
Task 8: Entry point + bin wiring (depends on 3, 4, 5, 6, 7)
Task 9: Integration test + public API exports (depends on all)
```

Tasks 1 and 2 can run in parallel. Tasks 3-6 can partially parallelize after their deps.

---

## Task 1: Entity Type Weights in Search Scoring

**Files:**
- Modify: `src/config/schema.ts` (add weight fields to SearchConfigSchema)
- Modify: `src/config/defaults.ts` (add defaults)
- Modify: `src/core/search/hybrid.ts` (apply weights per entity type)
- Test: `src/core/search/__tests__/entity-weights.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/core/search/__tests__/entity-weights.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { createRef } from '../../entities/refs.js';
import { hybridSearch } from '../hybrid.js';
import { ProfileSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('entity type weights', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-weights-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    // Ingest a doc about "work order completion"
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'wo.md'),
      '# Work Order Completion\n\nTo complete a work order, navigate to the completion screen and fill in labor hours.',
    );
    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestFile({ filePath: path.join(docsDir, 'wo.md'), collectionName: 'test', docsDir, profile });

    // Create a ref about the same topic
    await createRef({
      title: 'Work Order Completion Gotcha',
      content: 'When completing a work order, always check that labor hours are recorded before clicking Apply.',
    });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ref scores higher than doc with default entity weights', async () => {
    const results = await hybridSearch({
      query: 'work order completion',
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    // Find the ref and doc results
    const refResult = results.find((r) => r.entityType === 'ref');
    const docResults = results.filter((r) => r.entityType === 'doc' || r.entityType === 'chunk');

    expect(refResult).toBeDefined();
    expect(docResults.length).toBeGreaterThan(0);
    // With default 1.15 weight, ref should score higher than equally-relevant doc
    expect(refResult!.score).toBeGreaterThan(docResults[0]!.score);
  }, 30_000);

  it('equal weights produce no boost', async () => {
    const equalConfig = {
      ...DEFAULT_CONFIG.search,
      entity_weight_ref: 1.0,
    };
    const results = await hybridSearch({
      query: 'work order completion',
      searchConfig: equalConfig,
      displayConfig: DEFAULT_CONFIG.display,
    });
    // All results should be scored without entity type bias
    // Just verify it runs without error and returns results
    expect(results.length).toBeGreaterThan(0);
  }, 30_000);
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/search/__tests__/entity-weights.test.ts`
Expected: FAIL — `entity_weight_ref` not in SearchConfig type

**Step 3: Add config fields**

In `src/config/schema.ts`, add to `SearchConfigSchema` (after the version fields):

```typescript
  entity_weight_doc: z.number().default(1.0),
  entity_weight_chunk: z.number().default(1.0),
  entity_weight_ref: z.number().default(1.15),
  entity_weight_example: z.number().default(1.0),
```

In `src/config/defaults.ts`, add to `search` section:

```typescript
  entity_weight_doc: 1.0,
  entity_weight_chunk: 1.0,
  entity_weight_ref: 1.15,
  entity_weight_example: 1.0,
```

**Step 4: Apply weights in hybrid search**

In `src/core/search/hybrid.ts`, create a helper function:

```typescript
function getEntityWeight(
  entityType: 'doc' | 'chunk' | 'ref' | 'example',
  searchConfig: SearchConfig,
): number {
  const weightMap: Record<string, number> = {
    doc: searchConfig.entity_weight_doc,
    chunk: searchConfig.entity_weight_chunk,
    ref: searchConfig.entity_weight_ref,
    example: searchConfig.entity_weight_example,
  };
  return weightMap[entityType] ?? 1.0;
}
```

Apply in each entity scoring section (documents, chunks, refs, examples) — multiply into the `computeScore` call alongside `versionMultiplier`. The exact insertion points are the same 4 locations where `versionMult` is already applied. Add an `entityWeight` parameter to `computeScore` or multiply inline:

```typescript
const entityWeight = getEntityWeight('ref', searchConfig);
// In the computeScore calls, multiply: versionMultiplier: versionMult * entityWeight
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/core/search/__tests__/entity-weights.test.ts`
Expected: PASS (2 tests)

**Step 6: Run full suite**

Run: `npx vitest run`
Expected: All 316+ tests pass

**Step 7: Commit**

```bash
git add src/config/schema.ts src/config/defaults.ts src/core/search/hybrid.ts src/core/search/__tests__/entity-weights.test.ts
git commit -m "feat: entity type weight multipliers in search scoring (refs default 1.15x)"
```

---

## Task 2: Install MCP SDK + Server Scaffold

**Files:**
- Modify: `package.json` (add dependency + bin entry)
- Create: `src/mcp/server.ts` (server creation + instruction text)
- Create: `src/mcp/index.ts` (entry point, stdio transport)
- Modify: `src/config/schema.ts` (add MCP config section)
- Modify: `src/config/defaults.ts` (add MCP defaults)

**Step 1: Install MCP SDK**

```bash
cd /home/guy/devops/playwright/assetsuite/ragref
npm install @modelcontextprotocol/sdk
```

**Step 2: Add bin entry to package.json**

Add `"ragref-mcp": "./dist/mcp/index.js"` to the `bin` field.

**Step 3: Add MCP config schema**

In `src/config/schema.ts`, add:

```typescript
export const McpConfigSchema = z.object({
  port: z.number().default(3100),
  host: z.string().default('127.0.0.1'),
});
```

Add `mcp: withDefaults(McpConfigSchema)` to `RagrefConfigSchema`.

In `src/config/defaults.ts`, add:

```typescript
  mcp: {
    port: 3100,
    host: '127.0.0.1',
  },
```

**Step 4: Create server module**

```typescript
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
  return new McpServer({
    name: 'ragref',
    version: '0.1.0',
    instructions: SERVER_INSTRUCTIONS,
  });
}

export { SERVER_INSTRUCTIONS };
```

**Step 5: Create entry point**

```typescript
// src/mcp/index.ts
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveConfig } from '../config/loader.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { createRagrefMcpServer } from './server.js';

// Parse minimal CLI args
const args = process.argv.slice(2);
const configPath = args.includes('--config')
  ? args[args.indexOf('--config')! + 1]
  : undefined;
const dbPath = args.includes('--db')
  ? args[args.indexOf('--db')! + 1]
  : undefined;

// Load config and init DB
const config = resolveConfig({ configPath, dbPath });
const resolvedDbPath = resolvePath(config.database.path);
createDatabase(resolvedDbPath, { dimensions: 384 });

// Create server (tools/resources/prompts registered in their modules)
const server = createRagrefMcpServer();

// TODO: Register tools (Task 3, 4)
// TODO: Register resources (Task 5)
// TODO: Register prompts (Task 6)

// Connect stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
```

**Step 6: Verify it compiles**

Run: `npx tsc --noEmit`
Expected: No type errors

**Step 7: Commit**

```bash
git add package.json package-lock.json src/mcp/ src/config/schema.ts src/config/defaults.ts
git commit -m "feat: MCP server scaffold — SDK install, server creation, stdio entry point"
```

---

## Task 3: Core Read Tools (search, show, related, collections, stats)

**Files:**
- Create: `src/mcp/tools.ts` (tool registration functions)
- Test: `src/mcp/__tests__/tools.test.ts`
- Modify: `src/mcp/index.ts` (register tools)

**Step 1: Write the failing tests**

```typescript
// src/mcp/__tests__/tools.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { ingestDirectory } from '../../core/ingest/pipeline.js';
import { ProfileSchema } from '../../config/schema.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import { registerReadTools } from '../tools.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('MCP read tools', () => {
  let tmpDir: string;
  let server: McpServer;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mcp-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'test.md'), '# Test Doc\n\nContent about work orders.');
    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({ docsDir, collectionName: 'test-col', profile, tags: ['test'] });

    server = new McpServer({ name: 'test', version: '0.1.0' });
    registerReadTools(server, DEFAULT_CONFIG);
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('search tool returns results', async () => {
    // Call tool directly via server's internal handler
    const result = await server.callTool('search', { query: 'work orders' });
    expect(result.content).toBeDefined();
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text;
    expect(text).toBeDefined();
    const parsed = JSON.parse(text!);
    expect(parsed.length).toBeGreaterThan(0);
  }, 30_000);

  it('collections tool lists collections', async () => {
    const result = await server.callTool('collections', {});
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text;
    const parsed = JSON.parse(text!);
    expect(parsed.length).toBe(1);
    expect(parsed[0].name).toBe('test-col');
  });

  it('stats tool returns counts', async () => {
    const result = await server.callTool('stats', {});
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text;
    const parsed = JSON.parse(text!);
    expect(parsed.documents).toBeGreaterThan(0);
    expect(parsed.collections).toBe(1);
  });
});
```

**Important note for implementer:** The `server.callTool()` method may not exist on `McpServer` directly. The implementer should check the SDK's API — they may need to:
- Use the low-level `Server` class instead, or
- Create a test client that connects to the server, or
- Extract tool handlers into standalone functions and test those directly, then register them with the server

The recommended approach: **extract each tool handler as a standalone async function** in `tools.ts`, test those functions directly, then register them with the server. This is the same pattern the CLI uses (core functions tested independently, CLI just wires them up).

**Step 2: Implement tool registration**

```typescript
// src/mcp/tools.ts
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getDatabase } from '../core/db/connection.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { getRelated } from '../core/graph/edges.js';
import { listCollections } from '../core/admin/collections.js';
import { detectEntityType } from '../types/ids.js';
import type { RagrefConfig } from '../config/schema.js';

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

export function registerReadTools(server: McpServer, config: RagrefConfig): void {
  // search
  server.registerTool(
    'search',
    {
      title: 'Search Knowledge Base',
      description: 'Search across all entity types (documents, refs, examples). Returns scored results with previews.',
      inputSchema: z.object({
        query: z.string().describe('Search query'),
        collection: z.string().optional().describe('Filter to a specific collection'),
        type: z.enum(['doc', 'chunk', 'ref', 'example', 'all']).optional().describe('Entity type filter'),
        tags: z.array(z.string()).optional().describe('Filter by tags'),
        version: z.string().optional().describe('Version for scoring (e.g., "9.6.0")'),
        limit: z.number().optional().describe('Max results (default 10)'),
      }),
    },
    async ({ query, collection, type, tags, version, limit }) => {
      const results = await hybridSearch({
        query,
        searchConfig: config.search,
        displayConfig: config.display,
        collectionFilter: collection,
        typeFilter: type ?? 'all',
        tagFilter: tags,
        queryVersion: version,
        limit,
      });
      return textResult(results);
    },
  );

  // show
  server.registerTool(
    'show',
    {
      title: 'Show Entity',
      description: 'Show full content and metadata for any entity by ID (DOC_*, REF_*, EXP_*, or chunk like DOC_xxx.0)',
      inputSchema: z.object({
        id: z.string().describe('Entity ID'),
      }),
    },
    async ({ id }) => {
      const db = getDatabase();
      const entityType = detectEntityType(id);
      if (entityType === null) {
        return textResult({ error: `Cannot detect entity type for ID: ${id}` });
      }

      let entity: unknown;
      switch (entityType) {
        case 'doc':
          entity = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
          break;
        case 'chunk': {
          const chunk = db.prepare('SELECT * FROM chunks WHERE id = ?').get(id);
          if (chunk !== undefined) {
            const tags = db.prepare(
              'SELECT tag FROM document_tags WHERE document_id = (SELECT document_id FROM chunks WHERE id = ?)',
            ).all(id) as Array<{ tag: string }>;
            entity = { ...(chunk as Record<string, unknown>), tags: tags.map((t) => t.tag) };
          }
          break;
        }
        case 'ref':
          entity = db.prepare('SELECT * FROM refs WHERE id = ?').get(id);
          break;
        case 'example':
          entity = db.prepare('SELECT * FROM examples WHERE id = ?').get(id);
          break;
      }

      if (entity === undefined) {
        return textResult({ error: `Entity not found: ${id}` });
      }
      return textResult(entity);
    },
  );

  // related
  server.registerTool(
    'related',
    {
      title: 'Related Entities',
      description: 'Get entities related via the knowledge graph',
      inputSchema: z.object({
        id: z.string().describe('Entity ID'),
        relation: z.string().optional().describe('Filter by relation type'),
        limit: z.number().optional().describe('Max results'),
      }),
    },
    async ({ id, relation, limit }) => {
      const entityType = detectEntityType(id);
      if (entityType === null) {
        return textResult({ error: `Cannot detect entity type for ID: ${id}` });
      }
      const related = getRelated(id, entityType, { relation, limit });
      return textResult(related);
    },
  );

  // collections
  server.registerTool(
    'collections',
    {
      title: 'List Collections',
      description: 'List all collections with document and chunk counts',
      inputSchema: z.object({}),
    },
    async () => {
      const collections = listCollections();
      return textResult(collections);
    },
  );

  // stats
  server.registerTool(
    'stats',
    {
      title: 'Knowledge Base Stats',
      description: 'Show counts for all entity types',
      inputSchema: z.object({}),
    },
    async () => {
      const db = getDatabase();
      const counts = {
        collections: (db.prepare('SELECT COUNT(*) as c FROM collections').get() as { c: number }).c,
        documents: (db.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c,
        chunks: (db.prepare('SELECT COUNT(*) as c FROM chunks').get() as { c: number }).c,
        refs: (db.prepare('SELECT COUNT(*) as c FROM refs').get() as { c: number }).c,
        examples: (db.prepare('SELECT COUNT(*) as c FROM examples').get() as { c: number }).c,
        edges: (db.prepare('SELECT COUNT(*) as c FROM edges').get() as { c: number }).c,
      };
      return textResult(counts);
    },
  );
}
```

**Step 3: Run tests**

Run: `npx vitest run src/mcp/__tests__/tools.test.ts`
Expected: PASS

**Step 4: Run full suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 5: Commit**

```bash
git add src/mcp/tools.ts src/mcp/__tests__/tools.test.ts src/mcp/index.ts
git commit -m "feat: MCP read tools — search, show, related, collections, stats"
```

---

## Task 4: CRUD Tools (ref_add, ref_search, example_add, example_search, ingest_file, graph_link)

**Files:**
- Modify: `src/mcp/tools.ts` (add CRUD tool registrations)
- Test: `src/mcp/__tests__/tools.test.ts` (add CRUD tests)

**Step 1: Write the failing tests**

Add to existing test file — tests for `ref_add`, `example_add`, `ingest_file`, `graph_link`. Each test:
- Calls the tool via the handler
- Verifies the entity was created (query DB or search for it)

**Step 2: Implement CRUD tools**

Add a `registerCrudTools(server, config)` function:

- **ref_add** — wraps `createRef()` from `core/entities/refs.js`
- **ref_search** — wraps `hybridSearch({ typeFilter: 'ref' })`
- **example_add** — wraps `createExample()` from `core/entities/examples.js`
- **example_search** — wraps `hybridSearch({ typeFilter: 'example' })`
- **ingest_file** — wraps `ingestFile()` from `core/ingest/pipeline.js`. Needs profile resolution via `resolveProfile()`.
- **graph_link** — wraps `createEdge()` from `core/graph/edges.js`. Requires `detectEntityType()` for from/to types.

**Step 3: Run tests + full suite**

Run: `npx vitest run src/mcp/__tests__/tools.test.ts && npx vitest run`

**Step 4: Commit**

```bash
git add src/mcp/tools.ts src/mcp/__tests__/tools.test.ts
git commit -m "feat: MCP CRUD tools — ref_add, ref_search, example_add, example_search, ingest_file, graph_link"
```

---

## Task 5: Resources (collections, collection detail, entity show)

**Files:**
- Create: `src/mcp/resources.ts`
- Test: `src/mcp/__tests__/resources.test.ts`
- Modify: `src/mcp/index.ts` (register resources)

**Step 1: Write failing tests**

Test each resource handler returns correct data shapes.

**Step 2: Implement resources**

```typescript
// src/mcp/resources.ts
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listCollections, getCollectionInfo } from '../core/admin/collections.js';
import { getDatabase } from '../core/db/connection.js';
import { detectEntityType } from '../types/ids.js';

export function registerResources(server: McpServer): void {
  // Static: list all collections
  server.registerResource(
    'collections',
    'ragref://collections',
    {
      title: 'Collections',
      description: 'List of all ragref collections',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        text: JSON.stringify(listCollections(), null, 2),
        mimeType: 'application/json',
      }],
    }),
  );

  // Dynamic: collection detail
  server.registerResource(
    'collection-detail',
    new ResourceTemplate('ragref://collections/{name}', {
      list: async () => ({
        resources: listCollections().map((c) => ({
          uri: `ragref://collections/${c.name}`,
          name: c.name,
          description: `${c.documentCount} docs, ${c.chunkCount} chunks`,
          mimeType: 'application/json',
        })),
      }),
    }),
    {
      title: 'Collection Detail',
      description: 'Detailed info for a specific collection',
      mimeType: 'application/json',
    },
    async (uri, { name }) => {
      const info = getCollectionInfo(name as string);
      return {
        contents: [{
          uri: uri.href,
          text: info !== null ? JSON.stringify(info, null, 2) : JSON.stringify({ error: 'Collection not found' }),
          mimeType: 'application/json',
        }],
      };
    },
  );

  // Dynamic: entity by ID
  server.registerResource(
    'entity',
    new ResourceTemplate('ragref://entities/{id}', {
      list: undefined, // Not enumerable — too many entities
    }),
    {
      title: 'Entity',
      description: 'Show any entity by ID (DOC_*, REF_*, EXP_*, chunk)',
      mimeType: 'application/json',
    },
    async (uri, { id }) => {
      const db = getDatabase();
      const entityType = detectEntityType(id as string);
      // ... same lookup logic as 'show' tool ...
      return {
        contents: [{
          uri: uri.href,
          text: JSON.stringify(entity, null, 2),
          mimeType: 'application/json',
        }],
      };
    },
  );
}
```

**Note:** The `show` tool and entity resource share lookup logic. Extract a shared `lookupEntity(id)` function in `tools.ts` or a shared module to avoid duplication.

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/mcp/resources.ts src/mcp/__tests__/resources.test.ts src/mcp/index.ts
git commit -m "feat: MCP resources — collections list, collection detail, entity show"
```

---

## Task 6: Prompts + Server Instructions

**Files:**
- Create: `src/mcp/prompts.ts`
- Test: `src/mcp/__tests__/prompts.test.ts`
- Modify: `src/mcp/index.ts` (register prompts)

**Step 1: Write failing tests**

Test that each prompt handler returns well-formed messages.

**Step 2: Implement prompts**

```typescript
// src/mcp/prompts.ts
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'research',
    {
      title: 'Research a Topic',
      description: 'Search ragref for information, starting with quick references, then documents. Contribute back if you discover something new.',
      argsSchema: {
        topic: z.string().describe('Topic to research'),
        collection: z.string().optional().describe('Optional collection to focus on'),
      },
    },
    ({ topic, collection }) => ({
      messages: [{
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: `Research "${topic}" in ragref${collection ? ` (collection: ${collection})` : ''}.

Follow this workflow:
1. **Search quick references first** with ref_search — these contain curated lessons, gotchas, and workflows discovered by prior agents that aren't obvious from documentation alone.
2. **Then search documents** with search for broader context.
3. Use show to read the full content of the most relevant results.
4. Synthesize your findings, citing source entity IDs (e.g., REF_xxx, DOC_xxx).
5. **If you discover something non-obvious** — a gotcha, a workflow quirk, an undocumented behavior — add it as a quick reference with ref_add so future agents don't have to rediscover it.`,
        },
      }],
    }),
  );

  server.registerPrompt(
    'document-pattern',
    {
      title: 'Document a Pattern',
      description: 'Create a quick reference capturing a pattern, rule, or gotcha',
      argsSchema: {
        title: z.string().describe('Descriptive title for the pattern'),
        content: z.string().describe('The pattern, rule, or gotcha to document'),
      },
    },
    ({ title, content }) => ({
      messages: [{
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: `Create a quick reference in ragref:

Title: ${title}
Content: ${content}

Steps:
1. Validate this is a genuine insight (not just restating docs).
2. Use ref_add to create it with relevant tags.
3. Optionally use graph_link to connect it to related documents or examples.`,
        },
      }],
    }),
  );

  server.registerPrompt(
    'document-example',
    {
      title: 'Document a Code Example',
      description: 'Create a reusable code example with metadata',
      argsSchema: {
        title: z.string().describe('Descriptive title'),
        content: z.string().describe('The code example'),
        language: z.string().optional().describe('Programming language'),
      },
    },
    ({ title, content, language }) => ({
      messages: [{
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: `Create a code example in ragref:

Title: ${title}
Language: ${language ?? 'typescript'}
Content:
\`\`\`${language ?? 'typescript'}
${content}
\`\`\`

Steps:
1. Validate the example is reusable and self-contained.
2. Use example_add to create it with language, relevant tags.
3. Optionally use graph_link to connect it to related refs or docs.`,
        },
      }],
    }),
  );
}
```

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/mcp/prompts.ts src/mcp/__tests__/prompts.test.ts src/mcp/index.ts
git commit -m "feat: MCP prompts — research, document-pattern, document-example"
```

---

## Task 7: HTTP Transport

**Files:**
- Modify: `src/mcp/index.ts` (add HTTP transport option)
- Test: `src/mcp/__tests__/http.test.ts` (basic HTTP transport test)

**Step 1: Implement HTTP transport**

Update `src/mcp/index.ts` to support `--http` flag:

```typescript
const useHttp = args.includes('--http');
const port = args.includes('--port')
  ? Number(args[args.indexOf('--port')! + 1])
  : config.mcp.port;
const host = args.includes('--host')
  ? args[args.indexOf('--host')! + 1]!
  : config.mcp.host;

if (useHttp) {
  // Use StreamableHTTPServerTransport or Express integration
  const { NodeStreamableHTTPServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/streamableHttp.js'
  );
  // ... Express or Node HTTP server setup on host:port
  console.error(`ragref MCP server listening on http://${host}:${port}`);
} else {
  const { StdioServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/stdio.js'
  );
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
```

**Important:** The implementer should check the exact SDK API for `NodeStreamableHTTPServerTransport` vs `SSEServerTransport`. The SDK's current recommendation is Streamable HTTP. If Express integration is available (`createMcpExpressApp`), use that for simplicity. Otherwise, use Node's built-in `http` module.

**Step 2: Write a basic test**

Test that the HTTP server starts and responds to a health check or MCP initialize request.

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/mcp/index.ts src/mcp/__tests__/http.test.ts
git commit -m "feat: MCP HTTP transport — ragref-mcp --http --port 3100"
```

---

## Task 8: Entry Point Wiring + Bin

**Files:**
- Modify: `src/mcp/index.ts` (final wiring: register all tools, resources, prompts)
- Modify: `package.json` (verify bin entry)

**Step 1: Wire everything together**

Update `src/mcp/index.ts` to import and call all registration functions:

```typescript
import { registerReadTools, registerCrudTools } from './tools.js';
import { registerResources } from './resources.js';
import { registerPrompts } from './prompts.js';

// After creating server and initializing DB:
registerReadTools(server, config);
registerCrudTools(server, config);
registerResources(server);
registerPrompts(server);
```

**Step 2: Verify bin entry works**

```bash
npx tsx src/mcp/index.ts --help 2>&1 || true
# Should start (or show usage)
```

**Step 3: Commit**

```bash
git add src/mcp/index.ts package.json
git commit -m "feat: MCP entry point — wire all tools, resources, prompts"
```

---

## Task 9: Integration Test + Public API Exports

**Files:**
- Create: `src/__tests__/e2e-phase5-mcp.test.ts`
- Modify: `src/index.ts` (add MCP-related exports)

**Step 1: Write E2E test**

Test the full MCP server lifecycle:
1. Create temp DB, ingest docs
2. Create server, register everything
3. Call search tool, verify results
4. Call ref_add tool, then ref_search to find it
5. Call collections tool, verify collection listed
6. Call stats tool, verify counts
7. Verify server instructions text exists

**Step 2: Update public API exports**

Add to `src/index.ts`:

```typescript
// MCP Server (Phase 5)
export { createRagrefMcpServer, SERVER_INSTRUCTIONS } from './mcp/server.js';
export { registerReadTools, registerCrudTools } from './mcp/tools.js';
export { registerResources } from './mcp/resources.js';
export { registerPrompts } from './mcp/prompts.js';
```

**Step 3: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass

**Step 4: Commit**

```bash
git add src/__tests__/e2e-phase5-mcp.test.ts src/index.ts
git commit -m "test: Phase 5 MCP E2E test + public API exports"
```

---

## Summary

| Task | New tests | Description | Commit message |
|------|-----------|-------------|----------------|
| 1 | ~2 | Entity type weights | `feat: entity type weight multipliers in search scoring` |
| 2 | 0 | SDK install + scaffold | `feat: MCP server scaffold — SDK install, server creation, stdio entry point` |
| 3 | ~3 | Core read tools | `feat: MCP read tools — search, show, related, collections, stats` |
| 4 | ~4 | CRUD tools | `feat: MCP CRUD tools — ref/example/ingest/graph` |
| 5 | ~3 | Resources | `feat: MCP resources — collections, collection detail, entity show` |
| 6 | ~3 | Prompts + instructions | `feat: MCP prompts — research, document-pattern, document-example` |
| 7 | ~1 | HTTP transport | `feat: MCP HTTP transport` |
| 8 | 0 | Entry point wiring | `feat: MCP entry point — wire all tools, resources, prompts` |
| 9 | ~1 | E2E + exports | `test: Phase 5 MCP E2E test + public API exports` |

Expected final test count: ~330+ (314 current + ~17 new)
