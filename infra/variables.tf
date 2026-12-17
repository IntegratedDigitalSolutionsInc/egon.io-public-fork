variable "state_passphrase" {
  description = "Encrypts the state and saved plans (at least 16 characters). Losing it loses the state: keep it in the password manager as well as in GitHub."
  type        = string
  sensitive   = true
}
