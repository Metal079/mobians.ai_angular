import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { AccountCtaService } from '../auth/account-cta.service';
import { AuthService } from '../auth/auth.service';
import { trackEvent } from '../analytics';

/**
 * "Make a video from this image": carries an image from wherever that was
 * chosen to the video page, which uses it as the first frame.
 *
 * The image itself only lives in memory. Video needs an account, and signing in
 * reloads the site, so a visitor who has to sign in first arrives without the
 * image: for them we remember which image it was (its id in this browser's image
 * history), and the video page reads it back from there. If it cannot, it opens
 * its image-history picker instead (their image is the newest one there).
 */
const SIGN_IN_REQUEST_KEY = 'video:open-first-frame-picker';
const SIGN_IN_REQUEST_MAX_AGE_MS = 15 * 60 * 1000;

export type AnimateResult = 'opened' | 'sign-in' | 'failed';

/** What the video page starts from. Only `image` is needed for "make a video from this image". */
export interface VideoHandoff {
  image: MobiansImage;
  /** Where the picture comes from. An upload gets the site's watermark added by the server. */
  source?: 'upload' | 'history';
  /** Fills "What happens in the video?". */
  prompt?: string;
  /** Fills "Audio direction". */
  audioPrompt?: string;
  /** Queue the video as soon as the page is ready (the first-video step's "Make my video"). */
  submit?: boolean;
  /** The price the person was shown. The video is only queued automatically at this price. */
  expectedCost?: number;
}

/** A visitor who had to sign in on the way to the video page. */
export interface VideoSignInRequest {
  /** The image they chose, when it is in this browser's image history. */
  imageId?: string;
}

@Injectable({ providedIn: 'root' })
export class VideoHandoffService {
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly accountCta = inject(AccountCtaService);
  private handoff: VideoHandoff | null = null;

  /**
   * Take `image` to the video page. `loadBlob` supplies the picture's data when
   * the image object does not already hold it. `placement` says where the action
   * was offered, for analytics.
   */
  async animate(image: MobiansImage, loadBlob: () => Promise<Blob | null>, placement: string): Promise<AnimateResult> {
    const signedIn = !!this.auth.isLoggedIn();
    trackEvent('animate_click', { placement, signed_in: signedIn });
    if (!signedIn) {
      this.requestAfterSignIn(image.UUID);
      this.accountCta.requestLogin({ reason: 'animate', returnPath: '/video' });
      return 'sign-in';
    }
    const blob = image.blob ?? await loadBlob();
    if (!blob) return 'failed';
    return await this.open({ image: { ...image, blob } }) ? 'opened' : 'failed';
  }

  /** Go to the video page with `handoff`. False when the page could not be opened. */
  async open(handoff: VideoHandoff): Promise<boolean> {
    this.handoff = handoff;
    const opened = await this.router.navigateByUrl('/video');
    if (!opened) this.handoff = null;
    return opened;
  }

  set(image: MobiansImage): void {
    this.handoff = { image };
  }

  take(): VideoHandoff | null {
    const handoff = this.handoff;
    this.handoff = null;
    return handoff;
  }

  /** Remember, across the sign-in reload, that this visitor was on their way to make a video from `imageId`. */
  requestAfterSignIn(imageId?: string): void {
    try {
      localStorage.setItem(SIGN_IN_REQUEST_KEY, JSON.stringify({ at: Date.now(), imageId }));
    } catch {
      // Storage unavailable: the visitor simply lands on the video page.
    }
  }

  /** The remembered wish, once, and only while it is fresh. */
  takeSignInRequest(): VideoSignInRequest | null {
    try {
      const stored = localStorage.getItem(SIGN_IN_REQUEST_KEY);
      localStorage.removeItem(SIGN_IN_REQUEST_KEY);
      if (!stored) return null;
      // Before the image id was kept, this held only the time it was asked.
      const parsed: unknown = JSON.parse(stored);
      const request = typeof parsed === 'number' ? { at: parsed } : parsed as { at?: unknown; imageId?: unknown } | null;
      const requestedAt = Number(request?.at);
      if (!(requestedAt > 0) || Date.now() - requestedAt > SIGN_IN_REQUEST_MAX_AGE_MS) return null;
      const imageId = (request as { imageId?: unknown }).imageId;
      return typeof imageId === 'string' && imageId ? { imageId } : {};
    } catch {
      return null;
    }
  }
}
