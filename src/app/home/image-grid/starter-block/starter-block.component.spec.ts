import { ComponentFixture, TestBed } from '@angular/core/testing';
import { STARTER_CHARACTERS, StarterCharacter } from 'src/app/starter-characters';
import { StarterBlockComponent } from './starter-block.component';

describe('StarterBlockComponent', () => {
  let fixture: ComponentFixture<StarterBlockComponent>;
  let element: HTMLElement;
  const tiles = () => Array.from(element.querySelectorAll<HTMLButtonElement>('.starter-tile'));

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StarterBlockComponent] });
    fixture = TestBed.createComponent(StarterBlockComponent);
    element = fixture.nativeElement;
    fixture.detectChanges();
  });

  it('says what the site makes and that it is free, and shows the example characters', () => {
    expect(element.querySelector('h2')!.textContent).toBe('Make your own Sonic-style, furry or anime character');
    expect(element.querySelector('.starter-lead')!.textContent).toContain('Free, no account needed');
    expect(tiles().length).toBe(STARTER_CHARACTERS.length);
    tiles().forEach((tile, index) => {
      const example = STARTER_CHARACTERS[index];
      expect(tile.getAttribute('aria-label')).toBe(`Make your own ${example.name}`);
      const picture = tile.querySelector('img')!;
      expect(picture.getAttribute('src')).toBe(`assets/starters/${example.id}-384.webp`);
      expect(picture.alt).toBe(example.alt);
      expect(tile.textContent).toContain(example.name);
    });
  });

  it('reports the example that was tapped', () => {
    const chosen: StarterCharacter[] = [];
    fixture.componentInstance.chosen.subscribe(example => chosen.push(example));
    tiles()[2].click();
    expect(chosen).toEqual([STARTER_CHARACTERS[2]]);
  });

  it('asks for the file picker only from its own link, and keeps every click from the grid behind it', () => {
    let referenceRequests = 0;
    fixture.componentInstance.referenceRequested.subscribe(() => referenceRequests++);
    const reachedGrid = jasmine.createSpy('grid click');     // the grid opens a file picker on any click it receives
    element.parentElement!.addEventListener('click', reachedGrid);
    try {
      element.querySelector<HTMLElement>('.starter-title')!.click();
      tiles()[0].click();
      expect(referenceRequests).toBe(0);
      element.querySelector<HTMLButtonElement>('.starter-reference')!.click();
      expect(referenceRequests).toBe(1);
      expect(reachedGrid).not.toHaveBeenCalled();
    } finally {
      element.parentElement!.removeEventListener('click', reachedGrid);
    }
  });

  it('gives every example a prompt that starts an original character and spells out what it wears', () => {
    for (const example of STARTER_CHARACTERS) {
      expect(example.prompt).withContext(example.id).toMatch(/^mobian, original character, solo, /);
      expect(example.prompt).withContext(example.id).toMatch(/hoodie|raincoat|jacket/);
      expect(example.prompt).withContext(example.id).toMatch(/upper body/);
    }
    expect(new Set(STARTER_CHARACTERS.map(example => example.prompt)).size).toBe(STARTER_CHARACTERS.length);
  });
});
