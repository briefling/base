// Bar view of a space: its chronological Feed (feed.ts) or its Topics (the Recents tree,
// recents.ts), chosen by a Feed / Topics switch in the Bar header and remembered per space and per device. A space
// whose « general » module is off has no Feed: Topics only, no switch. DOM-free, tested in client/test/barview.test.ts.
export type BarView = 'feed' | 'topics';
export const BAR_VIEWS: readonly BarView[] = ['feed', 'topics'];
export const barViewKey = (space: string) => `briefling.bar.${space}`;
/** The stored choice, Feed when unset or unknown. */
export const parseBarView = (v: string | null | undefined): BarView => v === 'topics' ? 'topics' : 'feed';
/** What the space's entry shows: Topics when its Feed is off, else the choice. */
export const barViewOf = (feedOn: boolean, stored: string | null | undefined): BarView => feedOn ? parseBarView(stored) : 'topics';
