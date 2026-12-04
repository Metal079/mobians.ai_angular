import { ChangeDetectorRef, Component, OnInit, OnDestroy, Output, EventEmitter, Input, effect, inject, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { asyncScheduler, observeOn, Subscription } from 'rxjs';
import { SharedService } from '../shared.service';
import { AuthService, UserCredits } from './auth.service';
import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { AccountCtaService } from './account-cta.service';
import { NotificationService } from '../notification.service';
import { NotificationSettingsComponent } from '../notifications/notification-settings.component';
import { DiscordRewardCardComponent } from './discord-reward-card.component';

@Component({
    selector: 'app-profile-menu',
    templateUrl: './profile-menu.component.html',
    styleUrls: ['./profile-menu.component.css'],
    standalone: true,
    imports: [CommonModule, RouterLink, ButtonModule, NotificationSettingsComponent, DiscordRewardCardComponent]
})
export class ProfileMenuComponent implements OnInit, OnDestroy {
  /** Asks for the sign-in dialog. The value says which control was used, so sign-ups can be traced to it. */
  @Output() loginRequest = new EventEmitter<'panel' | 'panel-bar'>();
  private readonly notifications = inject(NotificationService);
  /** Set after a daily claim, to offer a reminder while the streak is on the person's mind. */
  justClaimedDaily = false;
  private startMinimizedApplied = false;
  @Input() set startMinimized(value: boolean) {
    if (value && !this.startMinimizedApplied) {
      this.isMinimized = true;
      this.startMinimizedApplied = true;
    }
  }
  
  isLoggedIn = false;
  hasDiscord = false;
  hasGoogle = false;
  isAdmin = false;
  isMinimized = false;
  /** The panel is small because the person is signed in (not by their own tap, the page, or a generation). */
  private collapsedForSignIn = false;
  /** A generation has started on this phone since the page opened; see showSignupBar. */
  private madeRoomForGeneration = false;
  userName: string | null = null;
  credits = 0;
  canClaimDailyBonus = false;
  dailyStreak = 0;
  nextDailyBonusFromServer: number | null = null;
  claimingBonus = false;
  /** The Discord join reward is still on offer: its card then covers connecting Discord, so the plain link button is not shown too. */
  discordRewardOffered = false;

  // Daily bonus configuration
  private readonly DAILY_BASE = 30;
  private readonly DAILY_INCREMENT = 10;
  private readonly DAILY_CAP = 50;

  private subscriptions: Subscription[] = [];

  // Responsive panel styles
  panelStyles = {
    padding: '.85rem',
    borderRadius: '.75rem'
  };

  constructor(
    private shared: SharedService, 
    private auth: AuthService,
    private messageService: MessageService,
    private accountCtaService: AccountCtaService,
    private cdr: ChangeDetectorRef
  ) {}

  /**
   * Coming back from "Connect & claim", the answer (credits added, or "we couldn't see you in the server")
   * is in the Discord card inside this panel, so the panel opens for it even though the person is signed in.
   */
  private readonly showDiscordRewardAnswer = effect(() => {
    if (this.hasDiscordRewardAnswer()) {
      untracked(() => {
        this.isMinimized = false;
        this.collapsedForSignIn = false;
        this.cdr.markForCheck();
      });
    }
  });

  ngOnInit() {
    // Known at once for a returning visitor (the saved sign-in), so the panel does not open and then shrink.
    this.followSignIn(!!this.auth.isLoggedIn());
    // A visitor on a phone starts with the one-line sign-up bar (see showSignupBar): open, this panel
    // covered the prompt box and the Generate button, the first things a new visitor needs.
    if (!this.isLoggedIn && !this.isMinimized && this.isPhoneWidth()) this.isMinimized = true;

    // Subscribe to user data changes
    const userSub = this.shared.getUserData().pipe(observeOn(asyncScheduler)).subscribe(user => {
      this.followSignIn(!!user && (!!user.discord_user_id || !!user.google_user_id || !!user.user_id));
      this.hasDiscord = !!user?.discord_user_id;
      this.hasGoogle = !!user?.google_user_id;
      this.isAdmin = !!user?.has_required_role;
      this.userName = user?.display_name || user?.username || null;
      this.cdr.markForCheck();
    });
    this.subscriptions.push(userSub);

    // Subscribe to credits changes
    const creditsSub = this.auth.credits$.pipe(observeOn(asyncScheduler)).subscribe(creditsData => {
      if (creditsData) {
        this.credits = creditsData.credits;
        this.canClaimDailyBonus = this.coerceBoolean(creditsData.canClaimDailyBonus);
        this.dailyStreak = Math.max(creditsData.dailyBonusStreak || 0, 0);
        this.nextDailyBonusFromServer = this.normalizeServerBonus(creditsData.nextDailyBonus);
        this.discordRewardOffered = !!creditsData.discordJoinReward && !creditsData.discordJoinReward.claimed;
      } else {
        this.discordRewardOffered = false;
        this.credits = 0;
        this.canClaimDailyBonus = false;
        this.dailyStreak = 0;
        this.nextDailyBonusFromServer = null;
      }
      this.cdr.markForCheck();
    });
    this.subscriptions.push(creditsSub);

    // On a phone this panel floats over the lower part of the picture area, where the queue status, the
    // sign-up card and then the results appear. Make room when a generation starts; the pill reopens it.
    this.subscriptions.push(this.shared.getGenerationStarted().subscribe(() => {
      if (!this.isPhoneWidth()) return;
      // From here the visitor is busy with their picture: the sign-up bar gives way to the small pill too
      // (the wait screen and the results carry their own sign-up prompt).
      this.madeRoomForGeneration = true;
      this.isMinimized = true;
      this.cdr.markForCheck();
    }));

    // Refresh credits on init if logged in
    if (this.auth.isLoggedIn()) {
      setTimeout(() => {
        void this.auth.refreshCredits();
      }, 0);
    }
  }

  ngOnDestroy() {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  get nextDailyBonus(): number {
    return this.nextDailyBonusFromServer ?? this.calculateDailyBonus(this.dailyStreak);
  }

  async claimDaily() {
    if (this.claimingBonus) return;
    
    const creditsBefore = this.credits;
    this.claimingBonus = true;
    try {
      const result = await this.auth.claimDailyBonus();
      if (result.success) {
        const streakAfterClaim = result.streak ?? this.dailyStreak;
        const claimedAmount = result.creditsAwarded !== undefined
          ? result.creditsAwarded
          : result.newBalance !== undefined
            ? Math.max(result.newBalance - creditsBefore, 0)
            : this.calculateClaimedBonusFromStreak(streakAfterClaim);
        const balanceText = result.newBalance !== undefined ? ` New balance: ${result.newBalance}` : '';

        this.dailyStreak = streakAfterClaim ?? 0;
        this.credits = result.newBalance ?? this.credits;
        this.justClaimedDaily = true;

        this.messageService.add({
          severity: 'success',
          summary: 'Daily Bonus!',
          detail: `+${claimedAmount} credits!${balanceText}`,
          life: 3000
        });
        // Hide the claim button immediately after a successful claim
        this.canClaimDailyBonus = false;
      } else {
        this.messageService.add({
          severity: 'warn',
          summary: 'Already Claimed',
          detail: result.message,
          life: 3000
        });
        // Prevent the button from showing again if already claimed today
        this.canClaimDailyBonus = false;
      }
      // Refresh credits state to stay in sync with the server
      this.auth.refreshCredits();
    } catch (err) {
      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Failed to claim daily bonus',
        life: 3000
      });
    } finally {
      this.claimingBonus = false;
    }
  }

  login(source: 'panel' | 'panel-bar' = 'panel') {
    this.loginRequest.emit(source);
  }

  /**
   * Signed out on a phone, the collapsed panel is a one-line sign-up offer ("200 free credits · Sign up")
   * instead of the bare account icon: the offer stays in view without covering the page. Its arrow
   * opens the full panel. Once a generation starts it shrinks to the icon like any collapsed panel,
   * out of the way of the prompt and the results. Wider screens keep the open panel, which has room there.
   */
  get showSignupBar(): boolean {
    return !this.isLoggedIn && this.isPhoneWidth() && !this.madeRoomForGeneration;
  }

  toggleMinimize() {
    this.isMinimized = !this.isMinimized;
    this.collapsedForSignIn = false;       // the person's own choice stands from here on
  }

  /**
   * Signed in, the panel starts as the small pill (credits, and a dot when the daily bonus is waiting): it
   * covers the page, most of all on a phone. Signed out it stays open, because it is the sign-up offer.
   */
  private followSignIn(signedIn: boolean): void {
    const was = this.isLoggedIn;
    this.isLoggedIn = signedIn;
    if (signedIn && !was && !this.isMinimized && !this.hasDiscordRewardAnswer()) {
      this.isMinimized = true;
      this.collapsedForSignIn = true;
    } else if (!signedIn && was && this.collapsedForSignIn) {
      // Signed out again (or the saved sign-in had expired): the offer returns, as the one-line bar on a phone.
      this.isMinimized = this.isPhoneWidth();
      this.collapsedForSignIn = false;
    }
  }

  private hasDiscordRewardAnswer(): boolean {
    const status = this.auth.authOutcome()?.response?.['discord_reward']?.status;
    return status === 'granted' || status === 'not_member';
  }

  /** Narrow enough that the panel sits on top of the page's single column (its own method so tests can decide). */
  isPhoneWidth(): boolean {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;
  }

  link(provider: 'google' | 'discord') {
    this.auth.startLink(provider);
  }

  openPurchaseDialog() {
    this.accountCtaService.requestCreditPurchase({
      reason: 'profile-menu',
      currentCredits: this.credits,
      message: 'Choose a credit pack for priority queue, and upscaling.'
    });
  }
  
  async logout() {
    // While the session still exists: this device stops receiving the account's notifications.
    await this.notifications.detachFromAccount();
    this.justClaimedDaily = false;
    this.auth.logout();
  }

  private calculateDailyBonus(streak: number | null | undefined): number {
    const safeStreak = Math.max(streak || 0, 0);
    return Math.min(
      this.DAILY_BASE + safeStreak * this.DAILY_INCREMENT,
      this.DAILY_CAP
    );
  }

  private calculateClaimedBonusFromStreak(streak: number | null | undefined): number {
    if (streak === null || streak === undefined) {
      return this.calculateDailyBonus(this.dailyStreak);
    }
    const previousStreak = Math.max(streak - 1, 0);
    return this.calculateDailyBonus(previousStreak);
  }

  private normalizeServerBonus(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }
    return Math.round(value);
  }

  private coerceBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number') {
      return value > 0;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      return normalized === 'true' || normalized === '1';
    }
    return !!value;
  }
}
