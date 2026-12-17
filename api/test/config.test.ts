import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeps, type Env } from '../config.ts';
import { GitHubStore } from '../github-store.ts';
import { MemoryStore } from '../memory-store.ts';

const ACCESS = {
  ACCESS_TEAM_DOMAIN: 'https://example.cloudflareaccess.com',
  ACCESS_AUD: 'aud',
};
const GITHUB = {
  GITHUB_APP_ID: '1',
  GITHUB_APP_PRIVATE_KEY: 'not-a-real-key',
  GITHUB_INSTALLATION_ID: '2',
  DIAGRAMS_REPO: 'IntegratedDigitalSolutionsInc/olympic-diagrams',
};
const LOCAL = 'http://localhost:8788/api/diagrams';
const DEPLOYED = 'https://egon.pages.dev/api/diagrams';

function deps(env: Env, url: string) {
  return buildDeps(env, new Request(url));
}

describe('on Cloudflare', () => {
  test('Access and GitHub configured gives the GitHub store', () => {
    const result = deps({ ...ACCESS, ...GITHUB }, DEPLOYED);
    assert.ok(!(result instanceof Response));
    assert.ok(result.store instanceof GitHubStore);
  });

  test('missing Access settings is 500, not open', () => {
    const result = deps({ ...GITHUB }, DEPLOYED);
    assert.ok(result instanceof Response);
    assert.equal(result.status, 500);
  });

  test('missing GitHub settings is 500', () => {
    const result = deps({ ...ACCESS, DIAGRAMS_REPO: 'o/r' }, DEPLOYED);
    assert.ok(result instanceof Response);
    assert.equal(result.status, 500);
  });

  test('the local sign-in is ignored when the host is not localhost', () => {
    const result = deps(
      { LOCAL_DEV_USER_EMAIL: 'dev@example.com', STORE: 'memory' },
      DEPLOYED,
    );
    assert.ok(result instanceof Response);
    assert.equal(result.status, 500);
  });

  test('the local sign-in is ignored when Access is configured', async () => {
    const result = deps(
      { ...ACCESS, ...GITHUB, LOCAL_DEV_USER_EMAIL: 'dev@example.com' },
      LOCAL,
    );
    assert.ok(!(result instanceof Response));
    assert.equal(await result.authenticate(new Request(LOCAL)), null);
  });

  test('the memory store is never used when Access is configured', () => {
    const result = deps({ ...ACCESS, ...GITHUB, STORE: 'memory' }, DEPLOYED);
    assert.ok(!(result instanceof Response));
    assert.ok(result.store instanceof GitHubStore);
  });
});

describe('local dev', () => {
  test('localhost with a dev user signs in as that user, with the memory store', async () => {
    const result = deps(
      { LOCAL_DEV_USER_EMAIL: 'dev.person@example.com' },
      LOCAL,
    );
    assert.ok(!(result instanceof Response));
    assert.ok(result.store instanceof MemoryStore);
    assert.deepEqual(await result.authenticate(new Request(LOCAL)), {
      name: 'Dev Person',
      email: 'dev.person@example.com',
    });
  });

  test('127.0.0.1 counts as local too', () => {
    const result = deps(
      { LOCAL_DEV_USER_EMAIL: 'd@example.com' },
      'http://127.0.0.1:8788/api/diagrams',
    );
    assert.ok(!(result instanceof Response));
  });

  test('the memory store is kept between requests', () => {
    const a = deps({ LOCAL_DEV_USER_EMAIL: 'd@example.com' }, LOCAL);
    const b = deps({ LOCAL_DEV_USER_EMAIL: 'd@example.com' }, LOCAL);
    assert.ok(!(a instanceof Response) && !(b instanceof Response));
    assert.equal(a.store, b.store);
  });

  test('local dev can use a real (test) repo when GitHub settings are given', () => {
    const result = deps(
      { LOCAL_DEV_USER_EMAIL: 'd@example.com', STORE: 'github', ...GITHUB },
      LOCAL,
    );
    assert.ok(!(result instanceof Response));
    assert.ok(result.store instanceof GitHubStore);
  });
});
