# The AWS roles that let this repo's Infra workflow reach the OpenTofu state.
# Applied by hand by an admin of the account that holds the state bucket,
# never by CI: CI must not be able to change its own permissions. See
# README.md. Copied from ids-website's infra/bootstrap/.
terraform {
  required_version = "~> 1.13"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }

  # Next to the site's own state, but under a key the CI roles have no access
  # to. No client-side encryption, unlike ../versions.tf: nothing in here is
  # secret.
  backend "s3" {
    bucket       = "ids-terraform-state" # same account as the roles
    key          = "egon/bootstrap/terraform.tfstate"
    region       = "us-east-1" # the bucket's region
    encrypt      = true
    use_lockfile = true
  }
}
