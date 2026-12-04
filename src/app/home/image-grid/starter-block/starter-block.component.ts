import { Component, EventEmitter, Output } from '@angular/core';
import { STARTER_CHARACTERS, StarterCharacter, starterThumbnail } from 'src/app/starter-characters';

/**
 * What a first-time visitor sees in the empty image grid: one line saying what the site makes, and
 * four example characters. Tapping one writes its prompt and starts a free generation, so a first
 * image is one tap away with nothing to type.
 *
 * Why: the empty grid used to say only "Type a prompt and hit generate to start", above an empty
 * prompt box: a new visitor, most of them on a phone, got no picture of what the site does and
 * had to write a prompt before seeing anything (2026-12-03).
 *
 * The image grid decides who sees this (see ImageGridComponent.showStarters): visitors with no
 * account and nothing in the prompt box. It fills the grid's box, so nothing moves when the
 * generation starts.
 */
@Component({
  selector: 'app-starter-block',
  templateUrl: './starter-block.component.html',
  styleUrls: ['./starter-block.component.css'],
  standalone: true
})
export class StarterBlockComponent {
  /** The example the visitor tapped. */
  @Output() chosen = new EventEmitter<StarterCharacter>();
  /** "Use a picture as a reference": the grid opens its file picker, as a click on the empty grid used to. */
  @Output() referenceRequested = new EventEmitter<void>();

  readonly examples = STARTER_CHARACTERS;
  readonly thumbnail = starterThumbnail;
}
