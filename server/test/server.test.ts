import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FastifyInstance } from 'fastify';
import { buildServer, initGit } from '../src/server';

const VALID_ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

let root: string;
let dataDir: string;
let server: FastifyInstance;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'egon-server-test-'));
  dataDir = path.join(root, 'data');
  const git = await initGit(dataDir);
  server = await buildServer(git, dataDir, { logger: false });
});

after(async () => {
  await server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('id must be a UUID', () => {
  test('a path outside the data dir cannot be read', async () => {
    fs.writeFileSync(path.join(root, 'secret.egn'), '{"secret":true}');
    const res = await server.inject({
      method: 'GET',
      url: '/api/diagrams/..%2Fsecret',
    });
    assert.equal(res.statusCode, 400);
  });

  test('a path outside the data dir cannot be deleted', async () => {
    fs.writeFileSync(path.join(root, 'victim.egn'), '{}');
    const res = await server.inject({
      method: 'DELETE',
      url: '/api/diagrams/..%2Fvictim',
    });
    assert.equal(res.statusCode, 400);
    assert.ok(fs.existsSync(path.join(root, 'victim.egn')));
  });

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
      const res = await server.inject({
        method,
        url: `/api/diagrams/not-a-uuid${suffix}`,
      });
      assert.equal(res.statusCode, 400);
    });
  }

  test('POST rejects a non-UUID diagramId', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/diagrams',
      payload: { name: 'x', content: { a: 1 }, diagramId: '../x' },
    });
    assert.equal(res.statusCode, 400);
  });
});

describe('hash must be a git commit hash', () => {
  test('a hash that looks like a git option is rejected and writes nothing', async () => {
    const before = fs.readdirSync(dataDir);
    const res = await server.inject({
      method: 'GET',
      url: `/api/diagrams/${VALID_ID}/versions/--output=pwned`,
    });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(fs.readdirSync(dataDir), before);
  });
});

describe('CORS', () => {
  test('no CORS headers are sent to another origin', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/diagrams',
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  });
});

describe('presentations', () => {
  test('are served sandboxed, so their scripts cannot act as the viewer', async () => {
    const saved = await server.inject({
      method: 'POST',
      url: '/api/diagrams',
      payload: {
        name: 'Deck',
        content: { a: 1 },
        html: '<html><script>fetch("/api/diagrams")</script></html>',
      },
    });
    const res = await server.inject({
      method: 'GET',
      url: `/api/diagrams/${saved.json().id}/presentation`,
    });
    assert.equal(res.statusCode, 200);
    const csp = String(res.headers['content-security-policy']);
    assert.match(csp, /(^|;)\s*sandbox\b/);
    assert.match(csp, /allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });
});

describe('save input', () => {
  for (const [label, payload] of [
    ['missing name', { content: { a: 1 } }],
    ['empty name', { name: '', content: { a: 1 } }],
    ['name that is not text', { name: { x: 1 }, content: { a: 1 } }],
    ['very long name', { name: 'x'.repeat(501), content: { a: 1 } }],
    ['missing content', { name: 'x' }],
  ] as const) {
    test(`rejects ${label}`, async () => {
      const res = await server.inject({ method: 'POST', url: '/api/diagrams', payload });
      assert.equal(res.statusCode, 400);
    });
  }
});

describe('saves at the same time', () => {
  test('each get their own git commit', async () => {
    const git = (await import('simple-git')).default(dataDir);
    const before = (await git.log()).total;
    const names = Array.from({ length: 8 }, (_, i) => `Parallel ${i}`);
    const responses = await Promise.all(
      names.map((name) =>
        server.inject({
          method: 'POST',
          url: '/api/diagrams',
          payload: { name, content: { name } },
        }),
      ),
    );
    assert.deepEqual(
      responses.map((r) => r.statusCode),
      names.map(() => 201),
    );
    const log = await git.log();
    assert.equal(log.total - before, names.length);
    const messages = log.all.slice(0, names.length).map((c) => c.message);
    for (const name of names) {
      assert.ok(
        messages.some((m) => m.startsWith(`Save "${name}"`)),
        `no commit for ${name}`,
      );
    }
  });
});

describe('normal use still works', () => {
  test('save, list, load, list versions and load a version', async () => {
    const saved = await server.inject({
      method: 'POST',
      url: '/api/diagrams',
      payload: { name: 'Checkout', content: { story: 1 } },
    });
    assert.equal(saved.statusCode, 201);
    const { id } = saved.json();
    assert.match(id, /^[0-9a-f-]{36}$/);

    const list = await server.inject({ method: 'GET', url: '/api/diagrams' });
    assert.equal(
      list.json().find((e: { id: string }) => e.id === id)?.name,
      'Checkout',
    );

    const loaded = await server.inject({ method: 'GET', url: `/api/diagrams/${id}` });
    assert.deepEqual(loaded.json(), { story: 1 });

    const update = await server.inject({
      method: 'POST',
      url: '/api/diagrams',
      payload: { name: 'Checkout', content: { story: 2 }, diagramId: id },
    });
    assert.equal(update.json().id, id);

    const versions = await server.inject({
      method: 'GET',
      url: `/api/diagrams/${id}/versions`,
    });
    const hashes = versions.json().map((v: { hash: string }) => v.hash);
    assert.equal(hashes.length, 2);

    const first = await server.inject({
      method: 'GET',
      url: `/api/diagrams/${id}/versions/${hashes[1]}`,
    });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), { story: 1 });

    const short = await server.inject({
      method: 'GET',
      url: `/api/diagrams/${id}/versions/${hashes[1].slice(0, 7)}`,
    });
    assert.equal(short.statusCode, 200);

    const archived = await server.inject({
      method: 'PATCH',
      url: `/api/diagrams/${id}/archive`,
    });
    assert.equal(archived.statusCode, 200);

    const deleted = await server.inject({ method: 'DELETE', url: `/api/diagrams/${id}` });
    assert.equal(deleted.statusCode, 204);
  });
});
