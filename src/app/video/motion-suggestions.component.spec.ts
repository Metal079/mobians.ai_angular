import { ComponentFixture, TestBed } from '@angular/core/testing';
import { STARTER_CHARACTERS } from '../starter-characters';
import { MotionSuggestionsComponent } from './motion-suggestions.component';
import { MOTION_SUGGESTIONS, MotionSuggestion } from './motion-suggestions';

describe('MotionSuggestionsComponent', () => {
  let fixture: ComponentFixture<MotionSuggestionsComponent>;
  const buttons = () => Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
  const starterIdeas = STARTER_CHARACTERS.flatMap(starter => starter.signature ? [starter.signature] : []);

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [MotionSuggestionsComponent] });
    fixture = TestBed.createComponent(MotionSuggestionsComponent);
    fixture.detectChanges();
  });

  it('shows every idea as a button and reports the one tapped', () => {
    const chosen: MotionSuggestion[] = [];
    fixture.componentInstance.chosen.subscribe(suggestion => chosen.push(suggestion));
    expect(buttons().map(button => button.textContent!.trim())).toEqual(MOTION_SUGGESTIONS.map(suggestion => suggestion.label));
    buttons()[1].click();
    expect(chosen).toEqual([MOTION_SUGGESTIONS[1]]);
    expect(fixture.nativeElement.querySelector('[role="group"]').getAttribute('aria-label')).toBe('What happens in the video');
  });

  it('marks the selected idea for sight and for screen readers', () => {
    fixture.componentRef.setInput('selectedId', MOTION_SUGGESTIONS[2].id);
    fixture.detectChanges();
    expect(buttons().map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false']);
    expect(buttons()[2].classList).toContain('selected');
  });

  it("shows the list it is given, such as a starter picture's own idea ahead of the general ones", () => {
    fixture.componentRef.setInput('suggestions', [starterIdeas[0], ...MOTION_SUGGESTIONS]);
    fixture.componentRef.setInput('selectedId', starterIdeas[0].id);
    fixture.detectChanges();
    expect(buttons().length).toBe(MOTION_SUGGESTIONS.length + 1);
    expect(buttons()[0].textContent!.trim()).toBe(starterIdeas[0].label);
    expect(buttons()[0].getAttribute('aria-pressed')).toBe('true');
  });

  it('gives every idea a description and a sound, with nothing that spins the character around', () => {
    const all = [...MOTION_SUGGESTIONS, ...starterIdeas];
    expect(starterIdeas.length).toBeGreaterThan(0);
    for (const idea of all) {
      expect(idea.prompt.length).withContext(idea.id).toBeGreaterThan(40);
      expect(idea.audio.length).withContext(idea.id).toBeGreaterThan(10);
      expect(idea.prompt).withContext(idea.id).not.toMatch(/twirl|spin/i);
      expect(idea.label.length).withContext(idea.id).toBeLessThan(20);     // fits a button on a phone
    }
    // The general ideas go on any picture, so each keeps the character facing the camera.
    for (const idea of MOTION_SUGGESTIONS) expect(idea.prompt).withContext(idea.id).toMatch(/camera/);
    expect(new Set(all.map(idea => idea.id)).size).toBe(all.length);
    expect(new Set(all.map(idea => idea.prompt)).size).toBe(all.length);
  });
});
