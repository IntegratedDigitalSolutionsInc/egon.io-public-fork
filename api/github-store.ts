// The diagrams, kept in a GitHub repo (olympic-diagrams). Reads use the
// Contents API; every change is one commit made with the Git Data API
// (tree -> commit -> move the branch), so a save of the diagram, its
// presentation and index.json lands together or not at all. Moving the
// branch only succeeds if nobody else committed in between; if someone did,
// the change is worked out again on top of their commit.
import {
  ConflictError,
  type Author,
  type BuildChange,
  type ChangeContext,
  type CommitInfo,
  type DiagramStore,
} from './store.ts';

const GITHUB_API = 'https://api.github.com';
const MAX_ATTEMPTS = 3;

export interface GitHubStoreConfig {
  /** owner/name */
  repo: string;
  branch: string;
  /** An installation token (github-app.ts). */
  token: () => Promise<string>;
  fetch?: typeof fetch;
}

export class GitHubStoreError extends Error {
  readonly status: number;
  constructor(status: number, what: string) {
    // No URLs with tokens, no bodies: just what failed and the status.
    super(`GitHub ${what} failed: ${status}`);
    this.name = 'GitHubStoreError';
    this.status = status;
  }
}

export class GitHubStore implements DiagramStore {
  private readonly config: GitHubStoreConfig;

  constructor(config: GitHubStoreConfig) {
    this.config = config;
  }

  async readFile(path: string, ref?: string): Promise<string | null> {
    const res = await this.request(
      'GET',
      `/contents/${encodePath(path)}?ref=${encodeURIComponent(ref ?? this.config.branch)}`,
      undefined,
      'application/vnd.github.raw',
    );
    // 404: no such file; 422: no such commit (e.g. an unknown short hash).
    if (res.status === 404 || res.status === 422) return null;
    if (!res.ok) throw new GitHubStoreError(res.status, 'read');
    return res.text();
  }

  async listFiles(): Promise<string[]> {
    return this.listTree(this.config.branch);
  }

  async history(path: string, limit = 100): Promise<CommitInfo[]> {
    const query = new URLSearchParams({
      path,
      sha: this.config.branch,
      per_page: String(Math.min(limit, 100)),
    });
    const commits = await this.json<
      { sha: string; commit: { message: string; author: { date: string } } }[]
    >('GET', `/commits?${query}`, undefined, 'history');
    return commits.map((c) => ({
      hash: c.sha,
      date: c.commit.author.date,
      message: c.commit.message,
    }));
  }

  async commit(build: BuildChange, author: Author): Promise<void> {
    const branch = encodeURIComponent(this.config.branch);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const ref = await this.json<{ object: { sha: string } }>(
        'GET',
        `/git/ref/heads/${branch}`,
        undefined,
        'ref',
      );
      const parent = ref.object.sha;
      const parentCommit = await this.json<{ tree: { sha: string } }>(
        'GET',
        `/git/commits/${parent}`,
        undefined,
        'commit read',
      );
      const baseTree = parentCommit.tree.sha;

      let files: Promise<Set<string>> | null = null;
      const context: ChangeContext = {
        read: (path) => this.readFile(path, parent),
        exists: async (path) => {
          files ??= this.listTree(baseTree).then((names) => new Set(names));
          return (await files).has(path);
        },
      };
      const result = await build(context);
      if (!result || result.changes.length === 0) return;

      const tree = await this.json<{ sha: string }>(
        'POST',
        '/git/trees',
        {
          base_tree: baseTree,
          tree: result.changes.map(({ path, content }) =>
            content === null
              ? { path, mode: '100644', type: 'blob', sha: null }
              : { path, mode: '100644', type: 'blob', content },
          ),
        },
        'tree',
      );
      if (tree.sha === baseTree) return; // nothing actually changed

      const commit = await this.json<{ sha: string }>(
        'POST',
        '/git/commits',
        {
          message: result.message,
          tree: tree.sha,
          parents: [parent],
          author: {
            name: author.name,
            email: author.email,
            date: new Date().toISOString(),
          },
        },
        'commit',
      );
      const moved = await this.request('PATCH', `/git/refs/heads/${branch}`, {
        sha: commit.sha,
        force: false,
      });
      if (moved.ok) return;
      // 422 "not a fast forward": someone else committed first. Try again on top of theirs.
      if (moved.status !== 422)
        throw new GitHubStoreError(moved.status, 'branch update');
    }
    throw new ConflictError();
  }

  private async listTree(treeish: string): Promise<string[]> {
    const tree = await this.json<{ tree: { path: string; type: string }[] }>(
      'GET',
      `/git/trees/${encodeURIComponent(treeish)}`,
      undefined,
      'listing',
    );
    return tree.tree.filter((e) => e.type === 'blob').map((e) => e.path);
  }

  private async json<T>(
    method: string,
    path: string,
    body: unknown,
    what: string,
  ): Promise<T> {
    const res = await this.request(method, path, body);
    if (!res.ok) throw new GitHubStoreError(res.status, what);
    return (await res.json()) as T;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    accept = 'application/vnd.github+json',
  ): Promise<Response> {
    const doFetch = this.config.fetch ?? fetch;
    return doFetch(`${GITHUB_API}/repos/${this.config.repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await this.config.token()}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'egon-diagrams',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}
