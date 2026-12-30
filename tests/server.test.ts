// The server_status tool, reached the way an MCP client reaches it, but
// without the sign-in layer in front.
import { createExecutionContext, env } from 'cloudflare:test';
import { createMcpHandler } from 'agents/mcp/server';
import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { createServer } from '../src/server';

const handler = createMcpHandler(createServer);

async function rpc(method: string, params: unknown, id: number): Promise<Record<string, unknown>> {
  const response = await handler(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        // A test Request carries no Host header. Every real request has one, and the handler refuses a request without a Host.
        Host: 'localhost',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }),
    env,
    createExecutionContext()
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  // A reply may come as a JSON body or as one server-sent event.
  const json = text.startsWith('{') ? text : (text.match(/^data: (.*)$/m)?.[1] ?? '');
  return JSON.parse(json) as Record<string, unknown>;
}

describe('server_status', () => {
  it('answers with the server name and the installed version', async () => {
    await rpc(
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
      1
    );
    const reply = await rpc('tools/call', { name: 'server_status', arguments: {} }, 2);
    const result = reply.result as {
      structuredContent: { name: string; version: string; running: boolean };
      content: { type: string; text: string }[];
    };
    expect(result.structuredContent).toEqual({
      name: 'nutrition',
      version: pkg.version,
      running: true,
    });
    expect(result.content[0]?.text).toContain(pkg.version);
  });

  it('is listed with a description', async () => {
    const reply = await rpc('tools/list', {}, 3);
    const tools = (reply.result as { tools: { name: string; description?: string }[] }).tools;
    const status = tools.find((tool) => tool.name === 'server_status');
    expect(status?.description).toBeTruthy();
  });
});
