import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { ImageEditorService, IMAGE_EDIT_MODEL } from './image-editor.service';
import { SharedService } from '../shared.service';
import { environment } from 'src/environments/environment';

describe('Production image editor availability', () => {
  let service: ImageEditorService;
  let http: HttpTestingController;
  let user: BehaviorSubject<any>;
  const klein = { model_id: IMAGE_EDIT_MODEL, is_active: true, credit_cost: 20,
    default_steps: 4, supported_operations: ['instruction_edit'] };
  beforeEach(() => {
    user = new BehaviorSubject<any>(null);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: SharedService, useValue: { getUserData: () => user, getUserDataValue: () => user.value } }] });
    service = TestBed.inject(ImageEditorService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('uses only production Klein for an ordinary signed-in account', fakeAsync(() => {
    user.next({ user_id: 'ordinary-account' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [
      { ...klein, model_id: 'Qwen-Image-2.1', default_steps: 40 }, klein,
      { ...klein, model_id: 'FLUX.2-klein-9B' }] });
    tick();
    expect(service.available()).toBeTrue(); expect(service.activeModel()).toBe(IMAGE_EDIT_MODEL);
    expect(service.defaultSteps()).toBe(4); expect(service.priorityCreditCost()).toBe(20);
  }));

  it('offers an editor under evaluation beside Klein only where the backend lists one', fakeAsync(() => {
    const h3 = { model_id: 'MiniMax-H3-Image', display_name: 'MiniMax H3 Image', is_active: true, credit_cost: 0,
      default_steps: 6, supported_operations: ['instruction_edit'], editor_only: true, evaluation_only: true };
    user.next({ user_id: 'developer' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [h3, { ...klein, model_id: 'Qwen-Image-2.1' }, klein] });
    tick();
    expect(service.models().map(model => [model.id, model.evaluation])).toEqual([[IMAGE_EDIT_MODEL, false], ['MiniMax-H3-Image', true]]);
    expect(service.activeModel()).toBe(IMAGE_EDIT_MODEL); expect(service.evaluation()).toBeFalse();
    service.choose('MiniMax-H3-Image');
    expect(service.activeModel()).toBe('MiniMax-H3-Image'); expect(service.defaultSteps()).toBe(6);
    expect(service.priorityCreditCost()).toBeNull(); expect(service.evaluation()).toBeTrue();
    service.choose('Qwen-Image-2.1');                        // not offered: the choice stays
    expect(service.activeModel()).toBe('MiniMax-H3-Image');
    void service.refresh();                                  // the choice survives a refresh that still lists it
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [klein, h3] }); tick();
    expect(service.activeModel()).toBe('MiniMax-H3-Image'); expect(service.defaultSteps()).toBe(6);
    void service.refresh();                                  // and falls back to Klein when it is no longer listed
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [klein] }); tick();
    expect(service.models().length).toBe(1); expect(service.activeModel()).toBe(IMAGE_EDIT_MODEL);
    expect(service.defaultSteps()).toBe(4); expect(service.priorityCreditCost()).toBe(20); expect(service.evaluation()).toBeFalse();
  }));

  it('offers a rewritten instruction only for the test editors that list a prompt enhancer', fakeAsync(() => {
    const test = (model_id: string, default_steps: number, supports_prompt_enhancer: boolean) => ({ model_id, display_name: model_id,
      is_active: true, credit_cost: 0, default_steps, supported_operations: ['instruction_edit'], editor_only: true,
      evaluation_only: true, supports_prompt_enhancer });
    user.next({ user_id: 'developer' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [{ ...klein, supports_prompt_enhancer: true },
      test('MiniMax-H3-Image', 6, true), test('P-H3-Image', 8, true), test('Plain-Test-Editor', 4, false)] });
    tick();
    expect(service.models().map(model => [model.id, model.enhancer])).toEqual([[IMAGE_EDIT_MODEL, false],
      ['MiniMax-H3-Image', true], ['P-H3-Image', true], ['Plain-Test-Editor', false]]);
    expect(service.enhancer()).toBeFalse(); expect(service.enhance()).toBeFalse();
    service.choose('MiniMax-H3-Image'); expect(service.enhancer()).toBeTrue(); expect(service.enhance()).toBeFalse();
    service.enhance.set(true);
    service.choose('P-H3-Image');                            // the choice carries over to another editor that offers it
    expect([service.defaultSteps(), service.enhancer(), service.enhance()]).toEqual([8, true, true]);
    service.choose('Plain-Test-Editor');                     // and is cleared by one that does not
    expect([service.enhancer(), service.enhance()]).toEqual([false, false]);
    service.choose('P-H3-Image'); service.enhance.set(true); service.choose(IMAGE_EDIT_MODEL);
    expect([service.enhancer(), service.enhance()]).toEqual([false, false]);
  }));

  it('offers a model tried as Klein’s replacement alone, with its rewrite on until the visitor turns it off', fakeAsync(() => {
    const test = (model_id: string, extra = {}) => ({ model_id, display_name: model_id, is_active: true, credit_cost: 0,
      default_steps: 6, supported_operations: ['instruction_edit'], editor_only: true, evaluation_only: true,
      supports_prompt_enhancer: true, ...extra });
    const preview = { models: [klein, test('P-H3-Image'),
      test('MiniMax-H3-Image', { replaces_site_editor: true, prompt_enhancer_default: true, credit_cost: 20 })] };
    user.next({ user_id: 'developer' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush(preview); tick();
    expect(service.available()).toBeTrue();
    expect(service.models().map(model => model.id)).toEqual(['MiniMax-H3-Image']);
    expect([service.activeModel(), service.defaultSteps(), service.enhancer(), service.enhance()])
      .toEqual(['MiniMax-H3-Image', 6, true, true]);
    // It is presented as the site's editor: not as a test model, and with the priority price the catalog shows.
    expect([service.evaluation(), service.replacement(), service.priorityCreditCost()]).toEqual([false, true, 20]);
    service.choose(IMAGE_EDIT_MODEL); service.choose('P-H3-Image');     // neither is offered while the preview is on
    expect(service.activeModel()).toBe('MiniMax-H3-Image');
    service.enhance.set(false);                              // the visitor's own choice survives a refresh
    void service.refresh();
    http.expectOne(`${environment.apiBaseUrl}/models`).flush(preview); tick();
    expect([service.activeModel(), service.enhance()]).toEqual(['MiniMax-H3-Image', false]);
    void service.refresh();                                  // without the preview the test models stand beside Klein again
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [klein, test('P-H3-Image'), test('MiniMax-H3-Image')] }); tick();
    expect(service.models().map(model => model.id)).toEqual([IMAGE_EDIT_MODEL, 'P-H3-Image', 'MiniMax-H3-Image']);
    expect([service.activeModel(), service.enhance()]).toEqual(['MiniMax-H3-Image', false]);
    expect([service.evaluation(), service.replacement(), service.priorityCreditCost()]).toEqual([true, false, null]);
    // The preview needs Klein in the catalog like every other state of the editor.
    void service.refresh();
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: preview.models.slice(1) }); tick();
    expect(service.available()).toBeFalse(); expect(service.models()).toEqual([]);
  }));

  it('reads what a model can do from its catalog entry and keeps Klein to its own limits', fakeAsync(() => {
    const test = (model_id: string, extra = {}) => ({ model_id, display_name: model_id, is_active: true, credit_cost: 0,
      default_steps: 6, supported_operations: ['instruction_edit'], editor_only: true, evaluation_only: true, ...extra });
    const abilities = { max_reference_images: 4, output_shapes: ['1:1', '16:9', 'wide', 5, '0:1'], numbered_pictures: true, reference_short_edge: 1024, supports_extend: true };
    user.next({ user_id: 'developer' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [{ ...klein, ...abilities },
      test('MiniMax-H3-Image', abilities), test('Plain-Test-Editor'), test('Odd-Test-Editor', { max_reference_images: 'four', output_shapes: '16:9', reference_short_edge: -5 })] });
    tick();
    const read = () => [service.maxReferences(), service.shapes(), service.numbered(), service.referenceShortEdge(), service.canExtend()];
    expect(read()).toEqual([2, [], false, 0, false]);                             // Klein, whatever its entry says
    service.choose('MiniMax-H3-Image');
    expect(read()).toEqual([3, ['1:1', '16:9'], true, 1024, true]);                 // only shapes written as a ratio
    service.choose('Plain-Test-Editor'); expect(read()).toEqual([2, [], false, 0, false]); // an entry that says nothing
    service.choose('Odd-Test-Editor'); expect(read()).toEqual([2, [], false, 0, false]);   // or says it wrongly
  }));

  it('takes MiniMax H3 Image as the site’s editor where the catalog lists it as one', fakeAsync(() => {
    // What the backend lists once H3's row is on: no evaluation mark, its row's price, the rewrite on by default.
    const h3 = { model_id: 'MiniMax-H3-Image', display_name: 'MiniMax H3 Image', is_active: true, credit_cost: 40,
      default_steps: 6, supported_operations: ['instruction_edit'], editor_only: true, evaluation_only: false,
      replaces_site_editor: false, supports_prompt_enhancer: true, prompt_enhancer_default: true,
      max_reference_images: 4, output_shapes: ['1:1', '16:9'], numbered_pictures: true, reference_short_edge: 1024, supports_extend: true };
    const test = { model_id: 'P-H3-Image', display_name: 'Pruna P-H3 Image', is_active: true, credit_cost: 0, default_steps: 8,
      supported_operations: ['instruction_edit'], editor_only: true, evaluation_only: true, supports_prompt_enhancer: true };
    user.next({ user_id: 'ordinary-account' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [h3] }); tick();
    expect(service.available()).toBeTrue();
    expect(service.models().map(model => [model.id, model.evaluation])).toEqual([['MiniMax-H3-Image', false]]);
    expect([service.activeModel(), service.defaultSteps(), service.priorityCreditCost()]).toEqual(['MiniMax-H3-Image', 6, 40]);
    // The site's editor: a priority lane at its price, no test-model or replacement presentation, the rewrite ticked.
    expect([service.evaluation(), service.replacement(), service.enhancer(), service.enhance()]).toEqual([false, false, true, true]);
    expect([service.maxReferences(), service.shapes(), service.numbered(), service.referenceShortEdge(), service.canExtend()])
      .toEqual([3, ['1:1', '16:9'], true, 1024, true]);
    service.enhance.set(false);                              // the visitor's choice survives a refresh
    void service.refresh();                                  // a development backend lists a test editor beside it
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [test, h3] }); tick();
    expect(service.models().map(model => [model.id, model.evaluation])).toEqual([['MiniMax-H3-Image', false], ['P-H3-Image', true]]);
    expect([service.activeModel(), service.enhance()]).toEqual(['MiniMax-H3-Image', false]);
    service.choose('P-H3-Image'); expect([service.evaluation(), service.priorityCreditCost()]).toEqual([true, null]);
    void service.refresh();                                  // a catalog with both editors: the preferred one, alone
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [klein, h3] }); tick();
    expect(service.models().map(model => model.id)).toEqual(['MiniMax-H3-Image']);
    expect(service.activeModel()).toBe('MiniMax-H3-Image');
    void service.refresh();                                  // switched back: Klein again, as it always was
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [klein] }); tick();
    expect(service.models().map(model => model.id)).toEqual([IMAGE_EDIT_MODEL]);
    expect([service.activeModel(), service.defaultSteps(), service.priorityCreditCost(), service.enhancer(), service.enhance()])
      .toEqual([IMAGE_EDIT_MODEL, 4, 20, false, false]);
    expect([service.maxReferences(), service.shapes(), service.numbered(), service.canExtend()]).toEqual([2, [], false, false]);
    void service.refresh();                                  // H3 marked as under evaluation and nothing else: no editor
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [{ ...h3, evaluation_only: true }] }); tick();
    expect(service.available()).toBeFalse(); expect(service.models()).toEqual([]);
  }));

  it('does not fall back to a retired model when Klein is unavailable', fakeAsync(() => {
    user.next({ user_id: 'ordinary-account' });
    http.expectOne(`${environment.apiBaseUrl}/models`).flush({ models: [{ ...klein, model_id: 'Qwen-Image-2.1' }] });
    tick(); expect(service.available()).toBeFalse(); expect(service.priorityCreditCost()).toBeNull();
    expect(service.models()).toEqual([]);
  }));

  it('does not invalidate editor availability when the same account refreshes its credits', fakeAsync(() => {
    user.next({ user_id:'ordinary-account', credits:100 });
    const pending=http.expectOne(`${environment.apiBaseUrl}/models`);
    user.next({ user_id:'ordinary-account', credits:80 });
    http.expectNone(`${environment.apiBaseUrl}/models`);
    pending.flush({ models:[klein] }); tick();
    expect(service.available()).toBeTrue();
    user.next({ user_id:'ordinary-account', credits:80 });
    http.expectNone(`${environment.apiBaseUrl}/models`);
    expect(service.available()).toBeTrue();
  }));

  it('keeps the edit draft when switching Image modes and opens character edits in a dialog', () => {
    service.available.set(true); spyOn(service, 'refresh').and.resolveTo();
    const draft = { prompt: 'Make the jacket blue' };
    service.showInline(draft);
    expect(service.presentation()).toBe('inline');
    service.showGenerator();
    expect(service.presentation()).toBe('hidden'); expect(service.context()).toBe(draft);
    service.showInline(); expect(service.context()).toBe(draft);
    service.open({ characterId: 'character' });
    expect(service.presentation()).toBe('dialog'); expect(service.context()?.characterId).toBe('character');
  });

  it('keeps a pending job visible when leaving the Image page', () => {
    service.context.set({}); service.presentation.set('inline'); service.pending.set(true);
    service.leaveImagePage();
    expect(service.presentation()).toBe('dialog'); expect(service.pending()).toBeTrue();
    expect(service.context()).not.toBeNull();
  });

  describe('first-use tutorial', () => {
    const key = (owner: string) => `mobians:image-edit-tutorial:v1:${owner}`;
    beforeEach(() => {
      localStorage.removeItem(key('tutorial-a')); localStorage.removeItem(key('tutorial-b'));
      spyOn(service, 'refresh').and.resolveTo();
      user.next({ user_id:'tutorial-a' }); service.available.set(true);
    });
    afterEach(() => {
      localStorage.removeItem(key('tutorial-a')); localStorage.removeItem(key('tutorial-b'));
    });

    it('opens on entry, remembers dismissal, and can be reopened without changing the draft', () => {
      const draft = { characterId:'mica', lookId:'day', prompt:'Make it nighttime' };
      service.open(draft);
      expect(service.tutorialVisible()).toBeTrue();
      expect(localStorage.getItem(key('tutorial-a'))).toBeNull();
      service.dismissTutorial();
      expect(localStorage.getItem(key('tutorial-a'))).toBe('seen');
      service.showGenerator(); service.showInline();
      expect(service.tutorialVisible()).toBeFalse();
      expect(service.context()).toBe(draft);
      service.showTutorial();
      expect(service.tutorialVisible()).toBeTrue();
      expect(service.context()).toBe(draft); expect(service.pending()).toBeFalse();
    });

    it('reads a previous session dismissal and isolates account changes', () => {
      localStorage.setItem(key('tutorial-a'), 'seen');
      service.showInline(); expect(service.tutorialVisible()).toBeFalse();
      user.next({ user_id:'tutorial-b' }); service.open({ characterId:'mica' });
      expect(service.tutorialVisible()).toBeTrue();
      user.next({ user_id:'tutorial-a' });
      expect(service.tutorialVisible()).toBeFalse();
      service.dismissTutorial();
      expect(localStorage.getItem(key('tutorial-b'))).toBeNull();
    });

    it('does not count navigation or credit refresh as dismissal', () => {
      service.showInline(); expect(service.tutorialVisible()).toBeTrue();
      user.next({ user_id:'tutorial-a', credits:80 });
      expect(service.tutorialVisible()).toBeTrue();
      service.showGenerator(); expect(service.tutorialVisible()).toBeFalse();
      service.showInline(); expect(service.tutorialVisible()).toBeTrue();
      expect(localStorage.getItem(key('tutorial-a'))).toBeNull();
      service.close(); expect(service.tutorialVisible()).toBeFalse();
    });

    it('keeps a session fallback when browser storage is unavailable', () => {
      spyOn(localStorage, 'getItem').and.throwError('blocked');
      spyOn(localStorage, 'setItem').and.throwError('blocked');
      service.showInline(); service.dismissTutorial(); service.showInline();
      expect(service.tutorialVisible()).toBeFalse();
      service.showTutorial(); expect(service.tutorialVisible()).toBeTrue();
    });

    it('does not interrupt a pending edit or open for signed-out accounts', () => {
      service.context.set({}); service.pending.set(true); service.showInline();
      expect(service.tutorialVisible()).toBeFalse();
      service.pending.set(false); user.next(null); service.showTutorial();
      expect(service.tutorialVisible()).toBeFalse();
    });
  });

  it('ignores a late catalog response after sign-out and disallows banned accounts', fakeAsync(() => {
    user.next({ user_id: 'ordinary-account' });
    const pending = http.expectOne(`${environment.apiBaseUrl}/models`);
    user.next(null); pending.flush({ models: [klein] }); tick();
    expect(service.available()).toBeFalse(); expect(service.priorityCreditCost()).toBeNull();
    user.next({ user_id:'banned', is_banned:true }); tick();
    http.expectNone(`${environment.apiBaseUrl}/models`); expect(service.available()).toBeFalse();
  }));
});
