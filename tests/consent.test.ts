// The Allow page at /authorize, through the real Worker and OAuth library.
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

const ORIGIN = 'https://nutrition-mcp.test.workers.dev';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

async function registerClaude(): Promise<string> {
  const response = await SELF.fetch(`${ORIGIN}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: 'none',
    }),
  });
  const body = (await response.json()) as { client_id: string };
  return body.client_id;
}

function authorizeUrl(clientId: string): string {
  const url = new URL(`${ORIGIN}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', CLAUDE_CALLBACK);
  url.searchParams.set('state', 'claude-state');
  url.searchParams.set('code_challenge', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', `${ORIGIN}/mcp`);
  return url.toString();
}

async function openConsent() {
  const clientId = await registerClaude();
  const page = await SELF.fetch(authorizeUrl(clientId), { redirect: 'manual' });
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const cookie = (page.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  return { clientId, page, html, handle, cookie };
}

function postDecision(handle: string, decision: string, cookie: string) {
  return SELF.fetch(`${ORIGIN}/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ handle, decision }),
  });
}

describe('/authorize', () => {
  it('shows the Allow page for Claude', async () => {
    const { page, html, handle } = await openConsent();
    expect(page.status).toBe(200);
    expect(html).toContain('Allow');
    expect(html).toContain('Deny');
    expect(handle).not.toBe('');
  });

  it('sends Claude access_denied when Deny is clicked', async () => {
    const { handle, cookie } = await openConsent();
    const response = await postDecision(handle, 'deny', cookie);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('Location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('claude-state');
  });

  it('sends the browser to GitHub when Allow is clicked', async () => {
    const { handle, cookie } = await openConsent();
    const response = await postDecision(handle, 'approve', cookie);
    expect(response.status).toBe(302);
    const github = new URL(response.headers.get('Location') ?? '');
    expect(github.origin).toBe('https://github.com');
    expect(github.searchParams.get('code_challenge_method')).toBe('S256');
    expect(github.searchParams.has('scope')).toBe(false);
  });

  it('skips the Allow page next time the same app signs in from the same browser', async () => {
    const { clientId, handle, cookie } = await openConsent();
    const approved = await postDecision(handle, 'approve', cookie);
    const remembered = approved.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const again = await SELF.fetch(authorizeUrl(clientId), {
      redirect: 'manual',
      headers: { Cookie: remembered },
    });

    expect(again.status).toBe(302);
    expect(new URL(again.headers.get('Location') ?? '').origin).toBe('https://github.com');
  });
  it('refuses a decision with no handle, a reused handle, or no browser cookie', async () => {
    const { handle, cookie } = await openConsent();
    expect((await postDecision('', 'approve', cookie)).status).toBe(400);
    expect((await postDecision(handle, 'approve', '')).status).toBe(400);
    expect((await postDecision(handle, 'approve', cookie)).status).toBe(302);
    expect((await postDecision(handle, 'approve', cookie)).status).toBe(400);
  });
});
