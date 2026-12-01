// Sliding pill of the segmented controls (`.seg`): the selected option's background is the `::after` of its
// `button.on` (client/style.css), and when the selection moves to another option the new pill starts where the old one
// was and slides to its place (FLIP, Web Animations API, SLIDE_MS ease-out). A CSS transition cannot do it: the render
// recreates or patches the buttons, the pill belongs to a new element each time. So after every render we remember,
// per control, which option holds the pill and where; the next render compares.
// Nothing plays on a control's first display (a control absent from a render is forgotten), on a lone toggle button
// (« Hide inactive »: one button, no rail to slide along), nor under prefers-reduced-motion.

import { reduced } from './motion.ts';

export const SLIDE_MS = 180;

/** Where the pill sits in its control: index of the selected button, its left offset and width in px. */
export type Pill = { i: number; x: number; w: number };

/** Keyframes taking the pill from where it was to where it is now; null = nothing to animate. */
export function pillFrames(prev: Pill | undefined, next: Pill): Keyframe[] | null {
  if (!prev || prev.i === next.i) return null;
  const dx = Math.round(prev.x - next.x);
  if (!dx && Math.round(prev.w) === Math.round(next.w)) return null;
  return [{ transform: `translateX(${dx}px)`, width: `${Math.round(prev.w)}px` }, { transform: 'none', width: `${Math.round(next.w)}px` }];
}

/** Stable identity of a control across renders: its `data-k`, else its class and label. */
export function segKey(k: string | null, cls: string, label: string | null): string {
  return k ?? `${cls}|${label ?? ''}`;
}

const seen = new Map<string, Pill>();

/** After a render: slides the pill of every `.seg` whose selection changed since the previous render. */
export function segMotion(root: Element) {
  const now = new Map<string, Pill>(), quiet = reduced();
  for (const seg of root.querySelectorAll<HTMLElement>('.seg')) {
    const bs = [...seg.querySelectorAll<HTMLElement>(':scope > button')], on = bs.filter(b => b.classList.contains('on'));
    if (bs.length < 2 || on.length !== 1) continue;
    const key = segKey(seg.getAttribute('data-k'), seg.className, seg.getAttribute('aria-label'));
    if (now.has(key)) continue; // two controls with the same identity on screen: the first one only
    const b = on[0], pill = { i: bs.indexOf(b), x: b.offsetLeft, w: b.offsetWidth };
    now.set(key, pill);
    const kf = quiet ? null : pillFrames(seen.get(key), pill);
    if (kf && typeof b.animate === 'function') {
      try { b.animate(kf, { duration: SLIDE_MS, easing: 'ease-out', pseudoElement: '::after' }); }
      catch { /* pseudo-element animation unsupported: the pill jumps, as before */ }
    }
  }
  seen.clear();
  for (const [k, v] of now) seen.set(k, v);
}
