// src/mcp/http.ts — HTTP transport for the ragref MCP server
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export interface HttpTransportOptions {
  host: string;
  port: number;
}

export interface HttpTransportHandle {
  /** The underlying Node.js HTTP server */
  httpServer: Server;
  /** The MCP StreamableHTTP transport instance */
  transport: StreamableHTTPServerTransport;
  /** Gracefully shut down the server and close the transport */
  close: () => Promise<void>;
}

/**
 * Start the MCP server with StreamableHTTP transport over Node's built-in HTTP server.
 *
 * All MCP traffic is routed through `/mcp` (POST for JSON-RPC, GET for SSE, DELETE for session teardown).
 * A GET to `/health` returns a simple JSON health check for monitoring.
 */
export async function startHttpTransport(
  server: McpServer,
  options: HttpTransportOptions,
): Promise<HttpTransportHandle> {
  const { host, port } = options;

  // Stateful transport — each client gets a unique session
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    enableJsonResponse: true,
  });

  const httpServer = createServer(async (req, res) => {
    const url = req.url ?? '/';

    // Health endpoint — lightweight probe for load balancers / smoke tests
    if (url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    // MCP endpoint — delegate everything to the SDK transport
    if (url === '/mcp') {
      try {
        await transport.handleRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'internal server error' }));
        }
      }
      return;
    }

    // Unknown route
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  // Connect the MCP protocol layer to the transport
  await server.connect(transport);

  // Start listening
  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
  });

  console.error(`ragref MCP server listening on http://${host}:${port}/mcp`);

  const close = async (): Promise<void> => {
    await transport.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return { httpServer, transport, close };
}
