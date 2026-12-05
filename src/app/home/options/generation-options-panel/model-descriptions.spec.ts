import { GenerationModelSettings } from 'src/app/stable-diffusion.service';
import { describeModel, MODEL_DESCRIPTIONS } from './model-descriptions';

function model(overrides: Partial<GenerationModelSettings>): GenerationModelSettings {
  return {
    model_id: 'novaMobianXL_v20', display_name: 'novaMobianXL_v20', base_model: 'Illustrious',
    default_cfg: 7, credit_cost: 15, lora_credit_cost: 5, supports_sdxl_resolution: true,
    supports_regional_prompting: true, supports_upscale: true, is_active: true, is_default: true,
    display_order: 40, ...overrides,
  };
}

describe('describeModel', () => {
  it('returns null for no model or a model without a description', () => {
    expect(describeModel(undefined)).toBeNull();
    expect(describeModel(model({ model_id: 'brand-new-model' }))).toBeNull();
  });

  it('describes a tag model with LoRAs and regions', () => {
    const described = describeModel(model({}))!;
    expect(described.summary).toBe(MODEL_DESCRIPTIONS['novaMobianXL_v20'].summary);
    expect(described.chips).toEqual(['Tag prompts', 'LoRAs', 'Regional prompts']);
  });

  it('builds chips from the catalog: pictures per request, no LoRAs, no regions', () => {
    const described = describeModel(model({
      model_id: 'MiniMax-H3-Image-T2I', base_model: 'MiniMax H3', output_count: 4,
      supports_loras: false, supports_regional_prompting: false, regional: { supported: false } as any,
    }))!;
    expect(described.chips).toEqual(['Sentence prompts', '4 pictures', 'No LoRAs']);
  });

  it('shows LoRAs and regional prompts for MiniMax H3 Image once the catalog offers them', () => {
    const described = describeModel(model({
      model_id: 'MiniMax-H3-Image-T2I', base_model: 'MiniMax H3 Image', output_count: 4,
      supports_loras: true, supports_regional_prompting: true, regional: { supported: true } as any,
    }))!;
    expect(described.chips).toEqual(['Sentence prompts', '4 pictures', 'LoRAs', 'Regional prompts']);
    expect(described.details).not.toContain('takes no LoRAs');
  });

  it("prefers the catalog's model_help for the summary", () => {
    const described = describeModel(model({ model_help: '  From the backend  ' }))!;
    expect(described.summary).toBe('From the backend');
    expect(described.details).toBe(MODEL_DESCRIPTIONS['novaMobianXL_v20'].details);
    const onlyHelp = describeModel(model({ model_id: 'brand-new-model', model_help: 'Help text' }))!;
    expect(onlyHelp.details).toBe('Help text');
  });

  it('never mentions costs or wait times', () => {
    for (const entry of Object.values(MODEL_DESCRIPTIONS)) {
      expect(`${entry.summary} ${entry.details}`).not.toMatch(/credit|cheap|cost|wait|queue|fast/i);
    }
  });
});
