// src/mcp/__tests__/http.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { createRagrefMcpServer } from '../server.js';
import { startHttpTransport, type HttpTransportHandle } from '../http.js';

/** Simple HTTP request helper — returns { status, headers, body } */
function request(
  url: string,
  options: http.RequestOptions & { body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const { body, ...reqOpts } = options;
    const req = http.request(url, reqOpts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

describe('MCP HTTP transport', () => {
  let tmpDir: string;
  let handle: HttpTransportHandle;
  let baseUrl: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mcp-http-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const server = createRagrefMcpServer();

    // Use port 0 so the OS assigns a random available port
    handle = await startHttpTransport(server, { host: '127.0.0.1', port: 0 });
    const addr = handle.httpServer.address();
    if (addr === null || typeof addr === 'string') {
      throw new Error('unexpected server address');
    }
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;
  });

  afterEach(async () => {
    await handle.close();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('GET /health returns 200 with status ok', async () => {
    const res = await request(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const json = JSON.parse(res.body) as { status: string };
    expect(json.status).toBe('ok');
  });

  it('unknown route returns 404', async () => {
    const res = await request(`${baseUrl}/nope`);
    expect(res.status).toBe(404);
  });

  it('POST /mcp with MCP initialize returns valid JSON-RPC response', async () => {
    const initRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    };

    const res = await request(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(initRequest),
    });

    // The transport should respond with 200 and a JSON-RPC result
    expect(res.status).toBe(200);

    const json = JSON.parse(res.body) as {
      jsonrpc: string;
      id: number;
      result: {
        protocolVersion: string;
        serverInfo: { name: string; version: string };
        capabilities: Record<string, unknown>;
      };
    };
    expect(json.jsonrpc).toBe('2.0');
    expect(json.id).toBe(1);
    expect(json.result).toBeDefined();
    expect(json.result.serverInfo.name).toBe('ragref');
    expect(json.result.capabilities).toBeDefined();
  });

  it('POST /mcp without proper content-type is rejected', async () => {
    const res = await request(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    // SDK should reject non-JSON content type
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
