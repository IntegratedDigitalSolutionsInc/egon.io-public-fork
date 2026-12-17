import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { handleApi, type ApiDeps } from '../handler.ts';
import { MemoryStore } from '../memory-store.ts';
import { verifyAccess } from '../access.ts';

const ISSUER = 'https://example.cloudflareaccess.com';
const AUDIENCE = 'egon-test-aud';
const VALID_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;
let deps: ApiDeps;
let store: MemoryStore;
let token: string;

async function sign(
  claims: Record<string, unknown>,
  opts: { key?: CryptoKey; audience?: string; expires?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(ISSUER)
    .setAudience(opts.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(opts.expires ?? '1h')
    .sign(opts.key ?? privateKey);
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  as: string | null = token,
): Promise<Response> {
  const h = new Headers(headers);
  if (as) h.set('Cf-Access-Jwt-Assertion', as);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  return handleApi(
    new Request(`https://egon.example${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    deps,
  );
}

async function save(body: Record<string, unknown>): Promise<string> {
  const res = await call('POST', '/api/diagrams', body);
  assert.equal(res.status, 201, await res.clone().text());
  return ((await res.json()) as { id: string }).id;
}

before(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherPrivateKey = (await generateKeyPair('RS256')).privateKey;
  store = new MemoryStore();
  deps = {
    store,
    authenticate: (request) =>
      verifyAccess(request, {
        issuer: ISSUER,
        audience: AUDIENCE,
        keys: pair.publicKey,
        identityName: async () => 'Test User',
      }),
  };
  token = await sign({ email: 'test.user@example.com' });
});

describe('sign-in', () => {
  test('no token is 401', async () => {
    const res = await call('GET', '/api/diagrams', undefined, {}, null);
    assert.equal(res.status, 401);
  });

  for (const [label, make] of [
    [
      'signed by another key',
      () => sign({ email: 'a@b.c' }, { key: otherPrivateKey }),
    ],
    [
      'for another Access app',
      () => sign({ email: 'a@b.c' }, { audience: 'other' }),
    ],
    ['expired', () => sign({ email: 'a@b.c' }, { expires: '-1m' })],
    ['without an email', () => sign({})],
  ] as const) {
    test(`a token ${label} is 401`, async () => {
      const res = await call(
        'GET',
        '/api/diagrams',
        undefined,
        {},
        await make(),
      );
      assert.equal(res.status, 401);
    });
  }
});

describe('id must be a UUID', () => {
  for (const [method, suffix] of [
    ['GET', ''],
    ['GET', '/presentation'],
    ['GET', '/versions'],
    ['GET', '/versions/abc1234'],
    ['DELETE', ''],
    ['PATCH', '/archive'],
    ['PATCH', '/unarchive'],
  ] as const) {
    test(`${method} /api/diagrams/:id${suffix} rejects a non-UUID id`, async () => {
      const res = await call(method, `/api/diagrams/not-a-uuid${suffix}`);
      assert.equal(res.status, 400);
    });
  }

  test('an encoded path is rejected', async () => {
    const res = await call('GET', '/api/diagrams/..%2Fsecret');
    assert.equal(res.status, 400);
  });
});

describe('hash must be a git commit hash', () => {
  test('a hash that looks like a git option is rejected', async () => {
    const res = await call(
      'GET',
      `/api/diagrams/${VALID_ID}/versions/--output=pwned`,
    );
    assert.equal(res.status, 400);
  });
});

describe('save input', () => {
  for (const [label, payload] of [
    ['missing name', { content: { a: 1 } }],
    ['empty name', { name: '', content: { a: 1 } }],
    ['name that is not text', { name: { x: 1 }, content: { a: 1 } }],
    ['very long name', { name: 'x'.repeat(501), content: { a: 1 } }],
    ['missing content', { name: 'x' }],
    ['non-UUID diagramId', { name: 'x', content: { a: 1 }, diagramId: '../x' }],
    ['html that is not text', { name: 'x', content: { a: 1 }, html: 5 }],
  ] as const) {
    test(`rejects ${label}`, async () => {
      const res = await call('POST', '/api/diagrams', payload);
      assert.equal(res.status, 400);
    });
  }

  test('rejects a body that is not JSON', async () => {
    const res = await handleApi(
      new Request('https://egon.example/api/diagrams', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': token,
          'Content-Type': 'application/json',
        },
        body: '{not json',
      }),
      deps,
    );
    assert.equal(res.status, 400);
  });

  // A form on another site can POST text/plain without a CORS preflight,
  // and its body can be valid JSON. Only the app's own requests (JSON, which
  // needs a preflight from another origin) may write.
  for (const contentType of [
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    null,
  ]) {
    test(`rejects a save sent as ${contentType ?? 'no content type'}`, async () => {
      const before = store.commits.length;
      const headers = new Headers({ 'Cf-Access-Jwt-Assertion': token });
      if (contentType) headers.set('Content-Type', contentType);
      const res = await handleApi(
        new Request('https://egon.example/api/diagrams', {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: 'Forged', content: { a: 1 } }),
        }),
        deps,
      );
      assert.equal(res.status, 415);
      assert.equal(store.commits.length, before);
    });
  }

  test('accepts JSON with a charset', async () => {
    const res = await call(
      'POST',
      '/api/diagrams',
      { name: 'Charset', content: { a: 1 } },
      { 'Content-Type': 'application/json; charset=utf-8' },
    );
    assert.equal(res.status, 201);
  });
});

describe('routes', () => {
  test('an unknown path is 404', async () => {
    assert.equal((await call('GET', '/api/other')).status, 404);
  });

  test('a wrong method is 405', async () => {
    assert.equal((await call('PUT', '/api/diagrams')).status, 405);
  });

  test('no CORS headers are sent to another origin', async () => {
    const res = await call('GET', '/api/diagrams', undefined, {
      Origin: 'https://evil.example',
    });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

describe('presentations', () => {
  test('are stored, listed and served sandboxed', async () => {
    const id = await save({
      name: 'Deck',
      content: { a: 1 },
      html: '<html>deck</html>',
    });

    assert.equal(await store.readFile(`${id}.html`), '<html>deck</html>');
    const list = (await (await call('GET', '/api/diagrams')).json()) as {
      id: string;
      hasPresentation: boolean;
    }[];
    assert.equal(list.find((e) => e.id === id)?.hasPresentation, true);

    const res = await call('GET', `/api/diagrams/${id}/presentation`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '<html>deck</html>');
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /(^|;)\s*sandbox\b/);
    assert.match(csp, /allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });

  test('a missing presentation is 404', async () => {
    const id = await save({ name: 'No deck', content: { a: 1 } });
    assert.equal(
      (await call('GET', `/api/diagrams/${id}/presentation`)).status,
      404,
    );
  });

  test('can be rebuilt alone, without touching the diagram', async () => {
    const id = await save({ name: 'Old deck', content: { a: 1 } });
    const indexBefore = await store.readFile('index.json');
    const before = store.commits.length;

    const res = await call('PUT', `/api/diagrams/${id}/presentation`, {
      html: '<html>rebuilt</html>',
    });

    assert.equal(res.status, 204);
    assert.equal(store.commits.length, before + 1);
    const last = store.commits.at(-1)!;
    assert.deepEqual([...last.changed], [`${id}.html`]);
    assert.match(
      last.message,
      /^Rebuild presentation for "Old deck" - \d{4}-\d{2}-\d{2}T/,
    );
    assert.equal(await store.readFile(`${id}.html`), '<html>rebuilt</html>');
    assert.equal(await store.readFile('index.json'), indexBefore);
  });

  // Someone may save the diagram (with a fresh presentation) while the
  // browser builds one from the copy it loaded earlier.
  test('a rebuild never replaces an existing presentation', async () => {
    const id = await save({
      name: 'Fresh deck',
      content: { a: 2 },
      html: '<html>fresh</html>',
    });
    const before = store.commits.length;
    const res = await call('PUT', `/api/diagrams/${id}/presentation`, {
      html: '<html>stale</html>',
    });
    assert.equal(res.status, 204);
    assert.equal(store.commits.length, before);
    assert.equal(await store.readFile(`${id}.html`), '<html>fresh</html>');
  });

  test('rebuilding the presentation of a missing diagram is 404', async () => {
    const before = store.commits.length;
    const res = await call('PUT', `/api/diagrams/${VALID_ID}/presentation`, {
      html: '<html>x</html>',
    });
    assert.equal(res.status, 404);
    assert.equal(store.commits.length, before);
  });

  test('a rebuilt presentation must be text', async () => {
    const id = await save({ name: 'Bad deck', content: { a: 1 } });
    for (const body of [{}, { html: 5 }, { html: '' }, []]) {
      const res = await call('PUT', `/api/diagrams/${id}/presentation`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  test('a presentation cannot be posted or deleted', async () => {
    const id = await save({ name: 'Fixed deck', content: { a: 1 } });
    const res = await call('POST', `/api/diagrams/${id}/presentation`, {});
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, PUT');
  });
});

describe('commits', () => {
  test('the author comes from the sign-in', async () => {
    await save({ name: 'Authored', content: { a: 1 } });
    const last = store.commits.at(-1)!;
    assert.deepEqual(last.author, {
      name: 'Test User',
      email: 'test.user@example.com',
    });
    assert.match(last.message, /^Save "Authored" - \d{4}-\d{2}-\d{2}T/);
  });

  test('one save is one commit with all its files', async () => {
    const before = store.commits.length;
    const id = await save({
      name: 'Atomic',
      content: { a: 1 },
      html: '<p>x</p>',
    });
    assert.equal(store.commits.length, before + 1);
    assert.deepEqual(
      [...store.commits.at(-1)!.changed].sort(),
      [`${id}.egn`, `${id}.html`, 'index.json'].sort(),
    );
  });
});

describe('normal use', () => {
  test('save, list, load, versions, archive and delete', async () => {
    const id = await save({
      name: 'Checkout',
      content: { story: 1 },
      html: '<p>1</p>',
    });
    assert.match(id, /^[0-9a-f-]{36}$/);

    const list = (await (await call('GET', '/api/diagrams')).json()) as {
      id: string;
      name: string;
    }[];
    assert.equal(list.find((e) => e.id === id)?.name, 'Checkout');

    const loaded = await call('GET', `/api/diagrams/${id}`);
    assert.equal(loaded.status, 200);
    assert.deepEqual(await loaded.json(), { story: 1 });

    const updated = await call('POST', '/api/diagrams', {
      name: 'Checkout v2',
      content: { story: 2 },
      diagramId: id,
    });
    assert.equal(updated.status, 201);
    assert.equal(((await updated.json()) as { id: string }).id, id);

    const versions = (await (
      await call('GET', `/api/diagrams/${id}/versions`)
    ).json()) as {
      hash: string;
      date: string;
      message: string;
    }[];
    assert.equal(versions.length, 2);
    assert.match(versions[0].message, /^Save "Checkout v2"/);
    assert.ok(!Number.isNaN(Date.parse(versions[0].date)));

    const first = await call(
      'GET',
      `/api/diagrams/${id}/versions/${versions[1].hash}`,
    );
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { story: 1 });
    const short = await call(
      'GET',
      `/api/diagrams/${id}/versions/${versions[1].hash.slice(0, 7)}`,
    );
    assert.equal(short.status, 200);
    const unknown = await call('GET', `/api/diagrams/${id}/versions/0000000`);
    assert.equal(unknown.status, 404);

    const archived = await call('PATCH', `/api/diagrams/${id}/archive`, {});
    assert.equal(archived.status, 200);
    assert.equal(
      ((await archived.json()) as { archived: boolean }).archived,
      true,
    );

    // Saving an archived diagram keeps it archived (the old server dropped the flag).
    await call('POST', '/api/diagrams', {
      name: 'Checkout v3',
      content: { story: 3 },
      diagramId: id,
    });
    const afterSave = (await (await call('GET', '/api/diagrams')).json()) as {
      id: string;
      archived?: boolean;
    }[];
    assert.equal(afterSave.find((e) => e.id === id)?.archived, true);

    const unarchived = await call('PATCH', `/api/diagrams/${id}/unarchive`);
    assert.equal(
      ((await unarchived.json()) as { archived: boolean }).archived,
      false,
    );

    const deleted = await call('DELETE', `/api/diagrams/${id}`);
    assert.equal(deleted.status, 204);
    assert.equal((await call('GET', `/api/diagrams/${id}`)).status, 404);
    assert.equal(await store.readFile(`${id}.html`), null);
    const afterDelete = (await (await call('GET', '/api/diagrams')).json()) as {
      id: string;
    }[];
    assert.equal(
      afterDelete.some((e) => e.id === id),
      false,
    );
  });

  test('a diagramId not in the index is saved as a new diagram', async () => {
    const id = await save({
      name: 'Fresh',
      content: { a: 1 },
      diagramId: VALID_ID,
    });
    assert.notEqual(id, VALID_ID);
  });

  test('missing diagrams are 404', async () => {
    assert.equal((await call('GET', `/api/diagrams/${VALID_ID}`)).status, 404);
    assert.equal(
      (await call('DELETE', `/api/diagrams/${VALID_ID}`)).status,
      404,
    );
    assert.equal(
      (await call('PATCH', `/api/diagrams/${VALID_ID}/archive`)).status,
      404,
    );
  });
});
