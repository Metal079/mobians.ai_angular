import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { distinctUntilChanged, firstValueFrom, map } from 'rxjs';
import { environment } from 'src/environments/environment';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { SharedService } from '../shared.service';
import type { CharacterRecipe } from '../characters/characters.service';

export const IMAGE_EDIT_MODEL = 'FLUX.2-klein-4B';
/** The editors the site can use for visitors, the preferred one first (the backend's image_edit.SITE_EDITORS). The
 *  catalog lists one of them, without the evaluation mark: that one is the site's editor. Which one is the backend's
 *  choice (the model table), so switching the site from Klein to MiniMax H3 Image needs no change here. */
export const IMAGE_EDIT_MODELS = ['MiniMax-H3-Image', IMAGE_EDIT_MODEL];
/** An editing model the catalog offers: the site's editor, or one under evaluation (`evaluation`), which only a
 *  development backend lists: it is free, has no priority lane, and goes to the test queue.
 *  `enhancer`: the worker can rewrite the instruction for this model first (a language model that sees the pictures);
 *  `enhanceDefault`: that rewrite is on until the visitor turns it off.
 *  `replacement`: a development backend is trying this model in the site editor's place, so the editor offers it alone
 *  and presents it as the site's editor would look after the switch (with the priority price the catalog shows for it).
 *  What a model can do beyond Klein's "one image to edit, two references, the source's own shape":
 *  `maxReferences`: pictures beside image 1; `shapes`: result shapes to choose in place of image 1's ("16:9");
 *  `numbered`: the pictures are presented as one numbered set, without "image to edit" and "references";
 *  `referenceShortEdge`: pictures 2..N are shrunk to this short edge before they are sent (0: sent as they are);
 *  `extend`: image 1 can be widened to a chosen shape without being touched (the visitor types nothing). */
export interface ImageEditModel { id: string; name: string; steps: number; priorityCreditCost: number | null; evaluation: boolean;
  enhancer: boolean; enhanceDefault: boolean; replacement: boolean;
  maxReferences: number; shapes: string[]; numbered: boolean; referenceShortEdge: number; extend: boolean; }
/** Klein's own limits, which no catalog entry changes. */
export const KLEIN_REFERENCES = 2;
const SHAPE = /^[1-9]\d?:[1-9]\d?$/;
export interface ImageEditorContext {
  image?: MobiansImage;
  characterId?: string;
  characterName?: string;
  lookId?: string;
  recipe?: CharacterRecipe;
  prompt?: string;
}

@Injectable({ providedIn: 'root' })
export class ImageEditorService {
  private readonly http = inject(HttpClient);
  private readonly shared = inject(SharedService);
  readonly available = signal(false);
  readonly context = signal<ImageEditorContext | null>(null);
  readonly pending = signal(false);
  readonly presentation = signal<'dialog' | 'inline' | 'hidden'>('dialog');
  readonly priorityCreditCost = signal<number | null>(null);
  readonly activeModel = signal(IMAGE_EDIT_MODEL);
  readonly defaultSteps = signal(4);
  readonly models = signal<ImageEditModel[]>([]);
  /** The chosen model is presented as a test model: free, no priority lane, a note that says so. */
  readonly evaluation = signal(false);
  /** The chosen model is one tried in the site editor's place: presented as the site's editor, without a note. */
  readonly replacement = signal(false);
  /** The chosen model's abilities (see ImageEditModel). */
  readonly maxReferences = signal(KLEIN_REFERENCES);
  readonly shapes = signal<string[]>([]);
  readonly numbered = signal(false);
  readonly referenceShortEdge = signal(0);
  readonly canExtend = signal(false);
  /** Whether the chosen model offers a rewrite of the instruction, and whether the visitor asked for one. */
  readonly enhancer = signal(false);
  readonly enhance = signal(false);
  readonly tutorialVisible = signal(false);
  private tutorialOwner = '';
  private readonly tutorialSeen = new Set<string>();
  private version = 0;
  constructor() {
    this.shared.getUserData().pipe(
      map(user => `${user?.user_id || ''}:${!!user?.is_banned}`),
      distinctUntilChanged(),
    ).subscribe(() => { this.hideTutorial(); void this.refresh(); });
  }
  get owner(): string { return String(this.shared.getUserDataValue()?.user_id || ''); }
  async refresh(): Promise<void> {
    const version = ++this.version;
    this.available.set(false);
    this.priorityCreditCost.set(null);
    if (!this.owner || this.shared.getUserDataValue()?.is_banned) return;
    try {
      const catalog = await firstValueFrom(this.http.get<any>(`${environment.apiBaseUrl}/models`));
      if (version === this.version) {
        // The site's editor (one of IMAGE_EDIT_MODELS, not marked as under evaluation), plus any editor the backend
        // marks as under evaluation. Retired editors are neither.
        const siteEditor = (m: any) => IMAGE_EDIT_MODELS.includes(m.model_id) && !m.evaluation_only;
        const offered: ImageEditModel[] = catalog.models
          .filter((m: any) => m.is_active && m.supported_operations?.includes('instruction_edit')
            && (siteEditor(m) || (m.editor_only && m.evaluation_only)))
          .map((m: any) => ({ id: m.model_id, name: m.display_name || m.model_id, steps: m.default_steps,
            evaluation: !siteEditor(m),
            enhancer: m.model_id !== IMAGE_EDIT_MODEL && !!m.supports_prompt_enhancer,
            enhanceDefault: m.model_id !== IMAGE_EDIT_MODEL && !!m.supports_prompt_enhancer && !!m.prompt_enhancer_default,
            replacement: !siteEditor(m) && !!m.replaces_site_editor,
            // Klein keeps its own limits whatever its entry says; another model's come from its entry.
            maxReferences: m.model_id !== IMAGE_EDIT_MODEL && Number.isInteger(m.max_reference_images) && m.max_reference_images >= 1
              ? m.max_reference_images - 1 : KLEIN_REFERENCES,
            shapes: m.model_id !== IMAGE_EDIT_MODEL && Array.isArray(m.output_shapes)
              ? m.output_shapes.filter((shape: unknown) => typeof shape === 'string' && SHAPE.test(shape)) : [],
            numbered: m.model_id !== IMAGE_EDIT_MODEL && !!m.numbered_pictures,
            referenceShortEdge: m.model_id !== IMAGE_EDIT_MODEL && Number.isInteger(m.reference_short_edge) && m.reference_short_edge > 0
              ? m.reference_short_edge : 0,
            extend: m.model_id !== IMAGE_EDIT_MODEL && !!m.supports_extend,
            priorityCreditCost: Number.isInteger(m.credit_cost) && m.credit_cost > 0 ? m.credit_cost : null }))
          .sort((a: ImageEditModel, b: ImageEditModel) => Number(a.evaluation) - Number(b.evaluation));
        // Should a catalog ever list two of them, the preferred one is the site's editor and the other is not offered.
        const site = IMAGE_EDIT_MODELS.map(id => offered.find(model => model.id === id && !model.evaluation)).find(Boolean);
        const editors = offered.filter(model => model.evaluation || model === site);
        // A model tried in the site editor's place is offered alone, as it would be after the switch.
        const replacement = editors.find(model => model.replacement);
        const shown = replacement ? [replacement] : editors;
        this.models.set(site ? shown : []);
        // The editor exists only with a site editor. A choice made earlier survives a refresh while it is still offered.
        if (site) this.use(shown.find(model => model.id === this.activeModel()) ?? replacement ?? site);
        this.available.set(!!site);
      }
    } catch { /* A catalog outage must not enable an editor with stale pricing. */ }
  }
  choose(id: string): void {
    const model = this.models().find(item => item.id === id);
    if (model && !this.pending()) this.use(model);
  }
  private use(model: ImageEditModel): void {
    this.activeModel.set(model.id);
    this.defaultSteps.set(model.steps);
    this.priorityCreditCost.set(model.priorityCreditCost);
    this.evaluation.set(model.evaluation && !model.replacement);
    this.replacement.set(model.replacement);
    this.maxReferences.set(model.maxReferences); this.shapes.set(model.shapes);
    this.numbered.set(model.numbered); this.referenceShortEdge.set(model.referenceShortEdge);
    this.canExtend.set(model.extend);
    // The rewrite choice carries over between models that offer it (and over a refresh) and is cleared by one
    // that does not. Coming from a model without it, the choice starts at the new model's default.
    const offeredBefore = this.enhancer();
    this.enhancer.set(model.enhancer);
    if (!model.enhancer) this.enhance.set(false);
    else if (!offeredBefore) this.enhance.set(model.enhanceDefault);
  }
  open(context: ImageEditorContext): void {
    if (this.available() && !this.pending()) {
      this.presentation.set('dialog');
      this.context.set(context); void this.refresh();
      this.showTutorial(true);
    }
  }
  showInline(context: ImageEditorContext = {}): void {
    if (!this.context()) {
      if (!this.available() || this.pending()) return;
      this.context.set(context); void this.refresh();
    }
    this.presentation.set('inline');
    this.showTutorial(true);
  }
  showGenerator(): void { this.hideTutorial(); this.presentation.set('hidden'); }
  leaveImagePage(): void {
    this.hideTutorial();
    if (this.presentation() !== 'dialog') this.presentation.set(this.pending() ? 'dialog' : 'hidden');
  }
  close(): void { if (!this.pending()) { this.hideTutorial(); this.context.set(null); } }

  // Versioned and account-scoped: one person's dismissal must not hide another's introduction.
  private tutorialKey(owner: string): string { return `mobians:image-edit-tutorial:v1:${owner}`; }
  showTutorial(firstUseOnly = false): void {
    const owner = this.owner;
    if (!owner || !this.context() || this.pending() || this.shared.getUserDataValue()?.is_banned) return;
    const key = this.tutorialKey(owner);
    let seen = this.tutorialSeen.has(key);
    try { seen ||= localStorage.getItem(key) === 'seen'; } catch { /* Session fallback for blocked storage. */ }
    if (firstUseOnly && seen) return;
    this.tutorialOwner = owner;
    this.tutorialVisible.set(true);
  }
  dismissTutorial(): void {
    if (this.tutorialVisible() && this.tutorialOwner === this.owner) {
      const key = this.tutorialKey(this.owner);
      this.tutorialSeen.add(key);
      try { localStorage.setItem(key, 'seen'); } catch { /* Keep the session dismissal. */ }
    }
    this.hideTutorial();
  }
  private hideTutorial(): void { this.tutorialVisible.set(false); this.tutorialOwner = ''; }
}
