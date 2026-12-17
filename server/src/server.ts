import Fastify, { FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import simpleGit, { Options, SimpleGit } from 'simple-git';
import {OptionsValues} from 'simple-git/dist/src/lib/types';

const DATA_DIR = process.env['DATA_DIR'] ?? path.join(process.cwd(), 'data');
const PORT = parseInt(process.env['PORT'] ?? '3000', 10);
const GIT_REMOTE_URL = process.env['GIT_REMOTE_URL'];
const GIT_USER_NAME = process.env['GIT_USER_NAME'] ?? 'Egon.io';
const GIT_USER_EMAIL = process.env['GIT_USER_EMAIL'] ?? 'egon@egon.io';
const SSH_KEY_PATH = process.env['SSH_KEY_PATH'];

if (SSH_KEY_PATH) {
  process.env['GIT_SSH_COMMAND'] = `ssh -i ${SSH_KEY_PATH} -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes`;
}

// Every diagram id is a UUID (made by uuidv4() on first save). Checking it
// stops ids like "../x" from reaching file paths in reads and deletes.
const UUID_PATTERN =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
// A full or short git commit hash. Checking it stops values such as
// "--output=file" from being read as options by `git show`.
const HASH_PATTERN = '^[0-9a-f]{7,40}$';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: UUID_PATTERN } },
} as const;

const versionParams = {
  type: 'object',
  required: ['id', 'hash'],
  properties: {
    id: { type: 'string', pattern: UUID_PATTERN },
    hash: { type: 'string', pattern: HASH_PATTERN },
  },
} as const;

const saveBody = {
  type: 'object',
  required: ['name', 'content'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 500 },
    content: {},
    diagramId: { type: 'string', pattern: UUID_PATTERN },
    html: { type: 'string' },
  },
} as const;

// Saved presentations are user-supplied HTML served from the app's own
// origin. "sandbox" gives the page a unique, opaque origin: its reveal.js
// scripts still run, but it cannot read the app's cookies or storage or
// call the API as the person viewing it.
const PRESENTATION_CSP = 'sandbox allow-scripts allow-popups';

interface DiagramEntry {
  id: string;
  name: string;
  savedAt: string;
  archived?: boolean;
}

interface DiagramEntryWithMeta extends DiagramEntry {
  hasPresentation: boolean;
}

function ensureDataDir(dataDir: string): void {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

function readIndex(dataDir: string): DiagramEntry[] {
  const indexFile = path.join(dataDir, 'index.json');
  if (!fs.existsSync(indexFile)) {
    return [];
  }
  try {
    return JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
  } catch {
    return [];
  }
}

function writeIndex(dataDir: string, entries: DiagramEntry[]): void {
  fs.writeFileSync(
    path.join(dataDir, 'index.json'),
    JSON.stringify(entries, null, 2),
    'utf-8',
  );
}

export async function initGit(dataDir: string): Promise<SimpleGit> {
  ensureDataDir(dataDir);
  const git = simpleGit(dataDir);
  const isRepo = fs.existsSync(path.join(dataDir, '.git'));
  if (!isRepo) {
    await git.init();
  }
  await git.addConfig('user.name', GIT_USER_NAME);
  await git.addConfig('user.email', GIT_USER_EMAIL);
  if (GIT_REMOTE_URL) {
    const remotes = await git.getRemotes();
    if (!remotes.find((r) => r.name === 'origin')) {
      await git.addRemote('origin', GIT_REMOTE_URL);
    }
  }
  return git;
}

// git can't run two commits at once in one repo: overlapping saves were
// folded into a single commit under the first save's name and author.
// Every commit waits here for the previous one to finish.
let gitQueue: Promise<unknown> = Promise.resolve();

function commitAndPush(
  ...args: Parameters<typeof commitAndPushNow>
): Promise<void> {
  const run = gitQueue.then(
    () => commitAndPushNow(...args),
    () => commitAndPushNow(...args),
  );
  gitQueue = run.catch(() => undefined);
  return run;
}

async function commitAndPushNow(
  git: SimpleGit,
  filename: string | string[],
  message: string,
  authorName?: string,
  authorEmail?: string,
): Promise<void> {
  await git.add(filename);
  const status = await git.status();
  if (status.staged.length === 0) {
    return;
  }
  const commitOptions: Record<string, OptionsValues> =
    authorName && authorEmail
      ? { '--author': `${authorName} <${authorEmail}>` }
      : {};
  await git.commit(message, undefined, commitOptions);
  if (GIT_REMOTE_URL) {
    git.push().catch((err: unknown) => {
      console.error('git push failed (non-fatal):', err);
    });
  }
}

export async function buildServer(
  git: SimpleGit,
  dataDir: string,
  options: { logger?: boolean } = {},
): Promise<FastifyInstance> {
  const DATA_DIR = dataDir;
  const server = Fastify({ logger: options.logger ?? true, bodyLimit: 104857600 });

  server.get('/api/diagrams', async (_req, reply) => {
    ensureDataDir(DATA_DIR);
    const entries = readIndex(DATA_DIR);
    const withMeta: DiagramEntryWithMeta[] = entries.map((e) => ({
      ...e,
      hasPresentation: fs.existsSync(path.join(DATA_DIR, `${e.id}.html`)),
    }));
    return reply.send(withMeta);
  });

  server.post<{
    Body: { name: string; content: unknown; diagramId?: string; html?: string };
  }>('/api/diagrams', { schema: { body: saveBody } }, async (req, reply) => {
    ensureDataDir(DATA_DIR);
    const { name, content, diagramId, html } = req.body;
    if (!name || !content) {
      return reply.status(400).send({ error: 'name and content are required' });
    }

    const entries = readIndex(DATA_DIR);
    let id: string;

    if (diagramId && entries.find((e) => e.id === diagramId)) {
      // Update existing diagram
      id = diagramId;
      const idx = entries.findIndex((e) => e.id === id);
      entries[idx] = { id, name, savedAt: new Date().toISOString() };
    } else {
      // New diagram
      id = uuidv4();
      entries.push({ id, name, savedAt: new Date().toISOString() });
    }

    const egnFile = path.join(DATA_DIR, `${id}.egn`);
    fs.writeFileSync(egnFile, JSON.stringify(content, null, 2), 'utf-8');
    writeIndex(DATA_DIR, entries);

    if (html) {
      fs.writeFileSync(path.join(DATA_DIR, `${id}.html`), html, 'utf-8');
    }

    const authorName = req.headers['oidc_claim_name'] as string | undefined;
    const authorEmail = req.headers['oidc_claim_email'] as string | undefined;
    await commitAndPush(git, [`${id}.egn`, 'index.json'], `Save "${name}" - ${new Date().toISOString()}`, authorName, authorEmail);

    return reply.status(201).send({ id });
  });

  server.get<{ Params: { id: string } }>(
    '/api/diagrams/:id',
    { schema: { params: idParams } },
    async (req, reply) => {
      ensureDataDir(DATA_DIR);
      const { id } = req.params;
      const filePath = path.join(DATA_DIR, `${id}.egn`);

      if (!fs.existsSync(filePath)) {
        return reply.status(404).send({ error: 'Diagram not found' });
      }

      const content = fs.readFileSync(filePath, 'utf-8');
      return reply
        .header('Content-Type', 'application/json')
        .send(JSON.parse(content));
    },
  );

  server.get<{ Params: { id: string } }>(
    '/api/diagrams/:id/presentation',
    { schema: { params: idParams } },
    async (req, reply) => {
      ensureDataDir(DATA_DIR);
      const { id } = req.params;
      const filePath = path.join(DATA_DIR, `${id}.html`);

      if (!fs.existsSync(filePath)) {
        return reply.status(404).send({ error: 'Presentation not found' });
      }

      const html = fs.readFileSync(filePath, 'utf-8');
      return reply
        .header('Content-Type', 'text/html')
        .header('Content-Security-Policy', PRESENTATION_CSP)
        .header('X-Content-Type-Options', 'nosniff')
        .send(html);
    },
  );

  server.get<{ Params: { id: string } }>(
    '/api/diagrams/:id/versions',
    { schema: { params: idParams } },
    async (req, reply) => {
      const { id } = req.params;
      const filename = `${id}.egn`;

      try {
        const log = await git.log({ file: filename });
        const versions = log.all.map((entry) => ({
          hash: entry.hash,
          date: entry.date,
          message: entry.message,
        }));
        return reply.send(versions);
      } catch {
        return reply.status(404).send({ error: 'No version history found' });
      }
    },
  );

  server.get<{ Params: { id: string; hash: string } }>(
    '/api/diagrams/:id/versions/:hash',
    { schema: { params: versionParams } },
    async (req, reply) => {
      const { id, hash } = req.params;
      const filename = `${id}.egn`;

      try {
        const content = await git.show([`${hash}:${filename}`]);
        return reply
          .header('Content-Type', 'application/json')
          .send(JSON.parse(content));
      } catch {
        return reply.status(404).send({ error: 'Version not found' });
      }
    },
  );

  server.delete<{ Params: { id: string } }>(
    '/api/diagrams/:id',
    { schema: { params: idParams } },
    async (req, reply) => {
      ensureDataDir(DATA_DIR);
      const { id } = req.params;
      const egnPath = path.join(DATA_DIR, `${id}.egn`);

      if (!fs.existsSync(egnPath)) {
        return reply.status(404).send({ error: 'Diagram not found' });
      }

      fs.unlinkSync(egnPath);

      const htmlPath = path.join(DATA_DIR, `${id}.html`);
      if (fs.existsSync(htmlPath)) {
        fs.unlinkSync(htmlPath);
      }

      const allEntries = readIndex(DATA_DIR);
      const deletedName = allEntries.find((e) => e.id === id)?.name ?? id;
      writeIndex(DATA_DIR, allEntries.filter((e) => e.id !== id));

      const authorName = req.headers['oidc_claim_name'] as string | undefined;
      const authorEmail = req.headers['oidc_claim_email'] as string | undefined;
      await commitAndPush(git, [`${id}.egn`, 'index.json'], `Delete "${deletedName}" - ${new Date().toISOString()}`, authorName, authorEmail);

      return reply.status(204).send();
    },
  );

  server.patch<{ Params: { id: string } }>(
    '/api/diagrams/:id/archive',
    { schema: { params: idParams } },
    async (req, reply) => {
      ensureDataDir(DATA_DIR);
      const { id } = req.params;
      const entries = readIndex(DATA_DIR);
      const entry = entries.find((e) => e.id === id);
      if (!entry) {
        return reply.status(404).send({ error: 'Diagram not found' });
      }
      entry.archived = true;
      writeIndex(DATA_DIR, entries);
      const authorName = req.headers['oidc_claim_name'] as string | undefined;
      const authorEmail = req.headers['oidc_claim_email'] as string | undefined;
      await commitAndPush(git, ['index.json'], `Archive "${entry.name}" - ${new Date().toISOString()}`, authorName, authorEmail);
      return reply.send(entry);
    },
  );

  server.patch<{ Params: { id: string } }>(
    '/api/diagrams/:id/unarchive',
    { schema: { params: idParams } },
    async (req, reply) => {
      ensureDataDir(DATA_DIR);
      const { id } = req.params;
      const entries = readIndex(DATA_DIR);
      const entry = entries.find((e) => e.id === id);
      if (!entry) {
        return reply.status(404).send({ error: 'Diagram not found' });
      }
      entry.archived = false;
      writeIndex(DATA_DIR, entries);
      const authorName = req.headers['oidc_claim_name'] as string | undefined;
      const authorEmail = req.headers['oidc_claim_email'] as string | undefined;
      await commitAndPush(git, ['index.json'], `Unarchive "${entry.name}" - ${new Date().toISOString()}`, authorName, authorEmail);
      return reply.send(entry);
    },
  );

  return server;
}

async function main(): Promise<void> {
  const git = await initGit(DATA_DIR);
  const server = await buildServer(git, DATA_DIR);
  try {
    await server.listen({ port: PORT, host: '0.0.0.0' });
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
