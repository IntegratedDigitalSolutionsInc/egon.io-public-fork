import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubStore } from '../github-store.ts';
import { ConflictError, type BuildChange } from '../store.ts';
import { FakeGitHub } from './fake-github.ts';

const AUTHOR = { name: 'Test User', email: 'test.user@example.com' };

function setup(files: Record<string, string> = { 'index.json': '[]' }) {
  const gh = new FakeGitHub(files);
  const store = new GitHubStore({
    repo: gh.repo,
    branch: gh.branch,
    token: async () => 'test-installation-token',
    fetch: gh.fetch,
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  const waits: number[] = [];
  return { gh, store, waits };
}

const addToIndex =
  (id: string, extra: Record<string, string | null> = {}): BuildChange =>
  async (current) => {
    const index = JSON.parse((await current.read('index.json')) ?? '[]') as {
      id: string;
    }[];
    index.push({ id });
    return {
      message: `Save ${id}`,
      changes: [
        { path: 'index.json', content: JSON.stringify(index) },
        ...Object.entries(extra).map(([path, content]) => ({ path, content })),
      ],
    };
  };

describe('reading', () => {
  test('a file on the branch, at a commit, and a missing file', async () => {
    const { gh, store } = setup({ 'a.egn': 'v1' });
    const first = gh.head;
    gh.commitAsSomeoneElse({ 'a.egn': 'v2' });

    assert.equal(await store.readFile('a.egn'), 'v2');
    assert.equal(await store.readFile('a.egn', first), 'v1');
    assert.equal(await store.readFile('a.egn', first.slice(0, 7)), 'v1');
    assert.equal(await store.readFile('missing.egn'), null);
    assert.equal(await store.readFile('a.egn', '0000000'), null);
  });

  test('lists the files at the top of the branch', async () => {
    const { store } = setup({
      'index.json': '[]',
      'a.egn': '{}',
      'a.html': '<p>',
    });
    assert.deepEqual((await store.listFiles()).sort(), [
      'a.egn',
      'a.html',
      'index.json',
    ]);
  });

  test('history lists the commits that changed a file, newest first', async () => {
    const { gh, store } = setup({ 'a.egn': 'v1' });
    gh.commitAsSomeoneElse({ 'b.egn': 'other file' });
    gh.commitAsSomeoneElse({ 'a.egn': 'v2' });
    const history = await store.history('a.egn');
    assert.equal(history.length, 2);
    assert.equal(history[0].hash, gh.head);
    assert.equal(history[0].message, 'Someone else');
    assert.ok(!Number.isNaN(Date.parse(history[0].date)));
  });

  test('every request carries the installation token', async () => {
    const { gh, store } = setup();
    await store.readFile('index.json');
    assert.ok(
      gh.requests.every((r) => r.auth === 'Bearer test-installation-token'),
    );
  });
});

describe('committing', () => {
  test('one change is one commit, with the user as author', async () => {
    const { gh, store } = setup();
    const before = gh.head;
    await store.commit(
      addToIndex('d1', { 'd1.egn': '{"a":1}', 'd1.html': '<p>' }),
      AUTHOR,
    );

    const commit = gh.commits.get(gh.head)!;
    assert.deepEqual(commit.parents, [before]);
    assert.equal(commit.message, 'Save d1');
    assert.equal(commit.author.name, AUTHOR.name);
    assert.equal(commit.author.email, AUTHOR.email);
    const files = gh.filesAt();
    assert.equal(files.get('d1.egn'), '{"a":1}');
    assert.equal(files.get('d1.html'), '<p>');
    assert.deepEqual(JSON.parse(files.get('index.json')!), [{ id: 'd1' }]);
    const patch = gh.requests.find((r) => r.method === 'PATCH');
    assert.deepEqual((patch!.body as { force: boolean }).force, false);
  });

  test('a null content deletes the file', async () => {
    const { gh, store } = setup({
      'index.json': '[]',
      'd1.egn': '{}',
      'd1.html': '<p>',
    });
    await store.commit(async (current) => {
      assert.equal(await current.exists('d1.html'), true);
      assert.equal(await current.exists('nope.html'), false);
      return {
        message: 'Delete d1',
        changes: [
          { path: 'd1.egn', content: null },
          { path: 'd1.html', content: null },
        ],
      };
    }, AUTHOR);
    assert.deepEqual([...gh.filesAt().keys()], ['index.json']);
  });

  test('a change that changes nothing makes no commit', async () => {
    const { gh, store } = setup({ 'index.json': '[]' });
    const before = gh.head;
    await store.commit(
      async () => ({
        message: 'noop',
        changes: [{ path: 'index.json', content: '[]' }],
      }),
      AUTHOR,
    );
    await store.commit(async () => null, AUTHOR);
    assert.equal(gh.head, before);
    assert.equal(
      gh.requests.filter((r) => r.path.endsWith('/git/commits')).length,
      0,
    );
  });

  test('if someone else commits first, the change is rebuilt on their commit', async () => {
    const { gh, store } = setup();
    let raced = false;
    gh.beforeRefUpdate = () => {
      if (raced) return false;
      raced = true;
      gh.commitAsSomeoneElse({
        'index.json': JSON.stringify([{ id: 'theirs' }]),
      });
      return false; // the fake then sees our parent is stale and rejects
    };
    await store.commit(addToIndex('ours'), AUTHOR);

    assert.deepEqual(JSON.parse(gh.filesAt().get('index.json')!), [
      { id: 'theirs' },
      { id: 'ours' },
    ]);
    assert.equal(gh.commits.get(gh.head)!.message, 'Save ours');
  });

  // Five people saving at the same moment: only one wins each round, so
  // the last one needs five tries. Found on a real repo, where 3 tries lost
  // two of five saves.
  test('gives up with a ConflictError only after 8 lost races', async () => {
    const { gh, store } = setup();
    let attempts = 0;
    gh.beforeRefUpdate = () => {
      attempts++;
      return true;
    };
    await assert.rejects(store.commit(addToIndex('x'), AUTHOR), ConflictError);
    assert.equal(attempts, 8);
  });

  // Losers that retry at the same instant collide again. Each retry waits a
  // random time, up to a limit that grows with every lost race.
  test('waits a random, growing time before each retry', async () => {
    const { gh, store, waits } = setup();
    let lost = 0;
    gh.beforeRefUpdate = () => ++lost <= 3; // lose three races, then win
    await store.commit(addToIndex('x'), AUTHOR);

    assert.equal(waits.length, 3); // before tries 2, 3 and 4; never before the first
    waits.forEach((ms, i) => {
      assert.ok(ms >= 0 && ms < 250 * (i + 1), `wait ${i + 1} was ${ms} ms`);
    });
  });

  test('a first-time success never waits', async () => {
    const { store, waits } = setup();
    await store.commit(addToIndex('x'), AUTHOR);
    assert.deepEqual(waits, []);
  });

  test('other GitHub errors are thrown without the token in the message', async () => {
    const store = new GitHubStore({
      repo: 'o/r',
      branch: 'main',
      token: async () => 'test-secret-token',
      fetch: async () =>
        new Response('{"message":"Bad credentials"}', { status: 401 }),
    });
    await assert.rejects(store.listFiles(), (err: Error) => {
      assert.match(err.message, /401/);
      assert.doesNotMatch(err.message, /test-secret-token/);
      return true;
    });
  });
});
