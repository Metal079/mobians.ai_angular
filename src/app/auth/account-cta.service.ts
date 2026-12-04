import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

// 'wait-screen', 'results' and 'animate' are the sign-up prompts shown to visitors with no account;
// 'panel' is the Login button in the floating Account panel, 'panel-bar' its one-line form on a phone.
export type LoginCtaReason = 'priority' | 'upscale' | 'hires' | 'session-expired' | 'generic'
  | 'wait-screen' | 'results' | 'animate' | 'panel' | 'panel-bar';

export interface LoginCtaContext {
  reason?: LoginCtaReason;
  title?: string;
  message?: string;
  requiredCredits?: number;
  /** Where to land after signing in, when it is not the page the visitor is on. */
  returnPath?: string;
}

export type CreditPurchaseCtaReason = 'insufficient-credits' | 'profile-menu' | 'backend-402' | 'generic';

export interface CreditPurchaseCtaContext {
  reason?: CreditPurchaseCtaReason;
  requiredCredits?: number;
  currentCredits?: number;
  requestedMode?: 'priority' | 'upscale' | 'hires' | 'generate' | 'video';
  message?: string;
}

@Injectable({ providedIn: 'root' })
export class AccountCtaService {
  private readonly loginRequestSubject = new Subject<LoginCtaContext>();
  private readonly creditPurchaseRequestSubject = new Subject<CreditPurchaseCtaContext>();

  readonly loginRequests$ = this.loginRequestSubject.asObservable();
  readonly creditPurchaseRequests$ = this.creditPurchaseRequestSubject.asObservable();

  requestLogin(context: LoginCtaContext = {}): void {
    this.loginRequestSubject.next(context);
  }

  requestCreditPurchase(context: CreditPurchaseCtaContext = {}): void {
    this.creditPurchaseRequestSubject.next(context);
  }
}
