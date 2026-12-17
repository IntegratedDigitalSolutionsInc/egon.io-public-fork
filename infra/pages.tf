# The site: a Pages project that the workflows upload to with wrangler (no
# Git connection, so no build settings here), and the settings its API
# (functions/, api/config.ts) reads. Settings take effect on the next
# deploy.

locals {
  # What api/config.ts needs to check a visitor's Access token: which
  # Access app it must be for, and who signs it. Not secrets.
  access_env_vars = {
    ACCESS_AUD = {
      type  = "plain_text"
      value = cloudflare_zero_trust_access_application.egon.aud
    }
    ACCESS_TEAM_DOMAIN = {
      type  = "plain_text"
      value = "https://${data.cloudflare_zero_trust_organization.this.auth_domain}"
    }
  }

  # Where each environment keeps diagrams (main.tf).
  github_env_vars = {
    for env, s in local.diagram_stores : env => {
      GITHUB_APP_ID          = { type = "plain_text", value = s.github_app_id }
      GITHUB_INSTALLATION_ID = { type = "plain_text", value = s.github_installation_id }
      DIAGRAMS_REPO          = { type = "plain_text", value = s.diagrams_repo }
      DIAGRAMS_BRANCH        = { type = "plain_text", value = s.diagrams_branch }
    }
  }
}

resource "cloudflare_pages_project" "egon" {
  account_id        = local.account_id
  name              = local.project
  production_branch = local.production_branch

  deployment_configs = {
    production = {
      compatibility_date        = "2026-10-30" # the same as npm run dev
      build_image_major_version = 3
      fail_open                 = true
      env_vars                  = merge(local.access_env_vars, local.github_env_vars.production)
      # Each App's private key, GITHUB_APP_PRIVATE_KEY, is a secret set by
      # hand with wrangler (infra/README.md "The GitHub Apps' keys"). It is
      # not in this code, the repo or the state: ignore_changes below keeps
      # OpenTofu from removing it because it isn't listed here.
    }
    # PR previews (preview.yml) are behind the same Access app, so they get
    # the same Access settings, and their own App and diagrams repo
    # (main.tf), so saving and loading can be tried without touching the
    # real diagrams.
    preview = {
      compatibility_date        = "2026-10-30"
      build_image_major_version = 3
      fail_open                 = true
      env_vars                  = merge(local.access_env_vars, local.github_env_vars.preview)
    }
  }

  lifecycle {
    ignore_changes = [
      deployment_configs.production.env_vars["GITHUB_APP_PRIVATE_KEY"],
      deployment_configs.preview.env_vars["GITHUB_APP_PRIVATE_KEY"],
    ]

    # Until the Apps exist, applying would deploy an API that can't reach
    # GitHub. Stop at the plan instead.
    precondition {
      condition = alltrue([
        for s in values(local.diagram_stores) :
        s.github_app_id != "" && s.github_installation_id != ""
      ])
      error_message = "Fill in both Apps' github_app_id and github_installation_id in main.tf (from each GitHub App's settings) first."
    }
  }
}
