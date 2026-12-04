import { CommonModule } from '@angular/common';
import { CdkTextareaAutosize } from '@angular/cdk/text-field';
import { ChangeDetectorRef, Component, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { CharactersService } from '../characters/characters.service';
import { VideoHandoffService } from './video-handoff.service';
import { ImageHistoryReaderService } from '../image-history-reader.service';
import { trackEvent } from '../analytics';
import { FormsModule } from '@angular/forms';
import { Subscription, finalize, fromEvent, interval, merge, switchMap, timeout, timer } from 'rxjs';
import { AccountCtaService } from '../auth/account-cta.service';
import { AuthService } from '../auth/auth.service';
import { recordFirstVideo } from '../auth/signup-tracking';
import { GenerationModeSwitchComponent } from '../generation-mode-switch/generation-mode-switch.component';
import { ImageHistoryPanelComponent } from '../home/options/image-history-panel/image-history-panel.component';
import { VideoGenerationService } from '../video-generation.service';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { VideoAspect, VideoConfig, VideoJob, VideoGenerationMode, VideoReference, VideoPriceQuote, VideoSubmitResponse } from 'src/_shared/video-generation.interface';

import { ReferenceInputsComponent } from './reference-inputs/reference-inputs.component';
import { canExtendVideo, ExtensionComposerComponent } from './extension-composer/extension-composer.component';

interface SelectedFrame {
  file: File;
  previewUrl: string;
  width: number;
  height: number;
  source: 'upload' | 'history';
}

type FrameTarget = 'first' | 'last';

type VideoCameraMotion =
  | 'auto'
  | 'static'
  | 'push-in'
  | 'pull-out'
  | 'tracking'
  | 'pan-left'
  | 'pan-right'
  | 'truck-left'
  | 'truck-right'
  | 'tilt-up'
  | 'tilt-down'
  | 'pedestal-up'
  | 'pedestal-down'
  | 'zoom-in'
  | 'zoom-out'
  | 'shake';

interface CameraMotionOption {
  id: VideoCameraMotion;
  label: string;
  command: string | null;
  icon: string;
}

@Component({
  selector: 'app-video',
  standalone: true,
  imports: [CommonModule, FormsModule, CdkTextareaAutosize, GenerationModeSwitchComponent, ImageHistoryPanelComponent, ReferenceInputsComponent, ExtensionComposerComponent],
  templateUrl: './video.component.html',
  styleUrls: ['./video.component.css', './video-original-audio.css', '../auth/signed-out-intro.css'],
})
export class VideoComponent implements OnInit, OnDestroy {
  private readonly characters = inject(CharactersService);
  private readonly videoHandoff = inject(VideoHandoffService);
  private readonly imageHistory = inject(ImageHistoryReaderService);
  /** Set when the first-video step asked for the video to be queued on arrival; see tryAutoSubmit(). */
  private autoSubmit: { expectedCost?: number; pictureSettled: boolean } | null = null;
  /** After that automatic submit, bring "My videos" into view: on a phone it is below the whole form. */
  private revealQueuedJob = false;
  config: VideoConfig | null = null;
  jobs: VideoJob[] = [];
  firstFrame: SelectedFrame | null = null;
  lastFrame: SelectedFrame | null = null;
  generationMode: VideoGenerationMode = 'fl2v';
  extensionMode = false;
  readonly canExtendJob = canExtendVideo;
  @ViewChild(ExtensionComposerComponent) extensionComposer?: ExtensionComposerComponent;
  references: VideoReference[] = [];
  referencesBusy = false;
  referenceQuote: VideoPriceQuote | null = null;
  quoteLoading = false;
  quoteError = '';
  private quoteSelection = '';
  private quoteSubscription: Subscription | null = null;
  @ViewChild(ReferenceInputsComponent) referenceInputs?: ReferenceInputsComponent;
  private modeDrafts: Record<VideoGenerationMode, { prompt: string; audioPrompt: string; cameraMotion: VideoCameraMotion; seed: number | null }> = {
    fl2v: { prompt: '', audioPrompt: '', cameraMotion: 'auto', seed: null },
    ref2v: { prompt: '', audioPrompt: '', cameraMotion: 'auto', seed: null },
  };
  prompt = '';
  audioPrompt = '';
  disableSound = false;
  originalAudioReferenceId: string | null = null;
  matchSourceLength = false;
  outputAsGif = false;
  cameraMotion: VideoCameraMotion = 'auto';
  showAdvancedCameraOptions = false;
  durationSeconds = 5;
  aspectRatio: VideoAspect = 'square';
  seed: number | null = null;
  aspectWasManuallyChanged = false;
  pickerOpen = false;
  pickerTarget: FrameTarget | 'reference' = 'first';
  submitting = false;
  loadingJobs = false;
  configLoading = true;
  errorMessage = '';
  currentCredits = 0;
  readonly aspectOrder: VideoAspect[] = ['square', 'landscape', 'portrait'];
  readonly promptMaxLength = 8000;
  readonly composedPromptMaxLength = 8020;
  readonly audioPromptMaxLength = 4000;
  readonly primaryCameraOptions: CameraMotionOption[] = [
    { id: 'auto', label: 'Auto', command: null, icon: 'bi-stars' },
    { id: 'static', label: 'Keep still', command: '[Static shot]', icon: 'bi-pause-circle' },
    { id: 'push-in', label: 'Move closer', command: '[Push in]', icon: 'bi-arrows-angle-contract' },
    { id: 'pull-out', label: 'Pull back', command: '[Pull out]', icon: 'bi-arrows-angle-expand' },
    { id: 'tracking', label: 'Follow subject', command: '[Tracking shot]', icon: 'bi-person-walking' },
  ];
  readonly advancedCameraOptions: CameraMotionOption[] = [
    { id: 'pan-left', label: 'Pan left', command: '[Pan left]', icon: 'bi-arrow-left' },
    { id: 'pan-right', label: 'Pan right', command: '[Pan right]', icon: 'bi-arrow-right' },
    { id: 'truck-left', label: 'Move left', command: '[Truck left]', icon: 'bi-arrow-bar-left' },
    { id: 'truck-right', label: 'Move right', command: '[Truck right]', icon: 'bi-arrow-bar-right' },
    { id: 'tilt-up', label: 'Tilt up', command: '[Tilt up]', icon: 'bi-arrow-up' },
    { id: 'tilt-down', label: 'Tilt down', command: '[Tilt down]', icon: 'bi-arrow-down' },
    { id: 'pedestal-up', label: 'Raise camera', command: '[Pedestal up]', icon: 'bi-chevron-double-up' },
    { id: 'pedestal-down', label: 'Lower camera', command: '[Pedestal down]', icon: 'bi-chevron-double-down' },
    { id: 'zoom-in', label: 'Zoom in', command: '[Zoom in]', icon: 'bi-zoom-in' },
    { id: 'zoom-out', label: 'Zoom out', command: '[Zoom out]', icon: 'bi-zoom-out' },
    { id: 'shake', label: 'Handheld', command: '[Shake]', icon: 'bi-phone-vibrate' },
  ];
  readonly thumbnailUrls = new Map<string, string>();
  readonly videoUrls = new Map<string, string>();
  readonly expandedPromptIds = new Set<string>();
  copiedPromptJobId: string | null = null;
  private readonly videoUrlExpiry = new Map<string, number>();
  private readonly knownRefunds = new Set<string>();
  private copiedPromptResetTimer: ReturnType<typeof setTimeout> | null = null;
  private pollSubscription: Subscription | null = null;
  private foregroundSubscription: Subscription | null = null;
  private creditsSubscription: Subscription | null = null;
  private readonly jobsRequestTimeoutMs = 15_000;
  private readonly frameSelectionVersion: Record<FrameTarget, number> = { first: 0, last: 0 };
  private readonly pendingImageDecodes = new Map<string, () => void>();
  private componentDestroyed = false;

  constructor(
    private readonly videoService: VideoGenerationService,
    public readonly authService: AuthService,
    private readonly accountCta: AccountCtaService,
    private readonly zone: NgZone,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    void this.acceptHandedImage();
    this.creditsSubscription = this.authService.credits$.subscribe((credits) => {
      this.runInView(() => this.currentCredits = credits?.credits ?? 0);
    });
    this.loadConfig();
    if (this.authService.isLoggedIn()) {
      void this.authService.refreshCredits();
      this.loadJobs();
    }
    this.pollSubscription = interval(5000).subscribe(() => {
      if (this.authService.isLoggedIn()) {
        this.loadJobs(true);
        this.loadConfig(true);
      }
    });
    this.foregroundSubscription = merge(
      fromEvent(window, 'focus'),
      fromEvent(document, 'visibilitychange'),
    ).subscribe(() => {
      if (this.authService.isLoggedIn() && document.visibilityState === 'visible') {
        this.loadJobs(true);
      }
    });
  }

  ngOnDestroy(): void {
    this.componentDestroyed = true;
    this.frameSelectionVersion.first++;
    this.frameSelectionVersion.last++;
    for (const cancelDecode of [...this.pendingImageDecodes.values()]) cancelDecode();
    this.pendingImageDecodes.clear();
    this.pollSubscription?.unsubscribe();
    this.foregroundSubscription?.unsubscribe();
    this.creditsSubscription?.unsubscribe();
    this.quoteSubscription?.unsubscribe();
    if (this.copiedPromptResetTimer) clearTimeout(this.copiedPromptResetTimer);
    this.revokeFrame(this.firstFrame);
    this.revokeFrame(this.lastFrame);
    document.body.classList.remove('video-picker-open');
    for (const url of this.thumbnailUrls.values()) URL.revokeObjectURL(url);
    this.thumbnailUrls.clear();
  }

  get isLoggedIn(): boolean {
    return this.authService.isLoggedIn();
  }

  get durations(): number[] {
    return (!this.extensionMode && this.generationMode === 'ref2v' ? this.config?.ref2v_durations : undefined) ?? this.config?.durations ?? [];
  }

  get durationIndex(): number {
    return Math.max(0, this.durations.indexOf(this.durationSeconds));
  }

  get durationProgress(): number {
    return this.durations.length > 1 ? this.durationIndex / (this.durations.length - 1) * 100 : 0;
  }

  onDurationInput(event: Event): void {
    const duration = this.durations[Number((event.target as HTMLInputElement).value)];
    if (duration === undefined || (duration === this.durationSeconds && !this.matchSourceLength)) return;
    this.matchSourceLength = false;
    this.durationSeconds = duration;
    this.refreshQuote(250);
  }

  get activeJobs(): number {
    return this.jobs.filter((job) => job.status === 'pending' || job.status === 'processing').length;
  }

  get activeLimit(): number {
    return this.config?.active_job_limit ?? 3;
  }

  get selectedCost(): number {
    if (this.extensionMode) return 0;
    if (this.generationMode === 'ref2v' && this.references.length) {
      return this.quoteSelection === this.pricingSelection ? this.referenceQuote?.credit_cost ?? 0 : 0;
    }
    const prices = this.generationMode === 'ref2v' ? this.config?.ref2v_prices ?? this.config?.prices : this.config?.prices;
    return prices?.[String(this.durationSeconds)] ?? 0;
  }

  private get pricingSelection(): string {
    return JSON.stringify([this.generationMode, this.durationSeconds,
      this.references.map(item => [item.id, item.kind, item.duration]),
      this.keepingOriginalAudio ? this.originalAudioIndex : null]);
  }

  selectDuration(duration: number): void {
    this.matchSourceLength = false;
    this.durationSeconds = duration;
    this.refreshQuote();
  }

  onReferencesChanged(references: VideoReference[]): void {
    const previousVideoId = this.referenceVideos[0]?.id;
    this.references = references;
    const source = this.referenceVideos[0];
    // Use the first video when it changes; other reference edits keep manual settings.
    if (source && source.id !== previousVideoId) {
      const durations = [...this.durations].sort((a, b) => a - b);
      if (Number.isFinite(source.duration) && source.duration! > 0 && durations.length) {
        const roundedSeconds = Math.ceil(source.duration!);
        this.durationSeconds = durations.find(seconds => seconds >= roundedSeconds) ?? durations[durations.length - 1];
        this.matchSourceLength = false;
      }
      if (source.width > 0 && source.height > 0) {
        this.aspectRatio = this.nearestAspect(source.width / source.height);
      }
    }
    this.refreshQuote();
  }

  get referenceVideos(): VideoReference[] { return this.references.filter(item => item.kind === 'video'); }
  get originalAudioIndex(): number { return this.referenceVideos.findIndex(item => item.id === this.originalAudioReferenceId); }

  get keepingOriginalAudio(): boolean {
    return this.generationMode === 'ref2v' && !this.disableSound && !this.outputAsGif && this.originalAudioReferenceId !== null;
  }

  selectOriginalAudio(): void {
    this.matchSourceLength = false;
    if (this.originalAudioReferenceId) {
      this.disableSound = false;
      this.outputAsGif = false;
      for (const video of this.referenceVideos) video.useAudio = video.id === this.originalAudioReferenceId;
    }
    this.refreshQuote();
  }

  matchOriginalAudioLength(): void {
    const source = this.referenceVideos.find(item => item.id === this.originalAudioReferenceId);
    if (!source?.duration) return;
    const frames = this.sourceLengthFrames(source.duration);
    const match = this.durations.find(seconds => this.sourceLengthFrames(seconds) >= frames);
    if (match !== undefined) {
      this.durationSeconds = match;
      this.matchSourceLength = true;
      this.refreshQuote();
    }
  }

  private sourceLengthFrames(seconds: number): number {
    // Match the server's 2-decimal container duration and H3 frame rounding.
    const minimumFrames = this.durations.includes(3) ? 73 : 124;
    const frames = Math.max(minimumFrames, Math.round(Math.round(seconds * 100) / 100 * 24));
    return Math.min(481, frames + (5 - frames % 17 + 17) % 17);
  }

  get selectedDurationSeconds(): number {
    const source = this.referenceVideos.find(item => item.id === this.originalAudioReferenceId);
    return this.keepingOriginalAudio && this.matchSourceLength && source?.duration
      ? Number((this.sourceLengthFrames(source.duration) / 24).toFixed(3)) : this.durationSeconds;
  }

  onSoundOptionChanged(): void {
    if (this.disableSound) { this.originalAudioReferenceId = null; this.matchSourceLength = false; this.refreshQuote(); }
  }

  refreshQuote(debounceMs = 0): void {
    this.quoteSubscription?.unsubscribe();
    this.referenceQuote = null;
    this.quoteSelection = '';
    this.quoteLoading = false;
    this.quoteError = '';
    if (this.extensionMode || this.generationMode !== 'ref2v' || !this.references.length || this.componentDestroyed) return;
    const selection = this.pricingSelection;
    this.quoteLoading = true;
    const quoteRequest = () => this.keepingOriginalAudio && this.originalAudioIndex >= 0
      ? this.videoService.getQuote(this.durationSeconds, this.references, this.originalAudioIndex)
      : this.videoService.getQuote(this.durationSeconds, this.references);
    this.quoteSubscription = (debounceMs ? timer(debounceMs).pipe(switchMap(quoteRequest)) : quoteRequest())
      .pipe(timeout({ first: 15000 })).subscribe({
        next: quote => {
          if (selection !== this.pricingSelection || this.componentDestroyed) return;
          this.runInView(() => {
            this.referenceQuote = quote;
            this.quoteSelection = selection;
            this.quoteLoading = false;
          });
        },
        error: () => {
          if (selection !== this.pricingSelection || this.componentDestroyed) return;
          this.runInView(() => {
            this.quoteLoading = false;
            this.quoteError = 'The price could not be checked. Please try again.';
          });
        },
      });
  }

  get selectedPriceAvailable(): boolean {
    return this.selectedCost > 0;
  }

  get serviceAcceptingJobs(): boolean {
    return !!this.config?.service?.accepting_jobs;
  }

  get adaptationWarning(): string | null {
    if (this.generationMode === 'ref2v' || !this.firstFrame) return null;
    const sourceRatio = this.firstFrame.width / this.firstFrame.height;
    const target = this.aspectDimensions(this.aspectRatio);
    const targetRatio = target.width / target.height;
    const difference = Math.abs(Math.log(sourceRatio / targetRatio));
    if (difference < 0.12) return null;
    return `Your ${this.firstFrame.width}×${this.firstFrame.height} frame will be adapted to ${target.width}×${target.height}. Some cropping or padding may occur.`;
  }

  get referencePromptNeedsReview(): boolean {
    const referencePrompt = this.generationMode === 'ref2v' ? this.prompt : this.modeDrafts.ref2v.prompt;
    return referencePrompt.includes('[removed image]') || referencePrompt.includes('[removed video]');
  }

  get referenceModeAvailable(): boolean { return !!this.config?.generation_modes?.includes('ref2v'); }

  changeMode(mode: VideoGenerationMode): void {
    if ((!this.extensionMode && mode === this.generationMode) || (mode === 'ref2v' && !this.referenceModeAvailable)) return;
    this.extensionMode = false;
    if (mode !== this.generationMode) {
      this.modeDrafts[this.generationMode] = { prompt: this.prompt, audioPrompt: this.audioPrompt, cameraMotion: this.cameraMotion, seed: this.seed };
      this.generationMode = mode;
      Object.assign(this, this.modeDrafts[mode]);
    }
    if (this.durations.length && !this.durations.includes(this.durationSeconds)) {
      this.durationSeconds = this.durations[0];
      this.matchSourceLength = false;
    }
    this.errorMessage = '';
    this.refreshQuote();
  }

  openExtension(job?: VideoJob): void {
    if (job && !canExtendVideo(job)) return;
    this.extensionMode = true;
    this.errorMessage = '';
    this.refreshQuote();
    if (job) {
      this.extensionComposer?.selectJob(job);
      const heading = document.getElementById('video-composer-title');
      heading?.scrollIntoView({ block: 'start' });
      heading?.focus({ preventScroll: true });
    }
  }

  onExtensionSubmitted(response: VideoSubmitResponse): void {
    recordFirstVideo(this.authService.getUserId());
    this.authService.updateCredits(response.credits_remaining);
    this.jobs = [response.job, ...this.jobs.filter(job => job.id !== response.job.id)];
    this.hydrateJobAssets();
  }

  jobDuration(job: VideoJob): string {
    if (job.match_original_audio_length && job.output_duration_seconds) {
      return `${Number(job.output_duration_seconds.toFixed(3))}s`;
    }
    return job.generation_mode === 'extend' && job.output_duration_seconds
      ? `${Number(job.output_duration_seconds.toFixed(1))}s` : `${job.duration_seconds}s`;
  }

  insertReference(reference: { kind: 'image' | 'video'; index: number }): void {
    const tag = `<${reference.kind === 'image' ? 'Picture' : 'Video'} ${reference.index}>`;
    if (this.prompt.length + tag.length + 1 > this.maxUserPromptLength) return;
    this.prompt = `${this.prompt}${this.prompt && !this.prompt.endsWith(' ') ? ' ' : ''}${tag} `;
    document.getElementById('videoPrompt')?.focus();
  }

  removedReference(reference: { kind: 'image' | 'video'; index: number }): void {
    const tag = reference.kind === 'image' ? 'Picture' : 'Video';
    const current = this.generationMode === 'ref2v' ? this.prompt : this.modeDrafts.ref2v.prompt;
    const updated = current.replace(new RegExp(`<${tag} (\\d+)>`, 'g'), (match, number) => {
      const index = Number(number);
      if (index === reference.index) {
        return `[removed ${reference.kind}]`;
      }
      return index > reference.index ? `<${tag} ${index - 1}>` : match;
    });
    this.modeDrafts.ref2v.prompt = updated;
    if (this.generationMode === 'ref2v') this.prompt = updated;
  }

  reviewReferencePrompt(): void {
    const input = document.getElementById('videoPrompt') as HTMLTextAreaElement | null;
    if (!input) return;
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
    const marker = input.value.match(/\[removed (?:image|video)\]/);
    if (marker?.index !== undefined) input.setSelectionRange(marker.index, marker.index + marker[0].length);
  }

  get promptPlaceholder(): string {
    if (this.generationMode === 'ref2v') return 'The character in <Picture 1> walks through the setting in <Picture 2>. Describe the action, camera, and mood.';
    return this.lastFrame
      ? 'She turns naturally and settles into the ending pose while the camera slowly moves closer.'
      : 'Her hair moves in the breeze as she looks toward the camera and smiles.';
  }

  get selectedCameraOption(): CameraMotionOption {
    return [...this.primaryCameraOptions, ...this.advancedCameraOptions]
      .find((option) => option.id === this.cameraMotion) ?? this.primaryCameraOptions[0];
  }

  get maxUserPromptLength(): number {
    return this.promptMaxLength;
  }

  get composedPrompt(): string {
    const prompt = this.prompt.trim();
    const command = this.selectedCameraOption.command;
    return command ? `${prompt} ${command}` : prompt;
  }

  get canSubmit(): boolean {
    return !this.extensionMode
      && (this.generationMode === 'fl2v' ? !!this.firstFrame : this.referenceModeAvailable && this.references.length > 0 && !this.referencesBusy && !this.referencePromptNeedsReview)
      && !!this.composedPrompt
      && this.composedPrompt.length <= this.composedPromptMaxLength
      && (this.keepingOriginalAudio || this.audioPrompt.length <= this.audioPromptMaxLength)
      && (!this.keepingOriginalAudio || (!!this.config?.original_audio_available && this.originalAudioIndex >= 0))
      && this.selectedPriceAvailable
      && this.activeJobs < this.activeLimit
      && this.serviceAcceptingJobs
      && !this.submitting;
  }

  loadConfig(silent = false): void {
    if (!silent) this.configLoading = true;
    this.videoService.getConfig().subscribe({
      next: (config) => {
        this.runInView(() => {
          this.config = config;
          if (!this.durations.includes(this.durationSeconds) && this.durations.length > 0) {
            this.durationSeconds = this.durations[0];
            this.matchSourceLength = false;
            if (silent) this.refreshQuote();
          }
          this.configLoading = false;
          if (!silent) this.refreshQuote();
          this.tryAutoSubmit();
        });
      },
      error: () => {
        this.runInView(() => {
          this.configLoading = false;
          if (!silent) this.errorMessage = 'Video service configuration could not be loaded.';
          this.tryAutoSubmit();
        });
      },
    });
  }

  loadJobs(silent = false): void {
    if (this.loadingJobs) return;
    this.loadingJobs = true;
    this.videoService.listJobs().pipe(
      timeout({ first: this.jobsRequestTimeoutMs }),
      finalize(() => {
        if (this.loadingJobs) this.runInView(() => this.loadingJobs = false);
      }),
    ).subscribe({
      next: ({ jobs }) => {
        const sawNewRefund = jobs.some((job) => {
          if (!job.refunded || this.knownRefunds.has(job.id)) return false;
          this.knownRefunds.add(job.id);
          return true;
        });
        this.runInView(() => {
          this.jobs = jobs;
          this.hydrateJobAssets();
        });
        if (sawNewRefund) void this.authService.refreshCredits();
      },
      error: (error) => {
        this.runInView(() => {
          if (!silent) this.errorMessage = this.apiError(error, 'Your videos could not be loaded.');
        });
      },
    });
  }

  openLogin(): void {
    this.accountCta.requestLogin({
      reason: 'generic',
      title: 'Sign in to create videos',
      message: 'Video jobs use your account credits and stay synchronized across your devices.',
    });
  }

  openCreditPurchase(): void {
    this.accountCta.requestCreditPurchase({
      reason: 'insufficient-credits',
      requiredCredits: this.selectedCost,
      currentCredits: this.currentCredits,
      requestedMode: 'video',
      message: `A ${this.selectedDurationSeconds}-second video costs ${this.selectedCost} credits.`,
    });
  }

  triggerUpload(input: HTMLInputElement, target: FrameTarget): void {
    this.pickerTarget = target;
    input.value = '';
    input.click();
  }

  async onFileSelected(event: Event, target: FrameTarget): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await this.setFrame(file, target, 'upload');
  }

  async onFrameDrop(event: DragEvent, target: FrameTarget): Promise<void> {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (file) await this.setFrame(file, target, 'upload');
  }

  /**
   * Start from an image chosen with "make a video from this" (My Characters, the image page), or from
   * the picture, description and "queue it" request of the first-video step for new accounts.
   */
  async acceptHandedImage(): Promise<void> {
    const handoff = this.videoHandoff.take();
    const handedImage = this.characters.takeVideoHandoff() ?? handoff?.image;
    const signInRequest = this.videoHandoff.takeSignInRequest();
    if (handedImage) {
      if (handoff?.prompt) this.prompt = handoff.prompt;
      if (handoff?.audioPrompt) this.audioPrompt = handoff.audioPrompt;
      if (handoff?.submit) this.autoSubmit = { expectedCost: handoff.expectedCost, pictureSettled: false };
      this.pickerTarget = 'first';
      await this.onHistoryImageSelected(handedImage, handoff?.source);
      if (this.autoSubmit) this.autoSubmit.pictureSettled = true;
      if (!this.componentDestroyed) this.runInView(() => this.tryAutoSubmit());
      return;
    }
    if (!signInRequest || !this.authService.isLoggedIn()) return;
    // They had to sign in on the way, which dropped the image: read it back from their image history,
    // or offer the whole history when it is not there.
    const remembered = signInRequest.imageId ? await this.imageHistory.image(signInRequest.imageId) : null;
    if (this.componentDestroyed) return;
    if (remembered) {
      this.pickerTarget = 'first';
      await this.onHistoryImageSelected(remembered);
    }
    if (!this.firstFrame && !this.componentDestroyed) this.runInView(() => this.openHistory('first'));
  }

  /**
   * Queue the video the first-video step asked for: once, when the price list and the picture are both
   * in, and only if it is exactly what the person agreed to. Anything else leaves the form filled in
   * and says why, so nothing is charged that they did not see.
   */
  private tryAutoSubmit(): void {
    const wanted = this.autoSubmit;
    if (!wanted || !wanted.pictureSettled || this.configLoading || this.componentDestroyed) return;
    this.autoSubmit = null;
    const blocked = this.autoSubmitBlocker(wanted.expectedCost);
    if (blocked) {
      trackEvent('first_video_step', { action: 'not_submitted', reason: blocked.reason });
      if (!this.errorMessage) this.errorMessage = blocked.message;
      return;
    }
    trackEvent('first_video_step', { action: 'submitted' });
    this.revealQueuedJob = true;
    this.submit();
  }

  private autoSubmitBlocker(expectedCost: number | undefined): { reason: string; message: string } | null {
    const ready = 'Your picture and description are ready below.';
    if (!this.config) return { reason: 'config', message: `The video service could not be reached. ${ready} Try again in a moment.` };
    if (!this.firstFrame) return { reason: 'picture', message: 'That picture could not be loaded. Choose a first frame below.' };
    if (!this.serviceAcceptingJobs) return { reason: 'paused', message: `New video jobs are paused right now. ${ready}` };
    if (expectedCost !== undefined && this.selectedCost !== expectedCost) {
      return { reason: 'price', message: `The price is now ${this.selectedCost} credits. ${ready} Press Generate video to continue.` };
    }
    if (this.currentCredits < this.selectedCost) {
      return { reason: 'credits', message: `This video costs ${this.selectedCost} credits and you have ${this.currentCredits}. ${ready}` };
    }
    if (!this.canSubmit) return { reason: 'form', message: `${ready} Press Generate video to continue.` };
    return null;
  }


  openHistory(target: FrameTarget | 'reference'): void {
    this.pickerTarget = target;
    this.pickerOpen = true;
    document.body.classList.add('video-picker-open');
  }

  closeHistory(): void {
    this.pickerOpen = false;
    document.body.classList.remove('video-picker-open');
  }

  async onHistoryImageSelected(image: MobiansImage, source: 'upload' | 'history' = 'history'): Promise<void> {
    if (!image.blob) return;
    const extension = image.blob.type === 'image/png' ? 'png' : image.blob.type === 'image/jpeg' ? 'jpg' : 'webp';
    const file = new File([image.blob], `history-${image.UUID || Date.now()}.${extension}`, {
      type: image.blob.type || 'image/webp',
    });
    if (this.pickerTarget === 'reference') {
      await this.referenceInputs?.addFiles([file], 'image', 'history');
    } else {
      await this.setFrame(file, this.pickerTarget, source);
    }
    this.runInView(() => this.closeHistory());
  }

  removeFrame(target: FrameTarget): void {
    if (target === 'first') {
      this.revokeFrame(this.firstFrame);
      this.firstFrame = null;
      this.aspectWasManuallyChanged = false;
    } else {
      this.revokeFrame(this.lastFrame);
      this.lastFrame = null;
    }
  }

  selectAspect(aspect: VideoAspect): void {
    this.aspectRatio = aspect;
    this.aspectWasManuallyChanged = true;
  }

  onGifOptionChanged(): void {
    if (this.outputAsGif) { this.disableSound = true; this.originalAudioReferenceId = null; this.matchSourceLength = false; this.refreshQuote(); }
  }

  aspectDimensions(aspect: VideoAspect): { width: number; height: number } {
    return this.config?.aspects?.[aspect] ?? {
      width: aspect === 'landscape' ? 768 : aspect === 'portrait' ? 512 : 640,
      height: aspect === 'landscape' ? 512 : aspect === 'portrait' ? 768 : 640,
    };
  }

  aspectLabel(aspect: VideoAspect | 'source'): string {
    if (aspect === 'source') return 'Original framing';
    return aspect.charAt(0).toUpperCase() + aspect.slice(1);
  }

  submit(): void {
    // Extension generation and pricing will be connected after benchmarking.
    if (this.extensionMode) return;
    this.errorMessage = '';
    if (!this.isLoggedIn) {
      this.openLogin();
      return;
    }
    if (this.currentCredits < this.selectedCost) {
      this.openCreditPurchase();
      return;
    }
    if (!this.canSubmit) return;
    this.submitting = true;
    const submittedSelection = this.pricingSelection;
    this.videoService.submitJob({
      expectedCreditCost: this.selectedCost,
      pricingVersion: this.generationMode === 'ref2v' ? this.referenceQuote?.pricing_version : this.config?.pricing_version,
      generationMode: this.generationMode,
      references: this.references,
      firstFrame: this.firstFrame?.file,
      firstFrameSource: this.firstFrame?.source,
      lastFrame: this.lastFrame?.file,
      lastFrameSource: this.lastFrame?.source,
      prompt: this.composedPrompt,
      audioPrompt: this.keepingOriginalAudio ? null : this.audioPrompt.trim() || null,
      originalAudioReference: this.keepingOriginalAudio ? this.originalAudioIndex : undefined,
      matchOriginalAudioLength: this.keepingOriginalAudio && this.matchSourceLength,
      disableSound: this.disableSound,
      outputFormat: this.outputAsGif ? 'gif' : 'video',
      durationSeconds: this.durationSeconds,
      aspectRatio: this.aspectRatio,
      seed: this.seed,
    }).subscribe({
      next: (response) => {
        recordFirstVideo(this.authService.getUserId());
        this.runInView(() => {
          this.submitting = false;
          this.authService.updateCredits(response.credits_remaining);
          this.jobs = [response.job, ...this.jobs.filter((job) => job.id !== response.job.id)];
          this.hydrateJobAssets();
          this.cameraMotion = 'auto';
          this.showAdvancedCameraOptions = false;
          this.seed = null;
          if (this.revealQueuedJob) {
            this.revealQueuedJob = false;
            setTimeout(() => document.getElementById('my-videos-title')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
          }
        });
      },
      error: (error) => {
        this.runInView(() => {
          this.submitting = false;
          this.revealQueuedJob = false;
          if (error?.status === 409 && error?.error?.detail?.code === 'video_price_changed') {
            if (submittedSelection === this.pricingSelection) {
              this.quoteSubscription?.unsubscribe();
              this.referenceQuote = error.error.detail.quote;
              this.quoteSelection = submittedSelection;
              this.quoteLoading = false;
              this.quoteError = '';
              this.errorMessage = error.error.detail.message;
            } else {
              this.refreshQuote();
              this.errorMessage = 'Your inputs changed. Review the current price before generating again.';
            }
          } else if (error?.status === 402) {
            this.openCreditPurchase();
          } else {
            this.errorMessage = this.apiError(error, 'The video job could not be queued.');
          }
        });
      },
    });
  }

  isPromptExpanded(job: VideoJob): boolean {
    return this.expandedPromptIds.has(job.id);
  }

  togglePrompt(job: VideoJob): void {
    if (this.expandedPromptIds.has(job.id)) {
      this.expandedPromptIds.delete(job.id);
    } else {
      this.expandedPromptIds.add(job.id);
    }
  }

  async copyPrompt(job: VideoJob): Promise<void> {
    try {
      await navigator.clipboard.writeText(job.prompt);
      this.runInView(() => this.copiedPromptJobId = job.id);
      if (this.copiedPromptResetTimer) clearTimeout(this.copiedPromptResetTimer);
      this.copiedPromptResetTimer = setTimeout(() => {
        this.runInView(() => this.copiedPromptJobId = null);
        this.copiedPromptResetTimer = null;
      }, 2000);
    } catch {
      this.runInView(() => {
        this.errorMessage = 'The prompt could not be copied. Select the expanded prompt and copy it manually.';
      });
    }
  }

  cancel(job: VideoJob): void {
    if (job.status !== 'pending') return;
    this.videoService.cancelJob(job.id).subscribe({
      next: (response) => {
        this.runInView(() => {
          this.authService.updateCredits(response.credits_remaining);
          if (response.credits_refunded > 0) this.knownRefunds.add(job.id);
          this.jobs = this.jobs.map((existingJob) => existingJob.id === job.id
            ? {
                ...existingJob,
                status: 'cancelled',
                refunded: response.credits_refunded > 0 || existingJob.refunded,
                error_message: 'Cancelled by user',
                updated_at: new Date().toISOString(),
              }
            : existingJob
          );
        });
        this.loadJobs(true);
      },
      error: (error) => this.runInView(() => this.errorMessage = this.apiError(error, 'The pending job could not be cancelled.')),
    });
  }

  download(job: VideoJob): void {
    this.videoService.createMediaToken(job.id).subscribe({
      next: ({ access_token }) => {
        const link = document.createElement('a');
        link.href = this.videoService.mediaUrl(job.id, access_token, true);
        link.download = `mobians-${job.output_format === 'gif' ? 'gif' : 'video'}-${job.id}.${job.output_format === 'gif' ? 'gif' : 'mp4'}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      },
      error: (error) => this.runInView(() => this.errorMessage = this.apiError(error, 'A download link could not be created.')),
    });
  }

  statusLabel(job: VideoJob): string {
    if (job.status === 'pending') return job.queue_position ? `Queued #${job.queue_position}` : 'Queued';
    if (job.status === 'processing') return job.generation_mode === 'extend' && job.progress >= 97 ? 'Joining video…' : `Generating ${job.progress}%`;
    if (job.status === 'completed') return 'Ready';
    if (job.status === 'cancelled') return 'Cancelled';
    if (job.status === 'failed') return job.refunded ? 'Failed · refunded' : 'Failed';
    return 'Expired';
  }

  expiresLabel(job: VideoJob): string {
    if (!job.expires_at) return '';
    const milliseconds = new Date(job.expires_at).getTime() - Date.now();
    if (milliseconds <= 0) return 'Expired';
    const hours = Math.floor(milliseconds / 3_600_000);
    const minutes = Math.max(1, Math.floor((milliseconds % 3_600_000) / 60_000));
    return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
  }

  trackJob(_: number, job: VideoJob): string {
    return job.id;
  }

  private async setFrame(
    file: File,
    target: FrameTarget,
    source: 'upload' | 'history',
  ): Promise<void> {
    const selectionVersion = ++this.frameSelectionVersion[target];
    const declaredMimeType = file.type.toLowerCase();
    const allowed = (this.config?.accepted_frame_types ?? ['image/jpeg', 'image/png', 'image/webp'])
      .map((type) => type.toLowerCase());
    const maxBytes = this.config?.max_frame_bytes ?? 15 * 1024 * 1024;
    const genericMimeTypes = ['', 'application/octet-stream'];
    if (!genericMimeTypes.includes(declaredMimeType) && !allowed.includes(declaredMimeType)) {
      this.errorMessage = 'Frames must be JPEG, PNG, or WebP images.';
      return;
    }
    if (file.size === 0) {
      this.errorMessage = 'That image is empty or could not be accessed. Try choosing it again or save it to your device first.';
      return;
    }
    if (file.size > maxBytes) {
      this.errorMessage = 'Each frame must be 15 MB or smaller.';
      return;
    }

    let ownedFile: File;
    try {
      // Android photo pickers and custom tabs can expose a temporary provider-backed
      // File. Copy its bytes while the picker grant is fresh so route changes cannot
      // leave the decoder with a stale handle.
      const bytes = await file.arrayBuffer();
      if (!this.isFrameSelectionCurrent(target, selectionVersion)) return;
      if (bytes.byteLength === 0) {
        this.errorMessage = 'That image is empty or could not be accessed. Try choosing it again or save it to your device first.';
        return;
      }
      const detectedMimeType = this.detectImageMimeType(bytes);
      if (!detectedMimeType || !allowed.includes(detectedMimeType)) {
        this.errorMessage = 'That file does not contain a readable JPEG, PNG, or WebP image.';
        return;
      }
      ownedFile = new File([bytes], file.name || `video-${target}-frame`, {
        type: detectedMimeType,
        lastModified: file.lastModified,
      });
    } catch (error) {
      if (!this.isFrameSelectionCurrent(target, selectionVersion)) return;
      this.logFrameReadFailure(file, target, 'copy', error);
      this.runInView(() => {
        this.errorMessage = 'That image could not be accessed. Try choosing it again or save it to your device first.';
      });
      return;
    }

    try {
      const dimensions = await this.readImageDimensions(ownedFile);
      if (!this.isFrameSelectionCurrent(target, selectionVersion)) return;
      const previewUrl = URL.createObjectURL(ownedFile);
      const selected: SelectedFrame = { file: ownedFile, previewUrl, ...dimensions, source };
      this.runInView(() => {
        if (target === 'first') {
          this.revokeFrame(this.firstFrame);
          this.firstFrame = selected;
          if (!this.aspectWasManuallyChanged) this.aspectRatio = this.nearestAspect(dimensions.width / dimensions.height);
        } else {
          this.revokeFrame(this.lastFrame);
          this.lastFrame = selected;
        }
        this.errorMessage = '';
      });
    } catch (error) {
      if (!this.isFrameSelectionCurrent(target, selectionVersion)) return;
      this.logFrameReadFailure(ownedFile, target, 'decode', error);
      this.runInView(() => {
        this.errorMessage = 'That image could not be read. Try a different JPEG, PNG, or WebP file.';
      });
    }
  }

  private nearestAspect(ratio: number): VideoAspect {
    const targets: Array<[VideoAspect, number]> = this.aspectOrder.map(aspect => {
      const { width, height } = this.aspectDimensions(aspect);
      return [aspect, width / height];
    });
    return targets.reduce((best, candidate) =>
      Math.abs(Math.log(ratio / candidate[1])) < Math.abs(Math.log(ratio / best[1])) ? candidate : best
    )[0];
  }

  private readImageDimensions(file: File): Promise<{ width: number; height: number }> {
    return this.readImageDimensionsWithFallback(file);
  }

  private async readImageDimensionsWithFallback(file: File): Promise<{ width: number; height: number }> {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        const dimensions = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        if (dimensions.width > 0 && dimensions.height > 0) return dimensions;
      } catch {
        if (this.componentDestroyed) throw new Error('Image decode cancelled');
        // Some mobile Chromium builds reject createImageBitmap for images that
        // an HTMLImageElement can still decode, so continue to the fallback.
      }
    }

    if (this.componentDestroyed) throw new Error('Image decode cancelled');
    return this.readImageElementDimensions(file);
  }

  private readImageElementDimensions(file: File): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        image.onload = null;
        image.onerror = null;
        this.pendingImageDecodes.delete(url);
        URL.revokeObjectURL(url);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        const dimensions = { width: image.naturalWidth, height: image.naturalHeight };
        cleanup();
        if (dimensions.width > 0 && dimensions.height > 0) {
          resolve(dimensions);
        } else {
          reject(new Error('Image has invalid dimensions'));
        }
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      timeoutId = setTimeout(() => fail(new Error('Image decode timed out')), 30_000);
      this.pendingImageDecodes.set(url, () => fail(new Error('Image decode cancelled')));
      image.onload = succeed;
      image.onerror = () => fail(new Error('Invalid image'));
      image.src = url;
    });
  }

  private isFrameSelectionCurrent(target: FrameTarget, version: number): boolean {
    return !this.componentDestroyed && this.frameSelectionVersion[target] === version;
  }

  private detectImageMimeType(buffer: ArrayBuffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
    const bytes = new Uint8Array(buffer);
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length >= pngSignature.length && pngSignature.every((value, index) => bytes[index] === value)) {
      return 'image/png';
    }
    if (bytes.length >= 12
      && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') {
      return 'image/webp';
    }
    return null;
  }

  private logFrameReadFailure(file: File, target: FrameTarget, stage: 'copy' | 'decode', error: unknown): void {
    const extension = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() : undefined;
    console.warn('Video frame could not be read.', {
      target,
      stage,
      type: file.type,
      size: file.size,
      extension,
      error: error instanceof Error ? error.name : typeof error,
    });
  }

  private revokeFrame(frame: SelectedFrame | null): void {
    if (frame?.previewUrl) URL.revokeObjectURL(frame.previewUrl);
  }

  private hydrateJobAssets(): void {
    for (const job of this.jobs) {
      if (!this.thumbnailUrls.has(job.id)) {
        this.videoService.getThumbnail(job.id, 'first').subscribe({
          next: (blob) => this.runInView(() => this.thumbnailUrls.set(job.id, URL.createObjectURL(blob))),
        });
      }
      if (job.media_ready && (!this.videoUrls.has(job.id) || (this.videoUrlExpiry.get(job.id) ?? 0) < Date.now() + 60_000)) {
        this.videoService.createMediaToken(job.id).subscribe({
          next: ({ access_token, expires_in }) => {
            this.runInView(() => {
              this.videoUrls.set(job.id, this.videoService.mediaUrl(job.id, access_token));
              this.videoUrlExpiry.set(job.id, Date.now() + expires_in * 1000);
            });
          },
        });
      }
    }
  }

  private apiError(error: any, fallback: string): string {
    const detailMessage = this.formatApiErrorDetail(error?.error?.detail);
    if (detailMessage) return detailMessage;

    const responseMessage = this.formatApiErrorDetail(error?.error?.message);
    return responseMessage || fallback;
  }

  private formatApiErrorDetail(detail: unknown): string | null {
    if (typeof detail === 'string') return detail.trim() || null;

    if (Array.isArray(detail)) {
      const messages = detail
        .map((entry) => this.formatValidationEntry(entry))
        .filter((message): message is string => !!message);
      const uniqueMessages = [...new Set(messages)];
      if (!uniqueMessages.length) return null;

      const visibleMessages = uniqueMessages.slice(0, 3);
      const hiddenCount = uniqueMessages.length - visibleMessages.length;
      const suffix = hiddenCount > 0
        ? ` ${hiddenCount} more input ${hiddenCount === 1 ? 'error' : 'errors'}.`
        : '';
      return `${visibleMessages.join(' ')}${suffix}`;
    }

    if (detail && typeof detail === 'object') {
      const record = detail as Record<string, unknown>;
      return this.formatApiErrorDetail(record['message'])
        ?? this.formatApiErrorDetail(record['msg'])
        ?? this.formatApiErrorDetail(record['detail']);
    }

    return null;
  }

  private formatValidationEntry(entry: unknown): string | null {
    if (typeof entry === 'string') return this.withTerminalPunctuation(entry);
    if (!entry || typeof entry !== 'object') return null;

    const validation = entry as Record<string, unknown>;
    const message = this.formatApiErrorDetail(validation['msg'])
      ?? this.formatApiErrorDetail(validation['message'])
      ?? this.formatApiErrorDetail(validation['detail']);
    if (!message) return null;

    const location = Array.isArray(validation['loc'])
      ? validation['loc'].filter((part) => part !== 'body').at(-1)
      : null;
    const field = typeof location === 'string' ? this.validationFieldLabel(location) : null;
    return this.withTerminalPunctuation(field ? `${field}: ${message}` : message);
  }

  private validationFieldLabel(field: string): string {
    const labels: Record<string, string> = {
      first_frame: 'First frame',
      last_frame: 'Last frame',
      first_frame_source: 'First frame source',
      last_frame_source: 'Last frame source',
      prompt: 'Video description',
      audio_prompt: 'Audio direction',
      duration_seconds: 'Video length',
      aspect_ratio: 'Aspect ratio',
      seed: 'Seed',
    };
    return labels[field] ?? field.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
  }

  private withTerminalPunctuation(message: string): string {
    const normalized = message.trim();
    return /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
  }

  private runInView(update: () => void): void {
    this.zone.run(() => {
      update();
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    });
  }
}
