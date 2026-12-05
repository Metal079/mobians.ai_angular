import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { NotificationService } from '../notification.service';
import { ImageEditorComponent } from './image-editor.component';
import { ImageEditorService, IMAGE_EDIT_MODEL } from './image-editor.service';
import { StableDiffusionService } from '../stable-diffusion.service';
import { GenerationLockService } from '../generation-lock.service';
import { CharactersService, recipeFromImage } from '../characters/characters.service';
import { SharedService } from '../shared.service';
import { MobiansImage } from 'src/_shared/mobians-image.interface';

describe('Image editing workflows', () => {
  let fixture: ComponentFixture<ImageEditorComponent>;
  let component: ImageEditorComponent;
  let editor: any;
  let api: any;
  let characters: any;
  let user: BehaviorSubject<any>;
  let lock: any;
  let source: MobiansImage;
  let auth: any;
  let credits: BehaviorSubject<any>;

  beforeEach(async () => {
    user = new BehaviorSubject(null);
    editor = { owner: '', available: signal(true), context: signal(null), pending: signal(false), presentation: signal('dialog'), priorityCreditCost: signal(20), activeModel: signal(IMAGE_EDIT_MODEL), defaultSteps: signal(4), enhancer: signal(false), enhance: signal(false), maxReferences: signal(2), shapes: signal<string[]>([]), numbered: signal(false), referenceShortEdge: signal(0), canExtend: signal(false), refresh: jasmine.createSpy().and.resolveTo() };
    credits = new BehaviorSubject({ credits: 100 });
    auth = { credits$: credits, getCredits: () => credits.value.credits,
      updateCredits: jasmine.createSpy().and.callFake((value: number) => credits.next({ credits: value })),
      refreshCredits: jasmine.createSpy().and.resolveTo({ credits: 100 }) };
    api = { submitJob: jasmine.createSpy().and.returnValue(of({ job_id: 'edit-job' })),
      getJobStatus: jasmine.createSpy().and.returnValue(of({ status: 'pending' })),
      cancelJob: jasmine.createSpy().and.returnValue(of({ status: 'success' })) };
    characters = { requestSave: jasmine.createSpy(), get: jasmine.createSpy(), media: jasmine.createSpy() };
    lock = { tryAcquire: jasmine.createSpy().and.returnValue(true), release: jasmine.createSpy() };
    await TestBed.configureTestingModule({ imports: [ImageEditorComponent], providers: [
      { provide: ImageEditorService, useValue: editor }, { provide: StableDiffusionService, useValue: api },
      { provide: CharactersService, useValue: characters }, { provide: GenerationLockService, useValue: lock },
      { provide: SharedService, useValue: { getUserData: () => user } },
      { provide: AuthService, useValue: auth },
      { provide: NotificationService, useValue: { userId: 'this-browser' } },
    ] }).overrideComponent(ImageEditorComponent, { set: { template: '', imports: [] } }).compileComponents();
    fixture = TestBed.createComponent(ImageEditorComponent); component = fixture.componentInstance;
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 96;
    const blob = await (await fetch(canvas.toDataURL('image/png'))).blob();
    source = { UUID: 'source', blob, prompt: 'Pink hedgehog, green eyes', width: 64, height: 96, aspectRatio: 'portrait' };
    editor.owner = 'owner';
    spyOn<any>(component, 'saveDraft').and.resolveTo();
    localStorage.removeItem('mobians:pending-job');
  });
  afterEach(() => fixture.destroy());

  it('keeps the original appearance and setup separate from editing instructions when saving a look', async () => {
    const recipe = { ...recipeFromImage(source), model: 'retired-model' };
    await component.open({ image: source, characterId: 'character', lookId: 'look', recipe });
    const result = { ...source, UUID: 'edited', model: IMAGE_EDIT_MODEL, prompt: 'Make the shirt red.',
      editProvenance: { instruction: 'Make the shirt red.', parent_image_uuid: 'source' } };
    component.result.set(result); component.saveLook();
    const [saved, characterId, setup] = characters.requestSave.calls.mostRecent().args;
    expect(saved.prompt).toBe(source.prompt); expect(saved.editProvenance).toEqual(result.editProvenance);
    expect(characterId).toBe('character'); expect(setup.model).toBe('retired-model');
  });

  it('loads saved pixels independently of an unavailable source model', async () => {
    await component.open({});
    characters.get.and.resolveTo({ id: 'character', default_image_id: 'look', images: [{ id: 'look', recipe: { model: 'retired' } }] });
    characters.media.and.resolveTo(source.blob);
    component.pickTarget = 'base';
    await component.chooseCharacter({ characterId: 'character', imageId: 'look', name: 'Amy' });
    expect(characters.media).toHaveBeenCalledWith('character', 'look');
    expect(component.base()?.image.width).toBe(64); expect(component.base()?.image.height).toBe(96);
  });

  it('submits one result with references in order and cancels without losing the main image', async () => {
    await component.open({ image: source, characterId: 'character', lookId: 'look' });
    await component.choose({ ...source, UUID: 'reference-a' }, 'reference');
    await component.choose({ ...source, UUID: 'reference-b' }, 'reference');
    await component.choose({ ...source, UUID: 'excess' }, 'reference');
    component.prompt = 'Use the outfit in image 2.';
    await component.generate();
    const request = api.submitJob.calls.mostRecent().args[0];
    expect(request.model).toBe(IMAGE_EDIT_MODEL); expect(request.batch_size).toBe(1);
    expect(request.is_dev_job).toBeFalse();
    expect(request.job_type).toBe('instruction_edit'); expect(request.steps).toBe(4);
    expect(request.client_id).toBe('this-browser');   // so only this device is told when the edit is ready
    expect(request.reference_images).toEqual(component.refs().map(ref => ref.data));
    expect(request.reference_images.length).toBe(2); expect(request.character_look_id).toBe('look');
    await component.cancel();
    expect(api.cancelJob).toHaveBeenCalledWith('edit-job'); expect(editor.pending()).toBeFalse();
    expect(component.base()?.image.UUID).toBe('source'); expect(lock.release).toHaveBeenCalled();
  });

  it('takes as many more pictures as the model allows and sends a chosen shape without a selection', async () => {
    editor.maxReferences.set(3); editor.shapes.set(['1:1', '16:9']);
    await component.open({ image: source });
    for (const id of ['b', 'c', 'd', 'excess']) await component.choose({ ...source, UUID: id }, 'reference');
    expect(component.refs().map(ref => ref.image.UUID)).toEqual(['b', 'c', 'd']);
    component.prompt = 'Put them side by side.'; component.hasMask = true; component.painting = true;
    spyOn<any>(component, 'exportedMask').and.returnValue('data:image/png;base64,mask');
    const sent = async () => { api.submitJob.calls.reset(); await component.generate(); await component.cancel(); return api.submitJob.calls.mostRecent().args[0]; };
    let request = await sent();                              // no shape chosen: image 1's, and the selection goes along
    expect('output_shape' in request).toBeFalse(); expect(request.mask_image).toBe('data:image/png;base64,mask');
    expect(request.reference_images.length).toBe(3); expect(request.reference_image_uuids).toEqual(['b', 'c', 'd']);
    component.shape = '16:9'; component.shapeChanged();
    expect(component.shaped).toBeTrue(); expect(component.painting).toBeFalse();
    request = await sent();
    expect(request.output_shape).toBe('16:9'); expect(request.mask_image).toBeUndefined();
    component.shape = '5:4';                                 // not one the model offers
    expect(component.shaped).toBeFalse(); expect('output_shape' in await sent()).toBeFalse();
    // Another model with Klein's limits: what it does not take is dropped.
    component.shape = '16:9'; editor.choose = jasmine.createSpy(); editor.evaluation = signal(false);
    editor.maxReferences.set(2); editor.shapes.set([]);
    component.chooseModel('FLUX.2-klein-4B');
    expect(component.refs().length).toBe(2); expect(component.shape).toBe('');
    expect(component.shapeName('16:9')).toBe('Wide (16:9)'); expect(component.shapeName('1:1')).toBe('Square (1:1)');
    expect(component.shapeName('3:4')).toBe('Portrait (3:4)'); expect(component.shapeName('4:3')).toBe('Landscape (4:3)');
  });

  it('extends image 1 to a wider shape without an instruction, and only when it can', async () => {
    editor.maxReferences.set(3); editor.shapes.set(['2:3', '9:16', '16:9']); editor.canExtend.set(true);
    await component.open({ image: source });                 // 64x96
    component.extend = true;
    expect(component.extending).toBeFalse(); expect(component.extendBlocked).toBe('');     // no shape chosen yet
    expect(component.canGenerate).toBeFalse();
    for (const shape of ['2:3', '9:16']) {                   // its own shape, and a taller one
      component.shape = shape;
      expect(component.extendBlocked).toContain('wider than image 1'); expect(component.extending).toBeFalse();
    }
    component.shape = '16:9';
    expect(component.extendBlocked).toBe(''); expect(component.extending).toBeTrue(); expect(component.canGenerate).toBeTrue();
    component.prompt = 'ignored words';
    await component.generate();
    let request = api.submitJob.calls.mostRecent().args[0];
    expect([request.extend_image, request.output_shape, request.prompt, request.mask_image]).toEqual([true, '16:9', '', undefined]);
    expect(request.reference_images).toEqual([]);
    await component.cancel();
    // Another picture is in the way; so is a model that cannot extend. Either way the edit is an ordinary one again.
    await component.choose({ ...source, UUID: 'second' }, 'reference');
    expect(component.extendBlocked).toContain('image 1 only'); expect(component.extending).toBeFalse();
    await component.generate();
    request = api.submitJob.calls.mostRecent().args[0];
    expect('extend_image' in request).toBeFalse(); expect(request.prompt).toBe('ignored words');
    await component.cancel();
    component.removeReference(component.refs()[0]); editor.canExtend.set(false);
    expect(component.extending).toBeFalse();
    editor.choose = jasmine.createSpy(); editor.evaluation = signal(false);
    component.chooseModel('another'); expect(component.extend).toBeFalse();
  });

  it('shrinks the pictures after the first for a model that asks for it', async () => {
    editor.referenceShortEdge.set(32);
    await component.open({ image: source });
    await component.choose({ ...source, UUID: 'large' }, 'reference');
    const [reference] = component.refs();
    expect([reference.image.width, reference.image.height]).toEqual([32, 48]);     // 64x96 with its short edge at 32
    const bitmap = await createImageBitmap(reference.image.blob!);
    expect([bitmap.width, bitmap.height]).toEqual([32, 48]); bitmap.close();
    expect(reference.data.startsWith('data:image/png')).toBeTrue();
    expect([component.base()!.image.width, component.base()!.image.height]).toEqual([64, 96]);    // image 1 is sent as it is
    editor.referenceShortEdge.set(0);
    await component.choose({ ...source, UUID: 'as-is' }, 'reference');
    expect(component.refs()[1].image.width).toBe(64);
  });

  it('frames the preview by image 1, or by a result in another shape while that is shown', async () => {
    await component.open({ image: source });
    expect(component.previewSize).toEqual({ width: 64, height: 96 });
    component.result.set({ ...source, UUID: 'result', width: 160, height: 90 });
    component.comparison = 'after';
    expect(component.previewSize).toEqual({ width: 64, height: 96 });              // a result in image 1's shape: as before
    (component as any).shapedResult = true;
    expect(component.previewSize).toEqual({ width: 160, height: 90 });
    component.comparison = 'before';
    expect(component.previewSize).toEqual({ width: 64, height: 96 });
  });

  it('uses the previous result as the parent for Edit again', async () => {
    await component.open({ image: source });
    component.result.set({ ...source, UUID: 'edited', editProvenance: { instruction: 'Red shirt', root_image_uuid: 'root' } });
    await component.editAgain(); component.prompt = 'Blue shirt'; await component.generate();
    const request = api.submitJob.calls.mostRecent().args[0];
    expect(request.parent_image_uuid).toBe('edited'); expect(request.root_image_uuid).toBe('root');
    expect(component.result()).toBeNull();
  });

  it('shows a note about the model only for Klein and for a test model', () => {
    editor.evaluation = signal(false); editor.replacement = signal(false);
    expect(component.modelNote).toBe('NSFW edits do not work well with this model.');     // Klein, the site's editor
    editor.activeModel.set('MiniMax-H3-Image');
    expect(component.modelNote).toBe('');                                                  // another site editor
    editor.evaluation.set(true);
    expect(component.modelNote).toContain('Test model');                                   // a model under evaluation
    editor.evaluation.set(false); editor.replacement.set(true);
    expect(component.modelNote).toBe('');                                                  // one shown in the site editor's place
  });

  it('uses Klein 4B at the same priority price without changing the source', async () => {
    await component.open({ image: source });
    component.prompt = 'Make the shirt red.'; component.queueType = 'priority';
    await component.generate();
    const request = api.submitJob.calls.mostRecent().args[0];
    expect(request.model).toBe(IMAGE_EDIT_MODEL);
    expect(request.expected_credit_cost).toBe(20);
    expect(request.steps).toBe(4); expect(request.batch_size).toBe(1);
    expect(component.base()?.image.UUID).toBe('source');
  });

  it('submits a chosen evaluation editor with its own steps on the free queue', async () => {
    editor.evaluation = signal(false);
    editor.choose = jasmine.createSpy().and.callFake((id: string) => {
      editor.activeModel.set(id); editor.defaultSteps.set(6); editor.priorityCreditCost.set(null); editor.evaluation.set(true);
    });
    await component.open({ image: source }); component.prompt = 'Make the jacket blue'; component.queueType = 'priority';
    component.chooseModel('MiniMax-H3-Image');
    expect(component.queueType).toBe('free');
    await component.generate();
    const request = api.submitJob.calls.mostRecent().args[0];
    expect([request.model, request.steps, request.queue_type, request.expected_credit_cost, request.batch_size])
      .toEqual(['MiniMax-H3-Image', 6, 'free', undefined, 1]);
    expect('enhance_prompt' in request).toBeFalse();
  });

  it('asks for a rewritten instruction only when the chosen editor offers one and the visitor ticked it', async () => {
    await component.open({ image: source }); component.prompt = 'Make the jacket blue';
    const sent = async () => { await component.generate(); component['finish'](); return api.submitJob.calls.mostRecent().args[0]; };
    editor.enhance.set(true);                               // a stale choice on a model without an enhancer (Klein)
    expect('enhance_prompt' in await sent()).toBeFalse();
    editor.activeModel.set('P-H3-Image'); editor.defaultSteps.set(8); editor.enhancer.set(true);
    expect((await sent()).enhance_prompt).toBeTrue();
    editor.enhance.set(false);
    expect('enhance_prompt' in await sent()).toBeFalse();
  });

  it('clears images and pending state when the account changes', async () => {
    await component.open({ image: source }); editor.pending.set(true);
    editor.owner = ''; user.next(null);
    expect(component.base()).toBeNull(); expect(component.refs()).toEqual([]);
    expect(editor.context()).toBeNull(); expect(editor.pending()).toBeFalse();
    expect(lock.release).toHaveBeenCalled();
  });

  it('rejects invalid seeds before acquiring the generation lock', async () => {
    await component.open({ image: source }); component.prompt = 'Red shirt'; component.seed = 1.5;
    await component.generate(); expect(api.submitJob).not.toHaveBeenCalled(); expect(lock.tryAcquire).not.toHaveBeenCalled();
  });

  it('requires a base image and never falls back to text generation', async () => {
    await component.open({}); component.prompt = 'Make the jacket red';
    await component.generate();
    expect(component.canGenerate).toBeFalse(); expect(api.submitJob).not.toHaveBeenCalled();
    await component.choose(source, 'base'); await component.generate();
    expect(api.submitJob.calls.mostRecent().args[0].job_type).toBe('instruction_edit');
    expect(api.submitJob.calls.mostRecent().args[0].model).toBe(IMAGE_EDIT_MODEL);
  });

  it('shows and submits the server price for exactly one priority image', async () => {
    await component.open({ image: source }); component.prompt = 'Red shirt'; component.queueType = 'priority';
    editor.priorityCreditCost.set(23);
    api.submitJob.and.returnValue(of({ job_id: 'edit-job', credits_used: 23, credits_remaining: 77 }));
    await component.generate();
    expect(api.submitJob.calls.mostRecent().args[0].expected_credit_cost).toBe(23);
    expect(api.submitJob.calls.mostRecent().args[0].queue_type).toBe('priority');
    expect(auth.updateCredits).toHaveBeenCalledWith(77); expect(component.credits()).toBe(77);
  });

  it('keeps the free queue usable with insufficient priority credits', async () => {
    await component.open({ image: source }); component.prompt = 'Red shirt'; credits.next({ credits: 0 });
    component.queueType = 'priority'; await component.generate();
    expect(component.insufficientCredits).toBeTrue(); expect(api.submitJob).not.toHaveBeenCalled();
    component.queueType = 'free'; await component.generate();
    expect(api.submitJob.calls.mostRecent().args[0].queue_type).toBe('free');
  });

  it('refreshes changed prices without retrying a charge automatically', async () => {
    await component.open({ image: source }); component.prompt = 'Red shirt'; component.queueType = 'priority';
    api.submitJob.and.returnValue(throwError(() => ({ status: 409, error: { detail: 'Review the updated price.' } })));
    await component.generate();
    expect(editor.refresh).toHaveBeenCalled(); expect(api.submitJob).toHaveBeenCalledTimes(1);
    expect(component.error()).toBe('Review the updated price.'); expect(editor.pending()).toBeFalse();
  });

  it('refreshes the balance after cancelling a paid pending job', async () => {
    await component.open({ image: source }); component.prompt = 'Red shirt'; component.queueType = 'priority';
    await component.generate(); api.cancelJob.and.returnValue(of({ credits_refunded: 20 }));
    await component.cancel();
    expect(component.status()).toContain('20 credits refunded'); expect(auth.refreshCredits).toHaveBeenCalled();
  });

  it('restores a painted selection without turning the black mask background into paint', async () => {
    await component.open({ image: source });
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 96;
    component.mask = { nativeElement: canvas };
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'white'; context.fillRect(16, 16, 16, 16); component.hasMask = true;
    const encoded = (component as any).exportedMask(); component.clearMask();
    await (component as any).restoreSelection(encoded);
    expect(context.getImageData(0, 0, 1, 1).data[3]).toBe(0);
    expect(context.getImageData(20, 20, 1, 1).data[3]).toBe(255);
    expect((component as any).exportedMask()).toBe(encoded);
  });
});
