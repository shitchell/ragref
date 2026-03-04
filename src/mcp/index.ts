// src/mcp/index.ts — ragref MCP server entry point (stdio + HTTP transport)
import { resolveConfig, resolvePath } from '../config/loader.js';
import { createDatabase } from '../core/db/connection.js';
import { createRagrefMcpServer } from './server.js';
import { registerReadTools, registerCrudTools, registerEvalTools } from './tools.js';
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
// Register eval tools (eval_run, eval_compare, eval_report)
registerEvalTools(server, config);
// Register resources (collections list, collection detail, entity show)
registerResources(server);
// Register prompts (research, document-pattern, document-example)
registerPrompts(server);

// Choose transport based on CLI flags
const useHttp = args.includes('--http');

if (useHttp) {
  const port =
    getArgValue('--port') !== undefined
      ? Number(getArgValue('--port'))
      : config.mcp.port;
  const host = getArgValue('--host') ?? config.mcp.host;

  if (Number.isNaN(port) || port < 0 || port > 65535) {
    console.error(`Invalid port: ${getArgValue('--port')}`);
    process.exit(1);
  }

  const { startHttpTransport } = await import('./http.js');
  await startHttpTransport(server, { host, port });
} else {
  const { StdioServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/stdio.js'
  );
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
