// Tests run inside the Workers runtime, with the bindings from wrangler.jsonc.
// The secrets and MCP_RESOURCE get test-only values in this config; the real ones live in Cloudflare.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          MCP_RESOURCE: 'https://nutrition-mcp.test.workers.dev/mcp',
          GITHUB_CLIENT_ID: 'test-client-id',
          GITHUB_CLIENT_SECRET: 'test-client-secret',
          COOKIE_ENCRYPTION_KEY: 'test-cookie-key-that-is-at-least-32-characters',
          USDA_API_KEY: 'test-usda-key',
        },
      },
    }),
  ],
  test: { include: ['tests/**/*.test.ts'] },
});
