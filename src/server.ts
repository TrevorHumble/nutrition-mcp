// The MCP server: server_status, plus each feature's tools wired in: the food lookup, and the food
// log for the signed-in owner. The entry file (index.ts) only wires sign-in around the server, so
// each tool can be tested without signing in.
import { McpServer } from '@modelcontextprotocol/server';
import { getMcpAuthContext } from 'agents/mcp/server';
import { env } from 'cloudflare:workers';
import pkg from '../package.json';
import { registerFoodTools } from './food/tools';
import { type LogStub, registerLogTools } from './log/tools';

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

  registerFoodTools(server, { usdaKey: env.USDA_API_KEY });

  // The log is named by the signed-in numeric GitHub id, never a login or a fixed name, so only that
  // account's sign-in reaches the log. With no signed-in id there is no log to open, so no log tools.
  // The id is checked again here, where the data is used, in case a token outlives a change to
  // ALLOWED_GITHUB_ID.
  const githubId = getMcpAuthContext()?.props.githubId;
  if (typeof githubId === 'string' && githubId !== '' && githubId === env.ALLOWED_GITHUB_ID) {
    registerLogTools(server, {
      openLog: (): LogStub => env.FOOD_LOG.getByName(githubId),
      timeZone: env.OWNER_TIME_ZONE,
      startsAtHour: Number(env.DAY_STARTS_AT_HOUR),
    });
  }

  return server;
}
