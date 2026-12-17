# Cloudflare Access: nobody reaches the site or its API without signing in
# with an IDS Google account. The API checks Access's token again on every
# request (api/access.ts), so a request that skips Access gets a 401.

# The Zero Trust organization is account-wide, so it is only read here: its
# auth domain is the issuer of the tokens the API checks.
data "cloudflare_zero_trust_organization" "this" {
  account_id = local.account_id
}

# The account's Google sign-in, shared with polaris-program, whose state
# manages it: only read here, never created or changed. It uses the same
# Google client as egon's old Apache sign-in. The id is polaris-program's
# (its infra/imports.tf); not a secret.
data "cloudflare_zero_trust_access_identity_provider" "google" {
  account_id           = local.account_id
  identity_provider_id = "7653dbaa-140a-474b-a393-23aac4533ae1"
}

resource "cloudflare_zero_trust_access_application" "egon" {
  account_id = local.account_id
  name       = "Egon"
  type       = "self_hosted"
  domain     = "${local.project}.pages.dev"

  # The previews (pr-<n>.ids-egon.pages.dev) must be in this same app: the
  # API only accepts this app's tokens. The custom domain joins this list
  # once integrated-digital.com is a Cloudflare zone (Phase 3).
  destinations = [
    { type = "public", uri = "${local.project}.pages.dev" },
    { type = "public", uri = "*.${local.project}.pages.dev" },
  ]

  allowed_idps              = [data.cloudflare_zero_trust_access_identity_provider.google.id]
  auto_redirect_to_identity = true # Google is the only way in: skip the chooser

  policies = [
    { id = cloudflare_zero_trust_access_policy.ids.id, precedence = 1 },
  ]

  # How long a sign-in lasts before Access asks again: 30 days, the most
  # Access allows, as in polaris-program. An expiry mid-edit is handled by
  # the app (PLRS-61), but this makes it rare.
  session_duration      = "720h"
  app_launcher_visible  = true
  enable_binding_cookie = false
  # Page scripts can't read the sign-in cookie, so code on a PR preview
  # (same app, same token audience) can't take a visitor's token to the live
  # API. Nothing in the app reads it: the API gets the token in a header.
  http_only_cookie_attribute = true
  # Sent when following a link here, but not with a POST from another site
  # (pr-<n>.ids-egon.pages.dev counts as another site: pages.dev is a public
  # suffix). The API also takes only JSON writes (api/handler.ts).
  same_site_cookie_attribute = "lax"
  options_preflight_bypass   = false
}

resource "cloudflare_zero_trust_access_policy" "ids" {
  account_id = local.account_id
  name       = "Egon: IDS accounts"
  decision   = "allow"

  # Google proves the person controls the address, so a domain rule is safe.
  include = [
    { email_domain = { domain = "integrated-digital.com" } },
  ]

  # Set by the dashboard on every policy; only matters for RDP apps. Kept so
  # the plan doesn't fight it (as in polaris-program).
  connection_rules = { rdp = {} }
}
