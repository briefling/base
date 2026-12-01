// Space icon on the hub side (protocol/spaceicon.ts): checked at `space.save` (admin only, like every setting), stored
// in the space record, sent to members in the space list (`subscribed`) and in `space.updated`.
import { SPACE_ICONS_MAX_BYTES, isImageIcon, spaceIconError, validSpaceIcon } from '../../protocol/spaceicon.ts';
import type { SpaceInfo } from '../../protocol/frames.ts';

/** The icon a `space.save` leaves: missing in the frame = unchanged (older tab), '' = removed; or the refusal code. */
export function iconAfterSave(x: unknown, cur: string | undefined): { icon?: string } | { error: 'bad_icon' | 'icon_big' } {
  if (x === undefined) return cur ? { icon: cur } : {};
  const v = validSpaceIcon(x);
  if (v === null) return { error: spaceIconError(x) };
  return v ? { icon: v } : {};
}

/** `icon` field of a space for its members (SpaceInfo). */
export const iconField = (icon: string | undefined): { icon?: string } => icon ? { icon } : {};

/** Space list within the frame budget: image icons past SPACE_ICONS_MAX_BYTES are dropped (the folder shows). */
export function fitIcons<T extends SpaceInfo>(list: T[], max = SPACE_ICONS_MAX_BYTES): T[] {
  let bytes = 0;
  return list.map(s => {
    if (!s.icon || !isImageIcon(s.icon)) return s;
    if (bytes + s.icon.length > max) { const { icon: _, ...rest } = s; return rest as T; }
    bytes += s.icon.length; return s;
  });
}
