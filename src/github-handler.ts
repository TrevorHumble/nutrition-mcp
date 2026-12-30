// The sign-in pages: ask for consent once per connecting app in each browser,
// send the browser to GitHub, and let in only the one GitHub account named in
// ALLOWED_GITHUB_ID. The library's consent and upstream helpers bind each step
// to the browser and make each step single use (design/9-remote-server-on-workers.md).
// This file adds the GitHub calls and the one-account check.
import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type OAuthHelpers,
  type AuthRequest,
  type ConsentDescription,
} from '@cloudflare/workers-oauth-provider';

export type SignInEnv = Pick<
  Cloudflare.Env,
  'ALLOWED_GITHUB_ID' | 'GITHUB_CLIENT_ID' | 'GITHUB_CLIENT_SECRET' | 'COOKIE_ENCRYPTION_KEY'
> & {
  /** Added by the OAuth library before it calls this handler. */
  OAUTH_PROVIDER: OAuthHelpers;
};

/** What a signed-in request to /mcp knows about the user. The GitHub token is revoked, never stored. */
export interface UserProps {
  githubId: string;
  login: string;
}

interface GitHubUser {
  id: number;
  login: string;
}

const PRIVATE_MESSAGE = 'This server is private.';

/**
 * Fails closed: both ids must be well formed before they are compared, so a
 * missing setting or an odd GitHub reply refuses the user.
 */
export function isAllowedUser(user: GitHubUser, allowedId: string): boolean {
  if (typeof allowedId !== 'string' || !/^\d+$/.test(allowedId.trim())) return false;
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) return false;
  return String(user.id) === allowedId.trim();
}

export const GitHubHandler = {
  async fetch(request: Request, env: SignInEnv): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/authorize' && request.method === 'GET') {
        return await showConsent(request, env);
      }
      if (url.pathname === '/authorize' && request.method === 'POST') {
        return await handleConsent(request, env, url);
      }
      if (url.pathname === '/callback' && request.method === 'GET') {
        return await handleCallback(request, env, url);
      }
      return new Response('Not found.', { status: 404 });
    } catch (error) {
      // Library rules: redirect only to a client the library has validated;
      // render anything else as a page. Other errors are bugs or storage outages: let them surface.
      if (error instanceof AuthorizationError && error.redirectTo) {
        return Response.redirect(error.redirectTo, 302);
      }
      if (error instanceof AuthorizationError) {
        return textPage(400, `${error.description} Start signing in again from Claude.`);
      }
      // Guards for metadata-document clients, which src/index.ts leaves off today.
      if (error instanceof CimdFetchError) {
        return textPage(400, 'This app could not be verified.');
      }
      throw error;
    }
  },
};

async function showConsent(request: Request, env: SignInEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const remember = { secret: env.COOKIE_ENCRYPTION_KEY };
  if (await oauth.isConsentRemembered(request, authRequest, remember)) {
    return redirectToGitHub(env, authRequest, new Headers(), new URL(request.url));
  }
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(consentPage(details, consent.handle), { headers: consent.headers });
}

async function handleConsent(request: Request, env: SignInEnv, url: URL): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get('handle') ?? '');
  if (form.get('decision') !== 'approve') {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(request, handle, {
    remember: { secret: env.COOKIE_ENCRYPTION_KEY },
  });
  return redirectToGitHub(env, approved.request, approved.headers, url);
}

async function redirectToGitHub(
  env: SignInEnv,
  authRequest: AuthRequest,
  headers: Headers,
  url: URL
): Promise<Response> {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const upstream = await env.OAUTH_PROVIDER.beginUpstream(authRequest, {
    data: { verifier },
    headers,
  });
  const github = new URL('https://github.com/login/oauth/authorize');
  github.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  github.searchParams.set('redirect_uri', `${url.origin}/callback`);
  // No scope: the public id and login are all the check needs.
  github.searchParams.set('state', upstream.state);
  github.searchParams.set('code_challenge', await sha256Base64Url(verifier));
  github.searchParams.set('code_challenge_method', 'S256');
  upstream.headers.set('Location', github.toString());
  return new Response(null, { status: 302, headers: upstream.headers });
}

async function handleCallback(request: Request, env: SignInEnv, url: URL): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const resumed = await oauth.finishUpstream<{ verifier: string }>(request);
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error') || !code) {
    // Send the browser back to Claude with the error, so Claude stops waiting.
    resumed.headers.set('Location', authorizationErrorRedirect(resumed.request, 'access_denied'));
    return new Response(null, { status: 302, headers: resumed.headers });
  }

  let user: GitHubUser;
  try {
    user = await fetchGitHubUser(env, code, resumed.data.verifier, `${url.origin}/callback`);
  } catch {
    // An expired GitHub code or a GitHub outage: tell Claude, so it can offer to retry.
    const back = authorizationErrorRedirect(
      resumed.request,
      'temporarily_unavailable',
      'GitHub sign-in failed. Try connecting again.'
    );
    resumed.headers.set('Location', back);
    return new Response(null, { status: 302, headers: resumed.headers });
  }
  if (!isAllowedUser(user, env.ALLOWED_GITHUB_ID)) {
    return textPage(403, PRIVATE_MESSAGE, resumed.headers);
  }

  const props: UserProps = { githubId: String(user.id), login: user.login };
  const { redirectTo } = await oauth.completeAuthorization({
    request: resumed.request,
    userId: String(user.id),
    metadata: { label: user.login },
    scope: resumed.request.scope,
    props,
  });
  resumed.headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers: resumed.headers });
}

async function fetchGitHubUser(
  env: SignInEnv,
  code: string,
  verifier: string,
  redirectUri: string
): Promise<GitHubUser> {
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  const token = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!tokenResponse.ok || !token.access_token) {
    throw new Error(`GitHub token exchange failed: ${token.error ?? tokenResponse.status}`);
  }

  try {
    const userResponse = await fetch('https://api.github.com/user', {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token.access_token}`,
        'User-Agent': 'nutrition-mcp',
      },
    });
    if (!userResponse.ok) {
      throw new Error(`GitHub user lookup failed: ${userResponse.status}`);
    }
    return (await userResponse.json()) as GitHubUser;
  } finally {
    await revokeGitHubToken(env, token.access_token);
  }
}

/**
 * GitHub OAuth app tokens never expire, so the token is revoked as soon as
 * the id is read. A failed revoke does not block sign-in: the token has no
 * scope, so it reads only public profile data.
 */
async function revokeGitHubToken(env: SignInEnv, accessToken: string): Promise<void> {
  try {
    await fetch(`https://api.github.com/applications/${env.GITHUB_CLIENT_ID}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`,
        'User-Agent': 'nutrition-mcp',
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
  } catch {
    // Network failure: see the note above.
  }
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function textPage(status: number, message: string, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response(message, { status, headers });
}

function consentPage(details: ConsentDescription, handle: string): string {
  const name = escapeHtml(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : 'This app registered itself, so its name is not verified.';
  // Registration refuses loopback addresses today (src/registration.ts); kept in case that loosens.
  const loopback = details.redirectIsLoopback
    ? '<p><strong>This sends access to an app on this computer.</strong> Continue only if you just started signing in from it.</p>'
    : '';
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Allow ${name}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>
<h1>Allow ${name} to use your nutrition server?</h1>
<p>${origin} Access goes to <strong>${escapeHtml(details.redirectHost)}</strong>. You sign in with GitHub next.</p>
${loopback}
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <button name="decision" value="approve">Allow</button>
  <button name="decision" value="deny">Deny</button>
</form>`;
}
