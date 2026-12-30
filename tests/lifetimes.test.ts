// Sign-in must last while it is in use, not a fixed 30 days.
import { describe, expect, it } from 'vitest';
import { SIGN_IN_LIFETIMES } from '../src/lifetimes';
import { PROVIDER_OPTIONS } from '../src/provider-options';

describe('sign-in lifetimes', () => {
  it('moves the expiry forward on every refresh', () => {
    expect(SIGN_IN_LIFETIMES.refreshTokenIdleTTL).toBeGreaterThanOrEqual(30 * 24 * 60 * 60);
  });

  it('keeps Claude registered for good', () => {
    expect('clientRegistrationTTL' in SIGN_IN_LIFETIMES).toBe(true);
    expect(SIGN_IN_LIFETIMES.clientRegistrationTTL).toBeUndefined();
  });

  it('is wired into the OAuth provider', () => {
    for (const [key, value] of Object.entries(SIGN_IN_LIFETIMES)) {
      expect(key in PROVIDER_OPTIONS).toBe(true);
      expect((PROVIDER_OPTIONS as Record<string, unknown>)[key]).toBe(value);
    }
  });
});
