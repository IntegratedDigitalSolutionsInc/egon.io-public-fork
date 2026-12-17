# infra: egon's Cloudflare setup

Everything about egon on Cloudflare, apart from the uploaded site itself,
is described here in OpenTofu, and changed by changing these files through a
PR. It follows polaris-program's `infra/`, in the same Cloudflare account and
the same state bucket.

| File | What it holds |
|---|---|
| `pages.tf` | The Pages project (`ids-egon`, at https://ids-egon.pages.dev) and the API's settings per environment |
| `access.tf` | The Access app ("Egon") in front of the site and its previews, its policy (IDS Google accounts), and a lookup of the account's Google sign-in |
| `main.tf` | The account, the project's name, the live branch, the GitHub App's ids and the diagrams repo |
| `versions.tf` | OpenTofu and provider versions, where the state is kept, and its encryption |

Not in here: the Zero Trust organization and the Google sign-in (account-wide,
managed by polaris-program; only read here), the API tokens, the GitHub App's
private key (below), and the uploaded site (the workflows deploy that with
wrangler).

## How a change goes live

1. Change the `.tf` files in a PR. `infra.yml` checks formatting, validates,
   plans with read-only credentials, and comments the plan on the PR.
2. Read the plan. "No changes" or exactly what you meant: merge.
3. On merge to `add-server-storage`, `infra.yml` plans again and applies, in
   the `prod` environment.

Changes to the Pages project's settings only reach the site with its next
deploy (`deploy.yml`, on every merge).

## The GitHub App's key

The API writes diagrams to `olympic-diagrams` as a GitHub App. Its private
key is the only real secret, and this repo is public, so it is never in a
file here, in the OpenTofu state or in a log. It is set once, by hand, as an
encrypted Pages secret:

```sh
# GitHub hands out PKCS#1 keys; the API wants PKCS#8, so convert on the way in.
openssl pkcs8 -topk8 -nocrypt -in egon-app.private-key.pem \
  | npx wrangler pages secret put GITHUB_APP_PRIVATE_KEY --project-name=ids-egon --env production
```

Then delete the downloaded `.pem` (or keep it only in the password manager).
`pages.tf` tells OpenTofu to leave this one setting alone, so applies don't
remove it. `deploy.yml` refuses to deploy while it is missing. To rotate it:
make a new key in the App's settings, run the same command, redeploy, then
delete the old key on GitHub.

## Before the first apply

Needed from Jens (or whoever runs IDS's GitHub org and AWS):

- [ ] **Default branch:** make `add-server-storage` the repo's default branch.
      GitHub runs `preview.yml` and `clean-previews.yml` only from the default
      branch, and the `prod` environment only lets that branch in.
- [ ] **GitHub App:** created in the org with `Contents: read and write` only,
      installed on `olympic-diagrams` only. Put its App id and installation id
      in `main.tf`; set its key as above.
- [ ] **State:** a grant on `ids-terraform-state` under `egon/`, OIDC roles
      `egon-ci-plan` (this repo's `pull_request` runs) and `egon-ci-apply`
      (the `prod` environment) in polaris-iam, and SSO profiles for local runs.
      The roles' ARNs go in the repo variables `AWS_PLAN_ROLE_ARN` and
      `AWS_APPLY_ROLE_ARN` (not in the code: the repo is public). Because
      the repo is public, each role must trust only its exact OIDC subject:
      `repo:IntegratedDigitalSolutionsInc/egon.io:pull_request` for plan and
      `repo:IntegratedDigitalSolutionsInc/egon.io:environment:prod` for
      apply, never a wildcard over the org or the repo.
- [ ] **GitHub settings:** an environment `prod` limited to
      `add-server-storage`, and these secrets:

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
lives in `prod`, which only `add-server-storage` can use. Fork PRs get no
secrets at all. Actions logs and plan comments are public, like the repo.

The first apply creates the Pages project and the Access app. Then set the
App's key and merge anything (or re-run Deploy) to deploy the site.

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
