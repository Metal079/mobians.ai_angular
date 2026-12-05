import { AfterViewInit, Directive, ElementRef, OnDestroy, inject, input } from '@angular/core';
import { WhatsNewService } from './whats-new.service';

/**
 * Put on a post's title in the What's new window: once the whole title has been on screen, the post counts as
 * seen by this person (only once; posts further down count when they are scrolled to).
 */
@Directive({ selector: '[appAnnouncementSeen]', standalone: true })
export class AnnouncementSeenDirective implements AfterViewInit, OnDestroy {
  readonly appAnnouncementSeen = input.required<number>();
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly whatsNew = inject(WhatsNewService);
  private observer?: IntersectionObserver;

  ngAfterViewInit(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      this.whatsNew.record(this.appAnnouncementSeen(), 'view');
      this.observer?.disconnect();
    }, { threshold: 1 });
    this.observer.observe(this.element.nativeElement);
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
  }
}
