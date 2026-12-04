#!/usr/bin/env bash
# Configure npm trusted publishing (OIDC) for this package.
#
# Requirements:
#   - npm with `npm trust` and `--allow-publish` (11.21.3+); older npm is
#     detected and the script falls back to `npx npm@11.21.3`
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

# npm 11.12.1 sends no permission flag and the registry rejects it with a
# bare 400. 11.21.3+ adds --allow-publish; fall back to npx when the local
# npm is older.
trust=(npm trust)
if ! npm trust github --help 2>&1 | grep -q -- '--allow-publish'; then
  say "local npm lacks --allow-publish; using npx npm@11.21.3"
  trust=(npx -y npm@11.21.3 trust)
fi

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

verify_trust() {
  local listing
  if ! command -v jq >/dev/null 2>&1; then
    say "ERROR: jq is required to verify the trusted publisher safely."
    return 1
  fi
  if ! listing="$("${trust[@]}" list "$PACKAGE" --json "${otp_args[@]}" 2>&1)"; then
    printf '%s\n' "$listing" >&2
    if grep -q 'EOTP' <<<"$listing"; then
      say ""
      say "npm requires a one-time password to read trusted publishers."
      say "Re-run with a fresh code:"
      say "  NPM_OTP=123456 $0"
      return 2
    fi
    return 1
  fi
  printf '%s\n' "$listing"
  # `npm trust list --json` prints one JSON object per publisher (values from
  # bodyToOptions: id, type, file, repository, environment). Slurp them and
  # compare exact fields; substring matching would accept a lookalike repo.
  if ! jq -s -e --arg repo "$REPO" --arg file "$WORKFLOW" '
    (if length == 1 and (.[0] | type) == "array" then .[0] else . end)
    | any(.[];
        .type == "github"
        and .repository == $repo
        and .file == $file
        and ((.environment // "") == "")
        and (((.permissions // []) | index("createPackage")) != null)
      )
  ' <<<"$listing" >/dev/null; then
    say ""
    say "ERROR: the existing trusted publisher does not exactly match this repository/workflow."
    say "Expected type=github, repository=$REPO, file=$WORKFLOW, no environment."
    say "Revoke the wrong one with: npm trust revoke $PACKAGE --id=<id>"
    return 1
  fi
  say "trusted publisher exactly matches $REPO / $WORKFLOW"
}

say "configuring trusted publisher..."
set +e
output="$("${trust[@]}" github "$PACKAGE" --file "$WORKFLOW" --repo "$REPO" --allow-publish --yes "${otp_args[@]}" 2>&1)"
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
  if ! grep -qiE 'already exists|already configured|conflict' <<<"$output"; then
    exit "$code"
  fi
  say "a trusted publisher already exists; checking that it matches"
fi

# Never treat a pre-existing relationship as success without checking its
# repository and workflow: npm allows only one trusted publisher per package.
set +e
verify_trust
verify_code=$?
set -e
if [[ $verify_code -ne 0 ]]; then
  exit "$verify_code"
fi
