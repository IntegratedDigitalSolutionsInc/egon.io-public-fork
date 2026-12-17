# infra/bootstrap: CI's access to the state

The two AWS roles `infra.yml` signs in with. They reach egon's OpenTofu state
and nothing else: access to Cloudflare comes from the Cloudflare tokens
(`../README.md`). A copy of ids-website's `infra/bootstrap/`, without the
email user.

| Role               | Trusts                                                        | May                                |
| ------------------ | ------------------------------------------------------------- | ---------------------------------- |
| `ci/egon-ci-plan`  | `repo:IntegratedDigitalSolutionsInc/egon.io:pull_request`     | read the state, take its lock      |
| `ci/egon-ci-apply` | `repo:IntegratedDigitalSolutionsInc/egon.io:environment:prod` | read and write the state, and lock |

They go in the account that holds the state bucket (`ids-terraform-state`), so
the bucket's policy needs no statement for them. That is the organization's
management account: don't give these roles anything beyond the state. They
use the GitHub OIDC provider that ids-website's bootstrap created there (an
account holds one per URL).

This repo is public, so the account's id isn't written here, and the roles'
ARNs live in repo variables rather than in `infra.yml`. Each role trusts only
its exact subject, never a wildcard.

An admin applies this by hand, once and after any change here. CI never does,
and its roles can't reach this stack's state (`egon/bootstrap/`), so CI can't
widen its own access.

## Order of operations

1. **GitHub environment.** Create `prod` in this repo's settings and limit it
   to the `main` branch. Do this first: if it doesn't exist, GitHub creates it
   without limits the first time a workflow names it, and any branch could
   then use the apply role.
2. **The roles.**

   ```sh
   aws sso login --sso-session ids
   cd infra/bootstrap
   export AWS_PROFILE=ids   # admin in the account that holds ids-terraform-state
   tofu init
   tofu apply
   ```

   The plan stops if the profile's account doesn't hold the state bucket.

3. **Repo variables.** Set `AWS_PLAN_ROLE_ARN` and `AWS_APPLY_ROLE_ARN` (repo
   settings → Secrets and variables → Actions → Variables) to the
   `ci_role_arns` output's `plan` and `apply`.
4. **Check.** Re-run the Infra workflow on a PR that touches `infra/`. "Sign
   in to AWS" tests the trust, "Init" the access to the bucket.

If the repo is ever renamed or transferred, its subject changes, and sign-in
fails until `github_repo` in `main.tf` is updated.
