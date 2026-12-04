import { ChangeDetectorRef, signal, WritableSignal } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { BehaviorSubject, Subject } from 'rxjs';
import { NotificationService } from '../notification.service';
import { SharedService } from '../shared.service';
import { AccountCtaService } from './account-cta.service';
import { AuthOutcome, AuthService, UserCredits } from './auth.service';
import { ProfileMenuComponent } from './profile-menu.component';

describe('ProfileMenuComponent', () => {
  let credits: BehaviorSubject<UserCredits | null>;
  let auth: jasmine.SpyObj<AuthService>;
  let cdr: jasmine.SpyObj<ChangeDetectorRef>;
  let notifications: jasmine.SpyObj<NotificationService>;
  let calls: string[];
  let generationStarted: Subject<void>;
  let user: BehaviorSubject<any>;
  let authOutcome: WritableSignal<AuthOutcome | null>;
  const SIGNED_IN = { user_id: 'user-1' };

  /**
   * A panel for someone whose saved sign-in is `savedSignIn` (null: a visitor with no account), on a wide
   * screen unless `onPhone`: the test browser's own window is narrow, so the width is always stated.
   */
  function create(savedSignIn: any = null, onPhone = false): ProfileMenuComponent {
    user.next(savedSignIn);
    auth.isLoggedIn.and.returnValue(!!savedSignIn);
    const shared = jasmine.createSpyObj<SharedService>('SharedService', ['getUserData', 'getGenerationStarted']);
    shared.getUserData.and.returnValue(user.asObservable());
    shared.getGenerationStarted.and.returnValue(generationStarted.asObservable());
    const messages = jasmine.createSpyObj<MessageService>('MessageService', ['add']);
    const accountCta = jasmine.createSpyObj<AccountCtaService>('AccountCtaService', ['requestCreditPurchase']);
    const component = TestBed.runInInjectionContext(() => new ProfileMenuComponent(shared, auth, messages, accountCta, cdr));
    spyOn(component, 'isPhoneWidth').and.returnValue(onPhone);
    return component;
  }

  beforeEach(() => {
    calls = [];
    generationStarted = new Subject<void>();
    user = new BehaviorSubject<any>(null);
    authOutcome = signal<AuthOutcome | null>(null);
    credits = new BehaviorSubject<UserCredits | null>({ credits: 100, canClaimDailyBonus: false, dailyBonusStreak: 0 });
    auth = jasmine.createSpyObj<AuthService>('AuthService', ['isLoggedIn', 'refreshCredits', 'claimDailyBonus', 'logout']);
    Object.defineProperty(auth, 'credits$', { value: credits.asObservable() });
    Object.defineProperty(auth, 'authOutcome', { value: authOutcome });
    auth.isLoggedIn.and.returnValue(false);
    auth.logout.and.callFake(() => { calls.push('logout'); });
    cdr = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['markForCheck']);
    notifications = jasmine.createSpyObj<NotificationService>('NotificationService', ['detachFromAccount']);
    notifications.detachFromAccount.and.callFake(async () => { calls.push('detach'); });
    TestBed.configureTestingModule({ providers: [{ provide: NotificationService, useValue: notifications }] });
  });

  it('marks the minimized credit badge for refresh when the shared balance changes', fakeAsync(() => {
    const component = create();

    component.ngOnInit();
    tick();
    cdr.markForCheck.calls.reset();

    credits.next({ credits: 200, canClaimDailyBonus: false, dailyBonusStreak: 0 });
    tick();

    expect(component.credits).toBe(200);
    expect(cdr.markForCheck).toHaveBeenCalled();
    component.ngOnDestroy();
  }));

  it('starts as the small pill for someone signed in, and open for a visitor', fakeAsync(() => {
    const member = create(SIGNED_IN);
    member.ngOnInit();
    expect(member.isMinimized).toBeTrue();                 // at once: no open-then-shrink on arrival
    tick();
    expect(member.isMinimized).toBeTrue();
    member.toggleMinimize();                               // their own tap opens it...
    user.next({ ...SIGNED_IN, credits: 5 });               // ...and later account updates leave it open
    tick();
    expect(member.isMinimized).toBeFalse();
    member.ngOnDestroy();

    const visitor = create();
    visitor.ngOnInit();
    tick();
    expect(visitor.isMinimized).toBeFalse();               // the sign-up offer stays in view
    user.next(SIGNED_IN);                                  // they sign in
    tick();
    expect(visitor.isMinimized).toBeTrue();
    expect(visitor.isLoggedIn).toBeTrue();
    visitor.ngOnDestroy();
  }));

  it('opens again when the saved sign-in turns out to have expired, unless the person had set it themselves', fakeAsync(() => {
    const expired = create(SIGNED_IN);
    expired.ngOnInit();
    tick();
    user.next(null);
    tick();
    expect(expired.isMinimized).toBeFalse();
    expired.ngOnDestroy();

    const chosen = create(SIGNED_IN);
    chosen.ngOnInit();
    tick();
    chosen.toggleMinimize();                               // opened by hand
    chosen.toggleMinimize();                               // and closed by hand
    user.next(null);
    tick();
    expect(chosen.isMinimized).toBeTrue();
    chosen.ngOnDestroy();
  }));

  it('leaves a page that starts with the pill as it is', fakeAsync(() => {
    const visitor = create();
    visitor.startMinimized = true;                         // the Video and Characters pages
    visitor.ngOnInit();
    tick();
    expect(visitor.isMinimized).toBeTrue();
    user.next(SIGNED_IN);
    tick();
    user.next(null);
    tick();
    expect(visitor.isMinimized).toBeTrue();
    visitor.ngOnDestroy();
  }));

  it('opens for the answer to "Connect & claim" even though the person is signed in', fakeAsync(() => {
    const answer = (status: string) => ({ provider: 'discord', userId: 'user-1', isNewUser: false, linked: true,
      response: { discord_reward: { status } } } as AuthOutcome);

    const returning = create(SIGNED_IN);                   // the page reloads on the way back from Discord
    returning.ngOnInit();
    tick();
    expect(returning.isMinimized).toBeTrue();
    authOutcome.set(answer('not_member'));
    TestBed.tick();
    expect(returning.isMinimized).toBeFalse();
    returning.ngOnDestroy();

    const alreadyKnown = create(SIGNED_IN);                // the answer is in before the panel exists
    alreadyKnown.ngOnInit();
    tick();
    expect(alreadyKnown.isMinimized).toBeFalse();
    alreadyKnown.ngOnDestroy();

    authOutcome.set(answer('already_claimed'));            // nothing to read in the card: the pill as usual
    const nothingToSay = create(SIGNED_IN);
    nothingToSay.ngOnInit();
    tick();
    TestBed.tick();
    expect(nothingToSay.isMinimized).toBeTrue();
    nothingToSay.ngOnDestroy();
  }));

  it('makes room on a phone when a generation starts, and leaves a wide screen alone', () => {
    const phone = create(null, true);
    phone.ngOnInit();
    expect(phone.isMinimized).toBeTrue();                  // a visitor on a phone starts with the one-line sign-up bar
    phone.toggleMinimize();                                // and opens the full panel from its arrow
    expect(phone.isMinimized).toBeFalse();
    cdr.markForCheck.calls.reset();
    expect(phone.showSignupBar).toBeTrue();
    generationStarted.next();
    expect(phone.isMinimized).toBeTrue();
    expect(phone.showSignupBar).toBeFalse();               // the small pill from here on, clear of the prompt and results
    expect(cdr.markForCheck).toHaveBeenCalled();
    phone.toggleMinimize();                                // the person reopens it from the pill
    expect(phone.isMinimized).toBeFalse();
    phone.ngOnDestroy();
    generationStarted.next();                              // no longer listening once destroyed
    expect(phone.isMinimized).toBeFalse();

    const desktop = create();
    desktop.ngOnInit();
    generationStarted.next();
    expect(desktop.isMinimized).toBeFalse();
    desktop.ngOnDestroy();
  });

  describe('the one-line sign-up bar for a visitor on a phone', () => {
    it('is how the panel starts there, and leads to sign-in or to the full panel', () => {
      const phone = create(null, true);
      const sources: string[] = [];
      phone.loginRequest.subscribe(source => sources.push(source));
      phone.ngOnInit();
      expect(phone.isMinimized).toBeTrue();
      expect(phone.showSignupBar).toBeTrue();
      phone.login('panel-bar');                              // the offer itself
      expect(sources).toEqual(['panel-bar']);
      phone.toggleMinimize();                                // its arrow: the full panel, with its own Login button
      expect(phone.isMinimized).toBeFalse();
      phone.login();
      expect(sources).toEqual(['panel-bar', 'panel']);
      phone.ngOnDestroy();
    });

    it('is not used on a wide screen, nor for someone signed in', fakeAsync(() => {
      const desktop = create();
      desktop.ngOnInit();
      expect(desktop.isMinimized).toBeFalse();               // the open panel has room there
      expect(desktop.showSignupBar).toBeFalse();
      desktop.ngOnDestroy();

      const member = create(SIGNED_IN, true);
      member.ngOnInit();
      tick();
      expect(member.isMinimized).toBeTrue();                 // the credits pill, as on any screen
      expect(member.showSignupBar).toBeFalse();
      member.ngOnDestroy();
    }));

    it('comes back when someone signs out on a phone', fakeAsync(() => {
      const phone = create(SIGNED_IN, true);
      phone.ngOnInit();
      tick();
      user.next(null);
      tick();
      expect(phone.isLoggedIn).toBeFalse();
      expect(phone.isMinimized).toBeTrue();
      expect(phone.showSignupBar).toBeTrue();
      phone.ngOnDestroy();
    }));
  });

  it('detaches this device from the account before signing out', async () => {
    const component = create();
    component.justClaimedDaily = true;
    await component.logout();
    expect(calls).toEqual(['detach', 'logout']);
    expect(component.justClaimedDaily).toBeFalse();
  });

  it('offers a streak reminder only after a successful daily claim', async () => {
    const component = create();
    auth.claimDailyBonus.and.resolveTo({ success: false, message: 'Already claimed' });
    await component.claimDaily();
    expect(component.justClaimedDaily).toBeFalse();
    auth.claimDailyBonus.and.resolveTo({ success: true, message: 'ok', newBalance: 130, streak: 1, creditsAwarded: 30 });
    await component.claimDaily();
    expect(component.justClaimedDaily).toBeTrue();
  });
});
