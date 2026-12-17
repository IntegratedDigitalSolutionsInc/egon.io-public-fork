// The preview cleanup's rule (which deployments go) and its Cloudflare
// client, against a fake Cloudflare: nothing here talks to the network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPreviews, pagesClient, parseOpenPrs, toDelete, type Deployment, type PagesClient } from "./previews.ts";

function dep(id: string, branch: string, environment = "preview"): Deployment {
  return { id, branch, environment, createdOn: "2026-11-16T00:00:00Z" };
}

// ── The rule ──────────────────────────────────────────────────────────────
test("keeps open PRs' previews, deletes the rest", () => {
  const all = [dep("a", "pr-18"), dep("b", "pr-17"), dep("c", "pr-18"), dep("d", "pr-14"), dep("e", "pr-19")];
  assert.deepEqual(toDelete(all, [18, 19]).map((d) => d.id), ["b", "d"]);
});

test("deletes previews of branches that aren't PR previews", () => {
  assert.deepEqual(toDelete([dep("a", "add-middleware"), dep("b", "")], [18]).map((d) => d.id), ["a", "b"]);
});

test("never deletes production, even with no open PRs", () => {
  assert.deepEqual(toDelete([dep("p", "main", "production"), dep("a", "pr-1")], []).map((d) => d.id), ["a"]);
});

test("pr-1 being open doesn't keep pr-10 or pr-1x", () => {
  assert.deepEqual(toDelete([dep("a", "pr-10"), dep("b", "pr-1x"), dep("c", "pr-1")], [1]).map((d) => d.id), ["a", "b"]);
});

// ── The open PR list ──────────────────────────────────────────────────────
test("open PRs: spaces, commas, newlines, or none", () => {
  assert.deepEqual(parseOpenPrs("18 19"), [18, 19]);
  assert.deepEqual(parseOpenPrs("18,19\n20"), [18, 19, 20]);
  assert.deepEqual(parseOpenPrs(""), []);
});

test("open PRs: a missing or garbled list stops the run", () => {
  assert.throws(() => parseOpenPrs(undefined));
  assert.throws(() => parseOpenPrs("18 abc"));
  assert.throws(() => parseOpenPrs("0"));
  assert.throws(() => parseOpenPrs("-1"));
});

// ── Deleting ──────────────────────────────────────────────────────────────
test("one failed delete doesn't stop the others, and is reported", async () => {
  const removed: string[] = [];
  const client: PagesClient = {
    listPreviews: async () => [dep("a", "pr-1"), dep("b", "pr-2"), dep("c", "pr-3"), dep("d", "pr-4")],
    remove: async (id) => {
      if (id === "b") throw new Error("nope");
      removed.push(id);
    },
  };
  const result = await cleanPreviews(client, [4]);
  assert.deepEqual(removed, ["a", "c"]);
  assert.deepEqual(result.deleted.map((d) => d.id), ["a", "c"]);
  assert.equal(result.kept, 1);
  assert.deepEqual(result.failures.map((f) => [f.deployment.id, f.error]), [["b", "nope"]]);
});

// ── The Cloudflare client ─────────────────────────────────────────────────
// A fake Cloudflare that serves `total` preview deployments, 25 a page,
// and records every request.
function fakeCloudflare(total: number, status = 200) {
  const requests: { method: string; url: string; auth: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, url: String(url), auth: new Headers(init?.headers).get("Authorization") });
    if (status !== 200) {
      return Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status });
    }
    if (method === "DELETE") {
      return Response.json({ success: true, result: null });
    }
    const page = Number(url.searchParams.get("page"));
    const ids = Array.from({ length: total }, (_, i) => i).slice((page - 1) * 25, page * 25);
    return Response.json({
      success: true,
      result: ids.map((i) => ({
        id: `d${i}`,
        environment: "preview",
        created_on: "2026-11-16T00:00:00Z",
        deployment_trigger: { metadata: { branch: `pr-${i}` } },
      })),
      result_info: { page, per_page: 25, total_count: total, total_pages: Math.ceil(total / 25) },
    });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

test("lists every page of previews, with the token", async () => {
  const cf = fakeCloudflare(32);
  const previews = await pagesClient("secret-token", cf.fetch).listPreviews();
  assert.equal(previews.length, 32);
  assert.deepEqual(previews[31], dep("d31", "pr-31"));
  assert.equal(cf.requests.length, 2);
  assert.ok(cf.requests.every((r) => r.auth === "Bearer secret-token" && r.url.includes("env=preview")));
});

test("deletes with force, so a branch's latest deployment goes too", async () => {
  const cf = fakeCloudflare(0);
  await pagesClient("t", cf.fetch).remove("abc");
  assert.equal(cf.requests[0].method, "DELETE");
  assert.match(cf.requests[0].url, /\/pages\/projects\/ids-egon\/deployments\/abc\?force=true$/);
});

test("a Cloudflare error says why, without the token", async () => {
  const cf = fakeCloudflare(0, 403);
  await assert.rejects(pagesClient("secret-token", cf.fetch).listPreviews(), (err: Error) => {
    assert.match(err.message, /403 Authentication error/);
    assert.ok(!err.message.includes("secret-token"));
    return true;
  });
});
