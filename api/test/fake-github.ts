// A tiny in-memory stand-in for the parts of GitHub's REST API that
// github-store.ts uses (contents, commits, git refs/trees/commits). It keeps
// real commit history, so tests can check what was committed, and it can
// simulate someone else committing at the worst moment.

interface FakeCommit {
  sha: string;
  tree: string;
  parents: string[];
  message: string;
  author: { name: string; email: string; date: string };
}

function newSha(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class FakeGitHub {
  readonly repo = 'IntegratedDigitalSolutionsInc/olympic-diagrams-test';
  readonly branch = 'main';
  readonly trees = new Map<string, Map<string, string>>();
  readonly commits = new Map<string, FakeCommit>();
  readonly requests: {
    method: string;
    path: string;
    auth: string | null;
    body?: unknown;
  }[] = [];
  head: string;
  /** Called just before a ref update is applied; return true to reject it as stale. */
  beforeRefUpdate: (() => boolean) | null = null;

  constructor(files: Record<string, string> = {}) {
    const tree = newSha();
    this.trees.set(tree, new Map(Object.entries(files)));
    this.head = newSha();
    this.commits.set(this.head, {
      sha: this.head,
      tree,
      parents: [],
      message: 'Initial',
      author: {
        name: 'Seed',
        email: 'seed@example.com',
        date: '2026-01-01T00:00:00Z',
      },
    });
  }

  /** Commits directly, as another user would. */
  commitAsSomeoneElse(files: Record<string, string>): void {
    const base = this.trees.get(this.commits.get(this.head)!.tree)!;
    const tree = newSha();
    this.trees.set(tree, new Map([...base, ...Object.entries(files)]));
    const sha = newSha();
    this.commits.set(sha, {
      sha,
      tree,
      parents: [this.head],
      message: 'Someone else',
      author: {
        name: 'Other',
        email: 'other@example.com',
        date: new Date().toISOString(),
      },
    });
    this.head = sha;
  }

  filesAt(ref = this.head): Map<string, string> {
    return this.trees.get(this.commits.get(ref)!.tree)!;
  }

  readonly fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === 'GET'
        ? undefined
        : await request.json().catch(() => undefined);
    this.requests.push({
      method: request.method,
      path: url.pathname + url.search,
      auth: request.headers.get('authorization'),
      body,
    });
    const prefix = `/repos/${this.repo}`;
    if (!url.pathname.startsWith(prefix))
      return json(404, { message: 'Not Found' });
    const path = url.pathname.slice(prefix.length);
    let m: RegExpMatchArray | null;

    if (request.method === 'GET' && path === `/git/ref/heads/${this.branch}`) {
      return json(200, { object: { sha: this.head, type: 'commit' } });
    }
    if (
      request.method === 'GET' &&
      (m = path.match(/^\/git\/commits\/(\w+)$/))
    ) {
      const c = this.commits.get(m[1]);
      return c
        ? json(200, { sha: c.sha, tree: { sha: c.tree } })
        : json(404, {});
    }
    if (request.method === 'GET' && (m = path.match(/^\/git\/trees\/(\w+)$/))) {
      const sha = this.resolve(m[1]);
      const tree = sha ? this.filesAt(sha) : this.trees.get(m[1]);
      if (!tree) return json(404, {});
      return json(200, {
        truncated: false,
        tree: [...tree.keys()].map((p) => ({
          path: p,
          type: 'blob',
          mode: '100644',
        })),
      });
    }
    if (request.method === 'GET' && (m = path.match(/^\/contents\/(.+)$/))) {
      const sha = this.resolve(url.searchParams.get('ref') ?? this.branch);
      const file = sha
        ? this.filesAt(sha).get(decodeURIComponent(m[1]))
        : undefined;
      if (file === undefined) return json(404, { message: 'Not Found' });
      if (request.headers.get('accept') !== 'application/vnd.github.raw') {
        return json(400, { message: 'test fake only serves raw' });
      }
      return new Response(file, { status: 200 });
    }
    if (request.method === 'GET' && path === '/commits') {
      const file = url.searchParams.get('path')!;
      const limit = Number(url.searchParams.get('per_page') ?? 30);
      const out = [];
      for (
        let sha: string | undefined = this.head;
        sha;
        sha = this.commits.get(sha)!.parents[0]
      ) {
        const c = this.commits.get(sha)!;
        const parent = c.parents[0]
          ? this.filesAt(c.parents[0]).get(file)
          : undefined;
        if (this.filesAt(sha).get(file) !== parent) {
          out.push({ sha, commit: { message: c.message, author: c.author } });
        }
      }
      return json(200, out.slice(0, limit));
    }
    if (request.method === 'POST' && path === '/git/trees') {
      const b = body as {
        base_tree: string;
        tree: { path: string; content?: string; sha?: null }[];
      };
      const files = new Map(this.trees.get(b.base_tree));
      for (const entry of b.tree) {
        if (entry.sha === null) {
          if (!files.has(entry.path))
            return json(422, { message: 'path not in base tree' });
          files.delete(entry.path);
        } else {
          files.set(entry.path, entry.content!);
        }
      }
      const same = [...this.trees].find(([, t]) => sameFiles(t, files));
      if (same) return json(201, { sha: same[0] });
      const sha = newSha();
      this.trees.set(sha, files);
      return json(201, { sha });
    }
    if (request.method === 'POST' && path === '/git/commits') {
      const b = body as {
        message: string;
        tree: string;
        parents: string[];
        author: FakeCommit['author'];
      };
      const sha = newSha();
      this.commits.set(sha, {
        sha,
        tree: b.tree,
        parents: b.parents,
        message: b.message,
        author: b.author,
      });
      return json(201, { sha });
    }
    if (
      request.method === 'PATCH' &&
      path === `/git/refs/heads/${this.branch}`
    ) {
      const b = body as { sha: string; force: boolean };
      if (this.beforeRefUpdate?.()) {
        return json(422, { message: 'Update is not a fast forward' });
      }
      if (
        b.force !== false ||
        this.commits.get(b.sha)?.parents[0] !== this.head
      ) {
        return json(422, { message: 'Update is not a fast forward' });
      }
      this.head = b.sha;
      return json(200, { object: { sha: b.sha } });
    }
    return json(404, { message: `fake has no ${request.method} ${path}` });
  };

  private resolve(ref: string): string | undefined {
    if (ref === this.branch) return this.head;
    if (this.commits.has(ref)) return ref;
    const matches = [...this.commits.keys()].filter((s) => s.startsWith(ref));
    return matches.length === 1 ? matches[0] : undefined;
  }
}

function sameFiles(a: Map<string, string>, b: Map<string, string>): boolean {
  return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
