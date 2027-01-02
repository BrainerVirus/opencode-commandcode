# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.22] - 2027-01-02

## [1.2.21] - 2027-01-02

## [1.2.20] - 2026-12-31

## [1.2.19] - 2026-12-29

## [1.2.18] - 2026-12-29

## [1.2.17] - 2026-12-29

## [1.2.16] - 2026-12-28

## [1.2.15] - 2026-12-26

## [1.2.14] - 2026-12-25

## [1.2.13] - 2026-12-24

## [1.2.12] - 2026-12-24

## [1.2.11] - 2026-12-24

## [1.2.10] - 2026-12-24

## [1.2.9] - 2026-12-23

## [1.2.8] - 2026-12-22

## [1.2.7] - 2026-12-22

### Fixed

- Catalog sync preserves snapshot labels such as DeepSeek V4.1 Flash 1214 when Command Code puts the date directly in the rolling pricing row.

## [1.2.6] - 2026-12-22

## [1.2.5] - 2026-12-22

## [1.2.4] - 2026-12-21

## [1.2.3] - 2026-12-21

## [1.2.2] - 2026-12-19

### Security

- Catalog extraction now parses the upstream minified catalog object with a literal reader (`src/catalog-parser.ts`) instead of executing it with `Function(...)`; getter, setter, and method bodies are skipped without running. This removes upstream bundle code execution from CI and local sync.
- Catalog sync checks out with `persist-credentials: false` and a read-only token, passes the extraction child only a sanitized non-secret environment, temporarily authenticates the catalog push with the PAT, validates the tarball URL host/path, verifies downloaded tarballs against npm `dist.integrity`, enforces fetch timeouts, and extracts in a per-run temp directory.
- All GitHub Actions are pinned to full commit SHAs; `workflows.yml` runs actionlint and zizmor with `.github/zizmor.yml` hash-pinning, Dependabot updates npm tooling and Actions weekly with a 7-day cooldown, and release jobs carry least-privilege per-job permissions under top-level `permissions: {}` (catalog sync keeps only `contents: read` + `issues: write` for the workflow token). The stale `NPMJS` secret was deleted.
- Sync fetch timeouts now cover response body consumption, not just response headers.

### Changed

- Minify `dist/plugin.js` and import zod constructors directly, shrinking the bundle from ~737 KB to ~135 KB raw (~40 KB gzip) by dropping unused locale definitions. Move `zod` to devDependencies, mark `ai`/`zod` as optional peers, and ship only `dist/`, catalog data, README, and CHANGELOG in the npm package.

### Fixed

- Removed dead CLI-bundle cost extraction (`COST_ANCHORS`); the current `command-code` bundle carries no cost rows, and official pricing/docs, free SKUs, and models.dev fill sync-time prices.
- Sync now fetches provider availability, client catalog, pricing, docs, models.dev, and the CLI tarball in parallel; an unparseable official pricing page fails the sync (catalog-break) instead of silently leaving stale artifacts with a green run.
- Last-good catalog cache entries are validated against `ModelEntrySchema`; startup reads `manifest.json` once, reuses the loaded plugin config, and skips rewriting unchanged cache and startup-summary files.

## [1.2.1] - 2026-12-19

### Fixed

- Treat an empty `COMMANDCODE_API_KEY` as absent so a valid `CMD_API_KEY` alias is still resolved.
- Fall back to the first models.dev candidate with pricing when the preferred `commandcode` provider row omits cost metadata.
- Correct historical ZDR/hardening spec wording for status fallback and per-model ZDR overrides.

## [1.2.0] - 2026-12-19

### Added

- Route-aware reasoning variants: Chat uses `reasoningEffort`, Claude Messages uses `thinking` + `effort`, and Responses adds `reasoningSummary: "auto"` + encrypted reasoning include.
- Map `capabilities.temperature` from models.dev so OpenCode drops unsupported sampling temperature; widen status for `alpha`.
- Accept `CMD_API_KEY` alongside `COMMANDCODE_API_KEY` for auto-connect, and read plugin options from OpenCode object-form plugin options (`ctx.options`) with file/env fallback.
- Use sync-time `GET /provider/v1/models?view=client` enrichment for per-model ZDR eligibility, input modalities (text/image only), reasoning efforts, and output limits.
- Enable ZDR by default for ZDR-capable models (provider `x-cmd-zdr: 1` with per-model `x-cmd-zdr: 0` overrides on `zdr: false` models so they remain visible and non-ZDR); `zdr: false` plus unset `CMD_ZDR` disables it.
- Set provider compatibility `supportsPromptCacheKey: false` by default (preserving explicit user overrides) so Responses does not send undocumented `prompt_cache_key`.
- Label the plugin integration as "Command Code" and document OpenCode config overrides and Provider API constraints.

### Fixed

- Prefer models.dev's dedicated `commandcode` provider and require consensus across conflicting third-party rows, with official pricing capabilities/status authoritative; removes false deprecation/image capability on GLM-5.2/GLM-5.2-Fast.
- Correct README/spec Go-plan wording: Go has no Provider API access even with credits (`403 upgrade_required`).

## [1.1.0] - 2026-12-19

### Added

- Rolling `(latest)` models with a unique, active, price/context/capability-matching dated official row now display the dated snapshot name and release date (for example `DeepSeek V4.1 Flash 1214`) while keeping the stable wire ID and config key; distinct dated wire IDs remain separately selectable.

## [1.0.0] - 2026-12-19

### Changed

- **Breaking:** OpenCode V1 support is removed; the plugin now requires OpenCode V2 (`plugins` key, `id`/`setup` surface) and sends `CommandCode-Session-Id` per session.

## [0.14.0] - 2026-12-19

### Added

- Send the required `CommandCode-Session-Id` header on every Provider API request using OpenCode V2's stable session affinity; configurable with `sessionIdHeader` (default `true`).

### Changed

- Require OpenCode V2: remove the legacy V1 `server()` entrypoint, V1 model map, `./server` export, V1 docs/tests, and the V1 `--update-global` sync helper.

## [0.13.26] - 2026-12-19

## [0.13.25] - 2026-12-19

## [0.13.24] - 2026-12-18

## [0.13.23] - 2026-12-18

## [0.13.22] - 2026-12-18

## [0.13.21] - 2026-12-17

## [0.13.20] - 2026-12-17

## [0.13.19] - 2026-12-17

## [0.13.18] - 2026-12-16

## [0.13.17] - 2026-12-16

## [0.13.16] - 2026-12-15

## [0.13.15] - 2026-12-15

## [0.13.14] - 2026-12-14

## [0.13.13] - 2026-12-13

## [0.13.12] - 2026-12-12

## [0.13.11] - 2026-12-11

## [0.13.10] - 2026-12-10

## [0.13.9] - 2026-12-10

## [0.13.8] - 2026-12-09

## [0.13.7] - 2026-12-09

## [0.13.6] - 2026-12-08

## [0.13.5] - 2026-12-08

## [0.13.4] - 2026-12-07

## [0.13.3] - 2026-12-05

## [0.13.2] - 2026-12-05

## [0.13.1] - 2026-12-04

## [0.13.0] - 2026-12-04

## [0.12.56] - 2026-12-04

## [0.12.55] - 2026-12-04

## [0.12.54] - 2026-12-04

## [0.12.53] - 2026-11-26

## [0.12.52] - 2026-11-25

## [0.12.51] - 2026-11-25

## [0.12.50] - 2026-11-25

## [0.12.49] - 2026-11-24

## [0.12.48] - 2026-11-24

## [0.12.47] - 2026-11-23

## [0.12.46] - 2026-11-23

## [0.12.45] - 2026-11-23

## [0.12.44] - 2026-11-22

## [0.12.43] - 2026-11-21

## [0.12.42] - 2026-11-21

## [0.12.41] - 2026-11-20

## [0.12.40] - 2026-11-20

## [0.12.39] - 2026-11-19

## [0.12.38] - 2026-11-18

## [0.12.37] - 2026-11-18

## [0.12.36] - 2026-11-18

## [0.12.35] - 2026-11-17

## [0.12.34] - 2026-11-17

## [0.12.33] - 2026-11-15

## [0.12.32] - 2026-11-14

## [0.12.31] - 2026-11-13

## [0.12.30] - 2026-11-13

## [0.12.29] - 2026-11-11

## [0.12.28] - 2026-11-10

## [0.12.27] - 2026-11-09

## [0.12.26] - 2026-11-07

## [0.12.25] - 2026-11-06

## [0.12.24] - 2026-11-05

## [0.12.23] - 2026-11-05

## [0.12.22] - 2026-11-04

## [0.12.21] - 2026-10-31

## [0.12.20] - 2026-10-30

## [0.12.19] - 2026-10-29

## [0.12.18] - 2026-10-28

## [0.12.17] - 2026-10-27

## [0.12.16] - 2026-10-25

## [0.12.15] - 2026-10-23

## [0.12.14] - 2026-10-23

## [0.12.13] - 2026-10-23

## [0.12.12] - 2026-10-22

## [0.12.11] - 2026-10-22

## [0.12.10] - 2026-10-22

## [0.12.9] - 2026-10-22

## [0.12.8] - 2026-10-21

## [0.12.7] - 2026-10-21

## [0.12.6] - 2026-10-21

## [0.12.5] - 2026-10-20

## [0.12.4] - 2026-10-20

## [0.12.3] - 2026-10-20

## [0.12.2] - 2026-10-20

## [0.12.1] - 2026-10-19

## [0.12.0] - 2026-10-19

## [0.11.1] - 2026-10-18

## [0.11.0] - 2026-10-17

## [0.10.31] - 2026-10-17

## [0.10.30] - 2026-10-16

## [0.10.29] - 2026-10-16

## [0.10.28] - 2026-10-16

## [0.10.27] - 2026-10-15

## [0.10.26] - 2026-10-15

## [0.10.25] - 2026-10-15

## [0.10.24] - 2026-10-14

## [0.10.23] - 2026-10-14

## [0.10.22] - 2026-10-13

## [0.10.21] - 2026-10-13

## [0.10.20] - 2026-10-12

## [0.10.19] - 2026-10-12

## [0.10.18] - 2026-10-09

## [0.10.17] - 2026-10-08

## [0.10.16] - 2026-10-07

## [0.10.15] - 2026-10-07

## [0.10.14] - 2026-10-07

## [0.10.13] - 2026-10-06

## [0.10.12] - 2026-10-05

## [0.10.11] - 2026-10-03

## [0.10.10] - 2026-10-02

## [0.10.9] - 2026-10-01

## [0.10.8] - 2026-10-01

## [0.10.7] - 2026-09-30

## [0.10.5] - 2026-09-30

## [0.10.4] - 2026-09-29

## [0.10.3] - 2026-09-29

## [0.10.2] - 2026-09-29

## [0.10.1] - 2026-09-29

## [0.10.0] - 2026-09-28

## [0.9.1] - 2026-09-27

## [0.9.0] - 2026-09-26

## [0.8.0] - 2026-09-26

## [0.7.81] - 2026-09-26

## [0.7.80] - 2026-09-26

## [0.7.79] - 2026-09-25

## [0.7.78] - 2026-09-24

## [0.7.77] - 2026-09-24

## [0.7.76] - 2026-09-23

## [0.7.75] - 2026-09-22

## [0.7.74] - 2026-09-22

## [0.7.73] - 2026-09-21

## [0.7.72] - 2026-09-20

## [0.7.71] - 2026-09-19

## [0.7.70] - 2026-09-19

## [0.7.69] - 2026-09-18

## [0.7.68] - 2026-09-18

## [0.7.67] - 2026-09-18

## [0.7.66] - 2026-09-17

## [0.7.65] - 2026-09-16

## [0.7.64] - 2026-09-16

## [0.7.63] - 2026-09-14

## [0.7.62] - 2026-09-12

## [0.7.61] - 2026-09-10

## [0.7.60] - 2026-09-09

## [0.7.59] - 2026-09-09

## [0.7.58] - 2026-09-09

## [0.7.57] - 2026-09-08

## [0.7.56] - 2026-09-08

## [0.7.55] - 2026-09-06

## [0.7.54] - 2026-09-05

## [0.7.53] - 2026-09-05

## [0.7.52] - 2026-09-04

## [0.7.51] - 2026-09-04

## [0.7.50] - 2026-09-03

## [0.7.49] - 2026-09-03

## [0.7.48] - 2026-09-02

## [0.7.47] - 2026-09-02

## [0.7.46] - 2026-09-02

## [0.7.45] - 2026-09-02

## [0.7.44] - 2026-09-02

## [0.7.43] - 2026-09-02

## [0.7.42] - 2026-09-02

## [0.7.41] - 2026-09-02

## [0.7.40] - 2026-09-02

## [0.7.39] - 2026-09-02

## [0.7.38] - 2026-09-02

## [0.7.37] - 2026-09-02

## [0.7.36] - 2026-09-02

## [0.7.35] - 2026-09-02

## [0.7.34] - 2026-09-02

## [0.7.33] - 2026-09-02

## [0.7.32] - 2026-09-02

## [0.7.31] - 2026-09-02

## [0.7.30] - 2026-09-02

## [0.7.29] - 2026-09-02

## [0.7.28] - 2026-09-02

## [0.7.27] - 2026-09-02

## [0.7.26] - 2026-09-02

## [0.7.25] - 2026-09-02

## [0.7.24] - 2026-09-02

## [0.7.23] - 2026-09-02

## [0.7.21] - 2026-09-02

## [0.7.20] - 2026-09-02

## [0.7.19] - 2026-09-02

## [0.7.18] - 2026-09-02

## [0.7.17] - 2026-09-02

## [0.7.16] - 2026-09-02

## [0.7.15] - 2026-09-02

## [0.7.14] - 2026-09-02

## [0.7.13] - 2026-09-02

## [0.7.12] - 2026-09-02

## [0.7.11] - 2026-09-02

## [0.7.10] - 2026-09-02

## [0.7.9] - 2026-09-02

## [0.7.8] - 2026-09-02

## [0.7.7] - 2026-09-02

## [0.7.6] - 2026-09-02

## [0.7.5] - 2026-09-02

## [0.7.4] - 2026-09-01

## [0.7.3] - 2026-09-01

## [0.7.2] - 2026-08-31

## [0.7.1] - 2026-08-29

### Changed

- Catalog refresh and post-release manifest PRs auto-merge when required CI is green.

### Fixed

- Startup summary test reads the bundled command-code version from the manifest instead of pinning one release.

## [0.7.0] - 2026-08-28

### Changed

- npm publishes only when plugin or catalog files change since the last tag — CI, tests, and scripts-only merges skip a release.

### Added

- Catalog models include vision vs text-only from the Command Code CLI `inputModalities` field on every SKU. models.dev only adds extra inputs (video/audio/pdf) on matches.

## [0.6.1] - 2026-08-28

### Added

- semantic-release now cuts Keep a Changelog `[Unreleased]` into `## [version]` on publish and includes `CHANGELOG.md` in the post-release sync PR.

### Fixed

- Catalog GitHub release notes table no longer renders a blank header row above Plugin.
- Credits sentence no longer mentions Command Code wiring or restates MIT copyright.

## [0.6.0] - 2026-08-28

### Changed

- Renamed the published package and GitHub repository to `@brainervirus/opencode-commandcode`.

## [0.5.1] - 2026-08-28

### Fixed

- Price Command Code free SKUs at `$0` before models.dev, and fill remaining paid gaps from models.dev.

## [0.5.0] - 2026-08-28

### Added

- GitHub flow: PR-gated `main`, CI matrix (`check (test|typecheck|pack)`), semantic-release on merge, catalog updates as PRs.
- Release notes open with a catalog summary table and collapsed lists of fallback / unpriced models.
- `manifest.json` describing the bundled catalog (status, cost sources, command-code version).
- First publish of `@brainervirus/commandcode-go-opencode-provider`.
- Last-good catalog cache and silent `startup.json` diagnostics under the plugin state dir.

### Fixed

- Load the Command Code model catalog when CLI cost extraction fails (`command-code@1.38.x`).
- Stop plugin `console.log` / `console.warn` from leaking into the OpenCode loading UI.
- Default to bundled `models.json` (no local `command-code` install). Opt-in local scrape via `commandCodePackagePath` or `COMMANDCODE_PACKAGE_PATH`.
- Refresh bundled catalog from `command-code@1.38.1` and fill missing costs from official docs.
