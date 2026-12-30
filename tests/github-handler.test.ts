// The GitHub callback: only the account in ALLOWED_GITHUB_ID gets in.
// The library's helpers are stubbed, so these tests check the handler's
// decisions; GitHub's endpoints are stubbed on fetch.
import { AuthorizationError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubHandler, isAllowedUser, type SignInEnv } from '../src/github-handler';

const CALLBACK = 'https://nutrition-mcp.test.workers.dev/callback?code=abc&state=xyz';
const CLIENT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback?code=granted';
const CLIENT_REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';

function stubGitHub(user: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      return Response.json({ access_token: 'gho_test' });
    }
    if (url === 'https://api.github.com/user') {
      return Response.json(user);
    }
    if (url.startsWith('https://api.github.com/applications/') && init?.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected fetch to ${url}`);
  });
}

function revokeCalls(fetchSpy: ReturnType<typeof stubGitHub>) {
  return fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE');
}

function signInEnv(finishUpstream: OAuthHelpers['finishUpstream']) {
  const completeAuthorization = vi.fn(async () => ({ redirectTo: CLIENT_REDIRECT }));
  const provider = { finishUpstream, completeAuthorization } as unknown as OAuthHelpers;
  const testEnv: SignInEnv = {
    OAUTH_PROVIDER: provider,
    ALLOWED_GITHUB_ID: env.ALLOWED_GITHUB_ID,
    GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET,
    COOKIE_ENCRYPTION_KEY: env.COOKIE_ENCRYPTION_KEY,
  };
  return { testEnv, completeAuthorization };
}

const resumed = (async () => ({
  request: { scope: [], clientId: 'claude', redirectUri: CLIENT_REDIRECT_URI, state: 's1' },
  data: { verifier: 'v' },
  headers: new Headers(),
})) as unknown as OAuthHelpers['finishUpstream'];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GitHub callback', () => {
  it('lets in the allowed account, revokes the GitHub token, and sends the browser back to Claude', async () => {
    const fetchSpy = stubGitHub({ id: Number(env.ALLOWED_GITHUB_ID), login: 'owner' });
    const { testEnv, completeAuthorization } = signInEnv(resumed);

    const response = await GitHubHandler.fetch(new Request(CALLBACK), testEnv);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(CLIENT_REDIRECT);
    expect(completeAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: env.ALLOWED_GITHUB_ID,
        props: { githubId: env.ALLOWED_GITHUB_ID, login: 'owner' },
      })
    );
    expect(revokeCalls(fetchSpy)).toHaveLength(1);
  });

  it('refuses any other GitHub account, says the server is private, and still revokes the token', async () => {
    const fetchSpy = stubGitHub({ id: 1, login: 'someone-else' });
    const { testEnv, completeAuthorization } = signInEnv(resumed);

    const response = await GitHubHandler.fetch(new Request(CALLBACK), testEnv);

    expect(response.status).toBe(403);
    expect(await response.text()).toBe('This server is private.');
    expect(completeAuthorization).not.toHaveBeenCalled();
    expect(revokeCalls(fetchSpy)).toHaveLength(1);
  });

  it('refuses a callback whose state is not bound to this browser, before calling GitHub', async () => {
    const fetchSpy = stubGitHub({ id: Number(env.ALLOWED_GITHUB_ID), login: 'owner' });
    const unbound = (async () => {
      throw new AuthorizationError('invalid_request', {
        description: 'This sign-in was started in another browser.',
      });
    }) as unknown as OAuthHelpers['finishUpstream'];
    const { testEnv, completeAuthorization } = signInEnv(unbound);

    const response = await GitHubHandler.fetch(new Request(CALLBACK), testEnv);

    expect(response.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it('sends the browser back to Claude with access_denied when GitHub sign-in is declined', async () => {
    const fetchSpy = stubGitHub({ id: Number(env.ALLOWED_GITHUB_ID), login: 'owner' });
    const { testEnv, completeAuthorization } = signInEnv(resumed);
    const declined =
      'https://nutrition-mcp.test.workers.dev/callback?error=access_denied&state=xyz';

    const response = await GitHubHandler.fetch(new Request(declined), testEnv);

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('Location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(CLIENT_REDIRECT_URI);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('s1');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it('sends the browser back to Claude when GitHub refuses the code', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ error: 'bad_verification_code' })
    );
    const { testEnv, completeAuthorization } = signInEnv(resumed);

    const response = await GitHubHandler.fetch(new Request(CALLBACK), testEnv);

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('Location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(CLIENT_REDIRECT_URI);
    expect(location.searchParams.get('error')).toBe('temporarily_unavailable');
    expect(location.searchParams.get('state')).toBe('s1');
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it('sends the browser back to Claude when GitHub is down', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('<html>502</html>', { status: 502 })
    );
    const { testEnv } = signInEnv(resumed);

    const response = await GitHubHandler.fetch(new Request(CALLBACK), testEnv);

    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('Location') ?? '').searchParams.get('error')).toBe(
      'temporarily_unavailable'
    );
  });

  it('answers 404 for a path or method it does not serve', async () => {
    const { testEnv } = signInEnv(resumed);
    const response = await GitHubHandler.fetch(
      new Request('https://nutrition-mcp.test.workers.dev/callback', { method: 'PUT' }),
      testEnv
    );
    expect(response.status).toBe(404);
  });
});

describe('isAllowedUser', () => {
  const owner = { id: 49409450, login: 'a' };

  it('matches the id whether config gives it as text or with spaces', () => {
    expect(isAllowedUser(owner, '49409450')).toBe(true);
    expect(isAllowedUser(owner, ' 49409450 ')).toBe(true);
    expect(isAllowedUser({ id: 49409451, login: 'a' }, '49409450')).toBe(false);
  });

  it('refuses everyone when the allowed id is empty, missing or not a number', () => {
    expect(isAllowedUser(owner, '')).toBe(false);
    expect(isAllowedUser(owner, undefined as unknown as string)).toBe(false);
    expect(isAllowedUser(owner, 'TrevorHumble')).toBe(false);
  });

  it('refuses when both the allowed id and the GitHub id are missing', () => {
    const noId = { login: 'a' } as unknown as typeof owner;
    expect(isAllowedUser(noId, undefined as unknown as string)).toBe(false);
    expect(isAllowedUser(noId, null as unknown as string)).toBe(false);
    expect(isAllowedUser(noId, '')).toBe(false);
  });

  it('refuses a GitHub id that is zero, negative or a fraction', () => {
    expect(isAllowedUser({ id: 0, login: 'a' }, '0')).toBe(false);
    expect(isAllowedUser({ id: -1, login: 'a' }, '1')).toBe(false);
    expect(isAllowedUser({ id: 1.5, login: 'a' }, '1')).toBe(false);
  });

  it('refuses a GitHub id that is not a whole number', () => {
    expect(isAllowedUser({ id: '49409450' as unknown as number, login: 'a' }, '49409450')).toBe(
      false
    );
    expect(isAllowedUser({ id: Number.NaN, login: 'a' }, 'NaN')).toBe(false);
  });
});
