# @brainervirus/opencode-commandcode

[![npm version](https://img.shields.io/npm/v/@brainervirus/opencode-commandcode)](https://www.npmjs.com/package/@brainervirus/opencode-commandcode)
[![CI](https://img.shields.io/github/actions/workflow/status/BrainerVirus/opencode-commandcode/ci.yml?branch=main&label=CI)](https://github.com/BrainerVirus/opencode-commandcode/actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Command Code](https://commandcode.ai) API provider for [opencode](https://opencode.ai). Use Claude, GPT, Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax, Step, and other models through a single API key.

This plugin is for Command Code accounts with Provider API access. GOAT is the live-tested baseline; other accounts can use models they're entitled to. The $1 Go plan has **no Provider API access** (requests fail with `403 upgrade_required`, even with purchased credits; Go works only in Command Code). The catalog follows the provider-wide model list, so a model appearing in OpenCode does not imply that every account can call it. See the [Go plan's API support](https://commandcode.ai/docs/plans/go#api-support) and [Provider API docs](https://commandcode.ai/docs/provider).

This package keeps a **bundled** model catalog current via CI. You do **not** need a local `command-code` CLI. Catalog patches publish automatically after a green PR merges to `main`.

Previously published as `@brainervirus/commandcode-go-opencode-provider`. Use this name instead.

## Credits

This package is based on **[FanFan4204/opencode-commandcode-provider](https://github.com/FanFan4204/opencode-commandcode-provider)**. That work started from **[brent-weatherall/opencode-commandcode-provider](https://github.com/brent-weatherall/opencode-commandcode-provider)** by **[Brent Weatherall](https://github.com/brent-weatherall)**. Thank you both — FanFan for the OpenCode provider this repo continues, and Brent for the original plugin, catalog extraction.

### What this package adds

- Bundled `models.json` is the default runtime catalog (no local CLI scrape).
- Requires **OpenCode V2**. The `setup()` plugin registers provider/model transforms and a key/env integration for `/connect` and `opencode auth login`; legacy OpenCode V1 support has been removed.
- Validation at the boundaries via `src/schemas.ts` (zod): bundled `models.json` / `manifest.json` reads, provider availability and rich client-catalog payloads, and the plugin config file/options.
- Official pricing rows, official docs, free SKUs, and models.dev fill sync-time costs; catalog metadata is parsed without executing CLI bundle code. Missing paid prices remain the unmatched placeholder and mark the manifest `degraded`.
- The Provider API accepts text and images only. Official Command Code capabilities are authoritative; the rich client catalog filters input modalities to text/image and never surfaces `file`, audio, video, or PDF inputs.
- Reasoning effort **variants** are route-aware: Chat sends `reasoningEffort`, Anthropic Messages sends `thinking` + `effort`, and Responses includes `reasoningSummary: "auto"` + encrypted reasoning include.
- Release date, family, input limits, model status, sampling-temperature capability (`capabilities.temperature`), vendor context limits, and matched context-price tiers flow through the bundled catalog into OpenCode V2's native fields. Official `deprecated`/capabilities and the dedicated `commandcode` models.dev provider win over third-party metadata collisions.
- Sync-time enrichment from `GET /provider/v1/models?view=client` records per-model ZDR eligibility (`zdr`), allowed input modalities, reasoning efforts, and output limits when usable; it falls back cleanly to the existing sources when the endpoint shape is unavailable.
- Rolling `(latest)` models whose official pricing page has one active matching dated row (`<base>-MMDD`, same rates/context/capabilities) display that snapshot name and release date — for example **DeepSeek V4.1 Flash 1214** — while keeping the stable Command Code wire ID and OpenCode config key. Distinct dated wire IDs (like `Qwen3.8-Max-0902` or `ling-3.1-flash-1019`) remain separate selectable models. Command Code exposes only one callable wire ID for a rolling alias, so the plugin does not invent a second selectable ID that could not be pinned.
- Routing uses each model's `supported_endpoints`. Claude uses Anthropic Messages when advertised. Other models use Chat Completions whenever advertised, even if they also advertise Messages or Responses. Outside the Claude preference, Chat Completions is preferred whenever advertised; if only Messages and/or Responses are advertised, Messages is preferred when available, otherwise Responses. Without endpoint metadata, Claude defaults to Messages and other models default to Chat Completions. This keeps DeepSeek V4.1 Flash `#max` on the previously verified Chat Completions tool-call path. Claude Sonnet 4.6 returned `MODEL_NOT_IN_PLAN` on the tested GOAT account; entitled Claude access has not been live-verified. If an entitled model fails, please [open an issue](https://github.com/BrainerVirus/opencode-commandcode/issues) with the model ID and OpenCode version.
- Quiet OpenCode startup (diagnostics go to `startup.json`, not stdout).
- Free models show `(Free)` after their display name when all catalog prices are zero. Model IDs and routing stay unchanged; this is a name suffix, not a native desktop badge. Names that already end in `Free` or `(Free)` keep their existing label.
- Session affinity on every Provider API request: the plugin registers a V2 `model.request` hook for `commandcode` that sends `CommandCode-Session-Id` using OpenCode's stable session affinity (required by Command Code from 2026-12-23).
- Zero data retention is **on by default for ZDR-capable models**: the provider carries `x-cmd-zdr: 1` and catalog models marked `zdr: false` receive a per-model `x-cmd-zdr: 0` override so they stay selectable without a guaranteed `422`. Set `zdr: false` (and unset `CMD_ZDR`) to disable ZDR entirely; `CMD_ZDR=1` still force-enables it.
- Provider compatibility sets `supportsPromptCacheKey: false` by default so OpenAI Responses routes do not send the undocumented `prompt_cache_key` body field; an explicit user compatibility override still wins.
- Plugin options can be supplied via OpenCode's object-form plugin config (`plugins: [{ package, options }]`) with per-user file/env fallback; `COMMANDCODE_API_KEY` and `CMD_API_KEY` are both accepted env names for auto-connect.
- The npm package ships only the built `dist/` bundle/declarations, bundled catalog data, README, and CHANGELOG (no `src/` or root sources); `dist/plugin.js` is minified and bundles zod via direct constructor imports, so there are no required runtime npm dependencies (`ai` and `zod` are optional peers for type-checking).

## How it works

For published plugin versions, the six-hour CI schedule extracts the latest `command-code` npm bundle and refreshes callable models plus endpoint metadata, even when the CLI version is unchanged. It opens a catalog PR only when generated artifacts change; at startup the plugin loads those artifacts and registers them with OpenCode — never the other way around.

- **Extract + filter** — model entries (ids, names, reasoning, `inputModalities`, limits) are parsed out of the minified CLI bundle's literal catalog object by `src/catalog-parser.ts` (no JavaScript evaluation; getter/method bodies are skipped, never executed), then intersected with the callable IDs reported by the provider API.
- **Metadata + costs merge** — vendor context length tightens only a fallback context limit, and missing endpoint metadata preserves the last known route data. models.dev contributes release date, family, input limit, status, temperature capability, vision metadata, and cost tiers when present, preferring the `commandcode` provider and requiring consensus across conflicting third-party rows; a resolved dated snapshot alias uses the dated models.dev row for its release date/family. Tier rows are accepted only when their base prices match this Command Code catalog. The rich client catalog enriches usable fields, and official pricing rows are applied last for rates, context windows, capabilities, and deprecation status. Base costs use official Command Code docs → free SKUs (`$0`) → [models.dev](https://models.dev) reference prices → unmatched placeholder. Anything still unmatched marks the catalog `degraded`. Official pricing rows override everything for listed models. This runs at sync time only; runtime never fetches metadata or prices.
- **Artifacts** — `models.json` (the catalog), `_version.txt` (upstream version), `manifest.json` (counts, per-source cost stats, dated-snapshot mapping, `healthy`/`degraded`/`broken` status).
- **V2 registration** — uses `plugins`, OpenCode's native provider runtimes, provider/model transforms, and a `commandcode` integration with key and `COMMANDCODE_API_KEY`/`CMD_API_KEY` environment methods. It retains the Command Code wire model ID, exposes native tiered context pricing, sets provider compatibility defaults, and registers the `model.request` hook that adds `CommandCode-Session-Id` per session.
- **Degraded/cache fallbacks** — a `degraded`/`broken` manifest sets the degraded flag with a reason; an unreadable bundled `models.json` falls back to the last-good cache (validated against the model schema); auth/connect still registers even with an empty catalog. Cache and startup-summary files are only rewritten when their content changes, and the manifest is read once per startup.

## Quick Start

### 1. Install the plugin

OpenCode V2 only:

```json
{
  "plugins": ["@brainervirus/opencode-commandcode"]
}
```

Project-scoped plugin options can use OpenCode's object form instead:

```json
{
  "plugins": [
    {
      "package": "@brainervirus/opencode-commandcode",
      "options": { "zdr": true, "sessionIdHeader": false }
    }
  ]
}
```

OpenCode V1 is no longer supported; remove the package from the legacy `plugin` config key and upgrade to OpenCode V2.

The bare package name is unpinned and resolves npm's `latest` release when OpenCode installs or updates it; adding `@latest` is unnecessary. OpenCode V2 checks for updates at startup but keeps an existing cached package. Apply a newer package with OpenCode's plugin-update action, then restart to load it.

`file://` checkouts are **not** updated by npm; `git pull` after CI commits, or switch to the npm plugin line.

### 2. No provider block needed

On OpenCode V2 the plugin registers the `commandcode` provider, its models, the native OpenCode runtime, and its API base URL through the V2 provider API. Only add a manual provider entry if you need non-default transport options.

### 3. Connect

Set `COMMANDCODE_API_KEY` or `CMD_API_KEY`, or connect interactively. OpenCode V2 registers key and environment methods for `/connect` and `opencode auth login commandcode`. It uses OpenCode's automatic provider activation and preserves an explicit activation setting. Connect before running a model; an explicit run while disconnected still returns an authorization error from the API.

### 4. Select a model

```
/models
```

Catalog patches ship in new npm releases. OpenCode loads the version in its package cache; an update must be applied through the host before the new catalog appears. If a new model is missing after an announced sync, check the installed package version, apply the update, and restart OpenCode.

## Plugin config

Plugin options can be supplied through OpenCode's object-form plugin config (`plugins: [{ package, options }]`) or the per-user file `~/.config/opencode/opencode-commandcode.json` (legacy fallback name `commandcode-go-opencode-provider.json` still loads); object-form options override the file, which overrides defaults. Unknown keys are ignored; every field has a default, and an invalid field falls back on its own without discarding the valid ones (an invalid `zdr` or `sessionIdHeader` value keeps that feature on).

| Key | Default | Effect |
|---|---|---|
| `commandCodePackagePath` | `""` | Maintainer override: extract the catalog from a local `command-code` checkout instead of the bundle. Same as env `COMMANDCODE_PACKAGE_PATH`. |
| `debugStartupLogs` | `false` | Also mirror the startup summary to stderr. Default is quiet (`startup.json` only). |
| `disableModelSync` | `false` | Accepted for forward compatibility; currently has no effect. |
| `zdr` | `true` | Enable zero data retention on ZDR-capable models: send provider `x-cmd-zdr: 1` and give `zdr: false` models a per-model `x-cmd-zdr: 0` override. Set `false` and unset `CMD_ZDR` to disable; `CMD_ZDR=1` forces it on. A present but invalid value (e.g. the string `"false"`) counts as on. |
| `sessionIdHeader` | `true` | Send `CommandCode-Session-Id` on every Provider API request using OpenCode's stable session affinity. Set `false` only when a proxy or transport already supplies the header; a present but invalid value fails safe to on. |

Useful OpenCode config overrides layered after plugin defaults: `providers.commandcode.settings.{timeout,headerTimeout,chunkTimeout}`, per-model `variants`, `body`, `compatibility`, `headers`, and `providers.commandcode.headers["x-cmd-zdr"] = "0"` to opt out of ZDR routing.

## Session ID and prompt caching

Command Code requires a stable per-conversation session ID on every Provider API request to
`/provider/v1/chat/completions`, `/responses`, and `/messages` starting **2026-12-23 00:00 UTC**; a missing or invalid
value fails with `400 session_id_required`. The canonical header is `CommandCode-Session-Id`, carrying 1–256 printable
ASCII characters (a UUID or OpenCode's `ses_...` ID works). Reusing one value per conversation enables session affinity
and prompt-cache reuse.

The plugin enables this by default on OpenCode V2: it registers a `model.request` hook scoped to the `commandcode`
provider and sets `CommandCode-Session-Id` from OpenCode's stable session affinity (`X-Session-Id` / `x-session-affinity`,
shared across parent/fork sessions), falling back to the hook's `sessionID`. Invalid values (empty, `null`, `undefined`,
non-printable ASCII, or over 256 characters) are never sent. The hook adds the header across the Chat Completions,
Responses, and Messages routes, overwriting a static provider header with the per-session value when enabled.

Set `"sessionIdHeader": false` in `~/.config/opencode/opencode-commandcode.json` to let OpenCode's own `x-session-id`
fallback header reach Command Code instead (Command Code accepts it as a fallback), for example when a proxy or custom
transport manages the header. An invalid config value keeps the header on so a typo cannot silently break the
provider's requirement. Command Code's API caches prompts automatically; the plugin does not send
`prompt_cache_key`, which the provider does not document or require.

## Zero data retention (ZDR)

Command Code enforces [zero data retention](https://commandcode.ai/docs/provider#zero-data-retention-zdr) with the
`x-cmd-zdr: 1` request header; the CLI exposes the same opt-in as `CMD_ZDR=1`. The plugin enables ZDR by default for
ZDR-capable models:

- provider requests carry `x-cmd-zdr: 1` (the plugin registers it on the `commandcode` provider);
- catalog models whose client metadata says `zdr: false` (for example Claude Fable 5/5.1, 4 free SKUs, DeepSeek V4.1
  Flash Fast, MiniMax M3, Qwen 3.8 Max 0902) receive a per-model `x-cmd-zdr: 0` override, so they remain fully selectable
  and run non-ZDR instead of failing with `422 cmd_zdr_no_providers`;
- to turn ZDR off entirely, set `"zdr": false` in `~/.config/opencode/opencode-commandcode.json` or plugin options and
  ensure `CMD_ZDR` is not truthy; env `CMD_ZDR=1` (accepts `1`, `true`, `yes`, `on`; case-insensitive) still forces ZDR on.

A ZDR header you configure yourself (`providers.commandcode.headers` or per-model headers) wins over the plugin's value.
Header names are matched case-insensitively, and the plugin collapses any spelling (`X-Cmd-Zdr`) into a single lowercase
`x-cmd-zdr` key, so a request never carries two ZDR headers. Custom npm transports keep owning their options.

Behavior to expect from the API: when ZDR is set, requests route only through ZDR-capable upstreams, and a model without
one **fails with `422 cmd_zdr_no_providers`** instead of falling back to a non-ZDR provider. ZDR can change which upstream
serves a request, so it may cost more. The header is sent on the Chat Completions, Messages, and Responses routes alike;
live verification so far covers Chat Completions only.

The programmatic SDK factory (`createCommandCode`) calls `/alpha/generate`, which the ZDR documentation does not cover,
so it fails closed: with ZDR requested (`CMD_ZDR` on, or an `x-cmd-zdr: 1` header in any casing),
`languageModel()` throws before any request is sent. An explicit `x-cmd-zdr: 0` header opts the SDK out of `CMD_ZDR`.

Live verification against the Provider API lives in `tests/integration/zdr.integration.test.ts` and is skipped unless
`COMMANDCODE_API_KEY` is set:

```bash
COMMANDCODE_API_KEY=... bun run test:integration
```

## Optional local CLI override

Maintainers only. OpenCode will scrape a local `command-code` install when `COMMANDCODE_PACKAGE_PATH` or `commandCodePackagePath` in `~/.config/opencode/opencode-commandcode.json` is set.

## Provider API notes and constraints

- Only text and image input parts are accepted; audio, file, and document parts are rejected.
- Requests are capped at 32 MiB; `/messages` can return `503 overloaded_error`; common errors include `400 unsupported_model`, `403 upgrade_required` (Go plan), `403 model_region_unavailable` / `content_policy_refused` / `upstream_refused`, and `422 cmd_zdr_no_providers`.
- Pricing shown by OpenCode uses the headline/off-peak rates; DeepSeek models have weekday peak windows (01–04 and 06–10 UTC) where the listed API rate can be higher.
- The programmatic `createCommandCode` SDK factory still targets `/alpha/generate` and is separate from the V2 Provider API plugin path.

## Reporting a problem

Open a [bug report](https://github.com/BrainerVirus/opencode-commandcode/issues/new?template=bug_report.yml) for install, auth, catalog, or model-call failures — include the failing model ID, the exact error, and your plugin and OpenCode versions.

This repository does not accept directory, "awesome list", plugin-marketplace, or outreach submissions. Issues opened for that purpose are closed without review.

## Development

```bash
git clone https://github.com/BrainerVirus/opencode-commandcode.git
cd opencode-commandcode
bun install
bun run check            # oxlint + oxfmt --check + bun test tests/unit/ + tsc (the release gate)
```

```bash
bun run sync -- --remote  # refresh models.json + manifest.json + _version.txt from command-code@latest
bun run build             # bundle src/entry.ts to dist/plugin.js
bun test tests/unit/      # unit suite (also via bun run test)
bun run test:integration  # live-endpoint tests, not part of the gate
bun run verify:release-candidate  # dry-run pack; manifest and package versions must match
bun run generate-readme   # reports catalog counts only; README is hand-edited
bun run catalog:ci        # entry used by the catalog-sync workflow
```

Entry points: `plugin.ts` owns the V2 provider setup (`id`/`setup`) and session-header hook registration; `index.ts` re-exports the plugin plus the `createCommandCode` SDK factory; `src/entry.ts` is bundle glue for `scripts/build-plugin.ts` only — it produces `dist/plugin.js`.

CI (`.github/workflows/catalog-sync.yml`) checks every 6 hours for CLI catalog changes and provider availability/endpoint metadata changes; it opens a `fix(catalog)` PR only when generated files change. If extraction fails, the official pricing page cannot be fetched or parsed, or the model-count safety floor is breached, it opens a `catalog-break` issue and leaves the last-good files intact. The sync fetches run in parallel. The PR auto-merges after **check (test)**, **check (typecheck)**, **check (lint)**, **check (format)**, and **check (pack)** are green. `.github/workflows/release.yml` then runs **semantic-release** (build + verified npm publish via OIDC trusted publishing + GitHub Release + tag). Do not push to `main`.

Publishing uses npm **trusted publishing (OIDC)**: the release workflow requests `id-token: write`, `setup-node` does not set `registry-url`, and no long-lived npm token is stored. Configure the package's trusted publisher once with `scripts/setup-npm-trusted-publishing.sh` (repository `BrainerVirus/opencode-commandcode`, workflow `release.yml`; requires npm with `--allow-publish`, and the script falls back to `npx npm@11.21.3` on older npm). Classic npm tokens were revoked in December 2025 and granular write tokens expire within 90 days, so do not reintroduce `NPM_TOKEN`. Catalog PRs get a real CI run when `RELEASE_SYNC_TOKEN` is a PAT; `GITHUB_TOKEN` can open the PR but GitHub will not start workflows from that event. The catalog-sync checkout uses the default read-only token with `persist-credentials: false`; extraction runs in a child process with a sanitized environment that omits GitHub and npm tokens, the downloaded `command-code` tarball must match npm `dist.integrity`, and all sync fetches time out.

All GitHub Actions are pinned to full commit SHAs with `# vX.Y.Z` comments; `.github/workflows/workflows.yml` runs actionlint and zizmor (`.github/zizmor.yml` enforces hash-pinning) when workflows change, and `.github/dependabot.yml` keeps the pins and devDependencies current weekly with a 7-day cooldown. Release jobs hold least-privilege per-job permissions (top-level `permissions: {}`).

## License

MIT — see [LICENSE](LICENSE). Original copyright [Brent Weatherall](https://github.com/brent-weatherall).
