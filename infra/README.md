# infra: egon's Cloudflare setup

Everything about egon on Cloudflare, apart from the uploaded site itself,
is described here in OpenTofu, and changed by changing these files through a
PR. It follows polaris-program's `infra/`, in the same Cloudflare account and
the same state bucket.

| File | What it holds |
|---|---|
| `pages.tf` | The Pages project (`ids-egon`, at https://ids-egon.pages.dev) and the API's settings per environment |
| `access.tf` | The Access app ("Egon") in front of the site and its previews, its policy (IDS Google accounts), and a lookup of the account's Google sign-in |
| `main.tf` | The account, the project's name, the live branch, and each environment's GitHub App ids and diagrams repo |
| `versions.tf` | OpenTofu and provider versions, where the state is kept, and its encryption |

Not in here: the Zero Trust organization and the Google sign-in (account-wide,
managed by polaris-program; only read here), the API tokens, the GitHub App's
private keys (below), the CI roles (`bootstrap/`), and the uploaded site
(the workflows deploy that with wrangler).

## How a change goes live

1. Change the `.tf` files in a PR. `infra.yml` checks formatting, validates,
   plans with read-only credentials, and comments the plan on the PR.
2. Read the plan. "No changes" or exactly what you meant: merge.
3. On merge to `main`, `infra.yml` plans again and applies, in
   the `prod` environment.

Changes to the Pages project's settings only reach the site with its next
deploy (`deploy.yml`, on every merge).

## The GitHub Apps' keys

The API reads and writes diagrams as a GitHub App, one per environment, like
ids-website's previews have their own database and Turnstile keys:

| Environment | App | Installed on |
|---|---|---|
| production | Egon | `olympic-diagrams` only |
| preview | Egon (previews) | `egon-diagrams-preview` only |

So a preview, which runs a PR's pages, can never reach the real diagrams.
Each App's private key is a real secret, and this repo is public, so it is
never in a file here, in the OpenTofu state or in a log. Each is set once,
by hand, as an encrypted Pages secret for its own environment:

```sh
# GitHub hands out PKCS#1 keys; the API wants PKCS#8, so convert on the way in.
openssl pkcs8 -topk8 -nocrypt -in egon.private-key.pem \
  | npx wrangler pages secret put GITHUB_APP_PRIVATE_KEY --project-name=ids-egon --env production
openssl pkcs8 -topk8 -nocrypt -in egon-previews.private-key.pem \
  | npx wrangler pages secret put GITHUB_APP_PRIVATE_KEY --project-name=ids-egon --env preview
```

Then delete the downloaded `.pem` files (or keep them only in the password
manager). `pages.tf` tells OpenTofu to leave these two settings alone, so
applies don't remove them. `deploy.yml` and `preview.yml` refuse to deploy
while their environment's key is missing. To rotate one: make a new key in
that App's settings, run its command, redeploy, then delete the old key on
GitHub.

## Before the first apply

Needed from Jens (or whoever runs IDS's GitHub org and AWS):

- [ ] **Preview repo:** a private, empty repo `egon-diagrams-preview` in the
      org (made-up diagrams only), with a `main` branch.
- [ ] **GitHub Apps:** two, created in the org with `Contents: read and
      write` only: "Egon", installed on `olympic-diagrams` only, and "Egon
      (previews)", installed on `egon-diagrams-preview` only. Put their App
      ids and installation ids in `main.tf`; set their keys as above.
- [ ] **CI roles:** `egon-ci-plan` and `egon-ci-apply`, from `bootstrap/`
      (an admin applies it once; see `bootstrap/README.md`). Their ARNs go in
      the repo variables `AWS_PLAN_ROLE_ARN` and `AWS_APPLY_ROLE_ARN` (not in
      the code: the repo is public, and that keeps the account's id out of
      it).
- [ ] **GitHub settings:** an environment `prod` limited to
      `main`, and these secrets:

| Secret | Where | What |
|---|---|---|
| `TOFU_STATE_PASSPHRASE` | repo | A new passphrase for this state (also in the password manager). **Losing it loses the state** |
| `CLOUDFLARE_INFRA_READ_TOKEN` | repo | Plans on PRs (read only) |
| `CLOUDFLARE_INFRA_TOKEN` | `prod` | Applies |
| `CLOUDFLARE_API_TOKEN` | `prod` | Deploys, previews, cleaning up previews (Account: Cloudflare Pages, Edit) |
| `CLOUDFLARE_ACCOUNT_ID` | `prod` | `2ff524c148350fd8caf62e34cf938633` |

Both infra tokens are account tokens with these permissions (Read for one,
Edit for the other):

- Account: Cloudflare Pages
- Account: Access: Apps and Policies
- Account: Access: Organizations, Identity Providers, and Groups (Read is
  enough for both: egon only reads the organization and the Google sign-in)

Everyone with write access to this repo can read the repo-level secrets
(a workflow on any pushed branch can print them), so those two are only
the read token and the passphrase. Everything that can change Cloudflare
lives in `prod`, which only `main` can use. Fork PRs get no
secrets at all. Actions logs and plan comments are public, like the repo.

The first apply creates the Pages project and the Access app. Then set the
Apps' keys and merge anything (or re-run Deploy) to deploy the site.

Then check once that an apply leaves the keys alone: make a harmless change
here (a comment in `pages.tf`'s settings is not enough; e.g. bump
`compatibility_date`), let it apply, and run `npx wrangler pages secret list
--project-name=ids-egon --env production` (and `--env preview`). Both should
still list `GITHUB_APP_PRIVATE_KEY`. `ignore_changes` is meant to keep them,
but polaris-program has no secret set this way, so it hasn't been tried.

## Running it locally

For trying a change before the PR. Install [mise](https://mise.jdx.dev) (it
installs the OpenTofu version CI uses), then:

```sh
cp infra/.env.example infra/.env   # then fill it in
aws sso login --sso-session ids
mise run infra:init
mise run infra:plan
```

`mise run infra:apply` works too, with apply credentials, but leave applying
to CI unless you are testing something: whatever you apply by hand is
overwritten by the next CI apply if it isn't also on the live branch.
