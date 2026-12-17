// Cleans up PR previews on Cloudflare Pages. preview.yml deploys every PR
// to the branch "pr-<number>" (https://pr-<number>.ids-egon.pages.dev),
// and Pages keeps every one of those deployments, and its address, until
// they are deleted. Once a PR is merged or closed its previews only take
// up room and keep showing an old copy of the site to anyone who has the
// link.
//
// The rule: delete every preview deployment whose branch isn't "pr-<n>" for
// a PR that is still open. That covers merged and closed PRs, and anything
// deployed by hand to some other branch. Production deployments are never
// touched.
//
// Run by clean-previews.yml (scripts/run-clean-previews.ts), with the open PRs'
// numbers from GitHub.

export const ACCOUNT_ID = "2ff524c148350fd8caf62e34cf938633"; // not a secret
export const PROJECT = "ids-egon"; // infra/main.tf

const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${PROJECT}/deployments`;

// Cloudflare hands deployments back 25 at a time. A safety stop, so a
// misbehaving API can't loop forever.
const PAGE_SIZE = 25;
const MAX_PAGES = 200;

// The parts of a deployment we use.
export interface Deployment {
  id: string;
  environment: string; // "production" or "preview"
  branch: string;
  createdOn: string;
}

// Which deployments to delete. Pure, so the rule is tested on its own.
export function toDelete(deployments: readonly Deployment[], openPrs: readonly number[]): Deployment[] {
  const keep = new Set(openPrs.map((n) => `pr-${n}`));
  return deployments.filter((d) => d.environment === "preview" && !keep.has(d.branch));
}

export interface PagesClient {
  listPreviews(): Promise<Deployment[]>;
  remove(id: string): Promise<void>;
}

// Talks to Cloudflare's Pages API with a token that may edit Pages.
export function pagesClient(token: string, fetch: typeof globalThis.fetch = globalThis.fetch): PagesClient {
  async function call(url: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      errors?: { message?: string }[];
    };
    if (!response.ok || body.success === false) {
      const why = body.errors?.map((e) => e.message).join("; ") || response.statusText;
      // Never the token: only the method, the address and Cloudflare's reason.
      throw new Error(`Cloudflare ${init?.method ?? "GET"} ${url}: ${response.status} ${why}`);
    }
    return body;
  }

  return {
    async listPreviews() {
      // Read everything first; deleting while paging would shift the pages.
      const all: Deployment[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const body = (await call(`${API}?env=preview&per_page=${PAGE_SIZE}&page=${page}`)) as {
          result: {
            id: string;
            environment: string;
            created_on: string;
            deployment_trigger?: { metadata?: { branch?: string } };
          }[];
          result_info?: { total_pages?: number };
        };
        for (const d of body.result) {
          all.push({
            id: d.id,
            environment: d.environment,
            branch: d.deployment_trigger?.metadata?.branch ?? "",
            createdOn: d.created_on,
          });
        }
        if (body.result.length < PAGE_SIZE || page >= (body.result_info?.total_pages ?? page)) {
          return all;
        }
      }
      throw new Error(`Cloudflare kept returning deployments after ${MAX_PAGES} pages; stopped.`);
    },

    async remove(id) {
      // force=true also deletes a branch's latest deployment, which holds
      // the pr-<n> address; without it Cloudflare refuses.
      await call(`${API}/${encodeURIComponent(id)}?force=true`, { method: "DELETE" });
    },
  };
}

export interface CleanResult {
  deleted: Deployment[];
  kept: number;
  failures: { deployment: Deployment; error: string }[];
}

// Deletes what toDelete() picks. Carries on past a failed delete, so one
// stuck deployment doesn't stop the rest, and reports them all.
export async function cleanPreviews(client: PagesClient, openPrs: readonly number[]): Promise<CleanResult> {
  const previews = await client.listPreviews();
  const doomed = toDelete(previews, openPrs);
  const result: CleanResult = { deleted: [], kept: previews.length - doomed.length, failures: [] };
  for (const deployment of doomed) {
    try {
      await client.remove(deployment.id);
      result.deleted.push(deployment);
    } catch (err) {
      result.failures.push({ deployment, error: (err as Error).message });
    }
  }
  return result;
}

// The open PRs' numbers, as clean-previews.yml passes them: one argument,
// space or comma separated, possibly empty (no open PRs). Anything else
// stops the run, because a wrong list would delete open PRs' previews.
export function parseOpenPrs(arg: string | undefined): number[] {
  if (arg === undefined) {
    throw new Error("Give the open PRs' numbers as one argument (\"\" if there are none).");
  }
  const parts = arg.split(/[\s,]+/).filter((p) => p !== "");
  return parts.map((p) => {
    if (!/^[1-9]\d*$/.test(p)) {
      throw new Error(`Not a PR number: ${JSON.stringify(p)}`);
    }
    return Number(p);
  });
}
