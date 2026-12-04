import { Component, DestroyRef, ViewChild, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { AspectRatio } from 'src/_shared/aspect-ratio.interface';
import { ImageModalComponent } from '../home/image-modal/image-modal.component';

import { SharedService } from 'src/app/shared.service';
import { MessageModule } from 'primeng/message';
import { ImageGridComponent } from './image-grid/image-grid.component';
import { OptionsComponent } from './options/options.component';
import { FaqComponent } from './faq/faq.component';
import { AprilFoolsService } from 'src/app/april-fools.service';
import { StableDiffusionService } from 'src/app/stable-diffusion.service';
import { AuthService } from 'src/app/auth/auth.service';
import { GenerationModeSwitchComponent } from '../generation-mode-switch/generation-mode-switch.component';
import { ImageEditorService } from '../image-editor/image-editor.service';
import { AccountCtaService } from '../auth/account-cta.service';
import { trackEvent } from '../analytics';
import { SignupNudgeComponent } from './image-grid/signup-nudge/signup-nudge.component';
import { DISCORD_INVITE_URL } from '../auth/discord-reward-card.component';

interface HeaderMessage {
  severity: 'success' | 'info' | 'warn' | 'error' | 'secondary' | 'contrast';
  summary: string;
  detail: string;
  linkText: string;
  linkUrl: string;
}

@Component({
    selector: 'app-home',
    templateUrl: './home.component.html',
    styleUrls: ['./home.component.css'],
    standalone: true,
    imports: [MessageModule, ImageModalComponent, ImageGridComponent, OptionsComponent, FaqComponent, GenerationModeSwitchComponent, SignupNudgeComponent]
})
export class HomeComponent {
  readonly imageEditor = inject(ImageEditorService);
  readonly editingError = signal('');
  private readonly accountCta = inject(AccountCtaService);
  private readonly destroyRef = inject(DestroyRef);
  private modeChange = 0;
  @ViewChild(ImageModalComponent) imageModal!: ImageModalComponent;

  title = 'The best Sonic OC generator';

  images: string[] = [];
  /**
   * Whether the grid is showing generated images. Read from the grid's own source: a finished job
   * publishes its images there and does not emit `imagesChange`, so `images` above stays empty.
   */
  readonly hasResults = toSignal(inject(SharedService).getImages().pipe(map(images => images.length > 0)), { initialValue: false });
  showLoading: boolean = false;
  aspectRatio: AspectRatio = {width: 512, height: 512, model: "test", aspectRatio: "square"};
  inpaintingEnabled: boolean = false;
  queuePosition?: number;
  queueStatusMessage?: string;
  inpaintMask?: string;
  etaSeconds?: number;
  /** Finished images could not be stored in history, so the grid offers Download for them. */
  historyRecoveryPending = false;
  showRatingButtons: boolean = false;
  ratingButtonsEligibility: boolean = false;
  private readonly credits = toSignal(inject(AuthService).credits$, { initialValue: null });
  /**
   * The banner above the page. The Discord invitation is for accounts that can still claim its reward
   * (the same rule as the Account panel's Discord card): the reward needs an account, so a visitor
   * without one is not told about it, and an account that has claimed it has nothing left to hear.
   */
  readonly headerMessage = computed<HeaderMessage[]>(() => {
    if (this.aprilFools.isAprilFools()) {
      return [{
        severity: 'error',
        summary: '🥚 EGGMAN EMPIRE TAKEOVER',
        detail: 'All generators have been commandeered by the Eggman Empire. Resistance is futile!',
        linkText: 'Join the resistance on Discord.',
        linkUrl: DISCORD_INVITE_URL,
      }];
    }
    const reward = this.credits()?.discordJoinReward;
    if (!reward || reward.claimed) return [];
    return [{
      severity: 'info',
      summary: 'Welcome to Mobians!',
      detail: `Join the community on Discord for ${reward.credits} free credits, plus more in our weekly events!`,
      linkText: 'Click here to join.',
      linkUrl: DISCORD_INVITE_URL,
    }];
  });
  loginInfo: any = null;

  constructor(
    private sharedService: SharedService,
    private aprilFools: AprilFoolsService,
    private sdService: StableDiffusionService,
    private authService: AuthService,
  ) { this.destroyRef.onDestroy(() => this.imageEditor.leaveImagePage()); }

  async chooseImageMode(mode: 'generate' | 'edit'): Promise<void> {
    const version = ++this.modeChange;
    this.editingError.set('');
    if (mode === 'generate') { this.imageEditor.showGenerator(); return; }
    if (!this.authService.isLoggedIn()) {
      this.accountCta.requestLogin({ reason:'generic', title:'Sign in to edit an image',
        message:'Start with a picture and describe your changes. The free queue is available after signing in.' });
      return;
    }
    if (!this.imageEditor.context()) {
      await this.imageEditor.refresh();
      if (this.destroyRef.destroyed || version !== this.modeChange) return;
      if (!this.imageEditor.available()) { this.editingError.set('Image editing is temporarily unavailable. Try again shortly.'); return; }
    }
    this.imageEditor.showInline({ image: this.sharedService.getReferenceImageValue() || undefined });
  }

  ngOnInit() {
    if (this.aprilFools.isAprilFools()) {
      this.title = "The Eggman Empire's Premier Roboticization Generator";
    }
    // Discord userdata check
    this.sharedService.getUserData().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(userData => {
      if (userData) {
        // If we dont have discordUserID, we need them to login again
        if (userData.discord_user_id) {
          this.loginInfo = userData;
          console.log('premium member!');
          this.onDiscordLoginSuccess(userData);
        }
      }
    });
  }

  // Example function after successful Discord login (no persistence)
  onDiscordLoginSuccess(userData: any) {
    // No localStorage persistence
  }

  onHeaderLinkClick(): void {
    trackEvent('discord_link_click', { placement: 'home_banner' });
  }

  onImagesChange(images: string[]) {
    this.images = images;
  }

  onShowLoadingChange(showLoading: boolean) {
    if (showLoading && !this.showLoading) this.sharedService.notifyGenerationStarted();
    this.showLoading = showLoading;
  }

  onAspectRatioChange(aspectRatio: AspectRatio) {
    this.aspectRatio = aspectRatio;
  }

  onInpaintingChange(inpaintingEnabled: boolean) {
    this.inpaintingEnabled = inpaintingEnabled;
  }

  onQueuePositionChange(queuePosition: number) {
    this.queuePosition = queuePosition;
  }

  onQueueStatusMessageChange(message: string | undefined) {
    this.queueStatusMessage = message;
  }

  onEtaChange(eta: number | undefined) {
    this.etaSeconds = eta;
  }

  onHistoryRecoveryChange(pending: boolean) {
    this.historyRecoveryPending = pending;
  }

  onInpaintMaskChange(inpaint_mask: string) {
    this.inpaintMask = inpaint_mask;
  }

  ratingButtonsEligibilityChange() {
    this.ratingButtonsEligibility = true;
  }

  onImageExpandedChange(imageExpanded: boolean) {
    if (imageExpanded && this.ratingButtonsEligibility) {
      this.showRatingButtons = true;
    }
    else {
      this.showRatingButtons = false;
    }
  }

  onImageModalOpenChange(open: boolean) {
    if (open) {
      const referenceImageUrl = this.sharedService.getReferenceImageValue()!.url;
      this.imageModal.openModal(referenceImageUrl!);
    }
  }

  onRingsToSubmit(rings: number): void {
    if (rings > 0 && this.authService.isLoggedIn()) {
      this.sdService.submitRings(rings).subscribe({
        error: (err) => console.warn('Failed to submit rings:', err),
      });
    }
  }
}
