// GitHub Project of a space (Settings › Work, « GitHub Project »; hub/src/ghproject.ts, client/src/ghprojectview.ts).
// The Board reads `Space.github = {owner, project, repos}`, which only `scripts/attach-github.ts` wrote before. A space
// admin now attaches it from the Settings: the hub checks it on GitHub (the App is installed on the org, the Project is
// readable) from the GitHub Lambda, the only one holding the App key, then writes it and the `INDEX/GITHUB` entry the
// poller reads. Organization Projects only: the poller reads `organization.projectV2` with that org's installation.
// Pure helpers shared by the hub and the client.
import { GH_LOGIN_RE } from './frames.ts';

/** Project numbers GitHub gives (1, 2, …); the bound only refuses absurd input. */
export const GH_PROJECT_MAX = 1_000_000;
/** What the client sees of the attached Project: the stored owner and number, plus the last read of the poller. */
export interface GhProjectState {
  owner: string; number: number;
  /** From the poller's last read (missing = not read yet). */
  title?: string; url?: string; at?: number; error?: 'not_installed';
}
export const validProject = (owner: unknown, number: unknown): boolean =>
  typeof owner === 'string' && GH_LOGIN_RE.test(owner) && Number.isSafeInteger(number) && (number as number) >= 1 && (number as number) <= GH_PROJECT_MAX;

/**
 * A Project as typed: its URL `https://github.com/orgs/<org>/projects/<n>` (a view, a query or a trailing slash after it
 * are fine), or `<org>#<n>`, `<org>/<n>`, `<org> <n>`. Owner in lower case (GitHub logins are case-insensitive, and the
 * orgs a global admin validates are stored that way). null = not an organization Project; `user` = a user's Project
 * (`github.com/users/…`), which the App cannot read.
 */
export function parseProject(text: string): { owner: string; number: number } | 'user' | null {
  const s = text.trim();
  if (/^https:\/\/(?:www\.)?github\.com\/users\//i.test(s)) return 'user';
  const m = /^https:\/\/(?:www\.)?github\.com\/orgs\/([^/?#\s]+)\/projects\/(\d+)(?:[/?#].*)?$/i.exec(s) ?? /^([^/#\s]+)\s*(?:#|\/|\s)\s*(\d+)$/.exec(s);
  if (!m) return null;
  const owner = m[1].toLowerCase(), number = Number(m[2]);
  return validProject(owner, number) ? { owner, number } : null;
}
/** The text the field shows for a stored Project. */
export const projectText = (p: { owner: string; number: number }) => `https://github.com/orgs/${p.owner}/projects/${p.number}`;
