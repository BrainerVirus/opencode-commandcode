# Dated snapshot labels for rolling models

Status: implemented (2026-12-19)

## Goal

When Command Code publishes a dated snapshot of a rolling `(latest)` model, show the
current snapshot name and release date in OpenCode without inventing an unsupported
callable model ID. Example: wire ID `deepseek/deepseek-v4.1-flash` (Command Code profile
`DeepSeek V4.1 Flash 1214`, official pricing row `deepseek-v4.1-flash-1214`) displays
`DeepSeek V4.1 Flash 1214` and release date `2026-12-14` while its wire ID and OpenCode
config key (`deepseek-v4.1-flash`) stay unchanged.

## Decisions

### Display-only alias, never a fake wire ID

Command Code's live `GET /provider/v1/models` lists only
`deepseek/deepseek-v4.1-flash`; the dated profile page maps to the same API id.
Adding a separate `deepseek/deepseek-v4.1-flash-1214` entry would send an unsupported
wire id (`400 unsupported_model`) and would be dropped by the availability gate. The
sync pipeline therefore keeps one entry per callable wire id and only changes display
metadata. Distinct dated models that Command Code does list as separate callable IDs
(`Qwen/Qwen3.8-Max-0902`, `inclusionai/ling-3.1-flash-1019`, dated Claude IDs) remain
separate selectable entries automatically.

Because the provider does not expose a pinnable dated wire id for the rolling alias,
the plugin cannot offer both "latest" and a separately pin-able "1214" entry that route
differently. The single rolling entry is labelled with the dated snapshot currently
matched to it, so the picker states which version the alias serves.

### Matching rules (`src/costs-docs.ts resolveDatedSnapshots`)

For each live model matched to an official row whose name ends in `(latest)` and whose
live name (when present) also ends in `(latest)`, prefer a valid `MMDD` immediately
before `(latest)` on the active official row. Keep the date in the display name,
drop `(latest)`, and record the actual rolling row ID in the manifest. Use
`<base>-MMDD` only for the models.dev metadata lookup.

Otherwise, look for a separate dated row:

- candidate dated rows share the exact base id prefix plus a `-MMDD` suffix
  (`01`–`12` month, `01`–`31` day);
- the dated row is not deprecated, not `free`, and not already matched to another live
  model;
- there is exactly one candidate (ambiguous/duplicate candidates are skipped);
- official base rates/tiers, context window, and caps (text/vision/reasoning) all match
  the rolling row.

A valid alias renames the catalog entry to the dated official row name
(`applyDatedSnapshots`) while leaving `id`, config key, cost, limits, endpoints, and
variants untouched. Released mapping is recorded in `manifest.json`
`review.datedSnapshots` for auditability.

### Metadata (`src/costs-models-dev.ts`)

The metadata pass accepts optional wire-id → dated official-row-id overrides. When
present, the models.dev lookup prefers the dated row (by segment), so the dated
release date and family flow into the catalog without changing lookup for other models.

### Sync pipeline (`scripts/sync-models.ts`)

After official matching, the dated alias resolver runs against the live inventory and
official rows; names are applied before the models.dev metadata pass (which receives
the dated snapshot ids); manifest review includes applied aliases. Live `/models`
remains the sole callability authority; unavailable ids are still filtered out.

## Verification

- `tests/unit/costs-docs.test.ts`: valid alias and entry rename; mismatched rates,
  context, caps, deprecated row, non-date suffix, duplicate candidates, already-matched
  dated rows, non-`(latest)` base row/entry all skipped.
- `tests/unit/costs-models-dev.test.ts`: metadata uses dated snapshot row's release
  date/family while generic lookup is unchanged.
- `tests/unit/sync-models.test.ts`: retained dated aliases appear in manifest review;
  dropped ids are omitted; manifest schema accepts the field.
- `tests/unit/v2models.test.ts`: V2 model keeps wire/config identity and maps dated
  release time.
- Live sync with `command-code@1.100.1` produces
  `deepseek/deepseek-v4.1-flash` → `DeepSeek V4.1 Flash 1214`, `release_date`
  `2026-12-14`, and manifest `review.datedSnapshots` entry.
