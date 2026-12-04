import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { firstValueFrom, timeout } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { trackEvent } from '../../analytics';
import { AuthOutcome, AuthService } from '../../auth/auth.service';
import { ImageHistoryReaderService } from '../../image-history-reader.service';
import { STARTER_CHARACTERS, STARTER_PICTURE_SIZE, StarterCharacter, starterPicture, starterThumbnail } from '../../starter-characters';
import { VideoGenerationService } from '../../video-generation.service';
import { MotionSuggestionsComponent } from '../motion-suggestions.component';
import { MOTION_SUGGESTIONS, MotionSuggestion } from '../motion-suggestions';
import { VideoHandoffService } from '../video-handoff.service';

/**
 * The first thing a brand-new account sees: pick a picture, pick what happens, and a first video is
 * queued. Two taps, no typing.
 *
 * Why: a new account makes its first video within minutes of signing up or, in practice, never
 * (median 3.5 minutes; 2026-12-03). Most people who signed up from an advert did so before making
 * anything, came back to an empty page with 200 credits, and left: 16% made a video against 53% of
 * other new accounts. This step puts the video one button away, with ready-made pictures for
 * someone who has none of their own yet.
 *
 * It replaces a welcome dialog that only pointed at the video page. That one was shown to half of
 * new accounts from 2026-11-13 to compare the halves: 51% of those who saw it made a video against
 * 54% of those who did not, so it changed nothing and the test ended here.
 *
 * To judge this step, compare the share of new accounts with a `video_generation` row in
 * credit_transactions before and after the day this shipped (user_signup_attribution has the
 * sign-up date and whether the visitor came from an advert).
 */

/** Give the post-sign-in navigation time to finish before deciding where the visitor is. */
const SHOW_DELAY_MS = 800;
/** The video page's default length; its price is the one shown on the button. */
const FIRST_VIDEO_SECONDS = 5;
const CONFIG_TIMEOUT_MS = 6000;
const OWN_PICTURES_SHOWN = 4;
const OWN_DESCRIPTION_MAX_LENGTH = 1000;

/** The last button under "Choose what happens": the person describes the video in their own words. */
export const WRITE_YOUR_OWN: MotionSuggestion = { id: 'own', label: '✏️ Write your own', prompt: '', audio: '' };

export interface PictureChoice {
  id: string;
  label: string;
  thumbnailUrl: string;
  /** One of the visitor's own images, with its data. */
  own?: MobiansImage;
  starter?: StarterCharacter;
}

@Component({
  selector: 'app-first-video-dialog',
  templateUrl: './first-video-dialog.component.html',
  styleUrls: ['./first-video-dialog.component.css'],
  standalone: true,
  imports: [DialogModule, ButtonModule, MotionSuggestionsComponent]
})
export class FirstVideoDialogComponent implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly videoService = inject(VideoGenerationService);
  private readonly history = inject(ImageHistoryReaderService);
  private readonly handoff = inject(VideoHandoffService);
  private readonly credits = toSignal(this.auth.credits$, { initialValue: null });
  private handled: AuthOutcome | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private ownThumbnailUrls: string[] = [];
  /** Once the person picks an idea themselves, choosing another picture keeps it (if that picture offers it). */
  private motionPicked = false;
  private destroyed = false;

  readonly visible = signal(false);
  readonly pictures = signal<PictureChoice[]>([]);
  readonly selectedPicture = signal<PictureChoice | null>(null);
  readonly motion = signal<MotionSuggestion>(MOTION_SUGGESTIONS[0]);
  /** The ideas for the chosen picture: a starter's own idea first, then the general ones. */
  readonly ideas = computed<readonly MotionSuggestion[]>(() => {
    const signature = this.selectedPicture()?.starter?.signature;
    return signature ? [signature, ...MOTION_SUGGESTIONS] : MOTION_SUGGESTIONS;
  });
  /** The buttons shown: the ideas for this picture, then "Write your own". */
  readonly choices = computed<readonly MotionSuggestion[]>(() => [...this.ideas(), WRITE_YOUR_OWN]);
  /** "Write your own" is chosen: the description comes from `ownDescription`, not from an idea. */
  readonly writingOwn = signal(false);
  readonly ownDescription = signal('');
  readonly ownDescriptionMaxLength = OWN_DESCRIPTION_MAX_LENGTH;
  /** Credits for a video of the default length; null when it could not be read. */
  readonly price = signal<number | null>(null);
  readonly starting = signal(false);
  readonly problem = signal('');
  readonly seconds = FIRST_VIDEO_SECONDS;

  constructor() {
    effect(() => {
      const outcome = this.auth.authOutcome();
      if (!outcome || outcome === this.handled) return;
      this.handled = outcome;
      if (!outcome.isNewUser || !outcome.userId) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.open(), SHOW_DELAY_MS);
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.timer);
    this.releaseThumbnails();
  }

  get creditBalance(): number {
    return this.credits()?.credits ?? 200;
  }

  /** True when "Make my video" can queue the video straight away at a price the person can see and pay. */
  get canQueueNow(): boolean {
    const price = this.price();
    return price !== null && this.creditBalance >= price;
  }

  get primaryLabel(): string {
    return this.canQueueNow ? `Make my video · ${this.price()} credits` : 'Continue to the video page';
  }

  get selectedChoiceId(): string {
    return this.writingOwn() ? WRITE_YOUR_OWN.id : this.motion().id;
  }

  /** A picture is chosen and there is something to send: an idea, or words of their own. */
  get canStart(): boolean {
    return !!this.selectedPicture() && !this.starting() && (!this.writingOwn() || !!this.ownDescription().trim());
  }

  selectPicture(picture: PictureChoice): void {
    this.selectedPicture.set(picture);
    this.problem.set('');
    if (!this.motionPicked || !this.ideas().includes(this.motion())) this.motion.set(this.motionFor(picture));
  }

  selectMotion(motion: MotionSuggestion): void {
    this.motionPicked = true;
    this.problem.set('');
    if (motion === WRITE_YOUR_OWN) {
      this.writingOwn.set(true);
      // The box appears with this choice; put the cursor in it.
      setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea.first-video-own')?.focus());
      return;
    }
    this.writingOwn.set(false);
    this.motion.set(motion);
  }

  onOwnDescription(event: Event): void {
    this.ownDescription.set((event.target as HTMLTextAreaElement).value);
  }

  /** Hand the picture and description to the video page, which queues the video (see VideoComponent.tryAutoSubmit). */
  async makeVideo(): Promise<void> {
    const picture = this.selectedPicture();
    if (!picture || !this.canStart) return;
    // Their own words when they chose to write; never sent to analytics, only that they did.
    const ownWords = this.writingOwn() ? this.ownDescription().trim() : '';
    this.starting.set(true);
    this.problem.set('');
    const image = picture.own ?? await this.loadStarter(picture.starter!);
    if (this.destroyed) return;
    if (!image) {
      this.starting.set(false);
      this.problem.set('That picture could not be loaded. Try another one.');
      return;
    }
    trackEvent('first_video_step', { action: 'video', picture: picture.own ? 'own' : 'starter', motion: ownWords ? WRITE_YOUR_OWN.id : this.motion().id });
    const opened = await this.handoff.open({
      image,
      // A starter is sent like any uploaded picture, so the server adds the site's watermark to it.
      source: picture.own ? 'history' : 'upload',
      prompt: ownWords || this.motion().prompt,
      // An idea brings its matching sound; with their own words the video chooses the sound.
      audioPrompt: ownWords ? undefined : this.motion().audio,
      submit: this.canQueueNow,
      expectedCost: this.price() ?? undefined
    });
    if (this.destroyed) return;
    this.starting.set(false);
    if (opened) this.close();
    else this.problem.set('The video page could not be opened. Please try again.');
  }

  async makePictureFirst(): Promise<void> {
    trackEvent('first_video_step', { action: 'picture' });
    this.close();
    if (this.currentPath() !== '/') await this.router.navigateByUrl('/');
    // The prompt box on the image page; absent in tests and if the page is still loading.
    setTimeout(() => document.getElementById('prompt-input')?.focus(), 150);
  }

  later(): void {
    trackEvent('first_video_step', { action: 'later' });
    this.close();
  }

  /** Closing with the X counts as "later". */
  onVisibleChange(visible: boolean): void {
    if (!visible && this.visible()) this.later();
  }

  private async open(): Promise<void> {
    // Someone who signed up through a video button is already on the video page, with its own next step.
    if (this.currentPath().startsWith('/video')) return;
    const [price, own] = await Promise.all([this.readPrice(), this.history.newest(OWN_PICTURES_SHOWN)]);
    // Video is paused or unreachable: nothing useful to offer right now.
    if (this.destroyed || price === 'unavailable' || this.currentPath().startsWith('/video')) return;

    this.releaseThumbnails();
    const ownChoices = own.filter(image => !!image.blob).map((image): PictureChoice => {
      const url = URL.createObjectURL(image.blob!);
      this.ownThumbnailUrls.push(url);
      return { id: `own-${image.UUID}`, label: 'One of your pictures', thumbnailUrl: url, own: image };
    });
    const starters = STARTER_CHARACTERS.map((starter): PictureChoice =>
      ({ id: `starter-${starter.id}`, label: starter.alt, thumbnailUrl: starterThumbnail(starter), starter }));
    const choices = [...ownChoices, ...starters];

    this.price.set(price);
    this.pictures.set(choices);
    this.motionPicked = false;
    this.writingOwn.set(false);
    this.ownDescription.set('');
    this.selectedPicture.set(choices[0]);
    this.motion.set(this.motionFor(choices[0]));
    this.problem.set('');
    this.starting.set(false);
    this.visible.set(true);
    trackEvent('first_video_step', { action: 'shown', own_pictures: ownChoices.length });
  }

  /** The price of the default video, null if the price list has no such length, or 'unavailable'. */
  private async readPrice(): Promise<number | null | 'unavailable'> {
    try {
      const config = await firstValueFrom(this.videoService.getConfig().pipe(timeout(CONFIG_TIMEOUT_MS)));
      if (!config?.service?.accepting_jobs) return 'unavailable';
      const price = config.durations?.includes(FIRST_VIDEO_SECONDS) ? config.prices?.[String(FIRST_VIDEO_SECONDS)] : undefined;
      return typeof price === 'number' && price > 0 ? price : null;
    } catch {
      return 'unavailable';
    }
  }

  private async loadStarter(starter: StarterCharacter): Promise<MobiansImage | null> {
    try {
      const response = await fetch(starterPicture(starter));
      if (!response.ok) return null;
      const blob = await response.blob();
      if (!blob.size) return null;
      return { UUID: `starter-${starter.id}`, width: STARTER_PICTURE_SIZE, height: STARTER_PICTURE_SIZE, aspectRatio: 'square', blob };
    } catch {
      return null;
    }
  }

  /** The idea a picture starts with: a starter's own, else the general one named for it, else the first. */
  private motionFor(picture: PictureChoice): MotionSuggestion {
    return picture.starter?.signature
      ?? MOTION_SUGGESTIONS.find(motion => motion.id === picture.starter?.motion)
      ?? MOTION_SUGGESTIONS[0];
  }

  private currentPath(): string {
    return (this.router.url || '').split(/[?#]/)[0];
  }

  /** The small pictures stay until the next opening, so they do not vanish while the dialog fades out. */
  private close(): void {
    this.visible.set(false);
  }

  private releaseThumbnails(): void {
    for (const url of this.ownThumbnailUrls) URL.revokeObjectURL(url);
    this.ownThumbnailUrls = [];
  }
}
