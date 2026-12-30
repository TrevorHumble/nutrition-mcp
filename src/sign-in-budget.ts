// A daily cap on sign-in attempts, so strangers cannot use up the free
// plan's 1,000 storage writes a day. Each attempt writes to the sign-in store;
// Claude's hourly refresh of the owner's sign-in also writes there and is never
// counted, so the owner's connection continues however many attempts arrive.
// The count lives in a Durable Object, whose storage has its own free allowance.
// The cap counts routes, so it holds only while /token writes nothing for strangers.
// Turning on client metadata documents, enterprise-managed authorization or a
// finite clientRegistrationTTL opens a write there: grow this guard with the option.
import { DurableObject } from 'cloudflare:workers';

/** Sign-in attempts allowed per UTC day, about 5 storage writes each. */
export const DAILY_SIGN_IN_ATTEMPTS = 100;

/** Requests that start or continue a sign-in, before anyone is known. */
export function isSignInAttempt(request: Request): boolean {
  const { pathname } = new URL(request.url);
  if (pathname === '/register') return request.method === 'POST';
  if (pathname === '/authorize') return request.method === 'GET' || request.method === 'POST';
  return false;
}

export class SignInBudget extends DurableObject {
  /** Counts one attempt for today; false once today's cap is reached. */
  async take(today: string, limit: number): Promise<boolean> {
    const used = (await this.ctx.storage.get<number>(today)) ?? 0;
    if (used >= limit) return false;
    if (used === 0) {
      // A new day: drop earlier days' counts.
      const old = await this.ctx.storage.list({ end: today });
      if (old.size > 0) await this.ctx.storage.delete([...old.keys()]);
    }
    await this.ctx.storage.put(today, used + 1);
    return true;
  }
}

/** True when this attempt fits under today's cap. */
export async function takeSignInAttempt(
  budget: DurableObjectNamespace<SignInBudget>,
  now = new Date()
): Promise<boolean> {
  const today = now.toISOString().slice(0, 10);
  return budget.getByName('all').take(today, DAILY_SIGN_IN_ATTEMPTS);
}

/** Seconds until the count resets at 00:00 UTC. */
export function secondsUntilReset(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export function tooManyAttempts(now = new Date()): Response {
  return new Response('Too many sign-in attempts today. Try again after midnight UTC.', {
    status: 429,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': String(secondsUntilReset(now)),
    },
  });
}
