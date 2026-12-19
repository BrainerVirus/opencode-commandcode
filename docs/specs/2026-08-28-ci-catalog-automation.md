# CI Catalog Automation — Zero Local Command Code

Status: shipped (updated 2026-09-28)

The scheduled job also refreshes provider availability and endpoint metadata
when the CLI bundle version is unchanged. The implementation phases and plan
decomposition below are retained as historical rollout notes.

## Goal

Keep the OpenCode Command Code plugin working without requiring a locally installed `command-code` CLI. CI watches upstream releases, syncs the model catalog into the repo, publishes npm patch releases automatically, and opens a GitHub issue when automation cannot recover.

User intervention is only needed when extraction logic itself must change (e.g. bundle format drift), not for routine catalog updates.

## Non-Goals

- Runtime fetch of catalog from GitHub. Delivery is the installed plugin artifact (npm package or git/`file://` checkout), not a live HTTP manifest.
- Fuzzy matching or heuristic catalog repair in CI.
- Auto-fixing broken extraction anchors in CI (that requires human code changes).

## Design Summary

```
command-code npm publish
        │
        ▼
  GitHub Actions (cron + manual)
        │
        ├─ download tarball (integrity verified)
        ├─ extract model catalog (required, literal parser, no eval)
        ├─ filter to callable provider-API ids (below floor = broken)
        ├─ fill costs (official docs → free SKUs → models.dev → placeholder)
        ├─ write models.json + _version.txt + manifest.json
        │
        ├─ SUCCESS ──► close catalog-break issues; open fix(catalog) PR if changed ──► auto-merge after checks ──► semantic-release npm publish + GitHub Release
        │
        └─ MODEL FAIL ──► open/update issue (catalog-break) ──► fail workflow
             COST GAPS only ──► degraded manifest ──► still release (patch)
```

## Repo Artifacts

### `models.json` (existing)

Bundled catalog shipped with the plugin. Default runtime source. Local `command-code` is not required.

### `manifest.json` (new, committed)

Human- and CI-readable metadata about the bundled catalog. Shipped with the plugin; not fetched from GitHub at runtime.

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-08-28T17:00:00.000Z",
  "pluginVersion": "0.4.2",
  "commandCodeVersion": "1.38.0",
  "commandCodeTarball": "https://registry.npmjs.org/command-code/-/command-code-1.38.0.tgz",
  "modelCount": 65,
  "reasoningModelCount": 18,
  "extraction": {
    "modelCatalog": "ok",
    "costCatalog": "docs",
    "costCatalogError": null
  },
  "costSources": {
    "cli": 40,
    "officialDocs": 25,
    "thirdParty": 0,
    "free": 0,
    "fallback": 0,
    "unmatched": 0
  },
  "status": "healthy"
}
```

Write order: `scripts/sync-models.ts` writes `models.json`, `_version.txt`, then `manifest.json` with the current `package.json` version. Semantic-release rewrites `manifest.pluginVersion` from `nextRelease.version` in its prepare phase before packing. Do not store `gitCommit` in the file (unknown until after commit; put SHA on the GitHub Release instead).

`status` rules:
- `healthy`: model catalog ok **and** every model has a sourced price (`officialDocs`, `thirdParty` / models.dev, or `free`). `unmatched` = 0
- `degraded`: model catalog ok, but at least one model still has the unmatched placeholder `{ input: 0.5, output: 2 }`
- `broken`: model catalog extraction failed

`extraction.costCatalog` is the **best** source that contributed (`docs` | `thirdParty` | `free` | `fallback` | `missing`; `cli` remains in schema v1 for historical manifests). CLI bundle cost extraction was removed because the current Command Code CLI bundle carries no cost rows.

Status values:

| status | Meaning | CI action |
|---|---|---|
| `healthy` | models ok; costs from official docs, models.dev, and/or free SKUs | release |
| `degraded` | models ok; some costs have no listed source | release + note which models fell through |
| `broken` | model catalog extraction failed | no release, open issue |

### `_version.txt` (existing)

Tracks bundled `command-code` version. CI keeps in sync with `manifest.json`.

## Cost Enrichment Policy

Costs are resolved **in CI / `bun run sync`**, then written into `models.json`. OpenCode startup never fetches prices.

Waterfall, per model, first hit wins. Later steps only fill models still missing costs.

1. **Official Command Code docs** (required attempt when prices are missing):
   - Preferred parse target: [https://commandcode.ai/models](https://commandcode.ai/models) (per-model table: Input/M, Output/M, Cache read, Cache write).
   - Fallback page: [https://commandcode.ai/docs/resources/pricing-limits](https://commandcode.ai/docs/resources/pricing-limits) if `/models` fetch or parse fails.
   - Store the **current billed** per-1M USD rates shown on the page (deal-adjusted when the page shows an effective price). Do not invent deal math.
2. **Free SKUs** — catalog id/name matching `\bfree\b` or id ending `-free` → `{ input: 0, output: 0 }`. Runs **before** models.dev so Command Code free SKUs stay $0 even when models.dev lists a paid twin (e.g. Tencent Hy3).
3. **models.dev** — `GET https://models.dev/api.json` for remaining **paid** gaps. Exact id (case-insensitive), then last path segment as id, then exact display name. Reference prices, not Command Code billed rates. Do not apply to free SKUs.
4. **Unmatched placeholder** `{ input: 0.5, output: 2 }` — last resort so the catalog still ships. These are the only models that mark the catalog `degraded`.

Match docs/API rows to catalog models with **exact** id (case-insensitive) then **exact** display name (case-insensitive). models.dev also tries the last `/` segment of the catalog id as an exact id. No fuzzy matching. Unmatched models go to the next step.

Never fail the sync because costs are incomplete. Model catalog remains the hard requirement.

## CI Workflows

### 1. `catalog-sync.yml` (primary)

Triggers:
- cron: every 6 hours (`0 */6 * * *`)
- `workflow_dispatch` with optional `force=true` (force extraction, including for an unpublished plugin version)

Out of scope: `repository_dispatch` watchers.

Steps:
1. Read npm `command-code@latest` version.
2. If `commandCodeVersion` is unchanged, a published plugin still refreshes the API inventory and metadata on every scheduled run. This catches availability and `supported_endpoints` changes that can ship independently of the CLI bundle. If the current plugin version is unpublished and the CLI bundle is unchanged, wait for the release job (`release.yml`) instead of opening a catalog PR. `force=true` re-extracts in either case.
3. Download tarball (reuse logic from `scripts/sync-models.ts --remote`).
4. Extract models (required), filter to the provider-API callable ids, then run the **cost waterfall**:
   - model catalog fail, availability request fail, unparseable official pricing page, or filtered count below floor → status `broken`, no artifact writes, no PR.
   - CLI costs no longer exist in the bundle; fill gaps from official docs, then free SKUs ($0), then models.dev, then unmatched placeholder.
   - Record `costSources` on the manifest. `degraded` only if any model is still unmatched.
5. Sanity floor: `modelCount >= max(20, floor(lastSuccessfulModelCount * 0.5))`. `lastSuccessfulModelCount` is `modelCount` from the last committed manifest with `status` `healthy` or `degraded`. Fail as `broken` if below. If no prior manifest, use `20`.
6. Write `models.json`, `_version.txt`, `manifest.json` (semantic-release owns `package.json` versions).
7. CI on the opened PR runs unit tests (including the 1.38 costless fixture).
8. If the extractor fails: report the incident with the extractor's stderr, then fail the job.
9. If extraction succeeds: resolve open catalog-break issues, even if the catalog did not change. A run that skips extraction does not resolve anything.
10. If generated catalog files changed: commit to `chore/catalog-sync` as `fix(catalog): sync command-code@X`, open/update the PR to `main`, and queue `gh pr merge --auto --squash --delete-branch`.

Commit strategy (locked):
- **Bot PR, not direct pushes:** catalog-only generated files (`models.json`, `manifest.json`, `_version.txt`) go to `chore/catalog-sync` with a `fix(catalog)` commit subject, and auto-merge after the required checks.
- **Human PR required** for any change to `src/`, tests, or workflow files. The catalog workflow must never commit extraction-code changes.
- Merge to `main` triggers `release.yml` semantic-release (npm publish + tag + GitHub Release).

ponytail: auto-merge is for deterministic generated data only.

Workflow permissions: `contents: read`, `issues: write` (the PAT handles pushing the catalog branch and GitHub PR commands; checkout uses the workflow token read-only). Scheduled and manual runs share a concurrency group and do not cancel an active run; the job has a 15-minute timeout. `RELEASE_SYNC_TOKEN` (PAT) is required for pushing the catalog branch and GitHub PR commands; the job fails before checkout if it is missing, and fails if ensuring the automation labels fails. There is no token fallback: `GITHUB_TOKEN`-opened PRs do not trigger workflows. Checkout uses the default read-only token with `persist-credentials: false`; the extraction child receives only a sanitized non-secret environment, and `openCatalogPr` temporarily authenticates the push remote with the PAT. The downloaded `command-code` tarball must use the https `registry.npmjs.org` package path and match npm `dist.integrity`; sync fetches time out (covering headers and the response body) and tar extraction runs in a per-run temporary directory. All workflow Actions are pinned to full commit SHAs; `.github/workflows/workflows.yml` runs actionlint and zizmor with `.github/zizmor.yml` hash-pinning, and `.github/dependabot.yml` updates npm tooling and Actions weekly with a 7-day cooldown.

### 2. Catalog-break incident reporter (called from `catalog-sync.yml`)

The reporter scans the repository's open issue titles for the exact format below, independent of labels. It uses the paginated issue listing rather than the GitHub search index, so a new or renamed issue need not wait to be indexed. It passes GitHub CLI arguments without a shell and sends Markdown over stdin with `--body-file -`.

Issue title format:
`[catalog-break] command-code@X.Y.Z — model extraction failed`

When extraction fails:

1. Fingerprint the Command Code version and normalized error signature (ignoring timestamps, absolute paths, and whitespace variation). Track the fingerprint, version, first/last sightings, and consecutive count in a hidden `<!-- cc-alert-state:{...} -->` marker in the issue body.
2. With no matching open issue, create one. Otherwise, prefer an issue already tracking the current fingerprint, then any tracked issue, then the newest matching legacy issue. Create or edit the issue with assignee `BrainerVirus` and labels `catalog-break` and `automation`; verify both labels afterward.
3. A repeated fingerprint edits the body and increments the count without a comment. A different fingerprint resets the count and first-seen time, updates the same issue's title and body, and adds one comment identifying the change.
4. Close any other matching open issues as duplicates, leaving a comment that points to the surviving issue.
5. The body includes the failed version and tarball URL, the extractor's stderr, `extractor-regression` or `transient` classification, the fingerprint and sightings, the last-good bundled version and age, a likely cause and troubleshooting checklist, and a link to the failed run. The issue body and recurrence comment preserve the full diagnostic unless it would exceed GitHub's 65,536-character limit; if so, they show `[truncated: N chars omitted]`. Failed extraction does not publish an npm release.

Successful extraction closes every matching open issue, including unlabeled legacy duplicates, with a comment referencing the checkout commit that proved recovery and its latest reachable release tag (when present). The tag is not a promise that a new release has been published.

### 3. npm publish watchdog (`release.yml`)

After the release job succeeds, the separate `verify-publish` job checks the
latest Git tag reachable from the triggering commit, even if semantic-release
did not cut a new version on that run. It polls the public npm registry for
that exact package version every 15 seconds for up to 10 minutes. HTTP 200
confirms visibility; 404 means the version is not yet visible, and other
registry errors are retried within the same budget.

If the version is still not visible, the watchdog creates or updates one open
`[release-stalled] <package>@<version>` issue, labeled `release-stalled` and
`automation` and assigned to `BrainerVirus`. The issue records the tag, elapsed
time, last registry result, workflow run, and what to check next. Watchdog jobs
run one at a time so concurrent workflow runs do not race to create it. When npm
serves the checked version, the watchdog comments on and closes only open
`[release-stalled] <package>@<version>` issues matching that exact package and
version. Alerts for other versions stay open. A timeout fails only the watchdog
job: it does not gate or roll back publishing or manifest sync.

## npm Release Policy

| Event | Version bump | Publish |
|---|---|---|
| New command-code catalog (healthy) | patch | yes |
| New command-code catalog (degraded: unmatched placeholder costs) | patch | yes |
| Model extraction broken | none | no |
| Plugin code fix (manual PR) | patch/minor per semver | yes (manual or on merge) |

Published npm name (locked, same account as workit: `brainervirus`):

```json
{ "plugins": ["@brainervirus/opencode-commandcode"] }
```

`package.json` `name` is `@brainervirus/opencode-commandcode` with `publishConfig.access: "public"` (published as `@brainervirus/commandcode-go-opencode-provider` before the 0.6.0 rename). This stays its own repo; it is not folded into `workflow-toolkit`.

OpenCode V1 uses the singular `plugin` config key with the same bare package name. The package name without a suffix is unpinned and resolves npm's latest dist-tag when installed or updated; `@latest` is redundant. OpenCode V2 checks for unpinned updates at startup but keeps an existing package cache until the host's update action is applied. `file://` installs are not updated by npm; catalog changes require `git pull` of this repo.

## Runtime Plugin Changes

Align runtime with CI-first model (no local command-code required):

### Catalog source priority (revised)

1. **Bundled `models.json`** from the installed plugin (npm package or `file://` checkout). Default. Always available if the install is intact.
2. Last-good cache file (identity spec) — only if bundled file is missing/corrupt.
3. Optional local `command-code` override when `commandCodePackagePath` or `COMMANDCODE_PACKAGE_PATH` is set — maintainers only.

Runtime never calls the provider API or fetches prices; freshness is delivered by the catalog pipeline (availability filtering happens in sync). Local `command-code` is not scraped at startup unless the override is set. CI keeps the committed bundle current.

### Startup behavior

- No stdout logging (per identity spec).
- Read `manifest.json` at startup for diagnostics only:
  - report `catalogSource: bundled`
  - report `commandCodeVersion` from manifest
  - report `degraded` if manifest status is `degraded`
- Auth/connect registers regardless of catalog state.

### Not shipped

An optional update-available nudge (installed plugin version vs npm `latest`) was specified but never implemented; catalog freshness reaches users through plugin updates instead.

## Extraction Code Requirements (prerequisite)

Phase 1 from the identity spec landed first; CI automation depends on it:

1. Split `loadCatalogFromBundle`: model required, cost optional.
2. `loadCatalogFromLocalCommandCode` must not return null on cost-only failure.
3. Unit test fixture for `command-code@1.38.0` tarball (models ok, costs fail).

Without this, CI would have falsely reported `broken` on 1.38 when only costs failed.

## Test Plan (CI)

### Required checks on every sync

- `bun test tests/unit/`
- Extract against latest `command-code` tarball (downloaded in CI; do not commit the tarball)
- Assert `modelCount >= max(20, floor(lastSuccessfulModelCount * 0.5))`
- Assert manifest `commandCodeVersion` matches the tarball version and `status` matches extraction

### Regression fixtures

Commit **extracted snapshots** (model JSON + expected counts/errors), not the proprietary CLI bundle:
- `tests/fixtures/command-code/1.38.0-cli-costs-fail.expected.json` — CLI cost extract fails, models still produced (not `broken`)
- Official-docs parser fixture: snapshot of `/models` table rows → mapped costs by exact id/name
- Live tarball download remains CI-only for “latest still extracts”

## GitHub Issue Template

`.github/ISSUE_TEMPLATE/catalog-break.yml`:
- labels: `catalog-break`, `automation`
- assignee: `BrainerVirus`
- fields: command-code version, error, workflow URL

## Secrets and Permissions

| Secret | Purpose |
|---|---|
| `RELEASE_SYNC_TOKEN` | PAT; opens bot PRs so CI runs on the branch, and pushes the post-release sync branch |
| `GITHUB_TOKEN` | workflow default; alone it cannot start CI on bot-opened PRs |

`release.yml` publishes using npm trusted publishing (OIDC) with `id-token: write`. Do not set `registry-url` on `setup-node` or store an npm publishing token. Configure the trusted publisher for `BrainerVirus/opencode-commandcode` and `release.yml` with `scripts/setup-npm-trusted-publishing.sh`; it uses npm's `--allow-publish` and verifies the `createPackage` permission.

One PR path only.

## Acceptance Criteria

- User can run OpenCode with **no** global/local `command-code` install and get current models from the installed plugin (npm package, or a `file://` checkout that has been synced).
- Within 6 hours of a new `command-code` npm release or provider API availability/endpoint change, CI either opens a `fix(catalog)` PR (a patch publishes after it auto-merges) or opens/updates a `catalog-break` issue. This also runs when the CLI version is unchanged.
- A stable provider API response plus unchanged generated files produces no PR, including no timestamp-only manifest diff; a partial endpoint metadata response preserves the last known endpoint list.
- Cost-only CLI regressions (like 1.38) still ship a catalog. Costs come from official docs, then free SKUs ($0), then models.dev; `degraded` only if models remain unmatched.
- Successful sync never requires local `bun run sync` from the user.
- Failed model extraction never publishes a misleading npm release.

## Historical Implementation Phases

Same sequence as the identity spec. Phase 1 (A) must refresh `models.json` before anyone relies on “bundled is current”.

### Phase A (= identity Phase 1) — unblock extraction

1. Costless catalog path in `src/catalog.ts`.
2. Fixture: 1.38 cost-fail → catalog still produced.
3. Remove startup stdout leak.
4. One-shot remote sync: commit current `models.json` + `_version.txt` from latest tarball, with official-docs cost fill (unblocks `file://` users immediately).
5. Default runtime source = bundled; local scrape opt-in.

### Phase B — CI sync (no npm required)

1. `manifest.json` schema + writer in `scripts/sync-models.ts`.
2. Official-docs cost parser (`/models`, then pricing-limits page).
3. `.github/workflows/catalog-sync.yml` (extract, availability filter, cost waterfall, `fix(catalog)` PR + auto-merge, issues). Publishing is owned by `release.yml` after merge.
4. Issue template + opener; auto-close `catalog-break` on later success.

### Phase C — runtime diagnostics from manifest

1. Read `manifest.json` for startup summary (`commandCodeVersion`, `status`).
2. README: no local `command-code`; `file://` vs npm update paths.

### Phase D — npm publish wiring

1. Rename package to `@brainervirus/commandcode-go-opencode-provider` (shipped at 0.5.0; renamed to `@brainervirus/opencode-commandcode` at 0.6.0).
2. Set `publishConfig.access: public`. Publishing now uses npm trusted publishing as described above.
3. Enable publish + GitHub Release in the workflow.
4. Document the bare unpinned package name and explicit-version pinning.

## Historical Plan Decomposition

When writing implementation plans, split so each plan ships something usable:

1. **Unblock** — identity Phase 1 / CI Phase A (OpenCode works on current Command Code without the CLI).
2. **Watch + notify** — CI Phases B–C (cron, issues; works without npm).
3. **Identity** — reasoning flags shipped; favorites/alias migration and `(new)` badges did not (see identity spec non-goals). Independent of CI after the bundle exists.
4. **Publish** — CI Phase D introduced package publishing from Actions. The package was renamed to `@brainervirus/opencode-commandcode` at 0.6.0; the workflow now authenticates with OIDC.

Do not block Plan 1 on npm publishing.

## Risks

| Risk | Mitigation |
|---|---|
| Bot PR noise | compare generated artifacts; unchanged files produce no PR |
| Tag exists but npm does not serve the release | watchdog opens a `release-stalled` issue after 10 minutes |
| Extraction anchors break silently | relative model-count floor + catalog-break issue |
| User on `file://` | CI cannot update that checkout; README says git pull or switch to npm |

## Related Specs

- [2026-08-19-stable-model-identity.md](./2026-08-19-stable-model-identity.md) — identity, degraded mode, startup lifecycle
