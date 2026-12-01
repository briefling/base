// Space icon on the client (protocol/spaceicon.ts): drawn in the sidebar, the space picker (⌘P) and the space's
// headers instead of the folder, and chosen in the space's Settings (General tab, admins): a grid of the listed icons,
// « Import an image » (shrunk here by shrinkAvatar to SPACE_ICON_PX, checked again by the hub) and « Remove ».
import { SPACE_ICONS, SPACE_ICON_PX, isImageIcon, isSpaceIconName, validSpaceIcon } from '../../protocol/spaceicon.ts';
import { AVATAR_FILE_MAX, shrinkAvatar } from './avatar.ts';
import type { Key } from './i18n.ts';
import type { UiKit } from './modules.ts';

export type IconKit = Pick<UiKit, 'h' | 'icon' | 't'>;

/** The space's icon at `size` px: its image, its listed icon, the folder otherwise (none or unknown). */
export function spaceGlyph(k: IconKit, icon: string | undefined, size = 16): Node {
  if (icon && isImageIcon(icon) && validSpaceIcon(icon)) return k.h('img', { class: 'sp-ic-img', src: icon, alt: '', width: size, height: size, draggable: 'false' });
  return k.icon(icon && isSpaceIconName(icon) ? icon : 'folder', size) as unknown as Node;
}

/** Text after the space's icon (headers), like withIcon. */
export const withSpaceIcon = (k: IconKit, icon: string | undefined, text: string, size = 18): HTMLElement =>
  k.h('span', { class: 'with-ic' }, spaceGlyph(k, icon, size), text);

export interface IconField {
  /** Saved icon (space list), '' = none. */
  saved: string;
  /** Icon in the form: null = unchanged. */
  value: string | null;
  /** New value for the form (null = back to the saved one). */
  set(v: string | null): void;
  /** A visible message (unreadable file, too heavy), '' clears it. */
  err(text: string): void;
  disabled?: boolean;
}

/** General tab of a space's Settings: the icon, the grid, import and remove. */
export function iconSection(k: IconKit, x: IconField): HTMLElement {
  const { h, t } = k;
  const cur = x.value ?? x.saved;
  const pick = (v: string) => { x.err(''); x.set(v === x.saved ? null : v); };
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, 'data-k': 'sp-icon-file', 'aria-label': t('sp_icon_import'),
    onchange: async (e: Event) => {
      const i = e.target as HTMLInputElement; const f = i.files?.[0]; i.value = '';
      if (!f) return;
      let r: string;
      try { r = await shrinkAvatar(f, SPACE_ICON_PX, validSpaceIcon); } catch { r = 'avatar_read'; }
      // avatar_big within the file limit: the image did not fit MAX_SPACE_ICON even at the lowest quality.
      if (r.startsWith('data:')) pick(r); else x.err(t(r === 'avatar_big' && f.size <= AVATAR_FILE_MAX ? 'err_icon_big' : `err_${r}` as Key));
    } });
  const opt = (name: string) => h('button', { class: `sp-ic-opt${cur === name || (!cur && name === 'folder') ? ' on' : ''}`, type: 'button', 'data-k': `sp-icon-${name}`,
    'aria-pressed': String(cur === name || (!cur && name === 'folder')), title: t(`spi_${name}` as Key), 'aria-label': t(`spi_${name}` as Key), disabled: x.disabled,
    onclick: () => pick(name === 'folder' ? '' : name) }, k.icon(name, 18) as unknown as Node);
  return h('section', { class: 'ov-block sp-icon', 'data-k': 'sp-icon' },
    h('div', { class: 'group label' }, t('sp_icon')),
    h('div', { class: 'sp-ic-grid', role: 'group', 'aria-label': t('sp_icon') },
      cur && isImageIcon(cur) ? h('span', { class: 'sp-ic-opt on img', 'data-k': 'sp-icon-image', title: t('sp_icon_image') }, spaceGlyph(k, cur, 22)) : null,
      ...SPACE_ICONS.map(opt)),
    h('div', { class: 'sp-ic-acts' }, file,
      h('button', { class: 'btn', type: 'button', 'data-k': 'sp-icon-import', disabled: x.disabled, onclick: () => (file as HTMLInputElement).click() }, t('sp_icon_import')),
      cur ? h('button', { class: 'btn ghost', type: 'button', 'data-k': 'sp-icon-remove', disabled: x.disabled, onclick: () => pick('') }, t('sp_icon_remove')) : null),
    h('div', { class: 'sp-hint' }, t('sp_icon_hint')));
}
