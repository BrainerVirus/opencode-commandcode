#!/usr/bin/env bash
# Configure npm trusted publishing (OIDC) for this package.
#
# Requirements:
#   - npm >= 11.12 (the `npm trust` command)
#   - a logged-in npm CLI (`npm login`)
#   - gh authenticated with repo access
#
# npm requires a one-time password for account changes. Either let npm print
# the browser URL and approve it, or pass a fresh 6-digit code:
#
#   NPM_OTP=123456 ./scripts/setup-npm-trusted-publishing.sh
#
# The script is idempotent: an existing trusted publisher for the same
# repository and workflow is reported instead of duplicated.
set -euo pipefail

PACKAGE="${PACKAGE:-@brainervirus/opencode-commandcode}"
REPO="${REPO:-BrainerVirus/opencode-commandcode}"
WORKFLOW="${WORKFLOW:-release.yml}"

otp_args=()
if [[ -n "${NPM_OTP:-}" ]]; then
  otp_args=(--otp "$NPM_OTP")
fi

say() { printf '%s\n' "$*"; }

say "npm user: $(npm whoami)"
say "package:  $PACKAGE"
say "repo:     $REPO"
say "workflow: .github/workflows/$WORKFLOW"

# @semantic-release/github opens its failure issue with this label. Without
# it the release failure notification itself fails with a 422.
if gh label list --limit 100 --json name --jq '.[].name' | grep -qx 'semantic-release'; then
  say "semantic-release label already exists"
else
  say "creating semantic-release label"
  gh label create semantic-release --color B60205 --description "semantic-release failure"
fi

say "configuring trusted publisher..."
set +e
output="$(npm trust github "$PACKAGE" --file "$WORKFLOW" --repo "$REPO" --yes "${otp_args[@]}" 2>&1)"
code=$?
set -e
printf '%s\n' "$output"

if [[ $code -ne 0 ]]; then
  if grep -q 'EOTP' <<<"$output"; then
    say ""
    say "npm requires a one-time password for this account change."
    say "Open the URL above, or re-run with a fresh code:"
    say "  NPM_OTP=123456 $0"
    exit 2
  fi
  if grep -qiE 'already exists|already configured|conflict' <<<"$output"; then
    say "trusted publisher already configured"
  else
    exit "$code"
  fi
fi

say "current trusted publishers:"
npm trust list "$PACKAGE" "${otp_args[@]}"
