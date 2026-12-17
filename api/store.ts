// Where diagrams are kept. On Cloudflare this is the olympic-diagrams repo on
// GitHub (github-store.ts); in tests and local dev it is memory-store.ts.
// Every change is one commit, so the repo's history is the version history.

export interface Author {
  name: string;
  email: string;
}

/** A file to write, or to delete when content is null. */
export interface FileChange {
  path: string;
  content: string | null;
}

export interface CommitInfo {
  hash: string;
  date: string;
  message: string;
}

/** What a change sees: the files as of the commit it will build on. */
export interface ChangeContext {
  read(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
}

/** Works out the change from the current files; null means nothing to do. */
export type BuildChange = (
  current: ChangeContext,
) => Promise<{ changes: FileChange[]; message: string } | null>;

export interface DiagramStore {
  /** A file's text on the branch, or at a commit (full or short hash); null if missing. */
  readFile(path: string, ref?: string): Promise<string | null>;
  /** The names of the files at the top of the branch. */
  listFiles(): Promise<string[]>;
  /** Commits that changed the file, newest first. */
  history(path: string, limit?: number): Promise<CommitInfo[]>;
  /**
   * Makes one commit. build is called with the latest files; if someone else
   * commits first, the store calls build again on their result (so
   * index.json is never overwritten with a stale copy).
   */
  commit(build: BuildChange, author: Author): Promise<void>;
}

/** Thrown when a commit kept losing the race to other saves. */
export class ConflictError extends Error {
  constructor() {
    super('The diagrams changed while saving; try again');
    this.name = 'ConflictError';
  }
}
