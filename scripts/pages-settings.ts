// Before a deploy: does the Pages project have the settings the API needs
// (api/config.ts)? Without them every /api request of the new deployment
// answers 500, so the deploy workflows stop instead of replacing a working
// site with a broken one. A deployment keeps the settings the project had
// when it was made, so fixing them later doesn't fix a deployment already
// made without them. Copied from polaris-program.
//
//   node scripts/pages-settings.ts production     (or preview)
//
// Needs CLOUDFLARE_API_TOKEN with Pages read (the deploy token has it).

import { ACCOUNT_ID, PROJECT } from './previews.ts';

export type PagesEnv = 'production' | 'preview';

// Both environments need everything: Access (infra/pages.tf), a GitHub App
// (infra/pages.tf) and its key (set by hand with wrangler, see
// infra/README.md). Previews have their own App and diagrams repo, so they
// never reach the real diagrams.
const API_SETTINGS = [
  'ACCESS_AUD',
  'ACCESS_TEAM_DOMAIN',
  'GITHUB_APP_ID',
  'GITHUB_INSTALLATION_ID',
  'DIAGRAMS_REPO',
  'GITHUB_APP_PRIVATE_KEY',
] as const;

export const REQUIRED: Record<PagesEnv, readonly string[]> = {
  production: API_SETTINGS,
  preview: API_SETTINGS,
};

interface EnvVar {
  type?: string;
  value?: string;
}

export interface Project {
  deployment_configs?: Partial<
    Record<PagesEnv, { env_vars?: Record<string, EnvVar | null> | null }>
  >;
}

// The required settings that are missing or empty for one environment.
// Cloudflare never returns a secret's value, so a secret_text setting
// counts as present.
export function missingSettings(project: Project, env: PagesEnv): string[] {
  const vars = project.deployment_configs?.[env]?.env_vars ?? {};
  return REQUIRED[env].filter((name) => {
    const v = vars[name];
    if (!v) return true;
    if (v.type === 'secret_text') return false;
    return !v.value?.trim();
  });
}

export async function fetchProject(
  token: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<Project> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${PROJECT}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await response.json().catch(() => ({}))) as {
    success?: boolean;
    errors?: { message?: string }[];
    result?: Project;
  };
  if (!response.ok || body.success === false || !body.result) {
    const why =
      body.errors?.map((e) => e.message).join('; ') || response.statusText;
    throw new Error(`Cloudflare GET ${url}: ${response.status} ${why}`); // never the token
  }
  return body.result;
}

export function parseEnv(arg: string | undefined): PagesEnv {
  if (arg === 'production' || arg === 'preview') return arg;
  throw new Error(
    `Say which environment to check: production or preview (got ${JSON.stringify(arg)}).`,
  );
}

// Run as a script (not when the tests import it).
if (process.argv[1]?.endsWith('pages-settings.ts')) {
  try {
    const env = parseEnv(process.argv[2]);
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!token) throw new Error("CLOUDFLARE_API_TOKEN isn't set.");
    const missing = missingSettings(await fetchProject(token), env);
    if (missing.length) {
      console.error(
        `The Pages project's ${env} settings lack ${missing.join(', ')}, so this deploy's API would answer 500. ` +
          'Not deploying. They come from infra/pages.tf (check the last Infra run), except ' +
          'GITHUB_APP_PRIVATE_KEY, which is set by hand (infra/README.md).',
      );
      process.exitCode = 1;
    } else {
      console.log(`${env}: ${REQUIRED[env].join(', ')} are set.`);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
