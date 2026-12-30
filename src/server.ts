// The MCP server and its tools. The entry file (index.ts) only wires sign-in
// around the server, so each tool can be tested without signing in.
import { McpServer } from '@modelcontextprotocol/server';
import pkg from '../package.json';

export const SERVER_NAME = 'nutrition';
export const SERVER_VERSION: string = pkg.version;

export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    'server_status',
    {
      title: 'Server status',
      description: 'Says whether the nutrition server is running, with its name and version.',
    },
    async () => ({
      content: [
        {
          type: 'text',
          text: `The ${SERVER_NAME} server is running, version ${SERVER_VERSION}.`,
        },
      ],
      structuredContent: { name: SERVER_NAME, version: SERVER_VERSION, running: true },
    })
  );

  return server;
}
