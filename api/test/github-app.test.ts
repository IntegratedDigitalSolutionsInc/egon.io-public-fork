import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportPKCS8, jwtVerify, type CryptoKey } from 'jose';
import { appJwt, GitHubAppAuth } from '../github-app.ts';

// A throwaway key made for this test run only. Real keys never go in the repo.
let pem: string;
let publicKey: CryptoKey;

before(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  pem = await exportPKCS8(pair.privateKey);
  publicKey = pair.publicKey;
});

describe('appJwt', () => {
  test('is signed with the App key and lives at most 10 minutes', async () => {
    const now = new Date('2026-12-17T12:00:00Z');
    const jwt = await appJwt('123456', pem, now);
    const { payload, protectedHeader } = await jwtVerify(jwt, publicKey, {
      currentDate: now,
    });
    assert.equal(protectedHeader.alg, 'RS256');
    assert.equal(payload.iss, '123456');
    const nowSec = now.getTime() / 1000;
    assert.equal(payload.iat, nowSec - 60);
    assert.ok(payload.exp! <= nowSec + 600);
    assert.ok(payload.exp! > nowSec);
  });

  test('accepts a key stored on one line with \\n escapes', async () => {
    const oneLine = pem.trim().replace(/\n/g, '\\n');
    const jwt = await appJwt('1', oneLine, new Date());
    assert.ok((await jwtVerify(jwt, publicKey)).payload.iss === '1');
  });

  test('explains how to convert a PKCS#1 key, without echoing it', async () => {
    // Not a key: just the PKCS#1 header around a marker (built here so the
    // repo's scan for committed keys stays clean).
    const label = ['RSA', 'PRIVATE', 'KEY'].join(' ');
    const pkcs1 = `-----BEGIN ${label}-----\nMIIsecretstuff\n-----END ${label}-----`;
    await assert.rejects(appJwt('1', pkcs1, new Date()), (err: Error) => {
      assert.match(err.message, /PKCS#8/);
      assert.match(err.message, /openssl pkcs8/);
      assert.doesNotMatch(err.message, /MIIsecretstuff/);
      return true;
    });
  });
});

describe('GitHubAppAuth', () => {
  function setup() {
    let now = new Date('2026-12-17T12:00:00Z');
    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    let n = 0;
    const auth = new GitHubAppAuth({
      appId: '123456',
      privateKey: pem,
      installationId: '99',
      repo: 'IntegratedDigitalSolutionsInc/olympic-diagrams',
      now: () => now,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        calls.push({
          url: req.url,
          auth: req.headers.get('authorization'),
          body: await req.json(),
        });
        n++;
        const expires = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
        return new Response(
          JSON.stringify({ token: `test-token-${n}`, expires_at: expires }),
          {
            status: 201,
          },
        );
      },
    });
    return {
      auth,
      calls,
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
  }

  test('asks for a token for the one repo, with contents write only', async () => {
    const { auth, calls } = setup();
    assert.equal(await auth.token(), 'test-token-1');
    assert.equal(
      calls[0].url,
      'https://api.github.com/app/installations/99/access_tokens',
    );
    assert.match(calls[0].auth ?? '', /^Bearer ey/);
    assert.deepEqual(calls[0].body, {
      repositories: ['olympic-diagrams'],
      permissions: { contents: 'write' },
    });
  });

  test('reuses the token until 5 minutes before it expires', async () => {
    const { auth, calls, advance } = setup();
    await auth.token();
    advance(50 * 60 * 1000);
    assert.equal(await auth.token(), 'test-token-1');
    advance(6 * 60 * 1000); // now 4 minutes before expiry
    assert.equal(await auth.token(), 'test-token-2');
    assert.equal(calls.length, 2);
  });

  test('a failed token request says so without any key material', async () => {
    const auth = new GitHubAppAuth({
      appId: '1',
      privateKey: pem,
      installationId: '2',
      repo: 'o/r',
      fetch: async () =>
        new Response('{"message":"Integration not found"}', { status: 404 }),
    });
    await assert.rejects(auth.token(), (err: Error) => {
      assert.match(err.message, /404/);
      assert.doesNotMatch(err.message, /PRIVATE KEY/);
      return true;
    });
  });
});
