provider "aws" {
  region = "us-east-1"

  default_tags {
    tags = {
      Project   = "egon"
      ManagedBy = "opentofu/egon-bootstrap"
    }
  }
}

# Unlike ids-website's copy, the account's id isn't written here: this repo
# is public. The roles go in whichever account the admin is signed in to,
# and the state bucket check below stops the plan in any account that
# doesn't hold the bucket.
data "aws_s3_bucket" "state" {
  bucket = "ids-terraform-state"
}

locals {
  # Must match the backend in ../versions.tf. The roles get these exact
  # objects, not egon/*, which would include this stack's own state.
  state_bucket_arn = data.aws_s3_bucket.state.arn
  state_object_arn = "${local.state_bucket_arn}/egon/terraform.tfstate"
  state_lock_arn   = "${local.state_object_arn}.tflock"

  # This repo uses GitHub's default subject claims (`gh api
  # repos/IntegratedDigitalSolutionsInc/egon.io/actions/oidc/customization/sub`
  # says use_default), so the plain repo:ORG/REPO form is right here.
  github_oidc_host = "token.actions.githubusercontent.com"
  github_repo      = "repo:IntegratedDigitalSolutionsInc/egon.io"

  # The names and the /ci/ path are what AWS_PLAN_ROLE_ARN and
  # AWS_APPLY_ROLE_ARN (repo variables, read by infra.yml) point at.
  ci_roles = {
    plan = {
      name        = "egon-ci-plan"
      description = "egon PRs: read the OpenTofu state and take its lock."
      subject     = "${local.github_repo}:pull_request"
      writable    = [local.state_lock_arn]
    }
    apply = {
      name        = "egon-ci-apply"
      description = "egon prod environment: read and write the OpenTofu state."
      subject     = "${local.github_repo}:environment:prod"
      writable    = [local.state_object_arn, local.state_lock_arn]
    }
  }
}

# An account can hold only one provider per URL. ids-website's bootstrap
# created it; egon only uses it. It grants nothing by itself: each role's
# trust policy decides which repo may use it.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://${local.github_oidc_host}"
}

data "aws_iam_policy_document" "ci_trust" {
  for_each = local.ci_roles

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [data.aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Exactly one subject, never a wildcard: the repo is public.
    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:sub"
      values   = [each.value.subject]
    }
  }
}

resource "aws_iam_role" "ci" {
  for_each = local.ci_roles

  name                 = each.value.name
  path                 = "/ci/"
  description          = each.value.description
  assume_role_policy   = data.aws_iam_policy_document.ci_trust[each.key].json
  max_session_duration = 3600
}

# The bucket is in this account, so this is all the access the roles need: its
# policy (aws-core, organization/state-bucket.tf) has no statement for them.
data "aws_iam_policy_document" "ci_state" {
  for_each = local.ci_roles

  # No prefix condition: with one, S3 answers 403 instead of 404 for a missing
  # state object, which breaks the first init.
  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]
  }

  statement {
    sid       = "StateRead"
    actions   = ["s3:GetObject"]
    resources = [local.state_object_arn, local.state_lock_arn]
  }

  statement {
    sid       = each.key == "plan" ? "StateLockOnly" : "StateWrite"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = each.value.writable
  }
}

resource "aws_iam_role_policy" "ci_state" {
  for_each = local.ci_roles

  name   = "opentofu-state"
  role   = aws_iam_role.ci[each.key].id
  policy = data.aws_iam_policy_document.ci_state[each.key].json
}
