// src/mcp/index.ts — ragref MCP server entry point (stdio transport)
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveConfig, resolvePath } from '../config/loader.js';
import { createDatabase } from '../core/db/connection.js';
import { createRagrefMcpServer } from './server.js';
import { registerReadTools, registerCrudTools } from './tools.js';
import { registerResources } from './resources.js';
import { registerPrompts } from './prompts.js';

// Parse minimal CLI args
const args = process.argv.slice(2);

function getArgValue(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

const configPath = getArgValue('--config');
const dbPath = getArgValue('--db');

// Load config and init DB
const config = resolveConfig({ configPath, dbPath });
const resolvedDbPath = resolvePath(config.database.path);
createDatabase(resolvedDbPath, { dimensions: 384 });

// Create server (tools/resources/prompts registered in their modules)
const server = createRagrefMcpServer();

// Register read-only tools (search, show, related, collections, stats)
registerReadTools(server, config);
// Register CRUD tools (ref_add, ref_search, example_add, example_search, ingest_file, graph_link)
registerCrudTools(server, config);
// Register resources (collections list, collection detail, entity show)
registerResources(server);
// Register prompts (research, document-pattern, document-example)
registerPrompts(server);

// Connect stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
