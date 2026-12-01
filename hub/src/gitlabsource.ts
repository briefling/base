// Flow config and memory import from a GitLab project (GitLab boards plan, step 7): the git reads and the commit that
// hub/src/flowgit.ts and hub/src/memimport.ts make on GitHub, made here with the space's GitLab token (hub/src/gitlab.ts).
// Which forge serves a repo: an attached GitHub repo stays on the GitHub App; otherwise a connected GitLab project of the
// space (`gitForge`). The callers keep their checks (admin, source in the space's repos, validation) and their codes.
//   - tree   = `repository/tree?ref=<sha>&recursive=true` (paged), path -> blob id
//     (GitLab gives git's own blob ids, so flowgit's `gitBlobId` comparison holds);
//   - blob   = `repository/blobs/:sha` (base64);
//   - commit = `POST repository/commits` with one action per changed file. GitLab has no fast-forward-only ref update:
//     « without force » is each update/delete carrying `last_commit_id` (the file's last commit at the editor's
//     parent), which GitLab refuses (400) if the file changed since, and a create refused if the file appeared. Both
//     are REF_MOVED: flowCommit reads the branch again and answers `changed_meanwhile`. Other files moved meanwhile do
//     not block, as on GitHub (where the retry lands on the new head);
//   - last commit of a file = `repository/commits?ref_name=<branch>&path=<path>&per_page=1`.
// Errors thrown as `gitlab_<status>` (or gitlab_unreachable / gitlab_tree_truncated), mapped by `gitCode`.
import type { Forge } from './forge.ts';
import { REF_MOVED } from './forge.ts';
import { gitlabApi, glFetch, gitlabConn, type StoredGitlab } from './gitlab.ts';
import { gitlabRepos } from './gitlabwrites.ts';
import { refreshFlowGit } from './flowgit.ts';
import { reposOf, type Deps, type Space } from './router.ts';

/** What the flow config and the memory import use of a forge. */
export type GitForge = Pick<Forge, 'branchHead' | 'defaultBranch' | 'commitTree' | 'blobText' | 'commitFiles' | 'lastCommit'>;
type Fetch = typeof fetch;
const PER_PAGE = 100;
/** Tree pages read at most (5 000 entries): past it, too many files (as GitHub's truncated tree). */
const TREE_PAGES_MAX = 50;

const enc = encodeURIComponent;
export function gitlabGit(f: Fetch, conn: StoredGitlab, repo: string): GitForge {
  const r = conn.status.repos.find(x => x.path.toLowerCase() === repo.toLowerCase());
  const pid = r ? (r.id || enc(r.path)) : enc(repo);
  const call = async (path: string, init?: { method?: string; body?: unknown }) => {
    const x = await gitlabApi(f, conn, `/projects/${pid}${path}`, init);
    if (!x.ok) throw new Error(`gitlab_${x.status}`);
    return x.body;
  };
  const trees = new Map<string, Map<string, string>>();
  async function tree(sha: string): Promise<Map<string, string>> {
    const known = trees.get(sha);
    if (known) return known;
    const blobs = new Map<string, string>();
    for (let page = 1; ; page++) {
      if (page > TREE_PAGES_MAX) throw new Error('gitlab_tree_truncated');
      const items = await call(`/repository/tree?ref=${enc(sha)}&recursive=true&per_page=${PER_PAGE}&page=${page}`);
      if (!Array.isArray(items)) throw new Error('gitlab_unreachable');
      for (const x of items) if (x?.type === 'blob' && typeof x.path === 'string' && typeof x.id === 'string') blobs.set(x.path, x.id);
      if (items.length < PER_PAGE) break;
    }
    trees.set(sha, blobs);
    return blobs;
  }
  return {
    async branchHead(_repo, branch) {
      const j = await call(`/repository/branches/${enc(branch)}`);
      if (typeof j?.commit?.id !== 'string') throw new Error('gitlab_404');
      return j.commit.id;
    },
    async defaultBranch() {
      const j = await call('');
      if (typeof j?.default_branch !== 'string' || !j.default_branch) throw new Error('gitlab_404'); // empty project
      return j.default_branch;
    },
    // The commit's sha stands for its tree (GitLab has no tree id in REST): commitFiles only passes it back.
    async commitTree(_repo, sha) { return { tree: sha, blobs: await tree(sha) }; },
    async blobText(_repo, sha) {
      const j = await call(`/repository/blobs/${enc(sha)}`);
      if (typeof j?.content !== 'string') throw new Error('gitlab_unreachable');
      return Buffer.from(j.content, j.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
    },
    async commitFiles(_repo, branch, parent, _baseTree, changes, message) {
      // Which files exist at the parent (create vs update): its tree, already read by flowCommit (cached).
      const have = await tree(parent);
      const last = (path: string) => call(`/repository/commits?ref_name=${enc(parent)}&path=${enc(path)}&per_page=1`).then((j: any) => String(j?.[0]?.id ?? ''));
      const actions = await Promise.all(changes.map(async c => {
        if (!have.has(c.path)) return c.text === null ? null : { action: 'create', file_path: c.path, content: c.text };
        const last_commit_id = await last(c.path);
        return c.text === null ? { action: 'delete', file_path: c.path, ...(last_commit_id ? { last_commit_id } : {}) }
          : { action: 'update', file_path: c.path, content: c.text, ...(last_commit_id ? { last_commit_id } : {}) };
      }));
      const todo = actions.filter(Boolean);
      if (!todo.length) return parent;
      let j: any;
      try { j = await call('/repository/commits', { method: 'POST', body: { branch, commit_message: message, actions: todo } }); }
      catch (e) { if ((e as Error).message === 'gitlab_400') throw new Error(REF_MOVED); throw e; } // a file changed or appeared meanwhile
      if (typeof j?.id !== 'string') throw new Error('gitlab_unreachable');
      return j.id;
    },
    async lastCommit(_repo, branch, path) {
      const j = await call(`/repository/commits?ref_name=${enc(branch)}&path=${enc(path)}&per_page=1`);
      return j?.[0]?.id ? { sha: String(j[0].id), author: String(j[0].author_name ?? '?') } : null;
    },
  };
}

/** Repos a space may take a flow config or a memory import from: its attached GitHub repos, then its GitLab projects. */
export async function gitRepos(deps: Pick<Deps, 'store'>, s: Space): Promise<string[]> {
  const gh = reposOf(s);
  const gl = s.gitlab ? (await gitlabRepos(deps, s.id)).filter(p => !gh.some(r => r.toLowerCase() === p.toLowerCase())) : [];
  return [...gh, ...gl];
}
/** True when `repo` is served by the space's GitLab connection (not an attached GitHub repo). */
export async function isGitlabRepo(deps: Pick<Deps, 'store'>, s: Space, repo: string): Promise<boolean> {
  if (reposOf(s).some(r => r.toLowerCase() === repo.toLowerCase())) return false;
  return !!s.gitlab && (await gitlabRepos(deps, s.id)).some(p => p.toLowerCase() === repo.toLowerCase());
}

/** The forge of `repo` in space `s`: its GitLab project with the space's token, else the GitHub App (`deps.forge`). */
export async function gitForge(deps: Deps & { forge?: Forge }, s: Space, repo: string): Promise<GitForge> {
  if (await isGitlabRepo(deps, s, repo)) {
    const conn = await gitlabConn(deps, s.id);
    if (!conn) throw new Error('gitlab_401');
    return gitlabGit(glFetch(deps), conn, repo);
  }
  if (!deps.forge) throw new Error('github_off');
  return deps.forge;
}

/** Error code of a failed git read or commit, for the editor and the import (GitHub codes, then GitLab ones). */
export function gitCode(m: string, notInstalled: string): string {
  if (m === notInstalled) return 'github_not_installed';
  if (m === 'github_off') return 'github_off';
  if (/^github_403/.test(m)) return 'github_permission';
  if (/^(github|gitlab)_404/.test(m)) return 'git_not_found';
  if (m === 'github_tree_truncated' || m === 'gitlab_tree_truncated') return 'too_many';
  if (m === 'gitlab_401') return 'gitlab_token';
  if (m === 'gitlab_403') return 'gitlab_permission';
  if (m === 'gitlab_unreachable') return 'gitlab_unreachable';
  return /^gitlab_/.test(m) ? 'gitlab_failed' : 'github_failed';
}

/**
 * The 5-min pass of the spaces whose flow config lives in a GitLab project (the GitHub ones are read by the GitHub
 * Lambda's pass): one branch head read while someone is connected; moved = bundle read again and pushed to the agents.
 */
export async function pollGitlabFlowGit(deps: Deps): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of await deps.store.listSpaces()) {
    if (s.archived || !s.gitlab) continue;
    const v = await deps.store.getFlowVersion(s.id, null);
    if (!v?.source || !(await isGitlabRepo(deps, s, v.source.repo)) || !(await deps.store.listSubs(s.id)).length) continue;
    out[s.id] = await refreshFlowGit(deps, s.id).then(r => r.state, e => { console.error('flow_git_failed', s.id, (e as Error)?.message?.slice(0, 200)); return 'failed' });
  }
  return out;
}
