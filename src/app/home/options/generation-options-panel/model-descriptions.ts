import { GenerationModelSettings } from 'src/app/stable-diffusion.service';

/**
 * What each model is good at, in words for someone who has never compared models.
 * The summary is one line in the open model list; the details are the card under the select.
 * Each card says when to pick the model over the one it is most easily confused with.
 * No costs or wait times here (the price is on the Priority button); facts that the catalog
 * already knows (pictures per request, LoRAs, regions) are chips built from it instead.
 */
type PromptStyle = 'tags' | 'tags-or-sentences' | 'sentences';

interface ModelDescription {
  summary: string;
  details: string;
  promptStyle: PromptStyle;
}

export interface DescribedModel {
  summary: string;
  details: string;
  chips: string[];
}

const PROMPT_STYLE_LABELS: Record<PromptStyle, string> = {
  tags: 'Tag prompts',
  'tags-or-sentences': 'Tags or sentences',
  sentences: 'Sentence prompts',
};

export const MODEL_DESCRIPTIONS: Record<string, ModelDescription> = {
  sonicDiffusionV4: {
    summary: 'The original model, simple classic look',
    details: 'The oldest model here, kept for its simple, classic fan-art look. Lower resolution and less detail than the newer models. Prompt with short tags.',
    promptStyle: 'tags',
  },
  novaMobianXL_v20: {
    summary: 'Sonic-style characters and OCs',
    details: 'The safest first choice for Sonic-style characters and OCs, in a clean cartoon/anime look, with the biggest choice of LoRAs. Prompt with comma-separated tags, e.g. "amy rose, smiling, beach".',
    promptStyle: 'tags',
  },
  novaFurryXL_ilV140: {
    summary: 'Furry and anthro, cartoon/anime look',
    details: 'Furry and anthro characters of any species in a cartoon or anime look. Pick it over Wulver for that look or for its larger choice of LoRAs; pick Wulver for more detailed art or a scene too complex for tags. Prompt with tags.',
    promptStyle: 'tags',
  },
  novaAnimeAM_v40: {
    summary: 'Anime look, understands sentences',
    details: 'Anime-style pictures. Unlike the tag models it also understands plain sentences, so it follows longer descriptions better than novaMobian or novaFurry.',
    promptStyle: 'tags-or-sentences',
  },
  'Kroma-Krea2': {
    summary: 'Detailed art of any subject or style',
    details: 'A general model for any subject or style: people, characters, creatures, scenes. Follows detailed plain-English descriptions (several characters, actions, backgrounds) far better than the tag models, with richer detail. Pick it over MiniMax H3 when you want to add a Krea 2 LoRA for a specific character or art style.',
    promptStyle: 'sentences',
  },
  'Wulver-Krea2': {
    summary: 'Detailed furry and anthro art',
    details: "Kroma's furry and anthro specialist. Pick it over novaFurryXL when you want more detailed art or a scene too complex for tags; describe it in plain English. Works with Krea 2 LoRAs.",
    promptStyle: 'sentences',
  },
  'MiniMax-H3-Image-T2I': {
    summary: 'Any subject, just describe it',
    details: 'A general model from a different family than Kroma. It already recognizes many well-known characters by name and follows plain-English descriptions closely, so you can simply describe what you want. It has its own LoRAs, separate from Kroma\'s and still few: request more from the LoRA panel.',
    promptStyle: 'sentences',
  },
};

/** The description for a model, or null for a model without one (a new model simply shows none). */
export function describeModel(model: GenerationModelSettings | null | undefined): DescribedModel | null {
  if (!model) return null;
  const entry = MODEL_DESCRIPTIONS[model.model_id];
  const help = typeof model.model_help === 'string' ? model.model_help.trim() : '';
  if (!entry && !help) return null;

  const chips: string[] = [];
  if (entry) chips.push(PROMPT_STYLE_LABELS[entry.promptStyle]);
  if ((model.output_count ?? 1) > 1) chips.push(`${model.output_count} pictures`);
  chips.push(model.supports_loras === false ? 'No LoRAs' : 'LoRAs');
  if (model.regional?.supported ?? model.supports_regional_prompting) chips.push('Regional prompts');

  return {
    summary: help || entry!.summary,
    details: entry?.details || help,
    chips,
  };
}
