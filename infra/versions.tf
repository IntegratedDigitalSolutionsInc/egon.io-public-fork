# Egon's Cloudflare setup: the Pages project and its settings, and the
# Access app in front of it. Changing anything here changes the live site;
# see infra/README.md for how changes are planned (on a PR) and applied (on
# merge). Copied from polaris-program's infra/, which works the same way.
terraform {
  required_version = "~> 1.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.29.0" # pinned exactly, as in polaris-program: v5 minor releases have changed plans
    }
  }

  # The same bucket as polaris-program and polaris-iam, under egon/.
  # Credentials come from the environment: an SSO profile locally, the
  # egon-ci-* roles in CI. TODO(Jens): the roles and the grant on egon/*
  # are set up in polaris-iam, which we can't see.
  backend "s3" {
    bucket       = "ids-terraform-state"
    key          = "egon/terraform.tfstate"
    region       = "us-east-1" # the bucket's region
    encrypt      = true
    use_lockfile = true
  }

  # OpenTofu encrypts the state (and saved plans) before it leaves the
  # machine. The passphrase is TF_VAR_state_passphrase: the GitHub secret
  # TOFU_STATE_PASSPHRASE in CI, infra/.env locally.
  encryption {
    key_provider "pbkdf2" "passphrase" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "passphrase" {
      keys = key_provider.pbkdf2.passphrase
    }
    state {
      method   = method.aes_gcm.passphrase
      enforced = true
    }
    plan {
      method   = method.aes_gcm.passphrase
      enforced = true
    }
  }
}
