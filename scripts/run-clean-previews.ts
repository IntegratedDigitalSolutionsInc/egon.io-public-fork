// Entry point for `node scripts/run-clean-previews.ts "<open PR numbers>"`: deletes
// the Cloudflare Pages previews of PRs that aren't open any more (see
// scripts/previews.ts). Needs CLOUDFLARE_API_TOKEN with Pages edit; normally
// only clean-previews.yml runs it.
//   node scripts/run-clean-previews.ts "18 19"
//   node scripts/run-clean-previews.ts ""        (no open PRs: delete all previews)

import { cleanPreviews, pagesClient, parseOpenPrs } from "./previews.ts";

try {
  const openPrs = parseOpenPrs(process.argv[2]);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    throw new Error("CLOUDFLARE_API_TOKEN isn't set.");
  }
  const result = await cleanPreviews(pagesClient(token), openPrs);

  console.log(`Open PRs: ${openPrs.length ? openPrs.join(", ") : "none"}`);
  for (const d of result.deleted) {
    console.log(`  deleted ${d.branch || "(no branch)"} ${d.id} (${d.createdOn})`);
  }
  console.log(`Deleted ${result.deleted.length}, kept ${result.kept}.`);
  for (const { deployment, error } of result.failures) {
    console.error(`  could not delete ${deployment.branch} ${deployment.id}: ${error}`);
  }
  if (result.failures.length) {
    process.exitCode = 1;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
