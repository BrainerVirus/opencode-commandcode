// Named imports avoid pulling zod's namespace export (which eagerly includes
// every locale); only the English default and constructors used here bundle.
import {
  array,
  boolean,
  enum as zodEnum,
  iso,
  literal,
  number,
  object,
  string,
  strictObject,
} from "zod";

/** Canonical catalog model entry. Single source of truth — src/catalog.ts derives its ModelEntry type from here via z.infer; never redeclare the shape there. */
export const ModelEntrySchema = strictObject({
  id: string().min(1),
  name: string().min(1),
  tier: zodEnum(["premium", "open-source"]),
  reasoning: boolean(),
  reasoningEfforts: array(string()).optional(),
  tool_call: boolean(),
  cost: strictObject({
    input: number(),
    output: number(),
    cache_read: number().optional(),
    cache_write: number().optional(),
    context_over_200k: strictObject({
      input: number(),
      output: number(),
      cache_read: number().optional(),
      cache_write: number().optional(),
    }).optional(),
    tiers: array(
      strictObject({
        input: number(),
        output: number(),
        cache_read: number().optional(),
        cache_write: number().optional(),
        tier: strictObject({ type: literal("context"), size: number().int().positive() }),
      }),
    ).optional(),
  }),
  limit: strictObject({
    context: number().int(),
    input: number().int().optional(),
    output: number().int(),
  }),
  family: string().min(1).optional(),
  supported_endpoints: array(string().min(1)).optional(),
  release_date: iso.date().optional(),
  status: zodEnum(["alpha", "active", "beta", "deprecated"]).optional(),
  temperature: boolean().optional(),
  zdr: boolean().optional(),
  attachment: boolean().optional(),
  modalities: strictObject({
    input: array(string()),
    output: array(string()),
  }).optional(),
});

/** Canonical catalog manifest. Single source of truth — src/manifest.ts derives its CatalogManifest type from here via z.infer; never redeclare the shape there. */
export const ManifestSchema = strictObject({
  schemaVersion: literal(1),
  generatedAt: string(),
  pluginVersion: string(),
  commandCodeVersion: string(),
  commandCodeTarball: string(),
  modelCount: number().int(),
  reasoningModelCount: number().int(),
  extraction: strictObject({
    modelCatalog: zodEnum(["ok", "failed"]),
    costCatalog: zodEnum(["cli", "docs", "thirdParty", "free", "fallback", "missing"]),
    costCatalogError: string().nullable(),
  }),
  costSources: strictObject({
    cli: number().int(),
    officialDocs: number().int(),
    thirdParty: number().int(),
    free: number().int(),
    fallback: number().int(),
    unmatched: number().int(),
  }),
  review: strictObject({
    thirdParty: array(string()),
    free: array(string()),
    unmatched: array(string()),
    /** Live provider IDs with no CLI candidate, synthesized from the official pricing page. */
    apiOnly: array(string()).optional(),
    /** Rolling wire IDs displaying a dated official snapshot label, without changing the wire ID. */
    datedSnapshots: array(
      strictObject({
        id: string(),
        officialRowId: string(),
        name: string(),
      }),
    ).optional(),
    unavailable: array(
      strictObject({
        id: string(),
        reason: literal("not-listed-by-provider-api"),
      }),
    ).optional(),
  }).optional(),
  status: zodEnum(["healthy", "degraded", "broken"]),
});

/**
 * OpenAI-style `{ object: "list", data: [{ id }] }` availability payload.
 * Items stay lenient (the provider API returns extra per-model fields);
 * duplicate ids are rejected.
 */
export const AvailabilityPayloadSchema = object({
  object: literal("list"),
  data: array(
    object({
      id: string().min(1),
      name: string().min(1).optional().catch(undefined),
      context_length: number().int().positive().optional().catch(undefined),
      supported_endpoints: array(string().min(1)).optional().catch(undefined),
    }),
  ).min(1),
}).superRefine((payload, ctx) => {
  const seen = new Set<string>();
  for (const item of payload.data) {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: "custom",
        message: `duplicate availability id: ${item.id}`,
      });
      return;
    }
    seen.add(item.id);
  }
});

/** One visible/hidden model object from `GET /provider/v1/models?view=client`. */
export const ClientCatalogModelSchema = object({
  id: string().min(1),
  name: string().min(1).optional().catch(undefined),
  hidden: boolean().optional().catch(undefined),
  zdr: boolean().optional().catch(undefined),
  inputModalities: array(string().min(1)).optional().catch(undefined),
  reasoningEfforts: array(string().min(1)).nullable().optional().catch(undefined),
  maxOutputTokens: number().int().positive().nullable().optional().catch(undefined),
  context_length: number().int().positive().optional().catch(undefined),
});

/**
 * Rich client catalog (`GET /provider/v1/models?view=client`). Kept lenient
 * about extra fields and per-field invalid values; a payload needs schema v1
 * and at least one model with unique ids to be usable for enrichment.
 */
export const ClientCatalogPayloadSchema = object({
  schemaVersion: literal(1),
  data: array(ClientCatalogModelSchema).min(1),
}).superRefine((payload, ctx) => {
  const seen = new Set<string>();
  for (const model of payload.data) {
    if (seen.has(model.id)) {
      ctx.addIssue({ code: "custom", message: `duplicate client catalog id: ${model.id}` });
      return;
    }
    seen.add(model.id);
  }
});

/**
 * Plugin file config (`~/.config/opencode/opencode-commandcode.json`).
 * Deliberately lenient: user config files may carry extra keys, so unknown
 * keys are stripped, and an invalid field falls back on its own without
 * discarding the valid ones. `zdr` and `sessionIdHeader` fail safe instead: a
 * present but invalid value (e.g. the string "true" or "false") keeps their
 * user-safe default on rather than silently disabling it.
 */
export const PluginFileConfigSchema = object({
  disableModelSync: boolean().optional().default(false).catch(false),
  commandCodePackagePath: string().optional().default("").catch(""),
  debugStartupLogs: boolean().optional().default(false).catch(false),
  zdr: boolean().optional().default(true).catch(true),
  sessionIdHeader: boolean().optional().default(true).catch(true),
});
