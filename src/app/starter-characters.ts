import { MotionSuggestion } from './video/motion-suggestions';

/**
 * Ready-made pictures of original characters, for someone who has not made a picture yet. The
 * image page shows them as examples in its empty grid (tap one to make your own version from its
 * prompt), and the first-video step offers them as a first frame.
 *
 * They were made on Mobians (novaMobianXL_v20) for the site's own adverts and checked at full
 * size. Files: src/assets/starters/<id>.webp (768x768, sent as the video's first frame) and
 * <id>-384.webp (the small picture shown in lists). Each `prompt` is the one that made the
 * picture, reframed to the waist for the square default; change one only after generating with it.
 */
export interface StarterCharacter {
  id: string;
  name: string;
  /** Describes the picture for screen readers. */
  alt: string;
  /** The image prompt behind the picture, used when someone taps it as an example. */
  prompt: string;
  /** An idea made for this picture's scene, offered first and chosen to begin with. */
  signature?: MotionSuggestion;
  /** Without a signature: the general idea (motion-suggestions.ts) chosen to begin with. */
  motion?: string;
}

export const STARTER_CHARACTERS: readonly StarterCharacter[] = [
  { id: 'red-panda', name: 'Skater red panda', motion: 'power-up',
    alt: 'A red panda in a blue hoodie and goggles giving a thumbs up at a skate park.',
    prompt: 'mobian, original character, solo, 1boy, anthro red panda boy, red-orange fur, white face markings, fluffy striped tail, aviator goggles on head, green eyes, big grin, blue hoodie, fingerless gloves, holding skateboard, thumbs up, upper body, looking at viewer, skate park, sunny day, blue sky, palm trees, detailed background, vibrant colors, masterpiece, best quality' },
  { id: 'axolotl', name: 'Rainy-day axolotl',
    alt: 'A pink axolotl in a yellow raincoat and hat under a clear umbrella on a rainy street.',
    prompt: 'mobian, original character, solo, 1girl, anthro axolotl girl, pink skin, frilly pink gills on head, big blue eyes, happy open mouth smile, yellow raincoat, yellow rain hat, holding a clear umbrella, upper body, looking at viewer, rainy city street, rainbow, detailed background, vibrant colors, masterpiece, best quality',
    signature: { id: 'puddle-splash', label: '💦 Puddle splash',
      prompt: 'The rain pours down as the character hops into a puddle with a big splash and laughs, facing the camera.',
      audio: 'Heavy rain, a big splash and a happy laugh.' } },
  { id: 'rockstar-cat', name: 'Rockstar cat',
    alt: 'A black cat with pink streaks playing a pink electric guitar on stage.',
    prompt: 'mobian, original character, solo, 1girl, anthro cat girl, black fur, long black hair with pink streaks, yellow eyes, wink, fangs, black leather jacket, pink t-shirt, playing electric guitar, upper body, looking at viewer, concert stage, colorful spotlights, crowd silhouettes, confetti, detailed background, vibrant colors, masterpiece, best quality',
    signature: { id: 'guitar-solo', label: '🎸 Guitar solo',
      prompt: 'The character shreds a wild guitar solo, rocking their head to the beat as stage lights flash and confetti falls.',
      audio: 'A loud electric guitar solo and a roaring crowd.' } },
  { id: 'snow-leopard', name: 'Snow leopard', motion: 'fireworks',
    alt: 'A snow leopard in a purple jacket and pink scarf waving in the mountains.',
    prompt: 'mobian, original character, solo, 1girl, anthro snow leopard girl, white fur with grey spots, ice blue eyes, short white hair, cheerful smile, pink scarf, purple winter jacket, mittens, holding snowboard, waving, upper body, looking at viewer, snowy mountain, pine trees, bright sunlight, blue sky, detailed background, vibrant colors, masterpiece, best quality' },
];

export const STARTER_PICTURE_SIZE = 768;

export function starterThumbnail(starter: StarterCharacter): string {
  return `assets/starters/${starter.id}-384.webp`;
}

export function starterPicture(starter: StarterCharacter): string {
  return `assets/starters/${starter.id}.webp`;
}
