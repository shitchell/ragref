# ragref Phase 5: MCP Server — Design Document

**Goal:** Expose ragref as an MCP server so AI agents (Claude Code, etc.) can search, browse, and contribute to the knowledge base natively via tool calls, resources, and prompts.

**Rationale:** The primary consumers of ragref are AI agents. MCP gives native tool access without shell execution overhead. The CLI remains for humans and shell-based workflows.

---

## Architecture

The MCP server is a thin layer over ragref's existing public API — same pattern as the CLI. Each tool/resource handler calls the same core functions the CLI uses.

```
src/mcp/
  index.ts        — Entry point (bin: ragref-mcp), CLI arg parsing, transport selection
  server.ts       — MCP server setup, instruction text, registers tools/resources/prompts
  tools.ts        — 11 tool definitions + handlers
  resources.ts    — Resource definitions (collections, entity show)
  prompts.ts      — 3 prompt templates
```

### Transports

- **stdio** (default) — Claude Code spawns as subprocess. `ragref-mcp` or `ragref-mcp --stdio`
- **HTTP/SSE** — `ragref-mcp --http --port 3100`. For non-Claude clients, remote access, multi-agent setups.

### Config

Same config file as CLI (`~/.config/ragref/config.yaml`). New `mcp` section:

```yaml
mcp:
  port: 3100
  host: '127.0.0.1'
```

CLI params `--port`, `--host`, `--db`, `--config` override config values.

### Entry Point

```
ragref-mcp              → stdio transport (default)
ragref-mcp --http       → HTTP/SSE transport
ragref-mcp --port 4000  → override port
ragref-mcp --config ~/custom.yaml
ragref-mcp --db /path/to/ragref.db
```

### Package.json

```json
{
  "bin": {
    "ragref": "./dist/cli/index.js",
    "ragref-mcp": "./dist/mcp/index.js"
  }
}
```

### New Dependency

`@modelcontextprotocol/sdk` — TypeScript MCP SDK. Provides `McpServer`, `StdioServerTransport`, SSE transport, Zod schema integration.

---

## Server Instructions

The server's `instructions` field provides entity type guidance and establishes the knowledge hierarchy. Shown to agents automatically on connect.

### Knowledge Hierarchy

1. **Quick References first** — curated, high-signal knowledge from prior agents' hard-won discoveries. Gotchas, workflows, patterns not obvious from documentation. Check these before diving into docs.
2. **Documents second** — the raw corpus (ingested HTML, PDF, markdown). Comprehensive but noisy.
3. **Examples third** — reusable code snippets with language and context metadata.

### Entity Types

- **Document** — an ingested source file (HTML page, PDF, markdown). Has a collection, tags, versions, and source path.
- **Chunk** — a piece of a document. What search actually returns. Inherits parent doc's versions and tags.
- **Quick Reference** — agent-authored knowledge nugget. Short, high-signal, manually curated. Patterns, rules, gotchas, lessons learned. These are the most valuable entities because they represent distilled knowledge.
- **Example** — a code snippet with language, context, and tags. Reusable patterns.
- **Edge** — a typed relationship between any two entities (doc→ref, ref→example, etc.).
- **Collection** — a logical grouping of documents (e.g., `as9-work-management`).

### Contribution Ethos

If an agent discovers something non-obvious during research — a gotcha, a workflow quirk, an undocumented behavior, a selector that doesn't work as expected — it should add it as a quick reference with `ref_add` so future agents don't have to rediscover it. Quick references are how institutional knowledge accumulates.

---

## Tools (11)

All inputs validated with Zod schemas. Responses are `{ type: 'text', text: JSON.stringify(result) }`.

### search

Unified search across all entity types with full filtering.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| query | string | yes | Search query |
| collection | string | no | Filter to collection |
| type | enum | no | doc, chunk, ref, example, all |
| tags | string[] | no | Filter by tags |
| version | string | no | Version for scoring |
| limit | number | no | Max results (default 10) |

Wraps: `hybridSearch()`

### show

Show full content and metadata for any entity by ID.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | yes | Entity ID (DOC_*, REF_*, EXP_*, or chunk ID) |

Auto-detects entity type from ID prefix using `detectEntityType()`. Returns full content, tags, versions, metadata.

### related

Get entities related via the knowledge graph.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | yes | Entity ID |
| relation | string | no | Filter by relation type |
| limit | number | no | Max results |

Wraps: `getRelated()`

### collections

List all collections with document and chunk counts.

No parameters. Wraps: `listCollections()`

### ref_add

Create a quick reference (curated knowledge nugget).

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Descriptive title |
| content | string | yes | The knowledge content |
| tags | string[] | no | Categorization tags |
| version | string[] | no | Version tags |

Wraps: `createRef()`

### ref_search

Search quick references specifically.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| query | string | yes | Search query |
| limit | number | no | Max results |

Wraps: `hybridSearch({ typeFilter: 'ref' })`

### example_add

Create a code example with metadata.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Descriptive title |
| content | string | yes | The code content |
| language | string | no | Programming language |
| tags | string[] | no | Categorization tags |
| version | string[] | no | Version tags |

Wraps: `createExample()`

### example_search

Search code examples specifically.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| query | string | yes | Search query |
| limit | number | no | Max results |

Wraps: `hybridSearch({ typeFilter: 'example' })`

### ingest_file

Ingest a single file into the knowledge base.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| filePath | string | yes | Absolute path to file |
| collection | string | yes | Target collection |
| profile | string | no | Ingestion profile name |
| tags | string[] | no | Tags to apply |
| version | string[] | no | Version tags |

Wraps: `ingestFile()`

### graph_link

Create a typed relationship between two entities.

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| fromId | string | yes | Source entity ID |
| toId | string | yes | Target entity ID |
| relation | string | yes | Relationship type |

Wraps: `createEdge()`

### stats

Show knowledge base statistics.

No parameters. Direct DB queries for counts of all entity types (collections, documents, chunks, refs, examples, edges).

---

## Resources (3)

### ragref://collections

List of all collections with summary data.

Returns: `CollectionSummary[]` (name, documentCount, chunkCount, profileName, createdAt)

### ragref://collections/{name}

Detailed info for a specific collection.

Template parameter: `name` (collection name)

Returns: `CollectionInfo` (extends summary with totalContentLength, formats, versions, tags)

### ragref://entities/{id}

Show any entity by ID. Auto-detects type from prefix.

Template parameter: `id` (entity ID — DOC_*, REF_*, EXP_*, or chunk ID like DOC_xxx.0)

Returns: Full entity content + metadata, type-specific fields.

---

## Prompts (3)

### research

**Arguments:** topic (required), collection (optional)

Guides agent through the refs-first research workflow:

1. Search quick references first (`ref_search`) — curated lessons from prior agents
2. Search documents for broader context (`search`)
3. Use `show` to read full content of top results
4. Synthesize findings, cite source IDs
5. **If you discover something non-obvious, add it as a quick reference with `ref_add`** so future agents don't have to rediscover it

### document-pattern

**Arguments:** title (required), content (required)

Guides agent through creating a well-structured quick reference:

1. Validate the content is a genuine insight (not just restating docs)
2. Create with `ref_add`, including relevant tags
3. Optionally link to source documents with `graph_link`

### document-example

**Arguments:** title (required), content (required), language (optional)

Guides agent through creating a well-structured code example:

1. Validate the example is reusable and well-documented
2. Create with `example_add`, including language and tags
3. Optionally link to related refs or docs with `graph_link`

---

## Search Scoring Change: Entity Type Weights

Quick references should naturally surface above equally-relevant documents in unified search, reinforcing the knowledge hierarchy.

New config fields in `search`:

```yaml
search:
  entity_weight_doc: 1.0
  entity_weight_chunk: 1.0
  entity_weight_ref: 1.15
  entity_weight_example: 1.0
```

Applied as a multiplier in `hybridSearch()`, same location where version multiplier is applied. Added to `SearchConfig` Zod schema with defaults.

This is a small change to `src/core/search/hybrid.ts` and `src/config/schema.ts`.

---

## Testing Strategy

- **Unit tests:** Each tool handler tested in isolation with a real test DB (same pattern as admin tests — temp dir, createDatabase, ingest test data, cleanup)
- **Resource tests:** Verify resource handlers return correct data shapes
- **Prompt tests:** Verify prompt templates render correctly with arguments
- **Integration test:** Start MCP server, connect via SDK client, make tool calls, verify responses
- **Entity weight tests:** Verify ref boost in search scoring

---

## Decisions

### Use tools + resources (not tools-only)
- **Status:** Accepted
- **Context:** Phase 5 MCP server design, 2026
- **Rationale:** Collections and entities are data, not actions. Resources are the MCP-native abstraction for browsable data. Small implementation cost (~30 lines), sets the right pattern for future expansion.

### Server instructions with knowledge hierarchy
- **Status:** Accepted
- **Context:** Phase 5 MCP server design, 2026
- **Rationale:** Without guidance, agents treat all entity types equally and miss the value of curated quick references. The hierarchy (refs > docs > examples) ensures prior agents' hard-won discoveries are surfaced first, making the knowledge base increasingly valuable over time.

### Entity type weight multipliers in search scoring
- **Status:** Accepted
- **Context:** Phase 5 MCP server design, 2026
- **Rationale:** Prompts alone can tell agents to check refs first, but unified search results should also reflect the hierarchy. A configurable 1.15x boost for refs means they naturally rank above equally-relevant docs without requiring agents to make separate calls. Configurable so users can tune or disable.

### Dual transport (stdio + HTTP/SSE)
- **Status:** Accepted
- **Context:** Phase 5 MCP server design, 2026
- **Rationale:** stdio is the standard for Claude Code integration. HTTP/SSE enables non-Claude clients, remote access, and multi-agent setups. Both are supported by the MCP SDK with minimal extra code.
