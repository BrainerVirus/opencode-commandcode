# Provider metadata and V2 hardening

Status: implemented (2026-12-19)

## Goal

Close the OpenCode V2 metadata/config and Command Code provider-doc audit findings
without breaking existing wire IDs, config keys, or provider compliance.

## Changes

### Models.dev provider priority and official authority (`src/costs-models-dev.ts`, `src/costs-docs.ts`)

- `ModelsDevRow` records its `provider`; candidate matching prefers `provider: "commandcode"`
  rows for family/release date/status/temperature/limit input/modalities. Fields absent from the
  Command Code row fall back to the consensus of unambiguous third-party rows (except `status`,
  which never falls back when a Command Code row exists); conflicting third-party fields resolve
  to undefined instead of alphabetically-first wins. Cost fallback similarly uses the first
  candidate with a price, preferring the Command Code row.
- `applyOfficialPricing` now applies official capabilities (`caps.vision`/`reasoning`), resets
  stale deprecated status when the official row is active, clamps output limit to context, and
  overrides models.dev modalities/metadata because it runs after them. This fixes GLM-5.2 /
  GLM-5.2-Fast being falsely deprecated and GLM-5.2-Fast falsely image-capable.
- `parseModelsDev` reads `temperature` and status `alpha`.

### OpenCode V2 mappings (`src/v2models.ts`, `src/schemas.ts`)

- Variants are route-aware:
  - Chat: `{ reasoningEffort }` (unchanged).
  - Messages (Claude): `{ thinking: { type: "adaptive", display: "summarized" }, effort }`, or
    `{ thinking: { type: "disabled" } }` for `off`/`none`.
  - Responses: `{ reasoningEffort, reasoningSummary: "auto", include: ["reasoning.encrypted_content"] }`.
- `capabilities.temperature` is emitted when the catalog knows it (from models.dev); omitted
  otherwise. `ModelEntrySchema` accepts `temperature`, `zdr`, and status `alpha`; V2 status type
  includes `alpha`.

### Rich client catalog enrichment (`src/client-catalog.ts`, `src/schemas.ts`, `scripts/sync-models.ts`)

- Fetch `GET /provider/v1/models?view=client` (public CLI catalog endpoint) at sync time with a
  zod boundary (`ClientCatalogPayloadSchema`: schema v1, non-empty, unique ids, lenient optional
  fields). Failure is a soft skip; bare `/models` remains the sole callability authority.
- Visible entries enrich `zdr`, `inputModalities` (intersected to text/image only), `reasoningEfforts`
  (array replaces; null clears), and `maxOutputTokens` (clamped to context). Hidden entries are
  ignored. Descriptions/notices/plan/aliases are not surfaced because OpenCode V2 `Model.Info`
  has no field for them and aliases are not extra callable IDs.
- Sync order: models.dev modalities/metadata → client enrichment → official pricing
  capabilities/status/cost/context last. Manifest review keeps dated snapshot mappings.

### Provider setup/auth (`plugin.ts`, `src/schemas.ts`)

- Plugin config precedence: OpenCode object-form `plugins[].options` > plugin JSON file > schema
  defaults, preserving per-field lenient/fail-safe parsing; `loadCatalogEntries` accepts the
  same options. User-beneficial defaults are on: `zdr` defaults `true` (supported models only
  via per-model overrides) and `sessionIdHeader` defaults `true`; invalid values fail safe on.
- Provider compatibility defaults to `{ supportsPromptCacheKey: false }`, preserving explicit
  user compatibility overrides; Chat already omitted the key and future Responses routes no
  longer send it.
- Integration env method accepts `COMMANDCODE_API_KEY` and `CMD_API_KEY`; integration display name
  is set to `Command Code`; the schema-invalid `Provider.Info.env` field is removed.
- ZDR defaults on for ZDR-capable models: the provider carries `x-cmd-zdr: 1`, while
  models whose catalog entry has `zdr: false` receive a per-model `x-cmd-zdr: 0` header override
  so they remain visible and run non-ZDR instead of a guaranteed `422 cmd_zdr_no_providers`.
  Disable plugin ZDR entirely with `zdr: false` (and unset `CMD_ZDR`); `CMD_ZDR=1` still forces it
  on, and explicit user headers keep winning in their casing-normalized form.

### Docs and tests

- README: corrected Go-plan API wording, documented object-form plugin options, env aliases,
  route-aware variants, per-model ZDR overrides, provider API constraints/errors, and OpenCode
  override knobs.
- New tests for provider-priority/consensus metadata, official caps/status, temperature/alpha,
  route-aware variants, client catalog parsing/enrichment, plugin options precedence, compatibility
  preservation, integration naming, and per-model ZDR overrides.
- Regenerated `models.json`/`manifest.json` from live Command Code data; `manifest.json` records
  the dated snapshot mapping and models carry `temperature`/`zdr` metadata.

## Explicitly deferred / not added

- `settings.provider`, experimental default variants/promotions/speeds, and model-level Claude
  compatibility beta overrides are version-gated/unverified against an entitled live Claude
  account; not enabled preemptively.
- Descriptions/notices/deal quotas/minimumPlan/time-of-day pricing have no native OpenCode
  `Model.Info` field and are documented rather than stored.
- Aliases are not exposed as callable models; `file`/PDF/video modalities remain excluded.
- Responses routing preference, decision model `/systemone`, legacy `/alpha/generate` SDK
  migration, runtime discovery, cache warming/TTL, and extra hooks remain out of scope.
