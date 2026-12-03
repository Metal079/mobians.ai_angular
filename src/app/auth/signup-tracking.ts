import type { AuthExchangeResponse } from '../stable-diffusion.service';

export interface SignupTrackingWindow {
  gtag?: (...args: unknown[]) => void;
  location: Pick<Location, 'origin' | 'pathname'>;
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

/** localStorage: the account created in this browser that has not queued a video yet. */
const NEW_ACCOUNT_KEY = 'new-account-awaiting-first-video';
/** A video counts as the new account's first only this long after sign-up. */
const FIRST_VIDEO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function defaultBrowser(): SignupTrackingWindow | undefined {
  return typeof window === 'undefined' ? undefined : window as SignupTrackingWindow;
}

/** Restore the page context once Angular has removed the OAuth callback query. */
export function updateAnalyticsPageLocation(): void {
  const browser = defaultBrowser();
  try {
    browser?.gtag?.('set', 'page_location', browser.location.origin + browser.location.pathname);
  } catch {
    // A blocked analytics tag must not interrupt navigation.
  }
}

/** Records backend-confirmed account creation, never login attempts or repeat logins. */
export class CompletedSignupTracker {
  private readonly recordedUsers = new Set<string>();

  constructor(private readonly browser: SignupTrackingWindow | undefined = defaultBrowser()) {}

  record(response: AuthExchangeResponse, provider: 'google' | 'discord', link: boolean): void {
    if (link || response.status !== 'success' || response.is_new_user !== true ||
        !response.user_id || !response.token || !this.browser?.gtag) return;

    const userId = String(response.user_id);
    if (this.recordedUsers.has(userId)) return;
    this.recordedUsers.add(userId);

    // OAuth query strings can contain authorization codes. Never include them,
    // account IDs, tokens, names, or email addresses in analytics events.
    const pageLocation = this.browser.location.origin + this.browser.location.pathname;
    const events: [string, Record<string, unknown>][] = [
      ['sign_up', { send_to: 'G-NQ1MYQTHLM', method: provider, page_location: pageLocation }],
      ['conversion', { send_to: 'AW-18585020552/rieICOCy2bsdEIjRg55F', page_location: pageLocation }]
    ];
    for (const [event, parameters] of events) {
      try {
        this.browser.gtag('event', event, parameters);
      } catch {
        // Analytics failures must never interrupt a successful login.
      }
    }

    // Remembered so recordFirstVideo() can tell this account's first video from anyone else's.
    try {
      this.browser.localStorage?.setItem(NEW_ACCOUNT_KEY, JSON.stringify({ userId, signedUpAt: Date.now() }));
    } catch {
      // Storage can be full or blocked; the sign-up itself is already recorded.
    }
  }
}

/**
 * Records the first video queued by an account that was created in this browser within the last week.
 *
 * Google Ads counts the `first_video` Analytics event as its "First video (new account)" conversion
 * and bids on it: making a video in the first week is the earliest action that predicts a purchase,
 * and unlike a purchase it is something only new visitors do. Call this after every accepted video
 * job; it sends at most one event per new account and nothing for anyone else.
 */
export function recordFirstVideo(
  userId: string | null,
  browser: SignupTrackingWindow | undefined = defaultBrowser(),
  now: number = Date.now()
): void {
  try {
    const storage = browser?.localStorage;
    const stored = storage?.getItem(NEW_ACCOUNT_KEY);
    if (!storage || !stored) return;

    const account = JSON.parse(stored) as { userId?: unknown; signedUpAt?: unknown } | null;
    const age = now - Number(account?.signedUpAt);
    if (!(age >= 0 && age <= FIRST_VIDEO_WINDOW_MS)) {
      storage.removeItem(NEW_ACCOUNT_KEY);
      return;
    }
    // Someone else is signed in here now; the new account may still come back within the week.
    if (!userId || account?.userId !== userId) return;

    storage.removeItem(NEW_ACCOUNT_KEY);
    // No account id, prompt or video details: the event's name is all Google needs.
    browser.gtag?.('event', 'first_video', { send_to: 'G-NQ1MYQTHLM' });
  } catch {
    // Blocked storage or a blocked analytics tag must never interrupt video generation.
  }
}
