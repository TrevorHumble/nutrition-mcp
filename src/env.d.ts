// The Worker's bindings, vars and secrets, matching wrangler.jsonc.
declare namespace Cloudflare {
  interface Env {
    OAUTH_KV: KVNamespace;
    SIGN_IN_BUDGET: DurableObjectNamespace<import('./sign-in-budget').SignInBudget>;
    FOOD_LOG: DurableObjectNamespace<import('./log/food-log').FoodLog>;
    OWNER_TIME_ZONE: string;
    DAY_STARTS_AT_HOUR: string;
    MCP_RESOURCE: string;
    ALLOWED_GITHUB_ID: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    COOKIE_ENCRYPTION_KEY: string;
    USDA_API_KEY: string;
  }
}
