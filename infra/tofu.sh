#!/usr/bin/env bash
# Runs tofu in infra/ with infra/.env loaded, if there is one. The mise
# tasks (mise run infra:plan, ...) call this; it also works without mise.
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f .env ]]; then
  set -a
  # shellcheck source=/dev/null
  source .env
  set +a
fi
exec tofu "$@"
