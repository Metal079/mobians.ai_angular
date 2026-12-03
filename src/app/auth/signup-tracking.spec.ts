import { CompletedSignupTracker, recordFirstVideo, SignupTrackingWindow } from './signup-tracking';
import { AuthExchangeResponse } from '../stable-diffusion.service';

describe('CompletedSignupTracker', () => {
  let tag: jasmine.Spy;
  let browser: SignupTrackingWindow;
  let tracker: CompletedSignupTracker;
  const signup: AuthExchangeResponse = {
    status: 'success', is_new_user: true, user_id: 'private-account', token: 'private-token',
    email: 'private@example.test'
  };

  beforeEach(() => {
    tag = jasmine.createSpy('gtag');
    browser = { gtag: tag, location: new URL('https://mobians.ai/auth/callback?code=private-code') };
    tracker = new CompletedSignupTracker(browser);
  });

  for (const provider of ['google', 'discord'] as const) {
    it(`records a confirmed ${provider} signup once without personal data`, () => {
      tracker.record(signup, provider, false);
      tracker.record(signup, provider, false);
      expect(tag.calls.allArgs()).toEqual([
        ['event', 'sign_up', { send_to: 'G-NQ1MYQTHLM', method: provider, page_location: 'https://mobians.ai/auth/callback' }],
        ['event', 'conversion', { send_to: 'AW-18585020552/rieICOCy2bsdEIjRg55F', page_location: 'https://mobians.ai/auth/callback' }]
      ]);
      expect(JSON.stringify(tag.calls.allArgs())).not.toContain('private');
    });
  }

  it('ignores returning users, linking, incomplete responses and failed exchanges', () => {
    tracker.record({ ...signup, is_new_user: false }, 'google', false);
    tracker.record({ ...signup, is_new_user: undefined }, 'google', false);
    tracker.record(signup, 'discord', true);
    tracker.record({ ...signup, token: undefined }, 'google', false);
    tracker.record({ ...signup, user_id: undefined }, 'google', false);
    tracker.record({ ...signup, status: 'error' }, 'google', false);
    expect(tag).not.toHaveBeenCalled();
  });

  it('never throws when analytics is missing or blocked', () => {
    browser.gtag = undefined;
    expect(() => tracker.record(signup, 'google', false)).not.toThrow();
    browser.gtag = tag;
    tag.and.throwError('blocked');
    expect(() => tracker.record(signup, 'google', false)).not.toThrow();
  });

  it('can record another new account in the same browser session', () => {
    tracker.record(signup, 'google', false);
    tracker.record({ ...signup, user_id: 'another-account' }, 'discord', false);
    expect(tag).toHaveBeenCalledTimes(4);
  });
});

describe('recordFirstVideo', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const KEY = 'new-account-awaiting-first-video';
  let tag: jasmine.Spy;
  let stored: Map<string, string>;
  let browser: SignupTrackingWindow;
  const signup: AuthExchangeResponse = { status: 'success', is_new_user: true, user_id: 'private-account', token: 'private-token' };
  const firstVideo = ['event', 'first_video', { send_to: 'G-NQ1MYQTHLM' }];
  const videoEvents = () => tag.calls.allArgs().filter(args => args[1] === 'first_video');

  beforeEach(() => {
    tag = jasmine.createSpy('gtag');
    stored = new Map();
    browser = {
      gtag: tag, location: new URL('https://mobians.ai/video'),
      localStorage: {
        getItem: key => stored.get(key) ?? null,
        setItem: (key, value) => void stored.set(key, value),
        removeItem: key => void stored.delete(key)
      }
    };
  });

  it('reports the first video of an account created in this browser, once and without personal data', () => {
    new CompletedSignupTracker(browser).record(signup, 'google', false);
    recordFirstVideo('private-account', browser);
    recordFirstVideo('private-account', browser);
    expect(videoEvents()).toEqual([firstVideo]);
    expect(JSON.stringify(videoEvents())).not.toContain('private');
    expect(stored.has(KEY)).toBeFalse();
  });

  it('reports nothing for accounts that were not created here', () => {
    recordFirstVideo('old-account', browser);                                   // signed up long ago or elsewhere
    new CompletedSignupTracker(browser).record({ ...signup, is_new_user: false }, 'google', false);
    recordFirstVideo('private-account', browser);                               // a returning login is not a sign-up
    expect(videoEvents()).toEqual([]);
  });

  it('waits for the new account when someone else makes a video in the same browser', () => {
    new CompletedSignupTracker(browser).record(signup, 'google', false);
    recordFirstVideo('old-account', browser);
    recordFirstVideo(null, browser);
    expect(videoEvents()).toEqual([]);
    recordFirstVideo('private-account', browser);
    expect(videoEvents()).toEqual([firstVideo]);
  });

  it('counts a video up to a week after sign-up and forgets the account after that', () => {
    const signedUpAt = 1_000_000;
    stored.set(KEY, JSON.stringify({ userId: 'a', signedUpAt }));
    recordFirstVideo('a', browser, signedUpAt + 7 * DAY);
    expect(videoEvents()).toEqual([firstVideo]);

    stored.set(KEY, JSON.stringify({ userId: 'b', signedUpAt }));
    recordFirstVideo('b', browser, signedUpAt + 7 * DAY + 1);
    expect(videoEvents()).toEqual([firstVideo]);
    expect(stored.has(KEY)).toBeFalse();
  });

  it('never throws when storage or analytics is missing, broken or blocked', () => {
    stored.set(KEY, 'not json');
    expect(() => recordFirstVideo('a', browser)).not.toThrow();
    stored.set(KEY, JSON.stringify({ userId: 'a', signedUpAt: Date.now() }));
    tag.and.throwError('blocked');
    expect(() => recordFirstVideo('a', browser)).not.toThrow();
    expect(() => recordFirstVideo('a', { location: browser.location })).not.toThrow();
    expect(() => recordFirstVideo('a', undefined)).not.toThrow();
    const blocked = { location: browser.location, gtag: tag } as SignupTrackingWindow;
    Object.defineProperty(blocked, 'localStorage', { get: () => { throw new Error('SecurityError'); } });
    expect(() => recordFirstVideo('a', blocked)).not.toThrow();
    expect(() => new CompletedSignupTracker(blocked).record(signup, 'google', false)).not.toThrow();
  });
});
