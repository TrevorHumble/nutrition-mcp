// The Worker entry: sign-in around the MCP server.
// The OAuth library serves /mcp (with a token only), /token, /register and the
// /.well-known metadata. The GitHub handler serves /authorize and /callback.
// The settings live in provider-options.ts. Sign-in attempts pass a daily cap
// first (sign-in-budget.ts).
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { PROVIDER_OPTIONS } from './provider-options';
import { isSignInAttempt, takeSignInAttempt, tooManyAttempts } from './sign-in-budget';

export { FoodLog } from './log/food-log';
export { SignInBudget } from './sign-in-budget';

const provider = new OAuthProvider(PROVIDER_OPTIONS);

export default {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext): Promise<Response> {
    if (isSignInAttempt(request) && !(await takeSignInAttempt(env.SIGN_IN_BUDGET))) {
      return tooManyAttempts();
    }
    // The provider adds OAUTH_PROVIDER to env itself before it calls the handlers.
    return provider.fetch(request, env as unknown as Parameters<typeof provider.fetch>[1], ctx);
  },
} satisfies ExportedHandler<Cloudflare.Env>;
