// A DiagramStore kept in memory, with real commit history. Used by the tests
// and by local dev (npm run dev), so neither needs GitHub or any keys. Its
// contents are lost when the dev server restarts.
import type { Author, BuildChange, CommitInfo, DiagramStore } from './store.ts';

interface MemoryCommit extends CommitInfo {
  author: Author;
  files: Map<string, string>;
  /** Paths this commit added, changed or deleted. */
  changed: string[];
}

export class MemoryStore implements DiagramStore {
  readonly commits: MemoryCommit[] = [];

  constructor(files: Record<string, string> = {}) {
    if (Object.keys(files).length > 0) {
      this.commits.push({
        hash: randomHash(),
        date: new Date().toISOString(),
        message: 'Initial',
        author: { name: 'Seed', email: 'seed@example.com' },
        files: new Map(Object.entries(files)),
        changed: Object.keys(files),
      });
    }
  }

  private get files(): Map<string, string> {
    return this.commits.at(-1)?.files ?? new Map();
  }

  async readFile(path: string, ref?: string): Promise<string | null> {
    if (ref === undefined) return this.files.get(path) ?? null;
    const matches = this.commits.filter((c) => c.hash.startsWith(ref));
    if (matches.length !== 1) return null;
    return matches[0].files.get(path) ?? null;
  }

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()];
  }

  async history(path: string, limit = 100): Promise<CommitInfo[]> {
    return this.commits
      .filter((c) => c.changed.includes(path))
      .reverse()
      .slice(0, limit)
      .map(({ hash, date, message }) => ({ hash, date, message }));
  }

  async commit(build: BuildChange, author: Author): Promise<void> {
    const current = this.files;
    const result = await build({
      read: async (path) => current.get(path) ?? null,
      exists: async (path) => current.has(path),
    });
    if (!result) return;
    const files = new Map(current);
    const changed: string[] = [];
    for (const { path, content } of result.changes) {
      if (content === null ? !files.has(path) : files.get(path) === content)
        continue;
      if (content === null) files.delete(path);
      else files.set(path, content);
      changed.push(path);
    }
    if (changed.length === 0) return;
    this.commits.push({
      hash: randomHash(),
      date: new Date().toISOString(),
      message: result.message,
      author,
      files,
      changed,
    });
  }
}

function randomHash(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
