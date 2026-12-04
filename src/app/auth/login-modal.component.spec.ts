import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { AuthService } from './auth.service';
import { LoginCtaContext } from './account-cta.service';
import { LoginModalComponent } from './login-modal.component';

describe('LoginModalComponent', () => {
  let component: LoginModalComponent;
  let startLogin: jasmine.Spy;

  beforeEach(() => {
    startLogin = jasmine.createSpy('startLogin');
    TestBed.configureTestingModule({
      imports: [LoginModalComponent],
      providers: [provideNoopAnimations(), { provide: AuthService, useValue: { startLogin } }]
    });
    component = TestBed.createComponent(LoginModalComponent).componentInstance;
  });

  const messageFor = (context: LoginCtaContext | null): string => {
    component.context = context;
    return component.loginMessage;
  };

  it('says what signing in is for, for the place it was opened from', () => {
    expect(messageFor({ reason: 'animate' })).toContain('turn this image into a video');
    expect(messageFor({ reason: 'results' })).toContain('turn one of these images into a video');
    expect(messageFor({ reason: 'wait-screen' })).toContain('keeps its place in line');
    expect(messageFor({ reason: 'priority', requiredCredits: 15 })).toContain('This request costs 15 credits.');
    // The Account panel's Login button, and no context at all, get the general offer.
    for (const context of [{ reason: 'panel' } as LoginCtaContext, { reason: 'panel-bar' } as LoginCtaContext, null]) {
      expect(messageFor(context)).toContain('get 200 credits');
      expect(component.dialogHeader).toBe('Sign in');
    }
    expect(messageFor({ reason: 'generic', title: 'Sign in to edit an image', message: 'Start with a picture.' })).toBe('Start with a picture.');
    expect(component.dialogHeader).toBe('Sign in to edit an image');
  });

  it('carries the reason and the return page into the sign-in, so a new account can be traced to its prompt', () => {
    component.context = { reason: 'panel' };
    component.loginGoogle();
    expect(startLogin).toHaveBeenCalledOnceWith('google', 'login', 'panel', undefined);
    component.context = { reason: 'animate', returnPath: '/video' };
    component.loginDiscord();
    expect(startLogin.calls.mostRecent().args).toEqual(['discord', 'login', 'animate', '/video']);
  });
});
