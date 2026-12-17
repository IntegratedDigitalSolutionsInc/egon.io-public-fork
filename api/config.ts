// Turns the Pages project's settings (env) into what the API needs: who is
// signed in, and where diagrams are kept. Kept apart from the Function so
// the rules below are tested (test/config.test.ts).
//
// On Cloudflare: Access must be configured (ACCESS_*), and diagrams go to
// GitHub through the App (GITHUB_*, DIAGRAMS_*). Anything missing is a 500:
// never a guess, never open.
//
// Local dev (npm run dev): with no Access settings, a LOCAL_DEV_USER_EMAIL
// from .dev.vars, and a localhost address, requests are signed in as that
// user and diagrams live in memory (or a test repo with STORE=github).
// Access settings always win, so this can't switch on in a deployment.
import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
import { nameFromEmail, verifyAccess } from './access.ts';
import { GitHubAppAuth } from './github-app.ts';
import { GitHubStore } from './github-store.ts';
import type { ApiDeps } from './handler.ts';
import { MemoryStore } from './memory-store.ts';
import type { DiagramStore } from './store.ts';

export interface Env {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
  DIAGRAMS_REPO?: string;
  DIAGRAMS_BRANCH?: string;
  /** Local dev only (.dev.vars). */
  LOCAL_DEV_USER_EMAIL?: string;
  /** Local dev only: "memory" (default) or "github". */
  STORE?: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

// Kept for the life of the Worker: the Access keys (jose caches them), the
// App token cache, and the local dev memory store.
let jwks: { issuer: string; keys: JWTVerifyGetKey } | undefined;
let appAuth: { key: string; auth: GitHubAppAuth } | undefined;
let memoryStore: MemoryStore | undefined;

export function buildDeps(env: Env, request: Request): ApiDeps | Response {
  const accessConfigured = Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
  const localDev =
    !accessConfigured &&
    Boolean(env.LOCAL_DEV_USER_EMAIL) &&
    LOCAL_HOSTS.has(new URL(request.url).hostname);

  if (!accessConfigured && !localDev) {
    return notConfigured('ACCESS_TEAM_DOMAIN, ACCESS_AUD');
  }

  let store: DiagramStore;
  if (localDev && env.STORE !== 'github') {
    memoryStore ??= new MemoryStore();
    store = memoryStore;
  } else {
    const github = githubStore(env);
    if (!github) {
      return notConfigured(
        'GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_INSTALLATION_ID, DIAGRAMS_REPO',
      );
    }
    store = github;
  }

  if (localDev) {
    const email = env.LOCAL_DEV_USER_EMAIL!;
    return {
      store,
      authenticate: async () => ({ name: nameFromEmail(email), email }),
    };
  }

  const issuer = env.ACCESS_TEAM_DOMAIN!.replace(/\/+$/, '');
  if (jwks?.issuer !== issuer) {
    jwks = {
      issuer,
      keys: createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)),
    };
  }
  const keys = jwks.keys;
  return {
    store,
    authenticate: (req) =>
      verifyAccess(req, {
        issuer,
        audience: env.ACCESS_AUD!,
        keys,
        identityName: (token) => identityName(issuer, token),
      }),
  };
}

function githubStore(env: Env): GitHubStore | null {
  const {
    GITHUB_APP_ID,
    GITHUB_APP_PRIVATE_KEY,
    GITHUB_INSTALLATION_ID,
    DIAGRAMS_REPO,
  } = env;
  if (
    !GITHUB_APP_ID ||
    !GITHUB_APP_PRIVATE_KEY ||
    !GITHUB_INSTALLATION_ID ||
    !DIAGRAMS_REPO
  ) {
    return null;
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(DIAGRAMS_REPO)) return null;
  const key = `${GITHUB_APP_ID}/${GITHUB_INSTALLATION_ID}/${DIAGRAMS_REPO}`;
  if (appAuth?.key !== key) {
    appAuth = {
      key,
      auth: new GitHubAppAuth({
        appId: GITHUB_APP_ID,
        privateKey: GITHUB_APP_PRIVATE_KEY,
        installationId: GITHUB_INSTALLATION_ID,
        repo: DIAGRAMS_REPO,
      }),
    };
  }
  const auth = appAuth.auth;
  return new GitHubStore({
    repo: DIAGRAMS_REPO,
    branch: env.DIAGRAMS_BRANCH || 'main',
    token: () => auth.token(),
  });
}

// The signed-in person's display name, from the team domain's get-identity
// (as in polaris-program). Optional: a slow or failed answer means the name
// is made from the email instead.
async function identityName(
  issuer: string,
  token: string,
): Promise<string | undefined> {
  const res = await fetch(`${issuer}/cdn-cgi/access/get-identity`, {
    headers: { Cookie: `CF_Authorization=${token}` },
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) return undefined;
  const identity = (await res.json()) as { name?: unknown };
  return typeof identity.name === 'string'
    ? identity.name.slice(0, 200)
    : undefined;
}

function notConfigured(missing: string): Response {
  return new Response(
    JSON.stringify({ error: `The API isn't configured (${missing})` }),
    {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}
