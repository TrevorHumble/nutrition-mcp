// The OAuth provider's settings, kept apart from the entry file so a test can
// check that the sign-in lifetimes are wired in.
import { createMcpHandler } from 'agents/mcp/server';
import { env } from 'cloudflare:workers';
import { GitHubHandler } from './github-handler';
import { SIGN_IN_LIFETIMES } from './lifetimes';
import { checkRegistration } from './registration';
import { createServer } from './server';

export const PROVIDER_OPTIONS = {
  apiRoute: '/mcp',
  apiHandler: { fetch: createMcpHandler(createServer) },
  defaultHandler: GitHubHandler,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  clientRegistrationCallback: checkRegistration,
  ...SIGN_IN_LIFETIMES,
  resourceMetadata: { resource: env.MCP_RESOURCE, resource_name: 'Nutrition' },
};
