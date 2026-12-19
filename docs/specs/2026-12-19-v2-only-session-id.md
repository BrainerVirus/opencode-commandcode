# OpenCode V2-only plugin + Command Code session ID header

Status: implemented (2026-12-19)

## Goal

Two coupled changes for the shipped plugin:

1. Drop legacy OpenCode V1 support and ship only the OpenCode V2 `id`/`setup` plugin surface.
2. Send Command Code's required per-conversation `CommandCode-Session-Id` header on every
   Provider API request, with a compliant default and an explicit end-user opt-out.

References:

- [Command Code Provider API — Session ID](https://commandcode.ai/docs/provider#session-id)
- [Command Code error: session_id_required](https://commandcode.ai/docs/troubleshooting/errors/session_id_required)

## A — OpenCode V2 only

OpenCode V1 is deprecated and removed from the plugin:

- `plugin.ts` exports only `default { id: "commandcode", setup }`; the V1 `server()` entrypoint,
  V1 provider-map/auth registration, and V1 SDK package constant are removed.
- `src/catalog.ts` no longer exports `generateOpencodeModels` (V1-only model map); V2 keeps
  `toV2Model`/`generateV2Models` and `toConfigKey`/`modelDisplayName`/`modelApi`.
- `scripts/sync-models.ts` drops `--update-global` and its V1 `provider.commandcode` config
  writes; `package.json` drops the `./server` export and `sync:global` script.
- `index.ts` and `src/entry.ts` stop re-exporting `server`; `createCommandCode` stays.
- README and user-facing docs require OpenCode V2 (`plugins` key) and no longer document V1
  installation, auth, or headers.
- V1-only tests (`tests/unit/plugin.test.ts` auth/config tests, V1 model-map tests) are removed;
  catalog-loading/fallback coverage remains against V2 setup.

## B — `CommandCode-Session-Id` request header

Command Code Provider API requests to `/provider/v1/chat/completions`, `/responses`, and `/messages`
must carry one stable session ID per conversation in the `CommandCode-Session-Id` header from
2026-12-23 00:00 UTC; missing IDs return `400 session_id_required`.

### Default

OpenCode V2 setup registers a `model.request` hook scoped to `{ providerID: "commandcode" }`.
The hook sets `CommandCode-Session-Id` on the outgoing request headers using:

1. OpenCode's existing stable session-affinity header (`X-Session-Id`, then `x-session-affinity`),
   which is shared across parent/fork sessions; otherwise
2. the hook event's `sessionID`.

The resolved value is validated as 1–256 printable ASCII characters and rejects empty values and
literal `null`/`undefined`. When invalid, no header is emitted (OpenCode's own `x-session-id`
fallback, accepted by Command Code, can still reach the request). When enabled, the per-session
value replaces any static `CommandCode-Session-Id` provider header so one conversation cannot share
another's ID.

OpenCode V2 itself already sends `X-Session-Id` / `x-session-affinity` for session affinity, and
Command Code accepts `x-session-id` as a fallback. The explicit canonical header makes the plugin
independent of that fallback and covers every advertised Provider API route.

### Configuration

`~/.config/opencode/opencode-commandcode.json` gains `sessionIdHeader` (default `true`).

- `true` (default): register the `model.request` hook and send the canonical header.
- `false`: do not register the hook; rely on OpenCode's own `x-session-id` fallback or a proxy.
- Any present invalid value fails safe to `true`, matching the `zdr` fail-safe pattern so a typo
  cannot silently break the provider's requirement.

The plugin does not send `prompt_cache_key`; Command Code does not document or require it, and
community evidence is inconsistent. Prompt caching remains server-side and benefits from the stable
session ID.

## Verification

- `tests/unit/plugin-v2.test.ts`: V2-only default export (no `server`), `model.request` hook scope,
  sessionID and affinity-header behavior, invalid ID rejection, and `sessionIdHeader` config.
- `tests/unit/session.test.ts`: value validation, header precedence, static-header overwrite, and
  missing-header no-op.
- `tests/unit/schemas.test.ts`: config defaults and fail-safe invalid `sessionIdHeader`.
- `tests/unit/plugin.test.ts`: V2 catalog loading/startup diagnostics/fallback coverage retained.
- `bun run check` (lint, format, unit tests, typecheck) passes.
