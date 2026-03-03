// src/mcp/resources.ts — MCP resource handlers + registration
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { listCollections, getCollectionInfo } from '../core/admin/collections.js';
import { lookupEntity } from './tools.js';

// ── Resource result helper ──────────────────────────────────────────

function jsonResource(uri: string, data: unknown): ReadResourceResult {
  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResource(uri: string, message: string): ReadResourceResult {
  return {
    contents: [
      {
        uri,
        mimeType: 'text/plain',
        text: message,
      },
    ],
  };
}

// ── Resource handlers ───────────────────────────────────────────────

/**
 * List all collections with summary info.
 */
export function handleCollectionsList(): ReadResourceResult {
  const collections = listCollections();
  return jsonResource('ragref://collections', collections);
}

/**
 * Get detailed info for a specific collection by name.
 */
export function handleCollectionDetail(name: string): ReadResourceResult {
  const info = getCollectionInfo(name);
  if (info === null) {
    return errorResource(
      `ragref://collections/${encodeURIComponent(name)}`,
      `Collection not found: ${name}`,
    );
  }
  return jsonResource(`ragref://collections/${encodeURIComponent(name)}`, info);
}

/**
 * Get full entity data by ID.
 */
export function handleEntityResource(id: string): ReadResourceResult {
  const result = lookupEntity(id);
  if (!result.ok) {
    return errorResource(`ragref://entities/${encodeURIComponent(id)}`, result.error);
  }
  return jsonResource(`ragref://entities/${encodeURIComponent(id)}`, result.data);
}

// ── Registration ────────────────────────────────────────────────────

/**
 * Register all MCP resources on the server.
 */
export function registerResources(server: McpServer): void {
  // 1. Collections list (static resource)
  server.resource(
    'collections',
    'ragref://collections',
    {
      description: 'List all ragref collections with document counts, chunk counts, and profile info.',
      mimeType: 'application/json',
    },
    () => handleCollectionsList(),
  );

  // 2. Collection detail (dynamic resource with listing)
  const collectionTemplate = new ResourceTemplate(
    'ragref://collections/{name}',
    {
      list: () => {
        const collections = listCollections();
        return {
          resources: collections.map((c) => ({
            uri: `ragref://collections/${encodeURIComponent(c.name)}`,
            name: c.name,
            description: `Collection "${c.name}" — ${String(c.documentCount)} docs, ${String(c.chunkCount)} chunks`,
            mimeType: 'application/json',
          })),
        };
      },
    },
  );

  server.resource(
    'collection',
    collectionTemplate,
    {
      description: 'Detailed info for a specific ragref collection including content length, formats, versions, and tags.',
      mimeType: 'application/json',
    },
    (uri, variables) => {
      const name = typeof variables.name === 'string'
        ? variables.name
        : Array.isArray(variables.name)
          ? variables.name[0] ?? ''
          : '';
      return handleCollectionDetail(name);
    },
  );

  // 3. Entity by ID (dynamic resource, NOT enumerable)
  const entityTemplate = new ResourceTemplate(
    'ragref://entities/{id}',
    { list: undefined },
  );

  server.resource(
    'entity',
    entityTemplate,
    {
      description: 'Full entity data by ID. Supports documents (DOC...), chunks (DOC...N), refs (REF...), and examples (EXP...).',
      mimeType: 'application/json',
    },
    (uri, variables) => {
      const id = typeof variables.id === 'string'
        ? variables.id
        : Array.isArray(variables.id)
          ? variables.id[0] ?? ''
          : '';
      return handleEntityResource(id);
    },
  );
}
