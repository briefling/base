// Space icon (Settings, admin): the same for every member, in the sidebar, the space picker (⌘P) and the space's
// headers, instead of the folder. Either a name from a closed list (client/src/main.ts ICONS draws it) or a small image
// shrunk in the browser (client/src/avatar.ts shrinkAvatar, SPACE_ICON_PX) and checked again here like a profile photo
// (validAvatar: png, jpeg or webp, never SVG). Stored in the space record, sent with the space list.
import { validAvatar } from './frames.ts';

export const SPACE_ICONS = ['folder', 'briefcase', 'building2', 'house', 'rocket', 'code', 'bot', 'cpu', 'bug', 'shield',
  'wrench', 'flaskConical', 'chart', 'dollar', 'users', 'mail', 'bookOpen', 'graduationCap', 'globe', 'cloud', 'droplet',
  'leaf', 'zap', 'heart', 'star', 'coffee', 'music', 'palette', 'camera', 'plane'] as const;
export type SpaceIconName = typeof SPACE_ICONS[number];
export const isSpaceIconName = (x: unknown): x is SpaceIconName => typeof x === 'string' && (SPACE_ICONS as readonly string[]).includes(x);
/** Drawn at 16-18 px: 48 px covers a 3x screen. */
export const SPACE_ICON_PX = 48;
/** An image icon rides in the space list of every member (subscribe, up to MAX_SPACES spaces): kept small. */
export const MAX_SPACE_ICON = 4_000;
/** Image icons within this budget in one space list (API Gateway refuses a frame past 128 KB); past it, the folder. */
export const SPACE_ICONS_MAX_BYTES = 60_000;
export const isImageIcon = (x: string) => x.startsWith('data:');

/** '' (none: the folder), a listed name, or an image within MAX_SPACE_ICON; null otherwise. */
export const validSpaceIcon = (x: unknown): string | null =>
  x === '' || isSpaceIconName(x) ? x : typeof x === 'string' && x.length <= MAX_SPACE_ICON ? validAvatar(x) : null;
/** Refusal code of an icon validSpaceIcon refused: a real image too heavy says so, anything else is malformed. */
export const spaceIconError = (x: unknown): 'icon_big' | 'bad_icon' =>
  typeof x === 'string' && x.length > MAX_SPACE_ICON && /^data:image\/(?:png|jpeg|webp);base64,/.test(x) ? 'icon_big' : 'bad_icon';
