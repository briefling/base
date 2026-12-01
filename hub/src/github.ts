// GitHub implementation of `Forge` (forge.ts): reads the linked Project (GraphQL), creates issues, sets their labels, merges the PR of an issue in « To
// merge » and commits the flow config of a space whose config source is a git repo (REST). No write of any other kind.
import type { GhItem } from '../../protocol/frames.ts';
import { LABEL_UNKNOWN, MERGE_MOVED, MERGE_REFUSED, NOT_INSTALLED, OPEN_ISSUES_PAGE, REF_MOVED, publishable, type BoardIssue, type Forge, type GhPost, type IssueDetail, type StatusOption } from './forge.ts';

export const MAX_ITEMS = 200;
/** Repository roles that count as a member for vetting (same set as unstrikeable `WRITE_PERMS`). */
const WRITE_PERMS = new Set(['admin', 'maintain', 'write', 'triage']);

export const REPO_LABELS_MAX = 100;

/** Organization -> App installation id (`GET /orgs/{org}/installation`, authenticated by the App JWT). Only successes are
 *  cached: an organization that installs the App later is seen without redeploying. `forget` drops an entry whose id
 *  stopped working (App uninstalled then reinstalled = new id). */
export function makeInstallations(jwt: () => Promise<string>, fetchFn: typeof fetch = fetch) {
  const ids = new Map<string, number>();
  return {
    async id(org: string): Promise<number> {
      const known = ids.get(org);
      if (known) return known;
      const r = await fetchFn(`https://api.github.com/orgs/${encodeURIComponent(org)}/installation`, {
        headers: { authorization: `Bearer ${await jwt()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'briefling' },
        signal: AbortSignal.timeout(10_000),
      });
      if (r.status === 404) throw new Error(NOT_INSTALLED);
      const j: any = await r.json();
      if (!r.ok || typeof j?.id !== 'number') throw new Error(`github_${r.status}: ${String(j?.message ?? '').slice(0, 120)}`);
      ids.set(org, j.id);
      return j.id;
    },
    forget(org: string) { ids.delete(org); },
  };
}

export const PROJECT_QUERY = `query($owner: String!, $number: Int!, $after: String) {
  organization(login: $owner) {
    projectV2(number: $number) {
      id title url
      field(name: "Status") { ... on ProjectV2SingleSelectField { options { name } } }
      items(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          content {
            __typename
            ... on DraftIssue { title }
            ... on Issue { id number title url state updatedAt author { login } authorAssociation repository { nameWithOwner } assignees(first: 5) { nodes { login } }
              labels(first: 20) { nodes { name color } } closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number state } } }
            ... on PullRequest { number title url state isDraft repository { nameWithOwner } assignees(first: 5) { nodes { login } } }
          }
        }
      }
    }
  }
}`;

export const DETAIL_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Issue {
      id body url createdAt lastEditedAt
      comments(last: 30) { nodes { databaseId url body createdAt updatedAt author { login } authorAssociation } }
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number title url state createdAt updatedAt author { login } authorAssociation repository { nameWithOwner } } }
    }
  }
}`;
const DETAIL_BATCH = 10;
/** The Status field with its options' ids (flow columns written at save, hub/src/ghboardsync.ts). */
export const STATUS_QUERY = `query($owner: String!, $number: Int!) {
  organization(login: $owner) { projectV2(number: $number) { field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name color description } } } } }
}`;
/** Replaces the whole option list: an option sent with its id keeps it (items keep their value: proven on a sandbox
 *  Project, Nov 23 2026), one sent without an id is new, and every item of an option left out (or sent without its id)
 *  loses its Status. */
export const STATUS_SET = `mutation($f: ID!, $o: [ProjectV2SingleSelectFieldOptionInput!]) {
  updateProjectV2Field(input: { fieldId: $f, singleSelectOptions: $o }) { projectV2Field { ... on ProjectV2SingleSelectField { options { id name color description } } } }
}`;
const mapOptions = (os: any[]): StatusOption[] => os.filter(o => typeof o?.id === 'string' && typeof o.name === 'string')
  .map(o => ({ id: o.id, name: o.name, color: String(o.color ?? 'GRAY'), description: String(o.description ?? '') }));
export const OPEN_PRS_QUERY = `query($id: ID!) {
  node(id: $id) { ... on Issue { closedByPullRequestsReferences(first: 10, includeClosedPrs: false) { nodes { number repository { nameWithOwner } } } } }
}`;

/** GitHub login as unstrikeable compares them: lower case, without the `[bot]` suffix of Apps ('' = deleted account). */
export const login = (a: any) => String(a?.login ?? '').replace(/\[bot\]$/, '').toLowerCase();
const okUrl = (u: unknown) => typeof u === 'string' && u.startsWith('https://github.com/') ? u : '';

/** Raw Project nodes -> issues of the board (other kinds and unreachable items skipped). */
export function mapIssues(nodes: any[]): BoardIssue[] {
  const out: BoardIssue[] = [];
  for (const n of nodes ?? []) {
    const c = n?.content;
    if (c?.__typename !== 'Issue' || typeof c.id !== 'string' || typeof c.number !== 'number' || !c.repository?.nameWithOwner || !okUrl(c.url)) continue;
    out.push({ node: c.id, repo: String(c.repository.nameWithOwner), number: c.number, url: c.url, title: String(c.title ?? '').slice(0, 300),
      state: c.state === 'CLOSED' ? 'CLOSED' : 'OPEN', column: typeof n.status?.name === 'string' ? n.status.name : null,
      author: login(c.author), assoc: String(c.authorAssociation ?? 'NONE'), labels: [], ...labelFields(c.labels?.nodes),
      updatedAt: String(c.updatedAt ?? ''), prs: (c.closedByPullRequestsReferences?.nodes ?? []).map((p: any) => `${p?.number}:${p?.state}`) });
  }
  return out.slice(0, MAX_ITEMS);
}

/** Raw `nodes(ids)` -> issue details (non-issues skipped). */
export function mapDetails(nodes: any[]): IssueDetail[] {
  const post = (x: any, id: number, extra = {}): GhPost => ({ id, login: login(x.author), assoc: String(x.authorAssociation ?? 'NONE'), body: String(x.body ?? ''),
    url: okUrl(x.url), createdAt: String(x.createdAt ?? ''), updatedAt: String(x.updatedAt ?? x.createdAt ?? ''), ...extra });
  return (nodes ?? []).filter((n: any) => typeof n?.id === 'string' && typeof n.body === 'string').map((n: any) => ({
    node: n.id, body: n.body, url: okUrl(n.url), createdAt: String(n.createdAt ?? ''), editedAt: String(n.lastEditedAt ?? n.createdAt ?? ''),
    comments: (n.comments?.nodes ?? []).filter((c: any) => Number.isSafeInteger(c?.databaseId)).map((c: any) => post(c, c.databaseId)),
    prs: (n.closedByPullRequestsReferences?.nodes ?? []).filter((p: any) => Number.isSafeInteger(p?.number) && okUrl(p.url))
      .map((p: any) => post({ ...p, body: '' }, p.number, { title: String(p.title ?? '').slice(0, 300), state: String(p.state ?? '') })),
  }));
}

/** GitHub label colour as the client may use it: 6 lowercase hex digits, anything else dropped (it becomes a CSS rule). */
const LABEL_COLOR = /^[0-9a-f]{6}$/;
/** `labels` + `labelColors` (same order, '' = no usable colour; left out when no label has one). */
function labelFields(nodes: any): Pick<GhItem, 'labels' | 'labelColors'> {
  const ls = (Array.isArray(nodes) ? nodes : []).map((l: any) => ({ name: String(l?.name ?? ''), color: String(l?.color ?? '').toLowerCase() }))
    .filter(l => l.name).slice(0, 20);
  if (!ls.length) return {};
  const colors = ls.map(l => LABEL_COLOR.test(l.color) ? l.color : '');
  return { labels: ls.map(l => l.name), ...(colors.some(Boolean) ? { labelColors: colors } : {}) };
}

/** Raw GraphQL response -> normalized items (unknown fields ignored, bounded texts). */
export function mapItems(nodes: any[]): GhItem[] {
  const out: GhItem[] = [];
  for (const n of nodes ?? []) {
    const c = n?.content;
    if (!c || typeof c.title !== 'string') continue; // item deleted or not reachable by the app
    const kind = c.__typename === 'PullRequest' ? 'pr' : c.__typename === 'Issue' ? 'issue' : 'draft';
    out.push({
      id: String(n.id), kind, title: c.title.slice(0, 300), status: typeof n.status?.name === 'string' ? n.status.name : null,
      state: kind === 'draft' ? 'DRAFT' : kind === 'pr' && c.isDraft && c.state === 'OPEN' ? 'DRAFT' : String(c.state ?? ''),
      ...(typeof c.number === 'number' ? { number: c.number } : {}),
      ...(typeof c.url === 'string' && c.url.startsWith('https://github.com/') ? { url: c.url } : {}),
      ...(c.repository?.nameWithOwner ? { repo: String(c.repository.nameWithOwner) } : {}),
      assignees: (c.assignees?.nodes ?? []).map((a: any) => String(a.login)).slice(0, 5),
      ...(kind === 'issue' ? labelFields(c.labels?.nodes) : {}),
    });
  }
  return out.slice(0, MAX_ITEMS);
}

/** Real client: `token(org)` provides the App installation token of that organization (or `gh auth token` for a local probe).
 *  `openIssues` is REST: pull requests included, flagged. */
export function makeGitHub(token: (org: string) => Promise<string>, fetchFn: typeof fetch = fetch): Forge {
  const call = async (org: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const r = await fetchFn(`https://api.github.com${path}`, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { authorization: `Bearer ${await token(org)}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'briefling' },
      signal: AbortSignal.timeout(10_000),
    });
    const j: any = r.status === 204 ? null : await r.json(); // 204: DELETE of a ref, no body
    if (!r.ok) throw new Error(`github_${r.status}: ${String(j?.message ?? '').slice(0, 120)}`);
    if (j?.errors?.length) throw new Error(`github_graphql: ${String(j.errors[0]?.message ?? '').slice(0, 120)}`);
    return j;
  };
  return {
    async project(owner, number) {
      const nodes: any[] = [];
      let after: string | null = null, meta: any = null;
      do {
        const j = await call(owner, '/graphql', { query: PROJECT_QUERY, variables: { owner, number, after } });
        meta = j.data?.organization?.projectV2;
        if (!meta) throw new Error('github_project_not_found');
        nodes.push(...meta.items.nodes);
        after = meta.items.pageInfo.hasNextPage && nodes.length < MAX_ITEMS ? meta.items.pageInfo.endCursor : null;
      } while (after);
      const columns = Array.isArray(meta.field?.options) ? meta.field.options.map((o: any) => String(o?.name ?? '')).filter(Boolean) : null;
      return { id: meta.id, title: meta.title, url: meta.url, items: mapItems(nodes), issues: mapIssues(nodes), ...(columns ? { columns } : {}) };
    },
    async statusField(owner, number) {
      const j = await call(owner, '/graphql', { query: STATUS_QUERY, variables: { owner, number } });
      const p = j.data?.organization?.projectV2;
      if (!p) throw new Error('github_project_not_found');
      const f = p.field;
      if (typeof f?.id !== 'string' || !Array.isArray(f.options)) return null;
      return { field: f.id, options: mapOptions(f.options) };
    },
    async setStatusOptions(owner, field, options) {
      const j = await call(owner, '/graphql', { query: STATUS_SET, variables: { f: field, o: options } });
      return mapOptions(j.data?.updateProjectV2Field?.projectV2Field?.options ?? []);
    },
    async issueDetails(owner, ids) {
      const out: IssueDetail[] = [];
      for (let i = 0; i < ids.length; i += DETAIL_BATCH) {
        const j = await call(owner, '/graphql', { query: DETAIL_QUERY, variables: { ids: ids.slice(i, i + DETAIL_BATCH) } });
        out.push(...mapDetails(j.data?.nodes ?? []));
      }
      return out;
    },
    async canWrite(repo, who) {
      // Path parts encoded: `repo` comes from the space settings and `who` from GitHub, never a path.
      const [o, n] = repo.split('/');
      try {
        const j = await call(o, `/repos/${encodeURIComponent(o)}/${encodeURIComponent(n)}/collaborators/${encodeURIComponent(who)}/permission`);
        return WRITE_PERMS.has(String(j?.role_name ?? j?.permission ?? ''));
      } catch (e) {
        if (/^github_(403|404)/.test((e as Error).message)) return false; // not a collaborator, or the App may not read it
        throw e;
      }
    },
    async createIssue(repo, title, body, extra = {}) {
      const j = await call(repo.split('/')[0], `/repos/${repo}/issues`, { title, body: publishable(body) + (extra.tail ?? ''), ...(extra.labels?.length ? { labels: extra.labels } : {}) });
      return { number: j.number, url: j.html_url, nodeId: j.node_id, ...(typeof j.created_at === 'string' ? { createdAt: j.created_at } : {}) };
    },
    async repoLabels(repo) {
      const [o, n] = repo.split('/').map(encodeURIComponent);
      const j = await call(repo.split('/')[0], `/repos/${o}/${n}/labels?per_page=${REPO_LABELS_MAX}`);
      return (Array.isArray(j) ? j : []).filter((l: any) => typeof l?.name === 'string').map((l: any) => ({
        name: l.name, color: /^[0-9a-f]{6}$/i.test(String(l.color)) ? String(l.color).toLowerCase() : '', description: String(l.description ?? '').slice(0, 200) }));
    },
    async setLabel(repo, number, label, on) {
      // Path parts encoded: `repo` comes from the space settings, `label` from a person (any character GitHub allows).
      const org = repo.split('/')[0];
      const [o, n] = repo.split('/').map(encodeURIComponent);
      const names = (j: any) => ({ labels: [], ...labelFields(j) });
      const issue = `/repos/${o}/${n}/issues/${number}/labels`;
      if (on) {
        // POST creates a label the repo lacks: only an existing one (its exact name, GitHub matches case-insensitively).
        let def: any;
        try { def = await call(org, `/repos/${o}/${n}/labels/${encodeURIComponent(label)}`); }
        catch (e) { if (/^github_404/.test((e as Error).message)) throw new Error(LABEL_UNKNOWN); throw e; }
        return names(await call(org, issue, { labels: [String(def.name)] }));
      }
      try { return names(await call(org, `${issue}/${encodeURIComponent(label)}`, undefined, 'DELETE')); }
      catch (e) { if (/^github_404/.test((e as Error).message)) return names(await call(org, issue)); throw e; } // already gone
    },
    async openPrs(owner, issueNode) {
      const j = await call(owner, '/graphql', { query: OPEN_PRS_QUERY, variables: { id: issueNode } });
      return (j.data?.node?.closedByPullRequestsReferences?.nodes ?? []).filter((p: any) => Number.isSafeInteger(p?.number) && p?.repository?.nameWithOwner)
        .map((p: any) => ({ repo: String(p.repository.nameWithOwner), number: p.number }));
    },
    async pull(repo, number) {
      const [o, n] = repo.split('/').map(encodeURIComponent);
      const j = await call(repo.split('/')[0], `/repos/${o}/${n}/pulls/${number}`);
      return { number: j.number, title: String(j.title ?? '').slice(0, 300), url: okUrl(j.html_url), state: j.state === 'open' ? 'open' : 'closed', merged: j.merged === true,
        draft: j.draft === true, mergeable: typeof j.mergeable === 'boolean' ? j.mergeable : null, mergeableState: String(j.mergeable_state ?? 'unknown'),
        sha: String(j.head?.sha ?? ''), headRef: String(j.head?.ref ?? ''), headRepo: String(j.head?.repo?.full_name ?? ''),
        baseRef: String(j.base?.ref ?? ''), defaultBranch: String(j.base?.repo?.default_branch ?? '') };
    },
    async merge(repo, number, sha, title) {
      const [o, n] = repo.split('/').map(encodeURIComponent);
      try {
        const j = await call(repo.split('/')[0], `/repos/${o}/${n}/pulls/${number}/merge`, { merge_method: 'squash', sha, commit_title: title }, 'PUT');
        return { sha: String(j?.sha ?? '') };
      } catch (e) {
        const m = (e as Error).message;
        if (/^github_409/.test(m)) throw new Error(MERGE_MOVED); // head branch modified since `sha`
        if (/^github_405/.test(m)) throw new Error(MERGE_REFUSED); // not mergeable (conflict, protection)
        throw e;
      }
    },
    async deleteBranch(repo, ref) {
      const [o, n] = repo.split('/').map(encodeURIComponent);
      // `ref` comes from GitHub (head branch): each path segment encoded, the slashes kept (`uns/67-x`).
      try { await call(repo.split('/')[0], `/repos/${o}/${n}/git/refs/heads/${ref.split('/').map(encodeURIComponent).join('/')}`, undefined, 'DELETE'); }
      catch (e) { if (!/^github_422/.test((e as Error).message)) throw e; } // « Reference does not exist »: already deleted
    },
    async addToProject(owner, projectId, contentId) {
      const j = await call(owner, '/graphql', { query: 'mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: { projectId: $p, contentId: $c }) { item { id } } }', variables: { p: projectId, c: contentId } });
      const id = j?.data?.addProjectV2ItemById?.item?.id;
      return typeof id === 'string' ? id : undefined;
    },
    async setItemStatus(owner, projectId, item, field, option) {
      await call(owner, '/graphql', { query: 'mutation($p: ID!, $i: ID!, $f: ID!, $o: String!) { updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: { singleSelectOptionId: $o } }) { projectV2Item { id } } }',
        variables: { p: projectId, i: item, f: field, o: option } });
    },
    async addBlockedBy(owner, issue, blocking) {
      try {
        await call(owner, '/graphql', { query: 'mutation($i: ID!, $b: ID!) { addBlockedBy(input: { issueId: $i, blockingIssueId: $b }) { issue { id } } }', variables: { i: issue, b: blocking } });
      } catch (e) {
        // A second add answers a validation error (« already been taken »): check the link instead of parsing the text.
        const j = await call(owner, '/graphql', { query: 'query($i: ID!) { node(id: $i) { ... on Issue { blockedBy(first: 50) { nodes { id } } } } }', variables: { i: issue } });
        if (!(j?.data?.node?.blockedBy?.nodes ?? []).some((n: any) => n?.id === blocking)) throw e;
      }
    },
    // Branch and paths come from the admin's source setting (BRANCH_RE / DIR_RE, checked before): each segment encoded.
    async branchHead(repo, branch) {
      const j = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/git/ref/heads/${segs(branch)}`);
      return String(j.object.sha);
    },
    async openIssues(repo) {
      return await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/issues?state=open&sort=updated&direction=desc&per_page=${OPEN_ISSUES_PAGE}`) as any[];
    },
    async defaultBranch(repo) {
      const j = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}`);
      return String(j.default_branch);
    },
    async commitTree(repo, sha) {
      const c = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/git/commits/${sha}`);
      const t = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/git/trees/${c.tree.sha}?recursive=1`);
      if (t.truncated) throw new Error('github_tree_truncated');
      return { tree: String(c.tree.sha), blobs: new Map((t.tree as any[]).filter(x => x.type === 'blob').map(x => [String(x.path), String(x.sha)])) };
    },
    async blobText(repo, sha) {
      const j = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/git/blobs/${sha}`);
      return Buffer.from(String(j.content), 'base64').toString('utf8');
    },
    async commitFiles(repo, branch, parent, baseTree, changes, message) {
      const org = repo.split('/')[0], r = repoUrl(repo);
      const tree = await call(org, `/repos/${r}/git/trees`, { base_tree: baseTree,
        tree: changes.map(c => c.text === null ? { path: c.path, mode: '100644', type: 'blob', sha: null } : { path: c.path, mode: '100644', type: 'blob', content: c.text }) });
      const commit = await call(org, `/repos/${r}/git/commits`, { message, tree: tree.sha, parents: [parent] });
      try { await call(org, `/repos/${r}/git/refs/heads/${segs(branch)}`, { sha: commit.sha, force: false }, 'PATCH'); }
      catch (e) { if (/^github_422/.test((e as Error).message)) throw new Error(REF_MOVED); throw e; } // « not a fast forward »
      return String(commit.sha);
    },
    async lastCommit(repo, branch, path) {
      const j = await call(repo.split('/')[0], `/repos/${repoUrl(repo)}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=1`);
      return j?.[0] ? { sha: String(j[0].sha), author: String(j[0].commit?.author?.name ?? j[0].author?.login ?? '?') } : null;
    },
  };
}
const repoUrl = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');
const segs = (path: string) => path.split('/').map(encodeURIComponent).join('/');
