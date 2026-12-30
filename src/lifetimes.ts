// How long a sign-in lasts. The library's defaults would end every sign-in
// 30 days after it starts, however often Claude uses it, and drop Claude's
// registration after 90 days. Sign-in should last as long as it is in use.

const DAY = 24 * 60 * 60;

export const SIGN_IN_LIFETIMES = {
  /** A new grant lasts 90 days... */
  refreshTokenTTL: 90 * DAY,
  /** ...and each refresh moves that 90 days forward, so steady use never expires. */
  refreshTokenIdleTTL: 90 * DAY,
  /** Claude's registration never expires; only Claude may register (src/registration.ts). */
  clientRegistrationTTL: undefined,
} as const;
