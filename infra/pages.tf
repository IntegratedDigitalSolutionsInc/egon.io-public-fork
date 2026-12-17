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

  # Where diagrams are kept. Production only: see the preview config below.
  github_env_vars = {
    GITHUB_APP_ID          = { type = "plain_text", value = local.github_app_id }
    GITHUB_INSTALLATION_ID = { type = "plain_text", value = local.github_installation_id }
    DIAGRAMS_REPO          = { type = "plain_text", value = local.diagrams_repo }
    DIAGRAMS_BRANCH        = { type = "plain_text", value = local.diagrams_branch }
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
      env_vars                  = merge(local.access_env_vars, local.github_env_vars)
      # The App's private key, GITHUB_APP_PRIVATE_KEY, is a secret set by
      # hand with wrangler (infra/README.md "The GitHub App's key"). It is
      # not in this code, the repo or the state: ignore_changes below keeps
      # OpenTofu from removing it because it isn't listed here.
    }
    # PR previews (preview.yml) are behind the same Access app, so they get
    # the same Access settings. They get no GitHub settings, so they can
    # never write to the real diagrams: their diagram API answers 500
    # "not configured", and only the pages themselves can be reviewed.
    preview = {
      compatibility_date        = "2026-10-30"
      build_image_major_version = 3
      fail_open                 = true
      env_vars                  = local.access_env_vars
    }
  }

  lifecycle {
    ignore_changes = [
      deployment_configs.production.env_vars["GITHUB_APP_PRIVATE_KEY"],
    ]

    # Until the App exists, applying would deploy an API that can't reach
    # GitHub. Stop at the plan instead.
    precondition {
      condition     = local.github_app_id != "" && local.github_installation_id != ""
      error_message = "Fill in github_app_id and github_installation_id in main.tf (from the GitHub App's settings) first."
    }
  }
}
