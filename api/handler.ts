// The diagram API: the same 9 routes and response shapes as the old Fastify
// server (server/src/server.ts), so the Angular app works unchanged, plus
// PUT .../presentation to rebuild a missing presentation. It knows
// nothing about Cloudflare or GitHub: functions/api/[[path]].ts hands it the
// store and the sign-in check (config.ts), and the tests hand it fakes.
import { ConflictError, type Author, type DiagramStore } from './store.ts';
import { HASH_PATTERN, UUID_PATTERN, parseSaveBody } from './validate.ts';

export interface ApiDeps {
  store: DiagramStore;
  /** The signed-in user, or null (the API answers 401). */
  authenticate: (request: Request) => Promise<Author | null>;
}

export interface DiagramEntry {
  id: string;
  name: string;
  savedAt: string;
  archived?: boolean;
}

const INDEX = 'index.json';

// Saved presentations are user-supplied HTML served from the app's own
// origin. "sandbox" gives the page a unique, opaque origin: its reveal.js
// scripts still run, but it cannot use the viewer's session to call the API.
const PRESENTATION_CSP = 'sandbox allow-scripts allow-popups';

// /api/diagrams[/<id>[/<action>[/<hash>]]]
const ROUTE =
  /^\/api\/diagrams(?:\/([^/]+)(?:\/(presentation|versions|archive|unarchive)(?:\/([^/]+))?)?)?\/?$/;

export async function handleApi(
  request: Request,
  deps: ApiDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const match = url.pathname.match(ROUTE);
  if (!match) return error(404, 'Not found');
  const [, id, action, hash] = match;
  if (hash !== undefined && action !== 'versions')
    return error(404, 'Not found');

  const author = await deps.authenticate(request);
  if (!author) return error(401, 'Not signed in');

  if (id !== undefined && !UUID_PATTERN.test(id))
    return error(400, 'id must be a UUID');
  if (hash !== undefined && !HASH_PATTERN.test(hash))
    return error(400, 'hash must be a git commit hash');

  const method = request.method;
  const store = deps.store;
  try {
    if (id === undefined) {
      if (method === 'GET') return await list(store);
      if (method === 'POST') return await save(request, store, author);
      return notAllowed('GET, POST');
    }
    if (action === undefined) {
      if (method === 'GET') return await load(store, id);
      if (method === 'DELETE') return await remove(store, id, author);
      return notAllowed('GET, DELETE');
    }
    if (action === 'presentation') {
      if (method === 'GET') return await presentation(store, id);
      if (method === 'PUT')
        return await rebuildPresentation(request, store, id, author);
      return notAllowed('GET, PUT');
    }
    if (action === 'versions') {
      if (method !== 'GET') return notAllowed('GET');
      return hash === undefined
        ? await versions(store, id)
        : await version(store, id, hash);
    }
    return method === 'PATCH'
      ? await setArchived(store, id, action === 'archive', author)
      : notAllowed('PATCH');
  } catch (err) {
    if (err instanceof ConflictError) return error(409, err.message);
    // Log what failed, never request bodies or credentials.
    console.error(
      'diagram API error:',
      method,
      url.pathname,
      err instanceof Error ? err.message : err,
    );
    return error(502, 'Storage error');
  }
}

async function list(store: DiagramStore): Promise<Response> {
  const [index, files] = await Promise.all([
    store.readFile(INDEX),
    store.listFiles(),
  ]);
  const names = new Set(files);
  return json(
    200,
    parseIndex(index).map((e) => ({
      ...e,
      hasPresentation: names.has(`${e.id}.html`),
    })),
  );
}

async function save(
  request: Request,
  store: DiagramStore,
  author: Author,
): Promise<Response> {
  if (!isJson(request)) return error(415, 'body must be sent as JSON');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error(400, 'body must be JSON');
  }
  const parsed = parseSaveBody(body);
  if (typeof parsed === 'string') return error(400, parsed);
  const { name, content, diagramId, html } = parsed;

  // Made before committing, so a retried commit keeps the same new id.
  const newId = crypto.randomUUID();
  let savedId: string = newId;
  await store.commit(async (current) => {
    const entries = parseIndex(await current.read(INDEX));
    const savedAt = new Date().toISOString();
    const existing = diagramId
      ? entries.findIndex((e) => e.id === diagramId)
      : -1;
    if (existing >= 0) {
      savedId = diagramId!;
      // Keep everything else (e.g. archived); the old server dropped it.
      entries[existing] = { ...entries[existing], name, savedAt };
    } else {
      savedId = newId;
      entries.push({ id: newId, name, savedAt });
    }
    const changes = [
      { path: `${savedId}.egn`, content: JSON.stringify(content, null, 2) },
      { path: INDEX, content: indexText(entries) },
    ];
    if (html !== undefined)
      changes.push({ path: `${savedId}.html`, content: html });
    return { changes, message: `Save "${name}" - ${savedAt}` };
  }, author);
  return json(201, { id: savedId });
}

async function load(store: DiagramStore, id: string): Promise<Response> {
  const text = await store.readFile(`${id}.egn`);
  if (text === null) return error(404, 'Diagram not found');
  return new Response(text, { status: 200, headers: jsonHeaders() });
}

async function presentation(
  store: DiagramStore,
  id: string,
): Promise<Response> {
  const html = await store.readFile(`${id}.html`);
  if (html === null) return error(404, 'Presentation not found');
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': PRESENTATION_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}

// Writes only the presentation: the diagram, its savedAt and its place in
// the list stay as they are. For diagrams saved without one (the old server
// never committed them), rebuilt in the browser from the saved diagram.
// Only if there is still none: a save in the meantime brought a fresher one
// than this rebuild, which was built from the copy loaded earlier.
async function rebuildPresentation(
  request: Request,
  store: DiagramStore,
  id: string,
  author: Author,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error(400, 'body must be JSON');
  }
  const html =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).html
      : undefined;
  if (typeof html !== 'string' || html.length === 0)
    return error(400, 'html must be non-empty text');

  let found = true;
  await store.commit(async (current) => {
    if (!(await current.exists(`${id}.egn`))) {
      found = false;
      return null;
    }
    found = true;
    if (await current.exists(`${id}.html`)) return null;
    const entries = parseIndex(await current.read(INDEX));
    const name = entries.find((e) => e.id === id)?.name ?? id;
    return {
      changes: [{ path: `${id}.html`, content: html }],
      message: `Rebuild presentation for "${name}" - ${new Date().toISOString()}`,
    };
  }, author);
  return found
    ? new Response(null, { status: 204 })
    : error(404, 'Diagram not found');
}

async function versions(store: DiagramStore, id: string): Promise<Response> {
  const history = await store.history(`${id}.egn`, 100);
  return json(
    200,
    history.map(({ hash, date, message }) => ({ hash, date, message })),
  );
}

async function version(
  store: DiagramStore,
  id: string,
  hash: string,
): Promise<Response> {
  const text = await store.readFile(`${id}.egn`, hash);
  if (text === null) return error(404, 'Version not found');
  return new Response(text, { status: 200, headers: jsonHeaders() });
}

async function remove(
  store: DiagramStore,
  id: string,
  author: Author,
): Promise<Response> {
  let found = true;
  await store.commit(async (current) => {
    if (!(await current.exists(`${id}.egn`))) {
      found = false;
      return null;
    }
    const entries = parseIndex(await current.read(INDEX));
    const name = entries.find((e) => e.id === id)?.name ?? id;
    const changes: { path: string; content: string | null }[] = [
      { path: `${id}.egn`, content: null },
      { path: INDEX, content: indexText(entries.filter((e) => e.id !== id)) },
    ];
    if (await current.exists(`${id}.html`))
      changes.push({ path: `${id}.html`, content: null });
    return {
      changes,
      message: `Delete "${name}" - ${new Date().toISOString()}`,
    };
  }, author);
  return found
    ? new Response(null, { status: 204 })
    : error(404, 'Diagram not found');
}

async function setArchived(
  store: DiagramStore,
  id: string,
  archived: boolean,
  author: Author,
): Promise<Response> {
  let entry: DiagramEntry | undefined;
  await store.commit(async (current) => {
    const entries = parseIndex(await current.read(INDEX));
    entry = entries.find((e) => e.id === id);
    if (!entry) return null;
    entry.archived = archived;
    const verb = archived ? 'Archive' : 'Unarchive';
    return {
      changes: [{ path: INDEX, content: indexText(entries) }],
      message: `${verb} "${entry.name}" - ${new Date().toISOString()}`,
    };
  }, author);
  return entry ? json(200, entry) : error(404, 'Diagram not found');
}

// Only JSON requests may write. A page on another site can send a form or
// text/plain POST without a CORS preflight, with the visitor's Access
// cookie if the browser sends it; a JSON request from another origin needs
// a preflight, which this API never answers with CORS headers.
function isJson(request: Request): boolean {
  const type = request.headers.get('Content-Type') ?? '';
  return type.split(';')[0].trim().toLowerCase() === 'application/json';
}

function parseIndex(text: string | null): DiagramEntry[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as DiagramEntry[]) : [];
  } catch {
    return [];
  }
}

function indexText(entries: DiagramEntry[]): string {
  return JSON.stringify(entries, null, 2);
}

function jsonHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Cache-Control': 'private, no-store',
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: jsonHeaders() });
}

function error(status: number, message: string): Response {
  return json(status, { error: message });
}

function notAllowed(allow: string): Response {
  const res = error(405, 'Method not allowed');
  res.headers.set('Allow', allow);
  return res;
}
