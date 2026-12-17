# Reads CLOUDFLARE_API_TOKEN from the environment. CI uses a read-only token
# to plan and an edit token, only in the prod environment, to apply.
provider "cloudflare" {}

locals {
  # Not a secret: it appears in dashboard URLs. The IDS account, shared with
  # polaris-program.
  account_id = "2ff524c148350fd8caf62e34cf938633"

  # The site is at https://ids-egon.pages.dev. "egon" was the first choice,
  # but egon.pages.dev already belongs to someone else, and a Pages
  # project's address comes from its name.
  project = "ids-egon"

  # The branch whose deploys are the live site. It no longer mirrors
  # upstream (WPS/egon.io): IDS's work goes here, and nothing goes back.
  # The workflows name the same branch: change them together.
  production_branch = "main"

  # Where the API keeps diagrams (api/github-store.ts), through a GitHub App,
  # per environment. Like ids-website's previews (their own database and
  # Turnstile keys), previews have their own App, installed only on their
  # own repo: a preview can never reach the real diagrams. Not secrets: an
  # App's id and installation id only work with its private key, which isn't
  # here (see pages.tf).
  # TODO(Jens): fill in once the Apps are created and installed.
  diagram_stores = {
    production = {
      github_app_id          = ""
      github_installation_id = ""
      diagrams_repo          = "IntegratedDigitalSolutionsInc/olympic-diagrams"
      diagrams_branch        = "main"
    }
    preview = {
      github_app_id          = ""
      github_installation_id = ""
      diagrams_repo          = "IntegratedDigitalSolutionsInc/egon-diagrams-preview"
      diagrams_branch        = "main"
    }
  }
}
