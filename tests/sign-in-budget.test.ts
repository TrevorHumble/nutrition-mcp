// The daily cap on sign-in attempts.
import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DAILY_SIGN_IN_ATTEMPTS, isSignInAttempt, secondsUntilReset } from '../src/sign-in-budget';

const ORIGIN = 'https://nutrition-mcp.test.workers.dev';

describe('isSignInAttempt', () => {
  it('counts registration and the Allow page', () => {
    expect(isSignInAttempt(new Request(`${ORIGIN}/register`, { method: 'POST' }))).toBe(true);
    expect(isSignInAttempt(new Request(`${ORIGIN}/authorize`))).toBe(true);
    expect(isSignInAttempt(new Request(`${ORIGIN}/authorize`, { method: 'POST' }))).toBe(true);
  });

  it('never counts the token refresh, /mcp, the callback or metadata', () => {
    expect(isSignInAttempt(new Request(`${ORIGIN}/token`, { method: 'POST' }))).toBe(false);
    expect(isSignInAttempt(new Request(`${ORIGIN}/mcp`, { method: 'POST' }))).toBe(false);
    expect(isSignInAttempt(new Request(`${ORIGIN}/callback?code=x`))).toBe(false);
    expect(isSignInAttempt(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`))).toBe(
      false
    );
  });
});

describe('SignInBudget', () => {
  it('allows the cap for a day, then refuses, then starts fresh the next day', async () => {
    const budget = env.SIGN_IN_BUDGET.getByName('budget-test');
    for (let i = 0; i < 3; i++) expect(await budget.take('2026-12-29', 3)).toBe(true);
    expect(await budget.take('2026-12-29', 3)).toBe(false);
    expect(await budget.take('2026-12-30', 3)).toBe(true);
  });

  it('keeps the cap well under the free plan write allowance', () => {
    // About 5 storage writes per attempt, plus 24 hourly refreshes, under 1,000.
    expect(DAILY_SIGN_IN_ATTEMPTS * 5 + 24).toBeLessThan(1000);
  });
});

describe('secondsUntilReset', () => {
  it('counts to the next midnight UTC', () => {
    expect(secondsUntilReset(new Date('2026-12-29T23:00:00Z'))).toBe(3600);
    expect(secondsUntilReset(new Date('2026-12-31T00:00:00Z'))).toBe(86400);
  });
});

describe('uncounted requests that write nothing', () => {
  it('serve nothing that could write', async () => {
    expect((await SELF.fetch(`${ORIGIN}/authorize`, { method: 'HEAD' })).status).toBe(404);
    expect((await SELF.fetch(`${ORIGIN}/authorize/`)).status).toBe(404);
    expect((await SELF.fetch(`${ORIGIN}/register`)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('Worker', () => {
  it('answers 429 once today is used up, and still serves the token endpoint', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const all = env.SIGN_IN_BUDGET.getByName('all');
    while (await all.take(today, DAILY_SIGN_IN_ATTEMPTS)) {
      // Use up today's attempts.
    }

    const refused = await SELF.fetch(`${ORIGIN}/authorize`);
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain('after midnight UTC');
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);

    const token = await SELF.fetch(`${ORIGIN}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'x' }),
    });
    expect(token.status).not.toBe(429);
  });
});
