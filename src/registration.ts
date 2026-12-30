// Which apps may register to sign in. Only Claude's sign-in return
// addresses are accepted, so a stranger cannot register an app that sends
// tokens for this server to a host of their choosing.
import type {
  ClientRegistrationCallbackOptions,
  ClientRegistrationCallbackResult,
} from '@cloudflare/workers-oauth-provider';

const ALLOWED_HOSTS = new Set(['claude.ai', 'claude.com']);

/** True when every redirect URI is HTTPS on a Claude host, and at least one is given. */
export function isClaudeRedirect(redirectUris: unknown): boolean {
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) return false;
  return redirectUris.every((uri) => {
    if (typeof uri !== 'string') return false;
    try {
      const url = new URL(uri);
      return url.protocol === 'https:' && ALLOWED_HOSTS.has(url.hostname);
    } catch {
      return false;
    }
  });
}

export function checkRegistration({
  clientMetadata,
}: ClientRegistrationCallbackOptions): ClientRegistrationCallbackResult | void {
  if (isClaudeRedirect(clientMetadata.redirect_uris)) return;
  return {
    code: 'invalid_redirect_uri',
    description: 'Only Claude can connect to this server.',
    status: 403,
  };
}
