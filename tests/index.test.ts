// The whole Worker: /mcp is closed without a token, and it tells a client
// where to sign in.
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('the Worker', () => {
  it('refuses /mcp without a token', async () => {
    const response = await SELF.fetch('https://nutrition-mcp.test.workers.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('resource_metadata');
  });

  it('publishes where to sign in', async () => {
    const response = await SELF.fetch(
      'https://nutrition-mcp.test.workers.dev/.well-known/oauth-protected-resource/mcp'
    );
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { resource: string };
    expect(metadata.resource).toBe('https://nutrition-mcp.test.workers.dev/mcp');
  });
});
