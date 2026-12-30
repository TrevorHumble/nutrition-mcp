// Only Claude's sign-in return addresses may register.
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { isClaudeRedirect } from '../src/registration';

describe('isClaudeRedirect', () => {
  it('accepts HTTPS addresses on claude.ai and claude.com', () => {
    expect(isClaudeRedirect(['https://claude.ai/api/mcp/auth_callback'])).toBe(true);
    expect(isClaudeRedirect(['https://claude.com/api/mcp/auth_callback'])).toBe(true);
  });

  it('refuses any other host, plain HTTP, look-alike hosts, or a mix', () => {
    expect(isClaudeRedirect(['https://evil.example/callback'])).toBe(false);
    expect(isClaudeRedirect(['http://claude.ai/api/mcp/auth_callback'])).toBe(false);
    expect(isClaudeRedirect(['https://claude.ai.evil.example/cb'])).toBe(false);
    expect(isClaudeRedirect(['https://evilclaude.ai/cb'])).toBe(false);
    expect(
      isClaudeRedirect(['https://claude.ai/api/mcp/auth_callback', 'https://evil.example/cb'])
    ).toBe(false);
  });

  it('refuses an empty, missing or malformed list', () => {
    expect(isClaudeRedirect([])).toBe(false);
    expect(isClaudeRedirect(undefined)).toBe(false);
    expect(isClaudeRedirect('https://claude.ai/cb')).toBe(false);
    expect(isClaudeRedirect(['not a url'])).toBe(false);
    expect(isClaudeRedirect([42])).toBe(false);
  });
});

describe('POST /register', () => {
  async function register(redirectUris: string[]) {
    return SELF.fetch('https://nutrition-mcp.test.workers.dev/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'test',
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
      }),
    });
  }

  it('registers Claude', async () => {
    const response = await register(['https://claude.ai/api/mcp/auth_callback']);
    expect(response.status).toBe(201);
  });

  it('refuses an app that would send tokens elsewhere', async () => {
    const response = await register(['https://evil.example/callback']);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error_description?: string };
    expect(body.error_description).toBe('Only Claude can connect to this server.');
  });
});
