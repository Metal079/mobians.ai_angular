import { effect, ChangeDetectorRef, Component, Input, Output, EventEmitter, OnInit, ViewChild } from '@angular/core';
import { SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterOutlet } from '@angular/router';
import { GenerationModelSettings, StableDiffusionService, SubmitJobResponse } from 'src/app/stable-diffusion.service';
import { AspectRatio } from 'src/_shared/aspect-ratio.interface';
import { MobiansImage } from 'src/_shared/mobians-image.interface';
import { firstValueFrom, of, Subject, Subscription, timer } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { takeWhile, takeUntil, finalize, exhaustMap, tap, retryWhen, scan, delayWhen, timeout } from 'rxjs/operators';
import { SharedService } from 'src/app/shared.service';
import { MessageService } from 'primeng/api';
import { v5 as uuidv5 } from 'uuid';
import { NotificationService } from 'src/app/notification.service';
import { SwPush } from '@angular/service-worker';
import { environment } from 'src/environments/environment';
import { BlobMigrationService } from 'src/app/blob-migration.service';
import { DestroyRef, inject } from '@angular/core';
import { GenerationLockService } from 'src/app/generation-lock.service';
import { AuthService } from 'src/app/auth/auth.service';
import { DynamicPromptingConfig } from 'src/_shared/generation-request.interface';
import { RegionalPromptingConfig } from 'src/_shared/regional-prompting.interface';
import { RegionalEditorService, RegionalReuseRequest } from './regional-editor/regional-editor.service';
import { RegionalStatusChipComponent } from './regional-editor/regional-status-chip.component';
import { RegionalLoraCatalogService } from './regional-editor/regional-lora-catalog.service';
import { findCatalogLora, loraKeys, sameLora } from './regional-editor/regional-loras';
import {
  buildRegionalPayload, describeRegionLoraSkips, describeRegionNumbers, emptyRegionalConfig, normaliseRegionalConfig,
  RegionalPayloadOptions, RegionalPayloadReport, regionalJobLabel, regionalStatus, RegionalStatus, resolveRegionalCapability,
  restoreRegionalConfig,
} from './regional-editor/regional-state';
import { ImageHistoryPanelComponent } from './image-history-panel/image-history-panel.component';
import { ResultImageActionsService } from '../image-grid/result-image-actions.service';
import { GenerationOptionsPanelComponent } from './generation-options-panel/generation-options-panel.component';
import { LorasPanelComponent } from './loras-panel/loras-panel.component';
import { DynamicPromptApplyEvent, DynamicPromptHelperComponent } from './dynamic-prompt-helper/dynamic-prompt-helper.component';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { TextareaModule } from 'primeng/textarea';
import { HintComponent } from 'src/app/hint/hint.component';
import { AprilFoolsService } from 'src/app/april-fools.service';
import { AccountCtaService } from 'src/app/auth/account-cta.service';
import { trackEvent, trackFirst } from 'src/app/analytics';
import { StarterCharacter } from 'src/app/starter-characters';
import { DynamicPromptLibraryStateService } from 'src/app/dynamic-prompt-library-state.service';
import { CharacterHandoff, CharacterLink, CharactersService, CharacterUnlinkReason, characterPrompt } from 'src/app/characters/characters.service';
import { addCharacterText, insertableCharacterText } from 'src/app/characters/character-prompt-merge';
import { MAX_DYNAMIC_TEMPLATE_CHARS, MAX_PROMPT_CHARS } from './prompt-limits';
import { InpaintingMaskService } from 'src/app/inpainting-mask.service';
import { IMAGE_EDIT_MODELS, ImageEditorService } from 'src/app/image-editor/image-editor.service';
import { CharacterPickerComponent } from 'src/app/characters/character-picker.component';
import { imageDownloadConcurrency, runImageDownloadPool } from './image-download-pool';
import { HistoryDiagnosticsService } from 'src/app/history-diagnostics.service';
import { supportsLocalHistory, unsupportedHistoryError } from 'src/app/history-storage';
import { StableTextareaAutosizeDirective } from './stable-textarea-autosize.directive';

interface PendingGenerationJob {
  job_id: string;
  request?: any;
  /** The linked character's added prompt text. Kept beside `request`, which is spread into later submits. */
  characterInserted?: string;
  createdAt?: number;
  savedGeneratedImages?: string[];
  phase?: 'saving';
  expectedImageCount?: number;
}

@Component({
    selector: 'app-options',
    templateUrl: './options.component.html',
    styleUrls: ['./options.component.css'],
    standalone: true,
    imports: [
      CommonModule,
      FormsModule,
      RouterOutlet,
      ButtonModule,
      TooltipModule,
      TextareaModule,
      StableTextareaAutosizeDirective,
      HintComponent,
      GenerationOptionsPanelComponent,
      ImageHistoryPanelComponent,
      LorasPanelComponent,
      DynamicPromptHelperComponent,
      CharacterPickerComponent,
      RegionalStatusChipComponent
    ]
})
export class OptionsComponent implements OnInit {
  get localHistorySupported(): boolean { return supportsLocalHistory(); }
  readonly imageEditor = inject(ImageEditorService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly historyDiagnostics = inject(HistoryDiagnosticsService);
  private readonly characters = inject(CharactersService);
  private readonly characterMask = inject(InpaintingMaskService);
  private readonly resultImageActions = inject(ResultImageActionsService);
  get loadedCharacterName(): string { return this.characters.activeCharacter()?.name || ''; }
  private applyingCharacter = false;
  private readonly characterEffect = effect(() => { if (!this.characters.activeCharacter()) this.characterUndo = null; });

  private characterUndo: {
    request: any; referenceImage?: MobiansImage; aspectRatio: AspectRatio;
    hiresEnabled: boolean; mask: string;
    /** The character that was linked before this load; Undo links it again. */
    link?: CharacterLink | null;
  } | null = null;
  get canUndoCharacter(): boolean { return !!this.characterUndo; }
  private subscription!: Subscription;
  private referenceImageSubscription!: Subscription;
  @ViewChild(ImageHistoryPanelComponent) historyPanel?: ImageHistoryPanelComponent;
  private settingsHydrated = false;
  modelSettings: GenerationModelSettings[] = [];
  modelsLoading = true;
  modelsLoadError = false;
  private modelRequestInFlight = false;
  /** An example was tapped before the model list arrived; it generates as soon as the list is in. */
  private exampleWaitingForModels = false;

  get canGenerate(): boolean {
    return !this.imageEditor.pending() && this.enableGenerationButton && !this.hasPendingJob && !this.submissionInProgress && !this.cancelInProgress
      && !this.modelsLoading && !this.modelsLoadError
      && !(this.isTextOnlyModel && !!this.referenceImage)
      && !!this.getModelSetting(this.generationRequest.model);
  }
  models_types: { [model: string]: string; } = this.createModelTypeMap(this.modelSettings);
  private defaultModelId: string = 'novaMobianXL_v20';

  private getAvailableModelIds(): string[] {
    return this.modelSettings
      .filter(model => model.is_active !== false)
      .map(model => model.model_id);
  }

  private getDefaultModelId(): string {
    const available = this.getAvailableModelIds();
    if (available.includes(this.defaultModelId)) return this.defaultModelId;
    return available[0] || this.defaultModelId;
  }

  private resolveDefaultModelId(modelSettings: GenerationModelSettings[]): string {
    const activeModels = modelSettings.filter(model => model.is_active !== false);
    const defaultModel = activeModels.find(model => model.is_default);
    if (defaultModel) return defaultModel.model_id;
    if (activeModels.some(model => model.model_id === 'novaMobianXL_v20')) return 'novaMobianXL_v20';
    return activeModels[0]?.model_id || 'novaMobianXL_v20';
  }

  private createModelTypeMap(modelSettings: GenerationModelSettings[]): { [model: string]: string } {
    return modelSettings.reduce((acc, model) => {
      if (model.model_id) acc[model.model_id] = model.base_model || 'SD 1.5';
      return acc;
    }, {} as { [model: string]: string });
  }

  private getModelSetting(modelId: unknown): GenerationModelSettings | undefined {
    const normalized = typeof modelId === 'string' ? modelId.trim() : '';
    return this.modelSettings.find(model => model.model_id === normalized);
  }

  get selectedModelSettings(): GenerationModelSettings | undefined {
    return this.getModelSetting(this.generationRequest?.model);
  }

  get isTextOnlyModel(): boolean {
    const operations = this.selectedModelSettings?.supported_operations;
    return operations?.length === 1 && operations[0] === 'txt2img';
  }

  private applyModelRequestCapabilities(request: any): any {
    const model = this.getModelSetting(request.model);
    const fixed = { ...request };
    if (model?.fixed_cfg !== undefined) fixed.guidance_scale = model.fixed_cfg;
    if (model?.default_steps !== undefined) fixed.steps = model.default_steps;
    if (model?.output_count !== undefined) fixed.batch_size = model.output_count;
    if (model?.supports_negative_prompt === false) fixed.negative_prompt = '';
    if (model?.supports_dynamic_prompting === false) fixed.dynamic_prompting = { enabled: false };
    if (this.isTextOnlyModel) {
      fixed.strength = undefined;
      [fixed.width, fixed.height] = request.width === request.height ? [1024, 1024]
        : request.height > request.width ? [832, 1248] : [1248, 832];
    }
    return fixed;
  }

  private setModelSettings(modelSettings: GenerationModelSettings[], defaultModelId?: string): void {
    const activeModels = (modelSettings || [])
      .filter(model => model?.model_id && model.is_active !== false && !model.editor_only && !IMAGE_EDIT_MODELS.includes(model.model_id))
      .map(model => ({
        ...model,
        default_cfg: this.validateModelDefaultCfg(model.default_cfg, model.model_id),
        credit_cost: Number(model.credit_cost ?? 0),
        lora_credit_cost: Number(model.lora_credit_cost ?? 0),
        display_order: Number(model.display_order ?? 0),
      }))
      .sort((left, right) => (left.display_order - right.display_order) || left.model_id.localeCompare(right.model_id));

    if (!activeModels.length) {
      throw new Error('No active generation models were returned by the backend.');
    }

    this.modelSettings = activeModels;
    this.models_types = this.createModelTypeMap(activeModels);
    this.defaultModelId = defaultModelId && activeModels.some(model => model.model_id === defaultModelId)
      ? defaultModelId
      : this.resolveDefaultModelId(activeModels);
  }

  private normalizeModelId(model: unknown): string {
    const raw = (typeof model === 'string' ? model : '').trim();
    if (!raw) return this.getDefaultModelId();

    const available = this.getAvailableModelIds();
    if (available.includes(raw)) return raw;

    // Case-insensitive fallback (helps if casing changed).
    const lowerMap = new Map(available.map(m => [m.toLowerCase(), m] as const));
    const mapped = lowerMap.get(raw.toLowerCase());
    return mapped || this.getDefaultModelId();
  }

  private applyModelDefaultsIfChanged(prevModel: string | undefined, nextModel: string): void {
    if (prevModel === nextModel) return;

    this.generationRequest.guidance_scale = this.getDefaultCfgForModel(nextModel);
  }

  private getDefaultCfgForModel(modelId: string): number {
    const setting = this.getModelSetting(modelId);
    if (setting) return setting.default_cfg;

    return this.normalizeCfgValue(undefined, this.usesSdxlResolutionDefaults(modelId) ? 4 : 7);
  }

  private validateModelDefaultCfg(value: unknown, modelId: string): number {
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 15) {
      throw new Error(`Invalid default CFG for generation model ${modelId}: ${value}`);
    }
    return numeric;
  }

  private normalizeCfgValue(value: unknown, fallback: number): number {
    const numeric = Number(value);
    const resolved = Number.isFinite(numeric) ? numeric : fallback;
    return Math.min(15, Math.max(1, Math.round(resolved)));
  }

  private usesSdxlResolutionDefaults(modelId: unknown): boolean {
    return this.getModelSetting(modelId)?.supports_sdxl_resolution === true;
  }

  private supportsRegionalPrompting(modelId: unknown): boolean {
    return this.getModelSetting(modelId)?.supports_regional_prompting === true;
  }

  // ---- Regional prompting (editor and helpers: ./regional-editor/) ------------------------------------------
  readonly regionalEditor = inject(RegionalEditorService);
  private readonly regionalLoraCatalog = inject(RegionalLoraCatalogService);
  private readonly regionalSettingsKey = 'regional-prompting';
  /** True when this browser had saved regions; they win over the copy stored with a pending job. */
  private regionalStateRestored = false;
  private regionalStatusCache: { key: string; value: RegionalStatus } | null = null;

  private regionalCapabilityFor(modelId: unknown) {
    return resolveRegionalCapability(this.getModelSetting(modelId));
  }

  /**
   * What decides which region LoRAs are sent: the job's LoRAs (LoRA panel) count toward the per-image limit and are
   * not repeated per region; a region LoRA made for another base model than the model's is paused.
   */
  private regionalPayloadOptions(modelId: unknown, jobLoras: unknown = this.generationRequest?.loras): RegionalPayloadOptions {
    return {
      jobLoras: Array.isArray(jobLoras) ? jobLoras : [],
      baseModel: this.getModelSetting(modelId)?.base_model ?? null,
      loraBaseModel: lora => findCatalogLora(this.regionalLoraCatalog.catalog(), lora)?.base_model,
    };
  }

  /** The version 2 payload for a job (SPEC 1): empty, paused and over-limit regions are left out. */
  private buildRegionalPayloadFor(input: unknown, modelId: unknown, jobType?: string, jobLoras?: unknown): RegionalPromptingConfig {
    return buildRegionalPayload(input as RegionalPromptingConfig, this.regionalCapabilityFor(modelId), jobType,
      this.regionalPayloadOptions(modelId, jobLoras ?? this.generationRequest?.loras)).payload;
  }

  /** Region-LoRA entries the next job sends; each one is charged like a job LoRA. */
  private regionLoraCountForCost(): number {
    const config = this.generationRequest?.regional_prompting;
    if (!config?.enabled || !config.regions?.some((region: any) => region?.loras?.length)) return 0;
    const modelId = this.generationRequest.model;
    return buildRegionalPayload(config, this.regionalCapabilityFor(modelId), this.regionalJobType,
      this.regionalPayloadOptions(modelId)).regionLoras;
  }

  /** Regions are paused, never switched off, on models without regional support. */
  private ensureRegionalConfig(): void {
    const current = this.generationRequest?.regional_prompting;
    if (!current || current.version !== 2 || !Array.isArray(current.regions)) {
      this.generationRequest.regional_prompting = normaliseRegionalConfig(current);
    }
    this.loadRegionLoraCatalogIfNeeded();
  }

  /**
   * Saved region LoRAs need the LoRA catalog for their base model (history and presets do not carry it): it decides
   * which are sent and charged. Load it with the page, not only when the editor opens.
   */
  private loadRegionLoraCatalogIfNeeded(): void {
    const regions = this.generationRequest?.regional_prompting?.regions;
    if (Array.isArray(regions) && regions.some((region: any) => region?.loras?.length)
        && this.regionalCapabilityFor(this.generationRequest.model).region_loras) {
      this.regionalLoraCatalog.ensureLoaded();
    }
  }

  /** The job type the next Generate press sends (Enhanced Quality turns txt2img into txt2img_upscale). */
  get regionalJobType(): string {
    const jobType = this.generationRequest?.job_type || 'txt2img';
    if (jobType === 'txt2img' && this.hiresEligible && this.queueType === 'priority' && this.authService.isLoggedIn()) {
      return 'txt2img_upscale';
    }
    return jobType;
  }

  /** A text-only model has no region editor at all, unless the model itself takes regions (MiniMax H3 Image). */
  get regionsUnavailable(): boolean {
    return this.isTextOnlyModel && !resolveRegionalCapability(this.selectedModelSettings).supported;
  }

  get regionalChipStatus(): RegionalStatus {
    const model = this.selectedModelSettings;
    const config = this.generationRequest?.regional_prompting;
    const jobType = this.regionalJobType;
    const jobLoras = Array.isArray(this.generationRequest?.loras) ? this.generationRequest.loras : [];
    const loraKey = `${jobLoras.flatMap((lora: any) => loraKeys(lora)).join(',')}|${this.regionalLoraCatalog.catalog().length}`;
    const key = `${model?.model_id}|${jobType}|${this.isTextOnlyModel}|${loraKey}|${JSON.stringify(config ?? null)}`;
    if (this.regionalStatusCache?.key === key) return this.regionalStatusCache.value;
    const value: RegionalStatus = this.regionsUnavailable || !model
      ? { kind: 'hidden', label: '', detail: '', count: 0, warnings: [] }
      : regionalStatus(config, resolveRegionalCapability(model), jobType, model.display_name || model.model_id,
        this.regionalPayloadOptions(model.model_id));
    this.regionalStatusCache = { key, value };
    return value;
  }

  openRegionalEditor(): void {
    this.ensureRegionalConfig();
    this.regionalEditor.openDialog();
  }

  private saveRegionalSettings(): void {
    const config = this.generationRequest?.regional_prompting;
    // Region LoRAs change the price shown on Generate.
    this.computeCreditCosts();
    try {
      if (config && (config.enabled || config.regions?.length)) {
        localStorage.setItem(this.regionalSettingsKey, JSON.stringify(normaliseRegionalConfig(config)));
      } else {
        localStorage.removeItem(this.regionalSettingsKey);
      }
    } catch {
      // Storage full or blocked: the regions stay for this visit.
    }
  }

  private loadRegionalSettings(): void {
    this.regionalStateRestored = false;
    try {
      const raw = localStorage.getItem(this.regionalSettingsKey);
      if (raw) {
        this.generationRequest.regional_prompting = normaliseRegionalConfig(JSON.parse(raw));
        this.regionalStateRestored = true;
        this.loadRegionLoraCatalogIfNeeded();
        return;
      }
    } catch {
      try { localStorage.removeItem(this.regionalSettingsKey); } catch { /* ignore */ }
    }
    this.ensureRegionalConfig();
  }

  /** Tells the user when a model switch pauses or resumes their regions. */
  private notifyRegionalModelSwitch(previousModelId: unknown, nextModelId: string): void {
    const config = this.generationRequest?.regional_prompting;
    if (!config?.enabled || !config.regions?.length || previousModelId === nextModelId) return;
    const before = this.regionalCapabilityFor(previousModelId).supported;
    const after = this.regionalCapabilityFor(nextModelId).supported;
    const name = this.getModelSetting(nextModelId)?.display_name || nextModelId;
    if (before && !after) {
      this.messageService.add({ severity: 'info', summary: 'Regions paused', detail: `${name} does not support regional prompting. Your regions are kept and come back when you switch to a supported model.`, life: 6000 });
    } else if (!before && after) {
      const count = config.regions.length;
      this.messageService.add({ severity: 'success', summary: 'Regions resumed', detail: `${count} ${count === 1 ? 'region is' : 'regions are'} used again with ${name}.`, life: 4000 });
    }
  }

  /** "Reuse layout" from the image history (menu, info dialog or the history-settings prompt). */
  private reuseRegionalLayout(request: RegionalReuseRequest): void {
    const loaded = normaliseRegionalConfig(request.regional);
    if (!loaded.regions.length) {
      this.messageService.add({ severity: 'warn', summary: 'No regions to reuse', detail: 'This image was made without regions.', life: 4000 });
      return;
    }
    this.ensureRegionalConfig();
    const config = this.generationRequest.regional_prompting as RegionalPromptingConfig;
    this.regionalEditor.checkpoint(config);
    restoreRegionalConfig(config, { ...loaded, enabled: true });
    this.regionalEditor.selectedId.set(loaded.regions[0].id);
    this.saveSettings();
    const count = loaded.regions.length;
    const name = this.selectedModelSettings?.display_name || this.generationRequest.model;
    if (this.regionalCapabilityFor(this.generationRequest.model).supported) {
      this.messageService.add({ severity: 'success', summary: 'Layout reused', detail: `${count} ${count === 1 ? 'region was' : 'regions were'} loaded. Undo in the region editor brings back your previous regions.`, life: 4000 });
    } else {
      this.messageService.add({ severity: 'info', summary: 'Layout reused, regions paused', detail: `${name} does not support regional prompting. The regions are kept and used when you switch to a supported model.`, life: 6000 });
    }
    if (request.openEditor && !this.regionsUnavailable) this.regionalEditor.openDialog();
    this.cdr.markForCheck();
  }

  /** Says what was left out of the regional payload of a job that is being sent. */
  private reportRegionalPayload(report: RegionalPayloadReport, modelId: unknown, jobType: string): void {
    const name = this.getModelSetting(modelId)?.display_name || String(modelId || 'This model');
    if (report.status === 'sent') {
      const notes: string[] = [];
      if (report.emptyRegions.length) {
        const many = report.emptyRegions.length > 1;
        notes.push(`${describeRegionNumbers(report.emptyRegions)} ${many ? 'have' : 'has'} no prompt and ${many ? 'were' : 'was'} skipped.`);
      }
      if (report.overLimit > 0) {
        notes.push(`${name} uses up to ${this.regionalCapabilityFor(modelId).max_regions} regions; ${report.overLimit} more ${report.overLimit === 1 ? 'was' : 'were'} skipped.`);
      }
      if (notes.length) this.messageService.add({ severity: 'warn', summary: 'Some regions were skipped', detail: notes.join(' '), life: 6000 });
      const loraNotes = describeRegionLoraSkips(report, this.regionalCapabilityFor(modelId), name, this.getModelSetting(modelId)?.base_model);
      if (loraNotes.length) this.messageService.add({ severity: 'warn', summary: 'Some region LoRAs were not used', detail: loraNotes.join(' '), life: 7000 });
    } else if (report.status === 'no-prompts') {
      this.messageService.add({ severity: 'warn', summary: 'Regions not used', detail: 'No region has a prompt yet, so the main prompt was used for the whole image.', life: 6000 });
    } else if (report.status === 'all-off') {
      this.messageService.add({ severity: 'warn', summary: 'Regions not used', detail: 'Every region with a prompt is at 0% strength, so the main prompt was used for the whole image.', life: 6000 });
    } else if (report.status === 'paused-job') {
      this.messageService.add({ severity: 'info', summary: 'Regions not used', detail: `${name} does not use regions for ${regionalJobLabel(jobType)}.`, life: 5000 });
    }
    // 'paused-model' is shown by the status chip; no toast on every image.
  }

  /** What the server says about region LoRAs it did not use (the site already leaves out what it can predict). */
  private reportRegionLoraResponse(regional: SubmitJobResponse['regional']): void {
    if (!regional) return;
    if (regional.region_loras_dropped === 'model_not_supported') {
      this.messageService.add({ severity: 'info', summary: 'Region LoRAs not used', detail: 'This model does not use LoRAs per region, so they were left out and not charged.', life: 6000 });
    }
    // Copies of job LoRAs (a repeat inside one box cannot come from the editor, which keeps each LoRA once per box).
    const duplicates = (Array.isArray(regional.region_lora_duplicates) ? regional.region_lora_duplicates : [])
      .filter(item => !item.reason || item.reason === 'job_lora');
    if (duplicates.length) {
      const names = duplicates.map(item => `"${item.name || 'LoRA'}" (Region ${item.region})`).join(', ');
      this.messageService.add({ severity: 'info', summary: 'Region LoRA used once', detail: `${names} ${duplicates.length > 1 ? 'are' : 'is'} already used for the whole image, so the region copy was left out.`, life: 6000 });
    }
  }

  /**
   * The regions as queued: the server returns the expanded text of regions whose dynamic-prompt syntax it expanded
   * (`regional.expanded_regions`), so history records what was generated, as it does for the main prompt.
   */
  private withExpandedRegions(sent: RegionalPromptingConfig, expanded?: Array<{ id: string; prompt: string; negative_prompt?: string }>): RegionalPromptingConfig {
    if (!sent?.enabled || !Array.isArray(sent.regions) || !Array.isArray(expanded) || !expanded.length) return sent;
    const byId = new Map(expanded.filter(item => item && typeof item.id === 'string').map(item => [item.id, item]));
    return {
      ...sent,
      regions: sent.regions.map(region => {
        const item = byId.get(region.id);
        if (!item || typeof item.prompt !== 'string') return region;
        return { ...region, prompt: item.prompt, negative_prompt: typeof item.negative_prompt === 'string' ? item.negative_prompt : region.negative_prompt };
      }),
    };
  }

  supportsUpscale(modelId: unknown): boolean {
    return this.getModelSetting(modelId)?.supports_upscale !== false;
  }

  private getModelType(modelId: unknown): string {
    return this.getModelSetting(modelId)?.base_model || 'SD 1.5';
  }

  private ensureValidModelSelected(persist: boolean = true): void {
    if (!this.modelSettings.length) {
      if (this.aspectRatio) this.aspectRatio.model = this.generationRequest?.model || this.defaultModelId;
      return;
    }

    const previous = this.generationRequest?.model;
    const normalized = this.normalizeModelId(previous);
    this.generationRequest.model = normalized;
    this.applyModelDefaultsIfChanged(previous, normalized);
    this.ensureRegionalConfig();

    // Keep aspect ratio config in sync with the selected model.
    if (this.aspectRatio) this.aspectRatio.model = normalized;

    if (persist) localStorage.setItem('model', normalized);
  }

  private normalizePanelTheme(theme: string | null | undefined): 'sonic' | 'navy' | '606' | 'eggman' {
    if (theme === 'navy') return 'navy';
    if (theme === '606') return '606';
    if (theme === 'eggman') return 'eggman';
    return 'sonic';
  }

  private applyThemeToBody(theme: 'sonic' | 'navy' | '606' | 'eggman'): void {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('theme-navy', theme === 'navy');
    document.body.classList.toggle('theme-606', theme === '606');
    document.body.classList.toggle('theme-eggman', theme === 'eggman');
  }

  private applyInputStyleToBody(enabled: boolean): void {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('dark-input-fields', !!enabled);
  }
  enableGenerationButton: boolean = true;
  showLoading: boolean = false;
  showStrength: boolean = false;
  showInpainting: boolean = false;
  showInpaintingCanvas: boolean = false;
  queuePosition?: number;
  images: MobiansImage[] = [];
  aspectRatio: AspectRatio = { width: 512, height: 512, model: "novaMobianXL_v20", aspectRatio: "square" };
  defaultNegativePrompt: string = "nsfw, 3d, EasyNegativeV2, worst quality, low quality, watermark, signature, simple background, bad anatomy, bad hands, deformed limbs, blurry, cropped, cross-eyed, extra arms, speech bubble, extra legs, extra limbs, bad proportions, poorly drawn hands, text, flat background";
  generationRequest: any = {
    prompt: "",
    image: undefined,
    image_UUID: undefined,
    mask_image: undefined,
    negative_prompt: this.defaultNegativePrompt,
    scheduler: 7,
    steps: 20,
    width: 512,
    height: 512,
    guidance_scale: 4,
    seed: undefined,
    batch_size: 4,
    strength: 0.7,
    job_type: "txt2img",
    model: "novaMobianXL_v20",
    fast_pass_code: undefined,
    is_dev_job: environment.isDevJob,
    loras: [],
    lossy_images: true,
    regional_prompting: emptyRegionalConfig(),
    dynamic_prompting: {
      enabled: false,
    },
  };
  jobID: string = "";
  // Add a simple flag to indicate a pending job
  hasPendingJob: boolean = false;
  private historyRecoveryPendingValue = false;
  /** The results exist only as previews because history could not store them; the grid then offers Download. */
  get historyRecoveryPending(): boolean { return this.historyRecoveryPendingValue; }
  set historyRecoveryPending(pending: boolean) {
    if (pending === this.historyRecoveryPendingValue) return;
    this.historyRecoveryPendingValue = pending;
    this.historyRecoveryChange.emit(pending);
  }
  historyRecoveryInProgress = false;
  historyRecoveryUnsavedCount = 0;
  private pendingJobInMemory: PendingGenerationJob | null = null;
  private pendingJobPersistenceFailed = false;
  private recoveryAttempts = 0;
  private lastAutomaticRecoveryAt = 0;
  private deliveryInProgress = false;
  private historySaveDeferred = false;
  // Track active polling subscription and cancel state
  private jobPollSub?: Subscription;
  private submissionInProgress = false;
  private jobSession = 0;
  private readonly stopJobRequests = new Subject<void>();
  private componentDestroyed = false;
  // Make cancelInProgress public so it can be referenced in the template
  cancelInProgress: boolean = false;
  API_URL: string = "";
  referenceImage?: MobiansImage;
  currentSeed?: number;

  showMigration: boolean = false;
  blobUrls: string[] = [];

  // New properties for menus
  showOptions: boolean = false;
  showHistory: boolean = false;
  showLoras: boolean = false;
  availableLoras: string[] = ['Loras1', 'Loras2', 'Loras3']; // Example Loras names
  panelTheme: 'sonic' | 'navy' | '606' | 'eggman' = 'sonic';
  darkInputFields = false;
  loraResetToken = 0;

  downloadAllInProgress = false;


  // Persistence keys
  private readonly pendingJobKey = 'mobians:pending-job';
  private readonly queueEtaKey = 'mobians:queue-eta';
  private readonly seedPreferenceKey = 'mobians:seed-preference:v2';
  private readonly negativePromptKey = 'mobians:negative-prompt:v2';
  private readonly legacyNegativePromptKey = 'negative-prompt-input';
  private readonly dynamicPromptCategorySyntaxMigrationKey = 'mobians:dynamic-prompt-category-syntax-v2';
  private readonly pendingMaxAgeMs = 24 * 60 * 60 * 1000; // 24h max age for pending jobs

  // Queue type and credits
  queueType: 'free' | 'priority' = 'free';
  creditCost: number = 0;
  upscaleCreditCost: number = 0;
  hiresCreditCost: number = 0;
  hiresEnabled: boolean = false;
  userCredits: number = 0;
  isLoggedIn: boolean = false;
  private queueTypeBeforeHires: 'free' | 'priority' = 'free';
  private lastSubmittedCreditCost = 0;
  private lastSubmittedMode: 'generate' | 'upscale' | 'hires' | 'priority' = 'generate';
  
  @Input() inpaintMask?: string;

  @Output() imagesChange = new EventEmitter<any>();
  @Output() loadingChange = new EventEmitter<any>();
  @Output() aspectRatioChange = new EventEmitter<AspectRatio>();
  @Output() inpaintingChange = new EventEmitter<boolean>();
  @Output() queuePositionChange = new EventEmitter<number>();
  @Output() queueStatusMessageChange = new EventEmitter<string | undefined>();
  @Output() imageModalOpen = new EventEmitter<boolean>();
  @Output() etaChange = new EventEmitter<number | undefined>();
  @Output() historyRecoveryChange = new EventEmitter<boolean>();
  private readonly destroyRef = inject(DestroyRef);
  private dynamicPromptLibraryRefreshTimer?: ReturnType<typeof setTimeout>;
  private readonly dynamicPromptLibraryRefreshDelayMs = 750;

  constructor(
    private stableDiffusionService: StableDiffusionService
    , private sharedService: SharedService
    , private messageService: MessageService
    , private notificationService: NotificationService
    , private swPush: SwPush
    , private blobMigrationService: BlobMigrationService
    , private lockService: GenerationLockService
    , private authService: AuthService
    , public aprilFools: AprilFoolsService
    , private accountCtaService: AccountCtaService
    , private dynamicPromptLibraryState: DynamicPromptLibraryStateService
  ) {
    this.blobMigrationService.progress$.subscribe(
      () => {
        this.showMigration = true;
      },
      () => {
        this.showMigration = false;
      },
      () => {
        this.showMigration = false;
      }
    );

    window.addEventListener('storage', this.onJobStorageChange);
    window.addEventListener('online', this.onRecoveryOpportunity);
    document.addEventListener('visibilitychange', this.onRecoveryOpportunity);
  }

  private readonly onRecoveryOpportunity = (): void => {
    if (!this.localHistorySupported || this.componentDestroyed || !this.historyRecoveryPending || this.deliveryInProgress
      || this.historyRecoveryInProgress || !navigator.onLine || document.visibilityState !== 'visible'
      || this.recoveryAttempts >= 2 || Date.now() - this.lastAutomaticRecoveryAt < 30000) return;
    this.recoveryAttempts++;
    this.lastAutomaticRecoveryAt = Date.now();
    void this.retryHistorySave();
  };

  private readonly onJobStorageChange = (e: StorageEvent): void => {
    if (this.componentDestroyed || this.submissionInProgress || this.cancelInProgress) return;
    if (e.key === this.queueEtaKey && e.newValue && !this.jobPollSub) {
      try {
        const data = JSON.parse(e.newValue);
        if (data.job_id !== this.getPendingJob()?.job_id) return;
        if (data.queue_position != null) this.queuePositionChange.emit(data.queue_position);
        if (data.eta != null) this.etaChange.emit(data.eta);
      } catch {}
    }
    if (e.key === this.pendingJobKey) {
      this.pendingJobInMemory = null;
      this.pendingJobPersistenceFailed = false;
      const pending = this.getPendingJob();
      if (!pending) {
        this.resetCancelledJob();
      } else {
        this.enableGenerationButton = false;
        this.hasPendingJob = true;
        this.loadingChange.emit(true);
        if (pending.phase === 'saving') {
          if (!this.deliveryInProgress && !this.historyRecoveryInProgress) {
            // Another tab has already completed generation. Invalidate this
            // tab's old status callbacks before they can erase its save record.
            this.stopJobMonitoring();
            this.showHistoryRecovery(pending.job_id);
          }
        } else if (this.jobID !== pending.job_id) this.getJob(pending.job_id);
      }
    }
  };

  async loadGenerationModels(): Promise<void> {
    if (this.modelRequestInFlight || this.componentDestroyed) return;
    this.modelRequestInFlight = true;
    this.modelsLoading = true;
    this.modelsLoadError = false;
    this.cdr.markForCheck();
    try {
      const response = await firstValueFrom(
        this.stableDiffusionService.getGenerationModels().pipe(
          timeout(8000),
          retryWhen(errors => errors.pipe(
            scan((attempt, error) => {
              if (attempt >= 2) throw error;
              return attempt + 1;
            }, 0),
            delayWhen(attempt => timer(attempt * 1500))
          )),
          takeUntilDestroyed(this.destroyRef)
        )
      );
      if (this.componentDestroyed) return;
      this.setModelSettings(response.models, response.default_model);
      this.ensureValidModelSelected(true);
      this.updateCreditCost();
      this.sharedService.setGenerationRequest(this.generationRequest);
    } catch (error) {
      if (this.componentDestroyed) return;
      console.error('Failed to load generation models.', error);
      this.modelsLoadError = true;
      this.messageService.add({
        severity: 'error',
        summary: 'Model settings unavailable',
        detail: 'Open Options and retry loading Model Select.',
      });
    } finally {
      this.modelRequestInFlight = false;
      this.modelsLoading = false;
      if (!this.componentDestroyed) this.cdr.markForCheck();
      if (this.exampleWaitingForModels) {
        this.exampleWaitingForModels = false;
        if (!this.modelsLoadError && !this.componentDestroyed) void this.submitJob();
      }
    }
  }

  /**
   * A first-time visitor tapped an example in the empty image grid (StarterBlockComponent): its prompt
   * goes into the prompt box and a generation starts on the queue they are on, so a first image
   * needs no typing.
   */
  startFromExample(example: StarterCharacter): void {
    trackEvent('starter_tile_click', { example: example.id });
    this.onPromptInputChange(example.prompt);
    if (this.modelsLoading) {
      this.exampleWaitingForModels = true;
      return;
    }
    void this.submitJob();
  }

  async ngOnInit() {
    this.subscription = this.sharedService.getPrompt().subscribe(value => {
      if (value !== this.generationRequest.prompt && !this.applyingCharacter) this.dismissCharacter('prompt_load');
      this.generationRequest.prompt = value;
    });

    this.regionalEditor.reuseRequests$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(request => this.reuseRegionalLayout(request));

    // Subscribe to credits changes
    this.authService.credits$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(async creditsData => {
      if (creditsData) {
        this.userCredits = creditsData.credits;
        this.isLoggedIn = true;
      } else {
        this.userCredits = 0;
        this.isLoggedIn = this.authService.isLoggedIn();
        if (!this.isLoggedIn) this.dismissCharacter();
      }
      if (!this.isLoggedIn && this.hiresEnabled) {
        this.hiresEnabled = false;
        localStorage.removeItem("hires-enabled");
      }
      // Update credit cost display
      this.updateCreditCost();
    });

    await this.loadSettings();
    if (this.componentDestroyed) return;
    // Publish a saved prompt at once: the image grid offers examples only while the prompt box is empty.
    this.updateSharedPrompt();

    // History and uploads must update the reference controls even while models load.
    this.referenceImageSubscription = this.sharedService.getReferenceImage().subscribe(image => {
      if (image) {
        // Enlarging a picture made with the linked character is still work with that character.
        if (!this.applyingCharacter && !this.isLinkedCharacterResult(image)) this.dismissCharacter('reference');
        this.generationRequest.job_type = "img2img";
        // Only set image data if base64 is present; submitJob() will convert from blob if needed
        if (image.base64) {
          this.generationRequest.image = image.base64;
        } else {
          // Clear any stale image data - submitJob() will convert from blob
          this.generationRequest.image = undefined;
        }
        this.referenceImage = image;

        // Set the aspect ratio
        this.changeAspectRatio(image.aspectRatio);
      } else {
        this.generationRequest.job_type = "txt2img";
        this.generationRequest.image = undefined;
        this.generationRequest.mask_image = undefined;
        this.generationRequest.color_inpaint = undefined;
        this.referenceImage = undefined;
        // If the user re-enters txt2img, validate auth/credit constraints.
        this.enforceHiresConstraints();
      }
      this.cdr.markForCheck();
    });

    await this.loadGenerationModels();
    if (this.componentDestroyed) return;

    this.dynamicPromptLibraryState.ensureLoaded().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => this.applyDynamicPromptState(this.generationRequest.prompt),
      error: () => {},
    });

    // If model names change between deployments, users may have an invalid saved model.
    // Coerce to a valid model so generation requests never send an empty/unknown model.
    this.ensureValidModelSelected(true);

    this.sharedService.setGenerationRequest(this.generationRequest);
    this.updateSharedPrompt();

    // Removed localStorage restore; session should be provided by backend if needed

    // Resume any pending job (respect max age)
    const pending = this.getPendingJob();
    if (pending) {
      this.jobID = pending.job_id;
      this.hasPendingJob = true;
      if (pending.phase !== 'saving' && pending.createdAt && (Date.now() - pending.createdAt > this.pendingMaxAgeMs)) {
        // Too old to resume; restore settings and clear pending
        this.handleExpiredPendingJob(pending);
      } else {
        this.enableGenerationButton = false;
        this.loadingChange.emit(true);
        // Rehydrate minimal request context if available
        if (pending.request) {
          if (pending.request.character_owner === this.sharedService.getUserDataValue()?.user_id && pending.request.character_id && pending.request.character_name) {
            this.characters.activeCharacter.set({
              id: pending.request.character_id, imageId: pending.request.character_look_id, name: pending.request.character_name,
              ...(pending.characterInserted ? { inserted: pending.characterInserted } : {}),
            });
          }
          this.restorePendingRequest(pending.request);
          this.sharedService.setGenerationRequest(this.generationRequest);
          // Restore queue type if it was saved
          if (pending.request.queue_type) {
            this.queueType = pending.request.queue_type;
          }
          if (Array.isArray(pending.request.loras)) {
            this.generationRequest.loras = this.snapshotLoras(pending.request.loras);
            this.updateCreditCost();
          }
        }

        // Pending job restore can also carry stale/invalid model values.
        this.ensureValidModelSelected(true);
        this.sharedService.setGenerationRequest(this.generationRequest);

        if (pending.phase === 'saving') {
          this.showHistoryRecovery(pending.job_id);
          // Let Angular create the history panel before retrying its local save.
          setTimeout(() => { if (!this.componentDestroyed && this.localHistorySupported) void this.retryHistorySave(); });
        } else {
          this.getJob(pending.job_id);
        }
      }
    }
    this.connectCharacterHandoffs();
  }

  private connectCharacterHandoffs(): void {
    // A picker selection on this route does not recreate the generator.
    this.characters.imageHandoffReady.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.applyCharacterHandoff());
    this.applyCharacterHandoff();
  }

  private applyCharacterHandoff(): void {
    // takeImageHandoff() links the new character at once, so note who was linked before it.
    const previousLink = this.characters.activeCharacter();
    const pending = this.characters.takeImageHandoff();
    if (!pending) return;
    if (this.hasPendingJob || localStorage.getItem(this.pendingJobKey)) {
      this.characters.clearActiveCharacter();
      this.messageService.add({ severity: 'warn', summary: 'Image job in progress', detail: 'Finish or cancel this job, then reopen your character setup.' });
      return;
    }
    const recipe = pending.recipe;
    const currentLoras = pending.currentModel === this.generationRequest.model && pending.currentLoras
      ? pending.currentLoras : this.generationRequest.loras;
    if (recipe.model && !this.modelSettings.some(model => model.model_id === recipe.model && model.is_active !== false)) {
      this.characters.clearActiveCharacter();
      this.messageService.add({ severity: 'error', summary: 'Saved model unavailable', detail: 'Your character setup was not loaded. Return to My Characters and choose another look.' });
      return;
    }
    if (pending.mode === 'add' && !pending.image) {
      this.addCharacterToPrompt(pending, previousLink, currentLoras);
      return;
    }
    this.characterUndo = this.characterUndoSnapshot(previousLink);
    this.applyingCharacter = true;
    this.characterMask.clearCanvasData();
    this.sharedService.setReferenceImage(null);
    this.generationRequest = {
      ...this.generationRequest,
      model: recipe.model || this.generationRequest.model, prompt: characterPrompt(recipe),
      // Looks saved from a model without negative prompts have none; keep the current one.
      negative_prompt: recipe.negative_prompt?.trim() ? recipe.negative_prompt : this.generationRequest.negative_prompt,
      guidance_scale: recipe.model ? recipe.guidance_scale : this.generationRequest.guidance_scale,
      loras: this.snapshotLoras(recipe.model ? recipe.loras : currentLoras), seed: undefined,
      image: undefined, image_UUID: undefined, mask_image: undefined, color_inpaint: undefined,
      // Keep the user's regions (switched off) instead of discarding them with the old recipe.
      regional_prompting: { ...normaliseRegionalConfig(this.generationRequest.regional_prompting), enabled: false },
      dynamic_prompting: { enabled: false },
      job_type: 'txt2img', strength: 0.35,
    };
    if (recipe.model) {
      this.hiresEnabled = false;
      this.changeAspectRatio(recipe.width > recipe.height ? 'landscape' : recipe.height > recipe.width ? 'portrait' : 'square');
    }
    if (pending.image) this.sharedService.setReferenceImage(pending.image);
    // The saved prompt is remembered (not the one-time extra details), so a later "add" swaps this character out.
    this.characters.activeCharacter.set({
      id: pending.characterId || '', imageId: pending.imageId || '', name: pending.name, inserted: insertableCharacterText(recipe.appearance),
    });
    this.applyingCharacter = false;
    this.characters.recordLoaded(pending.characterId || '', pending.imageId || '', pending.source);
    this.updateSharedPrompt(); this.sharedService.setGenerationRequest(this.generationRequest);
    this.updateCreditCost(); this.saveSettings();
  }

  /** "Add to my prompt": the character's text goes in front of what is typed; regions, reference, seed and size stay. */
  private addCharacterToPrompt(pending: CharacterHandoff, previousLink: CharacterLink | null, currentLoras: any[] | undefined): void {
    const recipe = pending.recipe;
    const typed = String(this.generationRequest.prompt ?? '');
    // Repeated tags are only looked for in plain prompts: inside {a|b} a comma is not a tag boundary.
    const merged = addCharacterText(typed, characterPrompt(recipe), previousLink?.inserted, !this.hasDynamicPromptSyntax(typed));
    const dynamic = this.hasDynamicPromptSyntax(merged.prompt);
    const limit = dynamic ? MAX_DYNAMIC_TEMPLATE_CHARS : MAX_PROMPT_CHARS;
    if (merged.prompt.length > limit) {
      this.characters.activeCharacter.set(previousLink);
      this.messageService.add({
        severity: 'warn', summary: 'Prompt would be too long', life: 9000,
        detail: `With ${pending.name} added the prompt would be ${merged.prompt.length.toLocaleString()} characters; ${dynamic ? 'a prompt with dynamic parts' : 'a prompt'} can have ${limit.toLocaleString()}. Shorten your prompt, or choose “Replace my prompt”.`,
      });
      return;
    }
    this.characterUndo = this.characterUndoSnapshot(previousLink);
    this.applyingCharacter = true;
    const notes: string[] = [];
    let loras = this.generationRequest.loras;
    let guidance = this.generationRequest.guidance_scale;
    if (recipe.model) {
      if (recipe.model !== this.generationRequest.model) {
        // The same steps as choosing the model by hand: regions notice, text-only handling, price.
        this.changeModel(recipe.model);
        guidance = recipe.guidance_scale;
        notes.push(`Model switched to ${this.selectedModelSettings?.display_name || recipe.model}.`);
      }
      // The look's LoRAs first, then the ones already chosen; the LoRA panel keeps those made for the model.
      const combined = [...recipe.loras, ...(currentLoras ?? []).filter((lora: any) => !recipe.loras.some(saved => sameLora(saved, lora)))];
      const cap = this.selectedModelSettings?.max_loras ?? 3;
      if (combined.length > cap) notes.push(`${combined.length - cap} of your LoRAs did not fit and ${combined.length - cap === 1 ? 'was' : 'were'} left out.`);
      loras = this.snapshotLoras(combined.slice(0, cap));
    }
    if (merged.dropped) notes.push(`${merged.dropped} ${merged.dropped === 1 ? 'tag you already had was' : 'tags you already had were'} not repeated.`);
    if (this.regionsShareMainPrompt) notes.push('Regions are on, so every box shares this prompt.');
    if (dynamic && this.dynamicPromptLibraryState.loaded() && this.dynamicPromptLibraryState.hasUnknownWildcardToken(merged.inserted)) {
      notes.push(`Your prompt has dynamic parts, and ${pending.name}’s text has a word between underscores that is not a wildcard. Replace those underscores with spaces, or the job will be refused.`);
    }
    const ownNegative = String(this.generationRequest.negative_prompt ?? '').trim();
    this.generationRequest = {
      ...this.generationRequest, prompt: merged.prompt, loras, guidance_scale: guidance,
      negative_prompt: ownNegative ? this.generationRequest.negative_prompt : recipe.negative_prompt || this.generationRequest.negative_prompt,
    };
    this.applyDynamicPromptState(merged.prompt);
    this.characters.activeCharacter.set({ id: pending.characterId || '', imageId: pending.imageId || '', name: pending.name, inserted: merged.inserted });
    this.applyingCharacter = false;
    this.characters.recordLoaded(pending.characterId || '', pending.imageId || '', pending.source);
    this.messageService.add({
      severity: 'success', life: notes.length ? 9000 : 4000,
      summary: merged.swapped && previousLink ? `${pending.name} replaced ${previousLink.name} in your prompt` : `${pending.name} added to your prompt`,
      detail: notes.join(' ') || 'Your own text follows it. Undo is under the character’s name.',
    });
    this.updateSharedPrompt(); this.sharedService.setGenerationRequest(this.generationRequest);
    this.updateCreditCost(); this.saveSettings();
  }

  /** Regions are switched on with at least one box, so the main prompt reaches every box. */
  get regionsShareMainPrompt(): boolean {
    const status = this.regionalChipStatus;
    return (status.kind === 'on' || status.kind === 'warning') && status.count > 0;
  }

  /** Everything a character load may change, taken just before it. */
  private characterUndoSnapshot(link: CharacterLink | null) {
    return {
      request: structuredClone(this.generationRequest),
      referenceImage: this.referenceImage,
      aspectRatio: { ...this.aspectRatio },
      hiresEnabled: this.hiresEnabled,
      mask: this.characterMask.getCurrentCanvasData(),
      link,
    };
  }

  /** A picture from the current results that was made with the linked character (enlarging one keeps the link). */
  private isLinkedCharacterResult(image: MobiansImage): boolean {
    const link = this.characters.activeCharacter();
    return !!link?.id && this.sharedService.getImagesValue().some(result => result.UUID === image.UUID && result.characterId === link.id);
  }

  undoCharacter(): void {
    const previous = this.characterUndo;
    if (!previous || this.hasPendingJob || localStorage.getItem(this.pendingJobKey)) return;
    const undone = this.characters.activeCharacter();
    this.applyingCharacter = true;
    // Reference-image subscribers adjust size and job type; restore the exact request afterwards.
    this.sharedService.setReferenceImage(previous.referenceImage || null);
    this.characterMask.setCanvasData(previous.mask);
    this.referenceImage = previous.referenceImage;
    this.generationRequest = previous.request;
    this.aspectRatio = previous.aspectRatio;
    this.aspectRatioChange.emit(this.aspectRatio);
    this.hiresEnabled = previous.hiresEnabled;
    this.applyingCharacter = false;
    if (previous.link) {
      // The character linked before this load is linked again; this load's own undo step is used up.
      this.characterUndo = null;
      this.characters.recordUnlinked('undo', undone);
      this.characters.activeCharacter.set(previous.link);
    } else {
      this.dismissCharacter('undo');
    }
    this.updateSharedPrompt();
    this.sharedService.setGenerationRequest(this.generationRequest);
    this.updateCreditCost();
    this.saveSettings();
  }

  /** Drops the link. `reason` says why, for the usage record; leave it out when the account itself went away. */
  dismissCharacter(reason?: CharacterUnlinkReason): void {
    if (reason) this.characters.recordUnlinked(reason);
    this.characterUndo = null;
    this.characters.clearActiveCharacter();
    delete this.generationRequest.character_id; delete this.generationRequest.character_look_id;
  }

  ngOnDestroy() {
    // Route changes should stop this view's polling without treating the
    // still-running backend job as failed. A new image view resumes it from
    // the persisted pending-job record.
    this.componentDestroyed = true;
    window.removeEventListener('storage', this.onJobStorageChange);
    window.removeEventListener('online', this.onRecoveryOpportunity);
    document.removeEventListener('visibilitychange', this.onRecoveryOpportunity);
    this.stopJobMonitoring();

    if (this.subscription) {
      this.subscription.unsubscribe();
    }
    if (this.referenceImageSubscription) {
      this.referenceImageSubscription.unsubscribe();
    }
    if (this.dynamicPromptLibraryRefreshTimer) {
      clearTimeout(this.dynamicPromptLibraryRefreshTimer);
    }

    // Revoke all object URLs to prevent memory leaks
    this.blobUrls.forEach((url) => URL.revokeObjectURL(url));
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['inpaintMask']) {
      this.inpaintMask = changes['inpaintMask'].currentValue;
      if (this.inpaintMask == undefined) {
        this.generationRequest.mask_image = undefined;
        this.generationRequest.color_inpaint = undefined;
        this.generationRequest.job_type = this.referenceImage ? "img2img" : "txt2img";
      }
      else {
        this.generationRequest.mask_image = this.inpaintMask;
        this.generationRequest.job_type = "inpainting";
      }
    }
  }

  changeModel(modelSelection: string | Event) {
    const rawModelId = typeof modelSelection === 'string'
      ? modelSelection
      : (modelSelection.target as HTMLSelectElement | null)?.value;
    const selectedModelId = this.normalizeModelId(rawModelId);
    const previousModelId = this.generationRequest.model;
    this.generationRequest.model = selectedModelId;
    this.ensureRegionalConfig();
    this.notifyRegionalModelSwitch(previousModelId, selectedModelId);

    this.generationRequest.guidance_scale = this.getDefaultCfgForModel(selectedModelId);
    if (this.isTextOnlyModel) {
      this.hiresEnabled = false;
      if (!this.referenceImage) this.generationRequest.job_type = 'txt2img';
      this.generationRequest.dynamic_prompting = { enabled: false };
    }

    // Update credit cost for new model
    this.updateCreditCost();

    this.sharedService.setGenerationRequest(this.generationRequest);

    // Persist immediately
    this.saveSettings();
  }

  // Queue type and credit cost methods
  updateCreditCost() {
    this.computeCreditCosts();
    this.enforceHiresConstraints();
    // Model and balance responses arrive outside template events. Notify zoneless
    // change detection so prices and account state render as soon as they arrive.
    this.cdr.markForCheck();
  }

  /** The prices only (no side effects): model cost plus the per-LoRA cost for job LoRAs and region LoRAs. */
  private computeCreditCosts(): void {
    const modelSetting = this.getModelSetting(this.generationRequest?.model);
    const baseCost = Number(modelSetting?.credit_cost ?? 0);
    // Region-LoRA entries are charged exactly like job LoRAs (backend _calculate_model_credit_cost).
    const loraCount = (Array.isArray(this.generationRequest?.loras) ? this.generationRequest.loras.length : 0)
      + this.regionLoraCountForCost();
    const perLoraCost = Number(modelSetting?.lora_credit_cost ?? 0);
    const loraTotalCost = loraCount * perLoraCost;
    this.creditCost = baseCost + loraTotalCost;
    // LoRAs have 3x cost for upscale and 4x cost for enhanced generation
    this.upscaleCreditCost = (baseCost * 3) + (loraTotalCost * 3);
    this.hiresCreditCost = (baseCost * 4) + (loraTotalCost * 4);
    this.cdr.markForCheck();
  }

  getUpscaleTooltip(): string {
    const modelType = this.getModelType(this.generationRequest.model);
    const cost = this.upscaleCreditCost;
    if (!this.authService.isLoggedIn()) {
      return `Upscale the image by 1.5×. Costs ${cost} credits (3× ${modelType}). Login required.`;
    }
    if (this.userCredits < cost) {
      return `Upscale the image by 1.5×. Costs ${cost} credits (3× ${modelType}). You have ${this.userCredits} credits.`;
    }
    return `Upscale the image by 1.5×. Costs ${cost} credits (3× ${modelType}).`;
  }

  getHiresTooltip(): string {
    const modelType = this.getModelType(this.generationRequest.model);
    const cost = this.hiresCreditCost;
    if (!this.authService.isLoggedIn()) {
      return `Generate + Upscale in one step. Costs ${cost} credits (4× ${modelType}). Login required.`;
    }
    if (this.userCredits < cost) {
      return `Generate + Upscale in one step. Costs ${cost} credits (4× ${modelType}). You have ${this.userCredits} credits.`;
    }
    return `Generate + Upscale in one step for the highest quality generations. Costs ${cost} credits (Select priority queue to use).`;
  }

  get hiresEligible(): boolean {
    return this.hiresEnabled && this.isHiresAvailable();
  }

  private isHiresAvailable(): boolean {
    return (
      !this.isTextOnlyModel &&
      !this.referenceImage &&
      this.generationRequest?.job_type === 'txt2img'
    );
  }

  private restoreQueueTypeAfterHires() {
    // If the user isn't logged in, they can't be in priority anyway.
    if (!this.authService.isLoggedIn()) {
      this.queueType = 'free';
      return;
    }

    // Restore what they had before enabling Hi-Res, but fall back safely.
    const restored = this.queueTypeBeforeHires || 'free';
    if (restored === 'priority' && this.userCredits < this.creditCost) {
      this.queueType = 'free';
      return;
    }
    this.queueType = restored;
  }

  private enforceHiresConstraints() {
    if (!this.hiresEnabled) return;
    const wasEnabled = this.hiresEnabled;

    if (!this.authService.isLoggedIn()) {
      this.hiresEnabled = false;
      this.restoreQueueTypeAfterHires();
      if (wasEnabled) localStorage.removeItem("hires-enabled");
    }
  }

  onHiresToggleChange(enabled: boolean) {
    if (enabled) {
      if (!this.isHiresAvailable()) {
        this.hiresEnabled = false;
        this.saveSettings();
        return;
      }

      if (!this.authService.isLoggedIn()) {
        this.requestLoginCta('hires', this.hiresCreditCost);
        this.hiresEnabled = false;
        this.saveSettings();
        return;
      }

      if (this.userCredits < this.hiresCreditCost) {
        this.requestCreditPurchaseCta('hires', this.hiresCreditCost);
        this.hiresEnabled = false;
        this.saveSettings();
        return;
      }

      this.queueTypeBeforeHires = this.queueType;
      this.queueType = 'priority';
      this.saveSettings();
      return;
    }

    // Disabled
    this.restoreQueueTypeAfterHires();
    this.saveSettings();
  }

  onQueueTypeChange(type: 'free' | 'priority') {
    this.queueType = type;
    if (this.hiresEnabled) {
      this.queueTypeBeforeHires = type;
    }
    
    // If switching to priority without enough credits, show warning
    if (type === 'priority' && !this.authService.isLoggedIn()) {
      this.requestLoginCta('priority', this.hiresEligible ? this.hiresCreditCost : this.creditCost);
      this.queueType = 'free';
      return;
    }
    
    const requiredCredits = this.hiresEligible ? this.hiresCreditCost : this.creditCost;
    if (type === 'priority' && this.userCredits < requiredCredits) {
      this.requestCreditPurchaseCta(this.hiresEligible ? 'hires' : 'priority', requiredCredits);
      this.queueType = 'free';
    }
  }

  canUsePriorityQueue(): boolean {
    const requiredCredits = this.hiresEligible ? this.hiresCreditCost : this.creditCost;
    return this.authService.isLoggedIn() && this.userCredits >= requiredCredits;
  }

  getQueueTypeLabel(): string {
    if (this.queueType === 'priority') {
      const cost = this.hiresEligible ? this.hiresCreditCost : this.creditCost;
      return `Priority (${cost} credits)`;
    }
    return 'Free Queue';
  }

  changeAspectRatioSelector(event: any) {
    let selectElement = event.target as HTMLSelectElement;
    this.changeAspectRatio(selectElement.value);
  }

  changeAspectRatio(aspectRatio: string) {
    if (aspectRatio == 'square') {
      this.aspectRatio = { width: 512, height: 512, model: this.generationRequest.model, aspectRatio: "square" };
      this.generationRequest.width = 512;
      this.generationRequest.height = 512;
    }
    else if (aspectRatio == 'portrait') {
      this.aspectRatio = { width: 512, height: 768, model: this.generationRequest.model, aspectRatio: "portrait" };
      this.generationRequest.width = 512;
      this.generationRequest.height = 768;
    }
    else if (aspectRatio == 'landscape') {
      this.aspectRatio = { width: 768, height: 512, model: this.generationRequest.model, aspectRatio: "landscape" };
      this.generationRequest.width = 768;
      this.generationRequest.height = 512;
    }

    // Emit the aspectRatio object itself.
    this.aspectRatioChange.emit(this.aspectRatio);

    // Remove inpainting and strength elements
    this.showInpainting = false;
    this.showStrength = false;
    this.inpaintingChange.emit(this.showInpainting);

    // Clear the images array
    this.images = [];
    this.imagesChange.emit(this.images);

    this.sharedService.setGenerationRequest(this.generationRequest);

    // Persist immediately
    // this.saveSettings();
  }

  // Update the prompt to the shared service
  updateSharedPrompt() {
    this.sharedService.setPrompt(this.generationRequest.prompt);
  }

  onPromptInputChange(promptValue?: string) {
    const prompt = String(promptValue ?? this.generationRequest.prompt ?? '');
    this.generationRequest.prompt = prompt;
    this.applyDynamicPromptState(prompt);
    this.queueDynamicPromptLibraryRefreshIfNeeded(prompt);
    this.updateSharedPrompt();
    this.saveSettings();
  }

  private applyDynamicPromptState(prompt: string) {
    if (this.hasDynamicPromptSyntax(prompt)) {
      this.generationRequest.dynamic_prompting = {
        ...this.normalizeDynamicPromptingConfig(this.generationRequest.dynamic_prompting),
        enabled: true,
        template: prompt,
      };
    } else if (this.generationRequest.dynamic_prompting?.enabled || this.generationRequest.dynamic_prompting?.template) {
      this.generationRequest.dynamic_prompting = this.createDisabledDynamicPromptingConfig(prompt);
    }
  }

  isDynamicPromptActive(): boolean {
    return this.hasDynamicPromptSyntax(this.generationRequest.prompt);
  }

  getDynamicPromptHighlightHtml(): string {
    return this.highlightDynamicPromptSyntax(String(this.generationRequest.prompt || ''));
  }

  onDynamicPromptApplied(event: DynamicPromptApplyEvent) {
    this.generationRequest.prompt = event.prompt;
    this.generationRequest.dynamic_prompting = this.normalizeDynamicPromptingConfig(event.dynamicPrompting);
    this.updateSharedPrompt();
    this.saveSettings();

    this.messageService.add({
      severity: event.source === 'template' ? 'info' : 'success',
      summary: event.source === 'template' ? 'Dynamic prompt ready' : 'Prompt inserted',
      detail: event.source === 'template'
        ? 'This template will expand when you generate.'
        : 'The selected preview is now in the prompt box.',
      life: 3000,
    });
  }

  onDarkInputFieldsChange(enabled: boolean) {
    this.darkInputFields = !!enabled;
    this.applyInputStyleToBody(this.darkInputFields);
    this.saveSettings();
  }

  private normalizeSavedSeed(value: unknown): number | undefined {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    if (typeof value === 'string' && !value.trim()) return undefined;
    const seed = Number(value);
    return Number.isSafeInteger(seed) && seed >= -1 ? seed : undefined;
  }

  private loadSeedPreference(): void {
    const stored = localStorage.getItem(this.seedPreferenceKey);
    this.generationRequest.seed = undefined;
    if (stored !== null) {
      try {
        const preference = JSON.parse(stored);
        this.generationRequest.seed = this.normalizeSavedSeed(preference?.seed);
      } catch {
        // Invalid preferences fall back to random, never to the legacy seed.
      }
    }
    // Ignore legacy seeds once for every user: they may have been fixed by job
    // recovery. Persist random mode so future deliberate choices survive reloads.
    this.saveSeedPreference();
    localStorage.removeItem('seed-input');
  }

  private saveSeedPreference(): void {
    // A separate key prevents older open tabs from restoring a contaminated seed.
    localStorage.setItem(this.seedPreferenceKey, JSON.stringify({
      seed: this.generationRequest.seed ?? null,
    }));
  }

  private loadNegativePrompt(): void {
    let stored = localStorage.getItem(this.negativePromptKey);
    if (stored === null) {
      // Job recovery used to save an empty negative prompt after a job on a model
      // without one. Move every user to this key once, replacing an empty saved
      // value with the default; an empty negative prompt chosen later is kept.
      // A separate key prevents older open tabs from saving it empty again.
      const legacy = localStorage.getItem(this.legacyNegativePromptKey);
      stored = legacy?.trim() ? legacy : this.defaultNegativePrompt;
      localStorage.setItem(this.negativePromptKey, stored);
    }
    this.generationRequest.negative_prompt = stored;
  }

  // Save session storage info of changed settings
  saveSettings() {
    if (!this.settingsHydrated) return;

    // Save prompt
    localStorage.setItem("prompt-input", this.generationRequest.prompt);

    // Save negative prompt
    localStorage.setItem(this.negativePromptKey, this.generationRequest.negative_prompt);

    // Save denoise strength
    if (this.generationRequest.strength != undefined) {
      localStorage.setItem("custom-denoise", this.generationRequest.strength.toString());
    }

    this.saveSeedPreference();

    // Save cfg
    if (this.generationRequest.steps != undefined) {
      localStorage.setItem("cfg", this.generationRequest.guidance_scale.toString());
    }

    // Save aspect ratio
    localStorage.setItem("aspect-ratio", this.aspectRatio.aspectRatio);

    // Save fast pass code
    if (this.generationRequest.fast_pass_code == undefined || this.generationRequest.fast_pass_code.trim() == "") {
      this.generationRequest.fast_pass_code = undefined;
      localStorage.removeItem("fast-pass-code");
    }
    else if (this.generationRequest.fast_pass_code != undefined && this.generationRequest.fast_pass_code.trim() != "") {
      // Convert fast_pass_code to lowercase and remove whitespace
      this.generationRequest.fast_pass_code = this.generationRequest.fast_pass_code.toLowerCase().replace(/\s/g, '');
      localStorage.setItem("fast-pass-code", this.generationRequest.fast_pass_code);
    }

    // Save if lossy images are enabled
    localStorage.setItem("lossy-images", this.generationRequest.lossy_images.toString());

    // Save model
    localStorage.setItem("model", this.generationRequest.model);

    // Save site theme
    this.panelTheme = this.normalizePanelTheme(this.panelTheme);
    localStorage.setItem("panel-theme", this.panelTheme);
    this.applyThemeToBody(this.panelTheme);
    localStorage.setItem("dark-input-fields", this.darkInputFields.toString());
    this.applyInputStyleToBody(this.darkInputFields);

    if (this.generationRequest.dynamic_prompting?.enabled) {
      localStorage.setItem("dynamic-prompting", JSON.stringify(this.generationRequest.dynamic_prompting));
    } else {
      localStorage.removeItem("dynamic-prompting");
    }

    this.saveRegionalSettings();

    // Save hi-res toggle (only when logged in)
    if (this.hiresEnabled && this.authService.isLoggedIn()) {
      localStorage.setItem("hires-enabled", "true");
    } else {
      localStorage.removeItem("hires-enabled");
    }
  }

  // Load session storage info of changed settings
  async loadSettings() {
    this.migrateStoredDynamicPromptCategorySyntax();
    this.loadSeedPreference();

    // Load other settings as before
    if (localStorage.getItem("prompt-input") != null) {
      this.generationRequest.prompt = localStorage.getItem("prompt-input")!;
    }
    this.loadNegativePrompt();
    if (localStorage.getItem("custom-denoise") != null) {
      this.generationRequest.strength = parseFloat(localStorage.getItem("custom-denoise")!);
    }
    if (localStorage.getItem("cfg") != null) {
      this.generationRequest.guidance_scale = this.normalizeCfgValue(localStorage.getItem("cfg"), this.getDefaultCfgForModel(this.generationRequest.model));
    }
    if (localStorage.getItem("aspect-ratio") != null) {
      this.changeAspectRatio(localStorage.getItem("aspect-ratio")!);
    }
    if (localStorage.getItem("fast-pass-code") != null) {
      this.generationRequest.fast_pass_code = localStorage.getItem("fast-pass-code")!;
    }
    if (localStorage.getItem("model") != null) {
      this.generationRequest.model = localStorage.getItem("model")!;
    }
    if (localStorage.getItem("panel-theme") != null) {
      this.panelTheme = this.normalizePanelTheme(localStorage.getItem("panel-theme"));
    } else {
      this.panelTheme = 'sonic';
    }
    this.darkInputFields = localStorage.getItem("dark-input-fields") == 'true';
    this.applyThemeToBody(this.panelTheme);
    this.applyInputStyleToBody(this.darkInputFields);

    // Ensure model is valid before downstream logic uses it.
    this.ensureValidModelSelected(false);
    if (localStorage.getItem("lossy-images") != null) {
      console.log("Loading lossy images setting");
      console.log("Value from localStorage:", localStorage.getItem("lossy-images"));
      this.generationRequest.lossy_images = localStorage.getItem("lossy-images") == 'true';
      console.log("Loaded lossy images setting:", this.generationRequest.lossy_images);
    } else {
      // Default for new users: WebP images enabled
      this.generationRequest.lossy_images = true;
    }
    if (localStorage.getItem("dynamic-prompting") != null) {
      try {
        this.generationRequest.dynamic_prompting = this.normalizeDynamicPromptingConfig(
          JSON.parse(localStorage.getItem("dynamic-prompting")!)
        );
      } catch {
        this.generationRequest.dynamic_prompting = this.createDisabledDynamicPromptingConfig();
        localStorage.removeItem("dynamic-prompting");
      }
    } else {
      this.generationRequest.dynamic_prompting = this.createDisabledDynamicPromptingConfig();
    }
    if (localStorage.getItem("hires-enabled") != null) {
      this.hiresEnabled = localStorage.getItem("hires-enabled") == 'true';
    }
    this.loadRegionalSettings();

    this.updateCreditCost();
    this.settingsHydrated = true;
  }

  // Reset session storage info of changed settings and reset view
  resetSessionStorage() {
    // Confirm before clearing saved options
    if (!confirm('Are you sure you want to reset all saved options? This will clear your saved preferences.')) {
      return;
    }
    this.dismissCharacter('reset');
    localStorage.removeItem("prompt-input");
    localStorage.removeItem(this.negativePromptKey);
    localStorage.removeItem(this.legacyNegativePromptKey);
    localStorage.removeItem("custom-denoise");
    localStorage.removeItem("seed-input");
    localStorage.removeItem("cfg");
    localStorage.removeItem("aspect-ratio");
    localStorage.removeItem("fast-pass-code");
    localStorage.removeItem("panel-theme");
    localStorage.removeItem("dark-input-fields");
    localStorage.removeItem('showNSFWLoras');
    localStorage.removeItem('mobians:lora-sort');
    localStorage.removeItem('mobians:lora-favorites-only');
    localStorage.removeItem('lossy-images');
    this.resultImageActions.reset();
    // Notifications are not reset here: they belong to the Account panel, and the browser id
    // ('notifications-user-id') is what finds this browser's finished jobs and first visit.
    localStorage.removeItem('hires-enabled');
    localStorage.removeItem('dynamic-prompting');
    localStorage.removeItem(this.regionalSettingsKey);
    this.generationRequest.prompt = "";
    this.generationRequest.negative_prompt = this.defaultNegativePrompt;
    this.generationRequest.strength = 0.8;
    this.generationRequest.seed = undefined;
    this.saveSeedPreference();
    this.generationRequest.model = this.getDefaultModelId();
    this.generationRequest.guidance_scale = this.getDefaultCfgForModel(this.generationRequest.model);
    this.panelTheme = 'sonic';
    this.darkInputFields = false;
    this.applyThemeToBody(this.panelTheme);
    this.applyInputStyleToBody(this.darkInputFields);
    // Default after reset: WebP images enabled
    this.generationRequest.lossy_images = true;
    this.generationRequest.regional_prompting = emptyRegionalConfig();
    this.generationRequest.dynamic_prompting = this.createDisabledDynamicPromptingConfig();
    this.hiresEnabled = false;
    this.changeAspectRatio("portrait");
    this.loraResetToken += 1;

    this.loadSettings();

    // reset images
    this.imagesChange.emit([]);
  }

  private snapshotLoras(loras?: any[]): any[] {
    if (!Array.isArray(loras) || loras.length === 0) {
      return [];
    }
    return loras.map((lora) => ({
      ...lora,
      strength: typeof lora?.strength === 'number' ? lora.strength : 1.0,
    }));
  }

  private createDisabledDynamicPromptingConfig(template?: string): DynamicPromptingConfig {
    return {
      enabled: false,
      template,
    };
  }

  private normalizeDynamicPromptingConfig(input: unknown): DynamicPromptingConfig {
    if (!input || typeof input !== 'object') {
      return this.createDisabledDynamicPromptingConfig();
    }

    const config = input as Partial<DynamicPromptingConfig>;
    const normalized: DynamicPromptingConfig = {
      enabled: config.enabled === true,
      template: typeof config.template === 'string' ? config.template : undefined,
      expansion_seed: this.optionalInteger(config.expansion_seed),
      selected_preview_index: this.clampInteger(config.selected_preview_index, 0, 11, 0),
    };

    if (config.mode === 'random' || config.mode === 'combinatorial') {
      normalized.mode = config.mode;
    }
    if (typeof config.wildcard_set === 'string') {
      normalized.wildcard_set = config.wildcard_set;
    }
    if (config.preview_count !== undefined) {
      normalized.preview_count = this.clampInteger(config.preview_count, 1, 12, 4);
    }
    if (config.max_generations !== undefined) {
      normalized.max_generations = this.clampInteger(config.max_generations, 1, 100, 32);
    }

    if (!normalized.enabled) {
      normalized.template = config.template;
    }
    return normalized;
  }

  private getDynamicPromptingForRequest(seed = this.generationRequest.seed): DynamicPromptingConfig {
    const config = this.normalizeDynamicPromptingConfig(this.generationRequest.dynamic_prompting);
    const prompt = String(this.generationRequest.prompt || '').trim();
    if (!prompt || !this.hasDynamicPromptSyntax(prompt)) {
      return { ...config, enabled: false, template: prompt || config.template };
    }

    return {
      ...config,
      enabled: true,
      template: prompt,
      expansion_seed: config.expansion_seed ?? seed,
    };
  }

  private hasDynamicPromptSyntax(value: string | undefined): boolean {
    const prompt = String(value || '');
    return this.hasDynamicPromptVariantSyntax(prompt)
      || this.dynamicPromptLibraryState.hasKnownWildcardToken(prompt)
      || this.hasDynamicPromptTemplateToken(prompt);
  }

  private highlightDynamicPromptSyntax(value: string): string {
    const dynamicSyntaxPattern = /(__([-\w/]+)__|(?<!_)_([A-Za-z0-9](?:[-\w/]*[A-Za-z0-9])?)_(?!_)|\{[^{}]*\|[^{}]*\})/g;
    let highlighted = '';
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = dynamicSyntaxPattern.exec(value)) !== null) {
      highlighted += this.escapeHtml(value.slice(cursor, match.index));
      if (this.shouldHighlightDynamicPromptMatch(match)) {
        highlighted += `<span class="dynamic-prompt-token">${this.escapeHtml(match[0])}</span>`;
      } else {
        highlighted += this.escapeHtml(match[0]);
      }
      cursor = match.index + match[0].length;
    }

    highlighted += this.escapeHtml(value.slice(cursor));
    return highlighted || '&nbsp;';
  }

  private hasDynamicPromptVariantSyntax(value: string): boolean {
    return /\{[^{}]*\|[^{}]*\}/.test(value);
  }

  private hasDynamicPromptTemplateToken(value: string): boolean {
    return /__([-\w/]+)__/.test(value);
  }

  private shouldHighlightDynamicPromptMatch(match: RegExpExecArray): boolean {
    const templateId = match[2];
    if (templateId) return true;
    const wildcardId = match[3];
    return wildcardId ? this.dynamicPromptLibraryState.isKnownWildcardId(wildcardId) : true;
  }

  private queueDynamicPromptLibraryRefreshIfNeeded(prompt: string): void {
    if (!this.dynamicPromptLibraryState.loaded()) return;
    if (!this.dynamicPromptLibraryState.hasUnknownWildcardToken(prompt)) return;
    if (this.dynamicPromptLibraryRefreshTimer) return;

    this.dynamicPromptLibraryRefreshTimer = setTimeout(() => {
      this.dynamicPromptLibraryRefreshTimer = undefined;
      this.dynamicPromptLibraryState.refresh().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: () => this.applyDynamicPromptState(this.generationRequest.prompt),
        error: () => {},
      });
    }, this.dynamicPromptLibraryRefreshDelayMs);
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private migrateStoredDynamicPromptCategorySyntax(): void {
    if (localStorage.getItem(this.dynamicPromptCategorySyntaxMigrationKey) === 'done') return;

    const migrateText = (value: string | null): string | null => {
      if (value == null) return value;
      return value.replace(/__([-\w/]+)__/g, '_$1_');
    };

    const storedPrompt = localStorage.getItem('prompt-input');
    if (storedPrompt != null) {
      localStorage.setItem('prompt-input', migrateText(storedPrompt) || '');
    }

    const storedDynamicPrompting = localStorage.getItem('dynamic-prompting');
    if (storedDynamicPrompting != null) {
      try {
        const parsed = JSON.parse(storedDynamicPrompting);
        if (parsed && typeof parsed.template === 'string') {
          parsed.template = migrateText(parsed.template);
          localStorage.setItem('dynamic-prompting', JSON.stringify(parsed));
        }
      } catch {
        localStorage.removeItem('dynamic-prompting');
      }
    }

    localStorage.setItem(this.dynamicPromptCategorySyntaxMigrationKey, 'done');
  }

  private clampInteger(value: unknown, minimum: number, maximum: number, fallback: number): number {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.max(minimum, Math.min(maximum, Math.round(numeric)));
  }

  private optionalInteger(value: unknown): number | undefined {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return undefined;
    return Math.round(numeric);
  }

  private shortenText(value: string, maxLength: number): string {
    if (value.length <= maxLength) return value;
    return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
  }

  private getHistoryPromptSnapshot(): string {
    const pending = this.getPendingJob();
    if (typeof pending?.request?.prompt === 'string' && pending.request.prompt.trim()) {
      return pending.request.prompt;
    }
    return String(this.generationRequest.prompt || '');
  }

  private getHistoryPromptTemplateSnapshot(): string | undefined {
    const pending = this.getPendingJob();
    const template = pending?.request?.promptTemplate;
    return typeof template === 'string' && template.trim() ? template : undefined;
  }

  private getPromptSummary(prompt: string): string {
    return prompt.length > 50 ? `${prompt.slice(0, 50)}...` : prompt;
  }

  private getHistoryLorasSnapshot(): any[] {
    const pending = this.getPendingJob();
    if (Array.isArray(pending?.request?.loras)) {
      return this.snapshotLoras(pending.request.loras);
    }
    if (Array.isArray(this.generationRequest?.loras)) {
      return this.snapshotLoras(this.generationRequest.loras);
    }
    return [];
  }

  private getHistoryRegionalPromptingSnapshot(): RegionalPromptingConfig {
    const pending = this.getPendingJob();
    if (pending?.request?.regional_prompting) {
      return this.buildRegionalPayloadFor(pending.request.regional_prompting, pending.request.model, undefined, pending.request.loras);
    }
    return this.buildRegionalPayloadFor(this.generationRequest?.regional_prompting, this.generationRequest?.model, this.regionalJobType);
  }

  // Send job to django api and retrieve job id.
  async submitJob(mode: 'generate' | 'upscale' | 'hires' = 'generate') {
    if (!this.canGenerate) return;

    const effectiveMode: 'generate' | 'upscale' | 'hires' = (
      mode === 'generate'
      && this.hiresEligible
      && this.queueType === 'priority'
      && this.authService.isLoggedIn()
        ? 'hires'
        : mode
    );

    const isUpscaleJob = effectiveMode === 'upscale';
    const isHiresJob = effectiveMode === 'hires';
    const queueTypeForRequest: 'free' | 'priority' = (isUpscaleJob || isHiresJob) ? 'priority' : this.queueType;
    this.computeCreditCosts();
    const creditCostForRequest = isUpscaleJob ? this.upscaleCreditCost : (isHiresJob ? this.hiresCreditCost : this.creditCost);
    const jobTypeForRequest = isUpscaleJob ? 'upscale' : (isHiresJob ? 'txt2img_upscale' : this.generationRequest.job_type);
    this.lastSubmittedCreditCost = creditCostForRequest;
    this.lastSubmittedMode = isUpscaleJob ? 'upscale' : (isHiresJob ? 'hires' : (queueTypeForRequest === 'priority' ? 'priority' : 'generate'));

    // Validate priority queue requirements
    if (queueTypeForRequest === 'priority') {
      if (!this.authService.isLoggedIn()) {
        this.requestLoginCta(isUpscaleJob ? 'upscale' : (isHiresJob ? 'hires' : 'priority'), creditCostForRequest);
        return;
      }
      if (this.userCredits < creditCostForRequest) {
        this.requestCreditPurchaseCta(isUpscaleJob ? 'upscale' : (isHiresJob ? 'hires' : 'priority'), creditCostForRequest);
        return;
      }
    }

    // Prevent multi-tab concurrency
    if (this.lockService.isLockedByOther()) {
      this.messageService.add({ severity: 'warn', summary: 'Generation running', detail: 'Another tab is generating. Please wait or close other tabs.' });
      return;
    }
    if (!this.lockService.tryAcquire()) {
      this.messageService.add({ severity: 'warn', summary: 'Please wait', detail: 'A generation is already in progress.' });
      return;
    }

    // Reserve this submission before any asynchronous image preparation.
    this.submissionInProgress = true;
    this.enableGenerationButton = false;
    this.hasPendingJob = true;
    this.loadingChange.emit(true);

    // Hide canvas if it exists
    this.showInpaintingCanvas = false;

    // Ensure client id is attached for server-side dedupe if supported
    this.generationRequest.client_id = this.notificationService.userId;
    
    // Save settings to session storage
    this.saveSettings();
    this.inpaintingChange.emit(this.showInpaintingCanvas);

    // Resolve randomness only for this job. The editable/persisted setting must
    // remain the user's choice, including during asynchronous image preparation.
    const seedForRequest = this.generationRequest.seed == null || this.generationRequest.seed == -1
      ? Math.floor(Math.random() * 100000000)
      : this.generationRequest.seed;
    this.currentSeed = seedForRequest;

    const dynamicPromptingForRequest = this.getDynamicPromptingForRequest(seedForRequest);

    // set reference image if there is one
    if (this.referenceImage && (this.generationRequest.image == undefined || this.generationRequest.image == "")) {
      // Convert blob to base64 if blob exists
      if (this.referenceImage.blob) {
        try {
          this.generationRequest.image = await this.blobMigrationService.blobToBase64(this.referenceImage.blob);
        } catch (error) {
          this.submissionInProgress = false;
          this.resetCancelledJob();
          if (!this.componentDestroyed) this.showError(error);
          return;
        }
      } else {
        // No blob available - clear the reference image state to prevent sending img2img without image
        console.warn('Reference image has no blob data, falling back to txt2img');
        this.referenceImage = undefined;
        this.generationRequest.job_type = "txt2img";
        this.generationRequest.image = undefined;
      }
    }

    // A cancellation during preparation needs no server request.
    if (this.cancelInProgress || this.componentDestroyed) {
      this.submissionInProgress = false;
      this.resetCancelledJob();
      return;
    }

    // Clear color_inpaint if there's no mask - prevents backend crash when
    // filter_image tries to process a null mask with color_inpaint=true
    if (this.generationRequest.color_inpaint && !this.generationRequest.mask_image) {
      this.generationRequest.color_inpaint = undefined;
    }

    // CRITICAL: Validate that img2img/inpainting jobs have image data before sending
    // This prevents the bug where job_type is img2img but no image is attached
    if ((this.generationRequest.job_type === 'img2img' || this.generationRequest.job_type === 'inpainting') 
        && !this.generationRequest.image) {
      console.error('BUG PREVENTED: Attempted to send img2img/inpainting without image data. Resetting to txt2img.');
      this.generationRequest.job_type = "txt2img";
      this.referenceImage = undefined;
      this.sharedService.setReferenceImage(null);
      this.messageService.add({
        severity: 'warn',
        summary: 'Reference image lost',
        detail: 'The reference image data was lost. Generating as text-to-image instead. Please re-add your reference image if needed.',
        life: 6000
      });
    }

    const activeCharacter = this.characters.activeCharacter();
    const characterOwner = this.sharedService.getUserDataValue()?.user_id;
    const regionalReport = buildRegionalPayload(
      this.generationRequest.regional_prompting, this.regionalCapabilityFor(this.generationRequest.model), jobTypeForRequest,
      this.regionalPayloadOptions(this.generationRequest.model));
    this.reportRegionalPayload(regionalReport, this.generationRequest.model, jobTypeForRequest);
    const requestToSend = this.applyModelRequestCapabilities({
      ...this.generationRequest,
      seed: seedForRequest,
      character_id: activeCharacter?.id || undefined,
      character_look_id: activeCharacter?.imageId || undefined,
      job_type: jobTypeForRequest,
      queue_type: queueTypeForRequest,
      regional_prompting: regionalReport.payload,
      dynamic_prompting: dynamicPromptingForRequest,
    });

    this.sharedService.setGenerationRequest(this.generationRequest);

    // set loading to true and submit job
    this.loadingChange.emit(true);
    this.hasPendingJob = true;
    this.stableDiffusionService.submitJob(requestToSend)
      .subscribe(
        response => {
          this.submissionInProgress = false;
          // This browser's first accepted image job: the step between landing and signing up or making a video.
          trackFirst('first_image_submit', { signed_in: !!this.authService.isLoggedIn() });
          // Update credits if priority queue was used
          if (response.credits_remaining !== undefined) {
            this.authService.updateCredits(response.credits_remaining);
            const creditsUsed = response.credits_used ?? 0;
            const creditsToast = this.aprilFools.isAprilFools()
              ? this.aprilFools.getCreditsUsedToast(creditsUsed, response.credits_remaining)
              : { summary: 'Credits Used', detail: `${creditsUsed} credits used. Remaining: ${response.credits_remaining}` };
            this.messageService.add({
              severity: 'info',
              summary: creditsToast.summary,
              detail: creditsToast.detail,
              life: 3000
            });
          }

          if (requestToSend.regional_prompting?.enabled && response.regional?.applied === false) {
            this.messageService.add({
              severity: 'warn', summary: 'Regions not applied',
              detail: 'The server did not apply your regions to this image, so it uses the main prompt everywhere.', life: 6000,
            });
          } else if (response.regional?.removed_empty) {
            const removed = response.regional.removed_empty;
            this.messageService.add({ severity: 'warn', summary: 'Some regions were skipped', detail: `${removed} ${removed === 1 ? 'region had' : 'regions had'} no usable prompt.`, life: 5000 });
          }
          this.reportRegionLoraResponse(response.regional);

          // Persist pending job so we can resume after refresh
          this.savePendingJob(response.job_id, {
            character_id: response.character_id,
            character_look_id: response.character_look_id,
            character_name: response.character_id ? activeCharacter?.name : undefined,
            character_owner: characterOwner,
            prompt: response.expanded_prompt || requestToSend.prompt,
            promptTemplate: response.prompt_template,
            width: requestToSend.width,
            height: requestToSend.height,
            seed: requestToSend.seed,
            negative_prompt: requestToSend.negative_prompt,
            guidance_scale: requestToSend.guidance_scale,
            batch_size: requestToSend.batch_size,
            job_type: requestToSend.job_type,
            model: requestToSend.model,
            client_id: requestToSend.client_id,
            queue_type: requestToSend.queue_type,
            loras: this.snapshotLoras(requestToSend.loras),
            regional_prompting: this.withExpandedRegions(requestToSend.regional_prompting, response.regional?.expanded_regions),
            dynamic_prompting: requestToSend.dynamic_prompting,
          }, response.character_id ? activeCharacter?.inserted : undefined);

          this.jobID = response.job_id;
          if (this.cancelInProgress) {
            // Keep the submit request alive to learn the server ID, then cancel it.
            this.cancelKnownJob(response.job_id);
          } else {
            this.getJob(response.job_id);
          }
        },
        error => {
          this.submissionInProgress = false;
          console.error(error);  // handle error
          this.showError(error);  // show the error modal
          this.imagesChange.emit(this.images);
          this.loadingChange.emit(false);
          this.enableGenerationButton = true;
          this.hasPendingJob = false;
          this.jobID = "";
          this.cancelInProgress = false;
          this.queuePositionChange.emit(0);
          this.queueStatusMessageChange.emit(undefined);
          this.etaChange.emit(undefined);
          this.removePendingJob();
          this.generationRequest.mask_image = undefined;
          this.lockService.release();
        }
      );

  }

  // Invalidate callbacks before unsubscribing: finalize must not finish an old job.
  private stopJobMonitoring(): void {
    this.jobSession++;
    this.sharedService.setDownloadSlots(null);
    this.stopJobRequests.next();
    this.jobPollSub?.unsubscribe();
    this.jobPollSub = undefined;
  }

  private isCurrentJobSession(session: number): boolean {
    return session === this.jobSession && !this.cancelInProgress && !this.componentDestroyed;
  }

  private resetCancelledJob(): void {
    this.stopJobMonitoring();
    this.historyRecoveryPending = false;
    this.historyRecoveryUnsavedCount = 0;
    this.aprilFools.discardRingGameProgress();
    this.hasPendingJob = false;
    this.jobID = '';
    this.cancelInProgress = false;
    this.enableGenerationButton = true;
    this.loadingChange.emit(false);
    this.queuePositionChange.emit(0);
    this.queueStatusMessageChange.emit(undefined);
    this.etaChange.emit(undefined);
    this.removePendingJob();
    this.lockService.release();
  }

  // Cancel is latched until submission returns an ID and the server confirms.
  cancelPendingJob(): void {
    if (this.cancelInProgress) return;
    this.cancelInProgress = true;
    this.enableGenerationButton = false;
    this.stopJobMonitoring();
    if (this.submissionInProgress) return;

    const id = this.jobID || this.getPendingJob()?.job_id;
    if (!id) {
      this.resetCancelledJob();
      return;
    }
    this.cancelKnownJob(id);
  }

  private cancelKnownJob(id: string): void {
    this.stableDiffusionService.cancelJob(id).subscribe({
      next: (response: any) => {
        this.resetCancelledJob();
        if (response?.credits_refunded && response.credits_refunded > 0) {
          this.userCredits += response.credits_refunded;
          this.authService.updateCredits(this.userCredits);
        }
        const refunded = response?.credits_refunded || 0;
        const cancelToast = this.aprilFools.isAprilFools()
          ? this.aprilFools.getCancelledToast(refunded || undefined)
          : { summary: 'Cancelled', detail: refunded
            ? `Generation cancelled. ${refunded} credits refunded.`
            : 'Generation cancelled.' };
        this.messageService.add?.({ severity: 'success', summary: cancelToast.summary, detail: cancelToast.detail });
      },
      error: (err) => {
        if (err?.status === 404) {
          this.resetCancelledJob();
          return;
        }
        // The server may already be processing the job. Keep it active and
        // resume one monitor instead of allowing an additional submission.
        this.cancelInProgress = false;
        this.enableGenerationButton = false;
        this.hasPendingJob = true;
        this.messageService.add?.({ severity: 'error', summary: 'Cancel failed', detail:
          err?.status === 409 ? 'This job has already started and cannot be cancelled.' : 'Unable to cancel job. You can try again.' });
        this.getJob(id);
      }
    });
  }

  // check for status of job
  getJob(job_id: string) {
    // The submit request can finish after the user has navigated away. The
    // pending job is already persisted, so the next image view will resume it.
    if (this.componentDestroyed || this.cancelInProgress) return;
    this.stopJobMonitoring();
    const session = this.jobSession;

    // Set current job id for cancel button
    this.jobID = job_id;

    let jobComplete = false;

    // Clear any previous reconnect banner for a new poll session
    this.queueStatusMessageChange.emit(undefined);

    const reconnectAttempts = 3;
    const reconnectTriesPerAttempt = 4;
    const reconnectDelayMs = 5000;
    const maxReconnectTries = reconnectAttempts * reconnectTriesPerAttempt;
    let lastReconnectAttemptShown: number | null = null;

    // Adaptive polling: slower interval on poor connections
    const pollingIntervalMs = this.getAdaptivePollingInterval();

    // Poll immediately on entry/resume, then continue at the adaptive rate.
    let subscription: Subscription; // Declare a variable to hold the subscription
    subscription = timer(0, pollingIntervalMs)
      .pipe(
        // For each tick of the interval, call the lightweight status endpoint
        exhaustMap((): any => {
          if (!navigator.onLine) {
            // Emit a dummy "pending" shape to keep types consistent
            return of({ status: 'pending' } as any);
          }
          return this.stableDiffusionService.getJobStatus(job_id).pipe(
            timeout(30000), // 30s timeout for status polls
            retryWhen((errors: any) =>
              errors.pipe(
                // use the scan operator to track the number of attempts
                scan((failuresSoFar: number, err: any) => {
                  const nextFailureCount = failuresSoFar + 1;
                  const status = err?.status ?? err?.name;
                  const retryableStatusCodes = [0, 500, 502, 503, 504];
                  const isRetryable = status == null
                    || retryableStatusCodes.includes(status)
                    || err?.name === 'TimeoutError';

                  if (!isRetryable || nextFailureCount >= maxReconnectTries) {
                    this.queueStatusMessageChange.emit(undefined);
                    throw err;
                  }

                  const attempt = Math.min(
                    reconnectAttempts,
                    Math.floor((nextFailureCount - 1) / reconnectTriesPerAttempt) + 1
                  );

                  if (lastReconnectAttemptShown !== attempt) {
                    lastReconnectAttemptShown = attempt;
                    this.queueStatusMessageChange.emit(
                      `Lost connection to server, attempting to reconnect, attempt ${attempt} of ${reconnectAttempts}`
                    );
                  }

                  return nextFailureCount;
                }, 0),
                delayWhen(() => timer(reconnectDelayMs))
              )
            ),
            tap(() => {
              if (lastReconnectAttemptShown !== null) {
                lastReconnectAttemptShown = null;
                this.queueStatusMessageChange.emit(undefined);
              }
            })
          );
        }),
        // Only continue the stream while the job is incomplete
        takeWhile((response: any) => !(jobComplete = (response && response.status === 'completed')), true),
        // Once the stream completes, do any cleanup if necessary
        finalize(async () => {
          // Navigating to another section only tears down this view. Keep the
          // pending record and lock so returning to Images can resume polling.
          if (!this.isCurrentJobSession(session)) {
            return;
          }

          // If this finalize was triggered by a cancel, skip notifications and any error popups
          if (this.cancelInProgress) {
            return;
          }
          // The push itself now comes from the server for everyone; the page only plays the sound.
          if (this.notificationService.jobsOn()) {
            this.notificationService.playDing();
          }
          if (jobComplete) {
            // Status polling detected completion — now download images individually
            await this.downloadJobImages(job_id);
          } else {
            // failed or not found
            this.hasPendingJob = false; // ensure UI switches back to Generate
            this.jobID = "";
            this.queuePositionChange.emit(0);
            this.etaChange.emit(undefined);
            this.removePendingJob();
            this.lockService.release();
          }
        })
      )
      .subscribe(
        (response: any) => {
          if (!response || response.status === undefined) {
            const error = { error: { detail: "Job not found. The server may have restarted. Please try again." } };
            console.error(error)
            this.showError(error);  // show the error modal
            this.enableGenerationButton = true;
            this.loadingChange.emit(false);
            this.hasPendingJob = false; // ensure UI switches back to Generate
            this.jobID = "";
            this.queuePositionChange.emit(0);
            this.queueStatusMessageChange.emit(undefined);
            this.etaChange.emit(undefined);
            this.queueType = 'free'; // Reset to free queue to prevent auth errors on retry
            this.removePendingJob();
            this.lockService.release();
            subscription.unsubscribe();
          } else if (response.status === 'cancelled') {
            this.resetCancelledJob();
          } else if (response.status === 'failed' || response.status === 'error') {
            this.handleFailedJob(response);
            this.hasPendingJob = false; // ensure UI switches back to Generate
            this.jobID = "";
            this.queuePositionChange.emit(0);
            this.queueStatusMessageChange.emit(undefined);
            this.etaChange.emit(undefined);
            this.queueType = 'free'; // Reset to free queue to prevent auth errors on retry
            this.removePendingJob();
            this.lockService.release();
            subscription.unsubscribe();
          } else {
            // Persist queue position and ETA so other tabs / reloads can reflect state
            this.queuePositionChange.emit(response.queue_position ?? 0);
            this.etaChange.emit(response.eta ?? undefined);
            this.saveQueueEta(response.queue_position, response.eta);
          }
        },
        (error: any) => {
          // Suppress 404/409 if it resulted from a user-initiated cancel
          if (this.cancelInProgress && (error?.status === 404 || error?.status === 409)) {
            return;
          }
          console.error(error)
          this.showError(error);  // show the error modal
          this.enableGenerationButton = true;
          this.loadingChange.emit(false);
          this.hasPendingJob = false; // ensure UI switches back to Generate
          this.jobID = "";
          this.queuePositionChange.emit(0);
          this.queueStatusMessageChange.emit(undefined);
          this.etaChange.emit(undefined);
          this.queueType = 'free'; // Reset to free queue to prevent auth errors on retry
          this.removePendingJob();
          this.lockService.release();
        }
      );

    // Track active polling subscription so we can stop it on cancel
    this.jobPollSub = subscription;
  }

  /**
   * Download completed job images individually with extended retries for slow connections.
   * Falls back to the full /get_job/ endpoint if individual downloads fail.
   */
  private async downloadJobImages(job_id: string) {
    const session = this.jobSession;
    if (!this.isCurrentJobSession(session)) return;
    const pending = this.beginCompletedJobRecovery(job_id);
    const imageCount = pending.expectedImageCount!;
    const maxRetries = this.historyRecoveryInProgress ? 2 : 10;
    const previousImages = new Map(this.sharedService.getImagesValue().map(image => [image.UUID, image]));
    const slots: (MobiansImage | null)[] = Array.from({ length: imageCount }, (_, index) =>
      previousImages.get(this.generatedImageId(job_id, index)) || null);
    const saves: Promise<void>[] = [];
    let verifyOutputCount = false;
    const request = { ...this.generationRequest, ...pending.request };
    const ratio = { ...this.aspectRatio };
    const seed = pending.request?.seed ?? this.currentSeed;
    const attribution = this.getCharacterAttributionSnapshot();
    const historyLoras = this.getHistoryLorasSnapshot();
    const historyRegionalPrompting = this.getHistoryRegionalPromptingSnapshot();
    const historyPrompt = this.getHistoryPromptSnapshot();
    const historyPromptTemplate = this.getHistoryPromptTemplateSnapshot();
    const historyPromptSummary = this.getPromptSummary(historyPrompt);
    const timestamp = new Date();

    this.sharedService.disableInstructions();
    this.sharedService.setDownloadSlots(slots);
    this.loadingChange.emit(false);
    this.queueStatusMessageChange.emit('Downloading images...');

    const publish = () => {
      const ready = slots.filter((image): image is MobiansImage => image !== null);
      this.sharedService.setImages(ready);
      // Reuse SharedService's owned URLs on subsequent arrivals. This avoids
      // revoking an already visible image while another slot finishes.
      const canonical = new Map(this.sharedService.getImagesValue().map(image => [image.UUID, image]));
      slots.forEach((image, index) => { if (image) slots[index] = canonical.get(image.UUID)!; });
      this.images = this.sharedService.getImagesValue();
      this.sharedService.setDownloadSlots(slots);
      this.queueStatusMessageChange.emit(`Downloading images... (${ready.length} of ${imageCount} ready)`);
    };

    this.deliveryInProgress = true;
    try {
      await runImageDownloadPool(imageCount, imageDownloadConcurrency((navigator as any).connection), async index => {
        if (!slots[index] && pending.savedGeneratedImages?.includes(this.generatedImageId(job_id, index))) return;
        if (slots[index]?.blob) {
          saves.push(this.ingestDeliveredImages(job_id, [slots[index]!]));
          publish();
          return;
        }
        for (let attempt = 0; attempt < maxRetries; attempt++) {
          if (!this.isCurrentJobSession(session)) return;
          try {
            const blob = await firstValueFrom(this.stableDiffusionService.getJobImage(job_id, index).pipe(
              timeout(this.historyRecoveryInProgress ? 30000 : 120000), takeUntil(this.stopJobRequests)));
            if (!this.isCurrentJobSession(session)) return;
            const url = URL.createObjectURL(blob);
            this.blobUrls.push(url);
            slots[index] = {
              ...attribution, blob, url, UUID: this.generatedImageId(job_id, index), width: request.width, height: request.height,
              aspectRatio: ratio.aspectRatio, timestamp, prompt: historyPrompt,
              promptTemplate: historyPromptTemplate, loras: historyLoras,
              regional_prompting: historyRegionalPrompting, promptSummary: historyPromptSummary,
              model: request.model, seed, negativePrompt: request.negative_prompt,
              cfg: request.guidance_scale, tags: [], syncPriority: 0, lastModified: timestamp,
            } as MobiansImage;
            publish();
            // Persist only this newly delivered image, with its stable identity.
            const delivered = slots[index]!;
            saves.push(this.ingestDeliveredImages(job_id, [delivered]));
            return;
          } catch (error: any) {
            if (!this.isCurrentJobSession(session)) return;
            const retryable = error?.status == null || [0, 408, 500, 502, 503, 504].includes(error.status)
              || error?.name === 'TimeoutError';
            if (!retryable || attempt >= maxRetries - 1) {
              if (error?.status === 404) verifyOutputCount = true;
              console.error(`Failed to download image ${index} after ${attempt + 1} attempts`, error);
              this.historyDiagnostics.report('generation.recover', error, { requestedCount: imageCount, attempt: attempt + 1, httpStatus: error?.status });
              return;
            }
            this.queueStatusMessageChange.emit(`Downloading image ${index + 1} of ${imageCount}... (retry ${attempt + 1} of ${maxRetries})`);
            await firstValueFrom(timer(Math.min(3000 * Math.pow(2, attempt), 30000))
              .pipe(takeUntil(this.stopJobRequests)), { defaultValue: 0 });
          }
        }
      });
      // Downloads may finish before IndexedDB commits. Never release the pending
      // recovery record until every expected image has a confirmed local save.
      await Promise.all(saves);
      if (!this.isCurrentJobSession(session)) return;
      this.sharedService.setDownloadSlots(null);
      this.queueStatusMessageChange.emit(undefined);
      if (verifyOutputCount || !slots.some(image => image !== null)) {
        this.loadingChange.emit(true);
        await this.downloadJobImagesFallback(job_id);
        return;
      }
      this.finishCompletedJobRecovery(job_id);
    } finally {
      this.deliveryInProgress = false;
      if (!this.componentDestroyed) this.cdr.markForCheck();
      if (this.historySaveDeferred) this.onRecoveryOpportunity();
    }
  }

  /**
   * Fallback: download all images via the original /get_job/ endpoint (single large response).
   */
  private async downloadJobImagesFallback(job_id: string) {
    const session = this.jobSession;
    if (!this.isCurrentJobSession(session)) return;
    const pending = this.beginCompletedJobRecovery(job_id);
    const request = { ...this.generationRequest, ...pending.request };

    const maxRetries = this.historyRecoveryInProgress ? 2 : 5;
    const getJobInfo = { job_id };

    this.queueStatusMessageChange.emit('Downloading images (fallback)...');

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (!this.isCurrentJobSession(session)) return;
      try {
        const response = await firstValueFrom(
          this.stableDiffusionService.getJob(getJobInfo).pipe(
            timeout(this.historyRecoveryInProgress ? 60000 : 180000),
            takeUntil(this.stopJobRequests)
          )
        );
        if (!this.isCurrentJobSession(session)) return;

        this.queueStatusMessageChange.emit(undefined);

        if (response?.status !== 'completed' || !Array.isArray(response.result) || !response.result.length) {
          this.historyDiagnostics.report('generation.recover', new Error('Completed job result unavailable'), { requestedCount: pending.expectedImageCount });
          this.showHistoryRecovery(job_id);
          return;
        }

        // The bulk endpoint is authoritative for jobs that return fewer images
        // than the requested batch.
        const current = this.getPendingJob();
        if (current?.job_id === job_id) {
          current.expectedImageCount = response.result.length;
          this.persistPendingJob(current);
        }

        const historyLoras = this.getHistoryLorasSnapshot();
        const historyRegionalPrompting = this.getHistoryRegionalPromptingSnapshot();
        const historyPrompt = response.prompt || this.getHistoryPromptSnapshot();
        const historyPromptTemplate = response.prompt_template || this.getHistoryPromptTemplateSnapshot();
        const historyPromptSummary = this.getPromptSummary(historyPrompt);
        const generatedImages = response.result.map((base64String: string, index: number) => {
          const blob = this.blobMigrationService.base64ToBlob(base64String);
          const blobUrl = URL.createObjectURL(blob);
          return {
            blob, width: request.width, height: request.height,
            aspectRatio: this.aspectRatio.aspectRatio, UUID: this.generatedImageId(job_id, index), rated: false, timestamp: new Date(),
            ...this.getCharacterAttributionSnapshot(),
            prompt: historyPrompt, promptTemplate: historyPromptTemplate, loras: historyLoras, regional_prompting: historyRegionalPrompting,
            promptSummary: historyPromptSummary, url: blobUrl,
            model: request.model, seed: request.seed ?? this.currentSeed,
            negativePrompt: request.negative_prompt, cfg: request.guidance_scale,
            tags: [], syncPriority: 0, lastModified: new Date()
          } as MobiansImage;
        });
        generatedImages.forEach((img: MobiansImage) => {
          if (img.url) this.blobUrls.push(img.url);
        });
        this.images = generatedImages;
        this.sharedService.disableInstructions();
        this.sharedService.setImages(this.images);
        this.loadingChange.emit(false);

        // Preserve the original here too, including when the bulk-download fallback is used.
        await this.ingestDeliveredImages(job_id, generatedImages);
        if (!this.isCurrentJobSession(session)) return;
        this.finishCompletedJobRecovery(job_id);
        return; // success
      } catch (err: any) {
        if (!this.isCurrentJobSession(session)) return;
        const status = err?.status;
        const retryable = status == null || [0, 408, 500, 502, 503, 504].includes(status) || err?.name === 'TimeoutError';
        if (!retryable || attempt >= maxRetries - 1) {
          this.queueStatusMessageChange.emit(undefined);
          console.error('Fallback image download failed', err);
          this.historyDiagnostics.report('generation.recover', err, { requestedCount: pending.expectedImageCount, attempt: attempt + 1, httpStatus: err?.status });
          this.showHistoryRecovery(job_id);
          return;
        }
        const delay = Math.min(5000 * Math.pow(2, attempt), 30000);
        this.queueStatusMessageChange.emit(`Downloading images... (retry ${attempt + 1} of ${maxRetries})`);
        await firstValueFrom(timer(delay).pipe(takeUntil(this.stopJobRequests)), { defaultValue: 0 });
      }
    }
  }

  /**
   * Returns an adaptive polling interval in ms based on connection quality.
   * Uses the Network Information API where available; falls back to 1s.
   */
  private getAdaptivePollingInterval(): number {
    const conn = (navigator as any).connection;
    if (conn?.effectiveType) {
      switch (conn.effectiveType) {
        case 'slow-2g':
        case '2g':
          return 5000;
        case '3g':
          return 3000;
        default: // '4g' or better
          return 1000;
      }
    }
    return 1000; // default 1s
  }

  // Add this method to your class
  private handleFailedJob(response: any) {
    console.error('Job failed or encountered an error:', response);
    
    // Check if a refund was issued and show appropriate message
    if (response.refund) {
      this.messageService.add({
        severity: 'info',
        summary: 'Credits Refunded',
        detail: `${response.refund.credits_refunded} credits have been refunded to your account. New balance: ${response.refund.new_balance}`,
        life: 8000
      });
      // Update the user's credit balance
      this.authService.updateCredits(response.refund.new_balance);
    }
    
    this.showError({ error: { detail: `Job ${response.status}: ${response.message || 'Unknown error occurred'}` } });
    this.enableGenerationButton = true;
    this.loadingChange.emit(false);
    this.hasPendingJob = false; // ensure UI switches back to Generate
  }

  enableInpaintCanvas() {
    this.showInpaintingCanvas = !this.showInpaintingCanvas;
    this.inpaintingChange.emit(this.showInpaintingCanvas);
  }

  showError(error: any) {
    // Default error message
    let errorMessage = "We couldn't reach the generator. Please try again in a minute. If it keeps happening, check our Discord for updates: discord.gg/mobians";

    // If the error comes from the backend and has a 'detail' field, use it as the error message
    if (error && error.error && error.error.detail) {
      errorMessage = this.normalizeErrorDetail(error.error.detail);
    }

    if (error?.status === 401) {
      this.requestLoginCta(
        this.lastSubmittedMode === 'upscale' || this.lastSubmittedMode === 'hires' ? this.lastSubmittedMode : 'priority',
        this.lastSubmittedCreditCost,
        errorMessage
      );
      return;
    }

    if (error?.status === 402) {
      this.requestCreditPurchaseCta(
        this.lastSubmittedMode,
        this.lastSubmittedCreditCost || (this.hiresEligible ? this.hiresCreditCost : this.creditCost),
        errorMessage,
        'backend-402'
      );
      return;
    }

    // Display the error toast
    const errToast = this.aprilFools.isAprilFools()
      ? this.aprilFools.getErrorToast(errorMessage)
      : { summary: 'Error Message', detail: errorMessage };
    this.messageService.add({
      severity: 'error',
      summary: errToast.summary,
      detail: errToast.detail,
      life: 10000
    });
  }

  private requestLoginCta(mode: 'priority' | 'upscale' | 'hires', requiredCredits: number, message?: string): void {
    this.accountCtaService.requestLogin({
      reason: mode,
      requiredCredits,
      message: message || this.getLoginCtaMessage(mode, requiredCredits)
    });
  }

  private requestCreditPurchaseCta(
    mode: 'priority' | 'upscale' | 'hires' | 'generate',
    requiredCredits: number,
    message?: string,
    reason: 'insufficient-credits' | 'backend-402' = 'insufficient-credits'
  ): void {
    this.accountCtaService.requestCreditPurchase({
      reason,
      requestedMode: mode,
      requiredCredits,
      currentCredits: this.userCredits,
      message: message || `You need ${requiredCredits} credits for this request, but you only have ${this.userCredits}.`
    });
  }

  private getLoginCtaMessage(mode: 'priority' | 'upscale' | 'hires', requiredCredits: number): string {
    if (mode === 'upscale') {
      return `Sign in to upscale images. Upscaling costs ${requiredCredits} credits because it uses longer generation time.`;
    }
    if (mode === 'hires') {
      return `Sign in to use Hi-Res generation. This request costs ${requiredCredits} credits.`;
    }
    return `Sign in to use the priority queue. This request costs ${requiredCredits} credits, and new accounts can claim free daily credits.`;
  }

  private normalizeErrorDetail(detail: unknown): string {
    if (typeof detail === 'string') {
      return detail;
    }
    if (detail && typeof detail === 'object' && 'detail' in detail) {
      const nestedDetail = (detail as { detail?: unknown }).detail;
      if (typeof nestedDetail === 'string') {
        return nestedDetail;
      }
    }
    return 'There was an error attempting to generate your image.';
  }

  removeReferenceImage() {
    this.referenceImage = undefined;
    this.generationRequest.image = undefined;
    this.generationRequest.mask_image = undefined;
    this.generationRequest.job_type = "txt2img";
    this.sharedService.setReferenceImage(null);
    this.sharedService.setGenerationRequest(this.generationRequest);

    // With results, the grid shows them again; with none, it shows the start instructions.
    // The shared results are asked, because this component's own list is emptied whenever a reference is set.
    if (this.sharedService.getImagesValue().length == 0) {
      this.sharedService.enableInstructions();
    }
  }

  openImageModal() {
    this.imageModalOpen.emit(true);
  }

  toggleOptions() {
    const historyCollapse = document.getElementById('historyCollapse');
    if (historyCollapse) {
      historyCollapse.classList.remove('show');
    }

    const lorasCollapse = document.getElementById('lorasCollapse');
    if (lorasCollapse) {
      lorasCollapse.classList.remove('show');
    }
  }

  toggleHistory() {
    const optionsCollapse = document.getElementById('collapseExample');
    if (optionsCollapse) {
      optionsCollapse.classList.remove('show');
    }

    const lorasCollapse = document.getElementById('lorasCollapse');
    if (lorasCollapse) {
      lorasCollapse.classList.remove('show');
    }
  }

  toggleLoras() {
    const optionsCollapse = document.getElementById('collapseExample');
    if (optionsCollapse) {
      optionsCollapse.classList.remove('show');
    }

    const historyCollapse = document.getElementById('historyCollapse');
    if (historyCollapse) {
      historyCollapse.classList.remove('show');
    }
  }

  async deleteAllImages() {
    await this.historyPanel?.deleteAllImages();
  }

  /** The favorite star on a result tile (image grid). History owns favorites, so it makes the change. */
  async toggleResultFavorite(image: MobiansImage): Promise<void> {
    const favorite = await this.historyPanel?.toggleFavoriteByUuid(image.UUID);
    if (favorite == null) {
      this.messageService.add({ severity: 'warn', summary: 'Not in your history',
        detail: 'Only images saved to your history can be favorited.', life: 5000 });
    }
  }

  async downloadAllImages() {
    if (this.downloadAllInProgress) return;
    this.downloadAllInProgress = true;
    try {
      await this.historyPanel?.downloadAllImages();
    } finally {
      this.downloadAllInProgress = false;
    }
  }

  // Example function after successful Discord login (no localStorage persistence)
  onDiscordLoginSuccess(userData: any) {
    // no-op or update any UI flags
  }

  onFastPassCodeChange(event: any) {
    this.generationRequest.fast_pass_code = event.target.value.toLowerCase().replace(/\s/g, '');
    // Persist immediately
    this.saveSettings();
  }

  private getCharacterAttributionSnapshot(): Pick<MobiansImage, 'characterId' | 'characterLookId'> {
    const request = this.getPendingJob()?.request;
    if (!request?.character_owner || request.character_owner !== this.sharedService.getUserDataValue()?.user_id) return {};
    return { characterId: request.character_id, characterLookId: request.character_look_id };
  }

  // Persistence helpers
  private async ingestDeliveredImages(job_id: string, images: MobiansImage[]): Promise<void> {
    const pending = this.getPendingJob();
    const saved = new Set(pending?.job_id === job_id ? pending.savedGeneratedImages ?? [] : []);
    const fresh = images.filter(image => !saved.has(image.UUID));
    if (!fresh.length || !this.historyPanel) return;
    for (const image of fresh) {
      // Mobile browsers may suspend IndexedDB while backgrounded. Keep the
      // previews and resume on visibilitychange or when delivery finishes.
      if (document.visibilityState === 'hidden') {
        this.historySaveDeferred = true;
        return;
      }
      try {
        if (await this.historyPanel.ingestGeneratedImages([image], { notifyFailure: false }) !== true) continue;
      } catch (error) {
        this.historyDiagnostics.report('generation.save', error, { imageCount: 1 });
        continue;
      }
      const current = this.getPendingJob();
      if (current?.job_id !== job_id) continue;
      current.savedGeneratedImages = [...new Set([...(current.savedGeneratedImages ?? []), image.UUID])];
      this.persistPendingJob(current);
    }
  }

  private generatedImageId(job_id: string, index: number): string {
    return uuidv5(`mobians.ai/generation/${job_id}/image/${index}`, uuidv5.URL);
  }

  private beginCompletedJobRecovery(job_id: string): PendingGenerationJob {
    const previous = this.getPendingJob();
    const pending: PendingGenerationJob = previous?.job_id === job_id ? previous : {
      job_id, createdAt: Date.now(), request: { ...this.generationRequest },
    };
    pending.phase = 'saving';
    const requestedCount = Number(pending.request?.batch_size);
    pending.expectedImageCount ??= Number.isInteger(requestedCount) && requestedCount >= 1 && requestedCount <= 4
      ? requestedCount : 4;
    this.persistPendingJob(pending);
    this.hasPendingJob = true;
    this.enableGenerationButton = false;
    this.jobID = job_id;
    return pending;
  }

  private finishCompletedJobRecovery(job_id: string): void {
    const pending = this.getPendingJob();
    if (pending?.job_id !== job_id) return;
    const saved = new Set(pending.savedGeneratedImages ?? []);
    const complete = Array.from({ length: pending.expectedImageCount ?? 4 }, (_, index) =>
      this.generatedImageId(job_id, index)).every(id => saved.has(id));
    if (!complete) {
      this.historyDiagnostics.report('generation.save', this.localHistorySupported ? new Error('Generated images not fully saved') : unsupportedHistoryError(), {
        requestedCount: pending.expectedImageCount ?? 4, savedCount: saved.size,
        unsavedCount: Math.max(0, (pending.expectedImageCount ?? 4) - saved.size),
      });
      this.showHistoryRecovery(job_id);
      return;
    }
    this.historyRecoveryPending = false;
    this.historyRecoveryUnsavedCount = 0;
    this.enableGenerationButton = true;
    this.hasPendingJob = false;
    this.jobID = '';
    this.loadingChange.emit(false);
    this.queuePositionChange.emit(0);
    this.queueStatusMessageChange.emit(undefined);
    this.etaChange.emit(undefined);
    this.removePendingJob();
    this.lockService.release();
  }

  private showHistoryRecovery(job_id: string): void {
    const pending = this.getPendingJob();
    if (pending?.job_id !== job_id || this.componentDestroyed) return;
    this.historyRecoveryPending = true;
    this.historyRecoveryUnsavedCount = Math.max(0,
      (pending.expectedImageCount ?? 4) - new Set(pending.savedGeneratedImages ?? []).size);
    this.hasPendingJob = true;
    this.enableGenerationButton = false;
    this.jobID = job_id;
    this.loadingChange.emit(false);
    this.queuePositionChange.emit(0);
    this.queueStatusMessageChange.emit(undefined);
    this.etaChange.emit(undefined);
    // Generation has ended. The persisted recovery record protects it from
    // replacement across tabs without keeping a generation lease alive.
    this.lockService.release();
    this.cdr.markForCheck();
  }

  async retryHistorySave(): Promise<void> {
    if (!this.localHistorySupported || document.visibilityState === 'hidden') return;
    const pending = this.getPendingJob();
    if (this.componentDestroyed || this.historyRecoveryInProgress || this.deliveryInProgress || pending?.phase !== 'saving') return;
    this.historySaveDeferred = false;
    this.historyRecoveryInProgress = true;
    this.cdr.markForCheck();
    try {
      const expected = pending.expectedImageCount ?? 4;
      if (Array.from({ length: expected }, (_, index) => this.generatedImageId(pending.job_id, index))
        .every(id => pending.savedGeneratedImages?.includes(id))) {
        this.finishCompletedJobRecovery(pending.job_id);
      } else {
        await this.downloadJobImages(pending.job_id);
      }
    } catch (error) {
      this.historyDiagnostics.report('generation.recover', error, { attempt: this.recoveryAttempts });
      this.showHistoryRecovery(pending.job_id);
    } finally {
      this.historyRecoveryInProgress = false;
      if (!this.componentDestroyed) this.cdr.markForCheck();
      if (this.historySaveDeferred) this.onRecoveryOpportunity();
    }
  }

  stopHistoryRecovery(): void {
    if (this.historyRecoveryInProgress || this.deliveryInProgress || !this.historyRecoveryPending) return;
    const message = this.localHistorySupported
      ? 'Stop retrying these images? Download the previews first. Any images not saved to history may be lost when you leave this page.'
      : 'Have you downloaded the images and prompts you want to keep? Continuing allows the next generation to replace these previews.';
    if (!window.confirm(message)) return;
    this.resetCancelledJob();
  }

  downloadGeneratedPrompts(): void {
    const images = this.sharedService.getImagesValue().map(image => ({
      imageId: image.UUID, prompt: image.prompt, promptTemplate: image.promptTemplate,
      negativePrompt: image.negativePrompt, model: image.model, seed: image.seed, cfg: image.cfg,
      width: image.width, height: image.height, regionalPrompting: image.regional_prompting,
      loras: image.loras?.map(lora => ({ name: lora.name, versionId: lora.version_id, strength: lora.strength })),
    }));
    const blob = new Blob([JSON.stringify({ images }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mobians-image-prompts.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  private getPendingJob(): PendingGenerationJob | null {
    if (this.pendingJobPersistenceFailed) return this.pendingJobInMemory;
    try {
      const raw = localStorage.getItem(this.pendingJobKey);
      if (!raw) return this.pendingJobInMemory;
      const pending = JSON.parse(raw);
      if (typeof pending?.job_id !== 'string') return this.pendingJobInMemory;
      // Preserve in-memory progress if localStorage failed to accept an update.
      const memory = this.pendingJobInMemory;
      if (memory && memory.job_id === pending.job_id) {
        pending.savedGeneratedImages = [...new Set([...(pending.savedGeneratedImages ?? []), ...(memory.savedGeneratedImages ?? [])])];
        pending.phase ??= memory.phase;
        pending.expectedImageCount ??= memory.expectedImageCount;
      }
      this.pendingJobInMemory = pending;
      return pending;
    } catch (error) {
      this.historyDiagnostics.report('generation.recover', error);
      return this.pendingJobInMemory;
    }
  }

  private persistPendingJob(pending: PendingGenerationJob): void {
    this.pendingJobInMemory = pending;
    try {
      localStorage.setItem(this.pendingJobKey, JSON.stringify(pending));
      this.pendingJobPersistenceFailed = false;
    } catch (error) {
      this.pendingJobPersistenceFailed = true;
      this.historyDiagnostics.report('generation.save', error, { savedCount: pending.savedGeneratedImages?.length ?? 0 });
    }
  }

  private savePendingJob(job_id: string, request?: any, characterInserted?: string) {
    this.historySaveDeferred = false;
    this.recoveryAttempts = 0;
    this.lastAutomaticRecoveryAt = 0;
    this.persistPendingJob({ job_id, request, createdAt: Date.now(), ...(characterInserted ? { characterInserted } : {}) });
  }

  private removePendingJob() {
    this.historySaveDeferred = false;
    this.pendingJobInMemory = null;
    this.pendingJobPersistenceFailed = false;
    try {
      localStorage.removeItem(this.pendingJobKey);
      localStorage.removeItem(this.queueEtaKey);
    } catch (error) {
      this.pendingJobPersistenceFailed = true;
      this.historyDiagnostics.report('generation.recover', error);
    }
  }

  private saveQueueEta(queue_position?: number, eta?: number) {
    try {
      localStorage.setItem(this.queueEtaKey, JSON.stringify({ job_id: this.jobID, queue_position, eta, ts: Date.now() }));
    } catch {}
  }

  private restorePendingRequest(request: any): void {
    // Pending requests contain the resolved job seed, not the user's seed choice.
    // Keep it for history/display without locking subsequent generations to it.
    this.currentSeed = request.seed;
    // They also hold the negative prompt as sent, which is empty for models that
    // do not accept one. The saved text is already loaded; do not overwrite it.
    // The job also holds the regions as sent (empty ones left out); the editor's saved regions win when present.
    const workingRegional = this.generationRequest.regional_prompting;
    this.generationRequest = {
      ...this.generationRequest, ...request,
      seed: this.generationRequest.seed, negative_prompt: this.generationRequest.negative_prompt,
      regional_prompting: this.regionalStateRestored || !request.regional_prompting
        ? workingRegional
        : normaliseRegionalConfig(request.regional_prompting),
    };
    this.loadRegionLoraCatalogIfNeeded();
  }

  private handleExpiredPendingJob(pending: { job_id: string; request?: any; createdAt?: number }) {
    // Restore previous settings if we have them
    if (pending.request) {
      this.restorePendingRequest(pending.request);
      this.sharedService.setGenerationRequest(this.generationRequest);
      if (Array.isArray(pending.request.loras)) {
        this.generationRequest.loras = this.snapshotLoras(pending.request.loras);
        this.updateCreditCost();
      }
    }
    // Clear pending and release any lock just in case
    this.removePendingJob();
    this.lockService.release();
    // Reset queue type to free to prevent auth errors
    this.queueType = 'free';
    // Re-enable UI
    this.enableGenerationButton = true;
    this.loadingChange.emit(false);
    // Inform the user
    this.messageService.add({
      severity: 'info',
      summary: 'Job expired',
      detail: 'Your previous job is older than 24 hours and can’t be resumed. Your settings were restored — click Generate to try again.',
      life: 6000
    });
  }
}
