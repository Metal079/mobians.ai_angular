/**
 * Ready-made answers to "What happens in the video?", so a first video needs no typing.
 * Offered in the first-video step for new accounts, next to "Write your own". They are kept off
 * the video page itself, where they were clutter for people who know what they want to make.
 *
 * They are there to make a first video worth showing someone: something big happens around the
 * character (an energy aura, fireworks, lightning, music), the character reacts in one clear way,
 * and the sound matches. What keeps a still picture animating cleanly: the character stays facing
 * the camera, and the spectacle comes from effects, light, weather and the camera, not from the
 * body turning. Words like "twirls" or "spins" turn the character around and smear whatever they
 * are holding.
 *
 * Before adding or changing an idea, make it as a real video on a couple of different pictures.
 */
export interface MotionSuggestion {
  id: string;
  /** Short text on the button. */
  label: string;
  /** What is sent as the video's description. */
  prompt: string;
  /** The sound that goes with it; it fills the video page's "Audio direction". */
  audio: string;
}

export const MOTION_SUGGESTIONS: readonly MotionSuggestion[] = [
  { id: 'power-up', label: '⚡ Power up',
    prompt: 'A blazing golden energy aura erupts around the character and sparks crackle through the air. Wind whips their fur and clothes as they clench a fist and grin at the camera.',
    audio: 'A rising power-up whoosh, crackling energy and a deep rumble.' },
  { id: 'fireworks', label: '🎆 Fireworks',
    prompt: 'Fireworks burst across the sky behind the character and confetti rains down. They throw both arms up and cheer, facing the camera.',
    audio: 'Fireworks booming and a crowd cheering.' },
  { id: 'dance', label: '🕺 Dance party',
    prompt: 'Colourful party lights flash as the character breaks into a fun, bouncy dance, moving to the beat and smiling at the camera the whole time.',
    audio: 'Upbeat, catchy dance music.' },
  { id: 'hero', label: '🎬 Hero shot',
    prompt: 'The camera slowly pushes in as the wind picks up and lightning flashes behind the character. They narrow their eyes and give the camera a confident smirk.',
    audio: 'Thunder rumbling as dramatic music swells.' },
];
