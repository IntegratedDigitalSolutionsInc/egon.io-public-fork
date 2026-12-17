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

  # The branch whose deploys are the live site. Jens's work, and every PR,
  # goes to add-server-storage; main only mirrors upstream (WPS/egon.io).
  # The workflows name the same branch: change them together.
  production_branch = "add-server-storage"

  # Where the API keeps diagrams (api/github-store.ts), through the GitHub
  # App. Not secrets: the App's id and installation id only work with its
  # private key, which isn't here (see pages.tf).
  # TODO(Jens): fill in once the App is created and installed on the repo.
  github_app_id          = ""
  github_installation_id = ""
  diagrams_repo          = "IntegratedDigitalSolutionsInc/olympic-diagrams"
  diagrams_branch        = "main"
}
