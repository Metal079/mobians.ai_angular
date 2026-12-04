import { Component, EventEmitter, Input, Output } from '@angular/core';
import { MOTION_SUGGESTIONS, MotionSuggestion } from './motion-suggestions';

/**
 * The video ideas as a row of buttons, for the first-video step. Colours follow the text around it
 * and the theme's accent, so it reads the same in every theme's dialog.
 */
@Component({
  selector: 'app-motion-suggestions',
  standalone: true,
  template: `
    <div class="motion-chips" role="group" aria-label="What happens in the video">
      @for (suggestion of suggestions; track suggestion.id) {
        <button type="button" [class.selected]="suggestion.id === selectedId" [attr.aria-pressed]="suggestion.id === selectedId"
                (click)="chosen.emit(suggestion)">{{ suggestion.label }}</button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .motion-chips { display: flex; flex-wrap: wrap; gap: .45rem; }
    button {
      min-height: 38px; padding: .45rem .8rem; border-radius: 999px; cursor: pointer;
      border: 1px solid color-mix(in srgb, currentColor 38%, transparent);
      background: color-mix(in srgb, currentColor 7%, transparent);
      color: inherit; font: inherit; font-size: .8rem; font-weight: 700; line-height: 1.2;
    }
    button:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
    button.selected, button.selected:hover {
      border-color: var(--theme-primary-border, #2a63c2);
      background: var(--theme-primary, #2f6fd6);
      color: var(--theme-primary-text, #fff);
    }
    button:focus-visible { outline: 2px solid var(--theme-primary-outline, #2f6fd6); outline-offset: 2px; }
  `]
})
export class MotionSuggestionsComponent {
  @Input() selectedId: string | null = null;
  /** The buttons to show. The general ideas unless the caller has its own list. */
  @Input() suggestions: readonly MotionSuggestion[] = MOTION_SUGGESTIONS;
  @Output() chosen = new EventEmitter<MotionSuggestion>();
}
