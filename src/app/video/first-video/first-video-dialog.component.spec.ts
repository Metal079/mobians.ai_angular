import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router } from '@angular/router';
import { BehaviorSubject, NEVER, of, throwError } from 'rxjs';
import { AuthOutcome, AuthService } from '../../auth/auth.service';
import { ImageHistoryReaderService } from '../../image-history-reader.service';
import { STARTER_CHARACTERS } from '../../starter-characters';
import { VideoGenerationService } from '../../video-generation.service';
import { MOTION_SUGGESTIONS } from '../motion-suggestions';
import { VideoHandoffService } from '../video-handoff.service';
import { FirstVideoDialogComponent, WRITE_YOUR_OWN } from './first-video-dialog.component';

describe('FirstVideoDialogComponent', () => {
  let fixture: ComponentFixture<FirstVideoDialogComponent>;
  let component: FirstVideoDialogComponent;
  let outcome: ReturnType<typeof signal<AuthOutcome | null>>;
  let credits: BehaviorSubject<any>;
  let router: { url: string; navigateByUrl: jasmine.Spy };
  let videoService: { getConfig: jasmine.Spy };
  let history: { newest: jasmine.Spy };
  let handoff: { open: jasmine.Spy };
  let fetchSpy: jasmine.Spy;
  let tag: jasmine.Spy;
  let originalTag: any;

  const config = (changes: object = {}) => ({ prices: { '5': 70, '6': 110 }, durations: [5, 6], service: { accepting_jobs: true }, ...changes });
  const signedUp = (changes: Partial<AuthOutcome> = {}): AuthOutcome =>
    ({ provider: 'google', userId: 'account-1', isNewUser: true, linked: false, response: {}, ...changes });
  const ownImage = (id: string) => ({ UUID: id, width: 1024, height: 1024, aspectRatio: 'square', blob: new Blob([id], { type: 'image/webp' }) });
  const steps = () => tag.calls.allArgs().filter(args => args[1] === 'first_video_step').map(args => args[2]);
  const actions = () => steps().map(step => step.action);

  /** Sign-in finishes, the 800 ms settle delay passes, and the price and pictures arrive. */
  async function finishSignIn(result: AuthOutcome = signedUp()): Promise<void> {
    jasmine.clock().install();
    try {
      outcome.set(result);
      fixture.detectChanges();
      jasmine.clock().tick(800);
    } finally {
      jasmine.clock().uninstall();
    }
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    outcome = signal<AuthOutcome | null>(null);
    credits = new BehaviorSubject<any>({ credits: 200 });
    router = { url: '/', navigateByUrl: jasmine.createSpy('navigateByUrl').and.resolveTo(true) };
    videoService = { getConfig: jasmine.createSpy('getConfig').and.returnValue(of(config())) };
    history = { newest: jasmine.createSpy('newest').and.resolveTo([]) };
    handoff = { open: jasmine.createSpy('open').and.resolveTo(true) };
    // A fresh response each time: a response's data can only be read once.
    fetchSpy = spyOn(window, 'fetch').and.callFake(async () => new Response(new Blob(['starter'], { type: 'image/webp' })));
    originalTag = (window as any).gtag;
    tag = (window as any).gtag = jasmine.createSpy('gtag');
    TestBed.configureTestingModule({
      imports: [FirstVideoDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: AuthService, useValue: { authOutcome: outcome, credits$: credits.asObservable() } },
        { provide: Router, useValue: router },
        { provide: VideoGenerationService, useValue: videoService },
        { provide: ImageHistoryReaderService, useValue: history },
        { provide: VideoHandoffService, useValue: handoff }
      ]
    });
    fixture = TestBed.createComponent(FirstVideoDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    if (originalTag === undefined) delete (window as any).gtag;
    else (window as any).gtag = originalTag;
  });

  it('offers every new account a first video: starter pictures, an idea chosen, and the price on the button', async () => {
    await finishSignIn();
    expect(component.visible()).toBeTrue();
    expect(component.pictures().map(picture => picture.id)).toEqual(STARTER_CHARACTERS.map(starter => `starter-${starter.id}`));
    expect(component.selectedPicture()!.starter).toBe(STARTER_CHARACTERS[0]);
    expect(component.motion().id).toBe(STARTER_CHARACTERS[0].motion!);
    expect(component.creditBalance).toBe(200);
    expect(component.primaryLabel).toBe('Make my video · 70 credits');
    expect(steps()).toEqual([{ action: 'shown', own_pictures: 0, send_to: 'G-NQ1MYQTHLM' }]);
    const text = document.body.textContent!;
    expect(text).toContain('200 free credits');
    expect(text).toContain('A 5-second video with sound uses 70.');
    expect(document.body.querySelectorAll('.first-video-picture').length).toBe(4);
  });

  it('waits for the sign-in to settle before showing', () => {
    jasmine.clock().install();
    try {
      outcome.set(signedUp());
      fixture.detectChanges();
      jasmine.clock().tick(799);
      expect(history.newest).not.toHaveBeenCalled();
      jasmine.clock().tick(1);
      expect(history.newest).toHaveBeenCalledTimes(1);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('stays away from returning users, linked sign-in methods and sign-ins without an account id', async () => {
    await finishSignIn(signedUp({ isNewUser: false }));
    await finishSignIn(signedUp({ isNewUser: false, linked: true }));
    await finishSignIn(signedUp({ userId: null }));
    expect(component.visible()).toBeFalse();
    expect(tag).not.toHaveBeenCalled();
    expect(videoService.getConfig).not.toHaveBeenCalled();
  });

  it('does not interrupt someone who signed up on their way to the video page', async () => {
    router.url = '/video?from=animate';
    await finishSignIn();
    expect(component.visible()).toBeFalse();
    expect(actions()).toEqual([]);
  });

  it('is not shown while video is paused or cannot be reached', async () => {
    videoService.getConfig.and.returnValue(of(config({ service: { accepting_jobs: false } })));
    await finishSignIn();
    videoService.getConfig.and.returnValue(throwError(() => new Error('offline')));
    await finishSignIn(signedUp({ userId: 'account-2' }));
    expect(component.visible()).toBeFalse();
    expect(actions()).toEqual([]);
  });

  it("puts the person's own pictures first and starts with the newest", async () => {
    history.newest.and.resolveTo([ownImage('newest'), ownImage('older')]);
    await finishSignIn();
    expect(history.newest).toHaveBeenCalledOnceWith(4);
    expect(component.pictures().map(picture => picture.id)).toEqual(
      ['own-newest', 'own-older', ...STARTER_CHARACTERS.map(starter => `starter-${starter.id}`)]);
    expect(component.selectedPicture()!.own!.UUID).toBe('newest');
    expect(component.motion()).toBe(MOTION_SUGGESTIONS[0]);
    expect(steps()[0].own_pictures).toBe(2);
    expect(document.body.querySelectorAll('.first-video-yours').length).toBe(2);
  });

  it('queues a video of their own picture as a history image, at the price shown', async () => {
    history.newest.and.resolveTo([ownImage('newest')]);
    await finishSignIn();
    component.selectMotion(MOTION_SUGGESTIONS[2]);
    await component.makeVideo();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(handoff.open).toHaveBeenCalledOnceWith({
      image: component.pictures()[0].own!, source: 'history', prompt: MOTION_SUGGESTIONS[2].prompt, audioPrompt: MOTION_SUGGESTIONS[2].audio,
      submit: true, expectedCost: 70
    });
    expect(component.ideas()).toEqual(MOTION_SUGGESTIONS);       // their own picture: the general ideas only
    expect(component.visible()).toBeFalse();
    expect(steps().pop()).toEqual({ action: 'video', picture: 'own', motion: MOTION_SUGGESTIONS[2].id, send_to: 'G-NQ1MYQTHLM' });
  });

  it("sends a starter picture as an upload, with that picture's own idea and its sound", async () => {
    await finishSignIn();
    const cat = component.pictures().find(picture => picture.starter?.id === 'rockstar-cat')!;
    const solo = cat.starter!.signature!;
    component.selectPicture(cat);
    expect(component.ideas()).toEqual([solo, ...MOTION_SUGGESTIONS]);   // offered first
    expect(component.motion()).toBe(solo);                              // and chosen to begin with
    fixture.detectChanges();
    expect(document.body.querySelector('app-motion-suggestions button')!.textContent).toContain('Guitar solo');
    await component.makeVideo();
    expect(fetchSpy).toHaveBeenCalledOnceWith('assets/starters/rockstar-cat.webp');
    const sent = handoff.open.calls.mostRecent().args[0];
    expect(sent).toEqual(jasmine.objectContaining({ source: 'upload', submit: true, expectedCost: 70, prompt: solo.prompt, audioPrompt: solo.audio }));
    expect(sent.image).toEqual(jasmine.objectContaining({ UUID: 'starter-rockstar-cat', width: 768, height: 768 }));
    expect(sent.image.blob.size).toBeGreaterThan(0);
    expect(steps().pop()).toEqual(jasmine.objectContaining({ action: 'video', picture: 'starter', motion: 'guitar-solo' }));
  });

  it("starts each starter on an idea that exists: its own, or a general one named for it", async () => {
    await finishSignIn();
    for (const picture of component.pictures()) {
      component.selectPicture(picture);
      const starter = picture.starter!;
      expect(starter.signature || MOTION_SUGGESTIONS.some(idea => idea.id === starter.motion)).withContext(starter.id).toBeTruthy();
      expect(component.ideas()).withContext(starter.id).toContain(component.motion());
    }
  });

  it("keeps an idea the person chose themselves when they pick another picture, unless it belongs to the old one", async () => {
    await finishSignIn();
    const picture = (id: string) => component.pictures().find(choice => choice.starter?.id === id)!;
    component.selectMotion(MOTION_SUGGESTIONS[3]);
    component.selectPicture(picture('rockstar-cat'));
    expect(component.motion()).toBe(MOTION_SUGGESTIONS[3]);              // a general idea goes with any picture
    component.selectMotion(picture('rockstar-cat').starter!.signature!);
    component.selectPicture(picture('snow-leopard'));                    // the guitar solo is not offered here
    expect(component.motion().id).toBe(picture('snow-leopard').starter!.motion!);
    expect(component.ideas()).toContain(component.motion());
  });

  it('lets them describe the video in their own words instead of picking an idea', async () => {
    await finishSignIn();
    const box = () => document.body.querySelector<HTMLTextAreaElement>('textarea.first-video-own');
    const mainButton = () => document.body.querySelector<HTMLButtonElement>('.first-video-primary')!;
    expect(component.choices()).toEqual([...MOTION_SUGGESTIONS, WRITE_YOUR_OWN]);   // offered last, after the ideas
    expect(box()).toBeNull();

    component.selectMotion(WRITE_YOUR_OWN);
    fixture.detectChanges();
    expect(component.selectedChoiceId).toBe('own');
    expect(box()).not.toBeNull();
    expect(mainButton().disabled).toBeTrue();               // nothing written yet
    await component.makeVideo();
    expect(handoff.open).not.toHaveBeenCalled();

    box()!.value = '  She pulls out a sword and strikes a pose.  ';
    box()!.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(mainButton().disabled).toBeFalse();
    await component.makeVideo();
    const sent = handoff.open.calls.mostRecent().args[0];
    expect(sent.prompt).toBe('She pulls out a sword and strikes a pose.');
    expect(sent.audioPrompt).toBeUndefined();               // the video chooses the sound
    expect(sent).toEqual(jasmine.objectContaining({ source: 'upload', submit: true, expectedCost: 70 }));
    // Analytics learns that they wrote their own, never what they wrote.
    expect(steps().pop()).toEqual({ action: 'video', picture: 'starter', motion: 'own', send_to: 'G-NQ1MYQTHLM' });
    expect(JSON.stringify(tag.calls.allArgs())).not.toContain('sword');
  });

  it('goes back to an idea, keeps their words while the step is open, and starts empty next time', async () => {
    await finishSignIn();
    component.selectMotion(WRITE_YOUR_OWN);
    component.onOwnDescription({ target: { value: 'He juggles three glowing rings.' } } as any);
    component.selectPicture(component.pictures()[2]);        // another picture: still writing their own
    expect(component.writingOwn()).toBeTrue();
    expect(component.choices()[0]).toBe(component.pictures()[2].starter!.signature!);
    component.selectMotion(MOTION_SUGGESTIONS[1]);            // an idea after all
    expect(component.writingOwn()).toBeFalse();
    await component.makeVideo();
    expect(handoff.open.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
      prompt: MOTION_SUGGESTIONS[1].prompt, audioPrompt: MOTION_SUGGESTIONS[1].audio }));
    component.selectMotion(WRITE_YOUR_OWN);
    expect(component.ownDescription()).toBe('He juggles three glowing rings.');

    await finishSignIn(signedUp({ userId: 'account-2' }));    // a different new account in this browser
    expect(component.writingOwn()).toBeFalse();
    expect(component.ownDescription()).toBe('');
  });

  it('only fills in the video page when the price cannot be shown or the credits do not cover it', async () => {
    videoService.getConfig.and.returnValue(of(config({ durations: [6], prices: { '6': 110 } })));
    await finishSignIn();
    expect(component.price()).toBeNull();
    expect(component.primaryLabel).toBe('Continue to the video page');
    await component.makeVideo();
    expect(handoff.open.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ submit: false, expectedCost: undefined }));

    videoService.getConfig.and.returnValue(of(config()));
    credits.next({ credits: 40 });
    await finishSignIn(signedUp({ userId: 'account-2' }));
    expect(component.price()).toBe(70);
    expect(component.canQueueNow).toBeFalse();
    expect(component.primaryLabel).toBe('Continue to the video page');
    await component.makeVideo();
    expect(handoff.open.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ submit: false, expectedCost: 70 }));
  });

  it('stays open and says so when a starter picture or the video page cannot be loaded', async () => {
    await finishSignIn();
    fetchSpy.and.resolveTo(new Response(null, { status: 404 }));
    await component.makeVideo();
    expect(handoff.open).not.toHaveBeenCalled();
    expect(component.problem()).toContain('could not be loaded');
    expect(component.visible()).toBeTrue();
    expect(component.starting()).toBeFalse();

    fetchSpy.and.rejectWith(new Error('offline'));
    await component.makeVideo();
    expect(component.problem()).toContain('could not be loaded');

    fetchSpy.and.callFake(async () => new Response(new Blob(['starter'], { type: 'image/webp' })));
    handoff.open.and.resolveTo(false);
    await component.makeVideo();
    expect(component.problem()).toContain('could not be opened');
    expect(component.visible()).toBeTrue();
  });

  it('ignores a second press while the first is still starting', async () => {
    await finishSignIn();
    fetchSpy.and.returnValue(new Promise(() => {}));
    void component.makeVideo();
    void component.makeVideo();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(component.starting()).toBeTrue();
  });

  it('"Make a picture first" closes it and goes to the image page', async () => {
    router.url = '/characters';
    await finishSignIn();
    await component.makePictureFirst();
    expect(router.navigateByUrl).toHaveBeenCalledOnceWith('/');
    expect(component.visible()).toBeFalse();
    expect(actions()).toEqual(['shown', 'picture']);
    expect(handoff.open).not.toHaveBeenCalled();
  });

  it('closes on "Maybe later" or the X, and does not come back for the same sign-in', async () => {
    await finishSignIn();
    component.onVisibleChange(false);
    expect(component.visible()).toBeFalse();
    expect(actions()).toEqual(['shown', 'later']);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.visible()).toBeFalse();
    expect(history.newest).toHaveBeenCalledTimes(1);
  });

  it('does not open if the price list is still loading when the page is left', async () => {
    videoService.getConfig.and.returnValue(NEVER);
    await finishSignIn();
    fixture.destroy();
    expect(component.visible()).toBeFalse();
  });
});
