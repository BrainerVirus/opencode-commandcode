import { z } from "zod";

/** Canonical catalog model entry. Single source of truth — src/catalog.ts derives its ModelEntry type from here via z.infer; never redeclare the shape there. */
export const ModelEntrySchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  tier: z.enum(["premium", "open-source"]),
  reasoning: z.boolean(),
  reasoningEfforts: z.array(z.string()).optional(),
  tool_call: z.boolean(),
  cost: z.strictObject({
    input: z.number(),
    output: z.number(),
    cache_read: z.number().optional(),
    cache_write: z.number().optional(),
    context_over_200k: z
      .strictObject({
        input: z.number(),
        output: z.number(),
        cache_read: z.number().optional(),
        cache_write: z.number().optional(),
      })
      .optional(),
    tiers: z
      .array(
        z.strictObject({
          input: z.number(),
          output: z.number(),
          cache_read: z.number().optional(),
          cache_write: z.number().optional(),
          tier: z.strictObject({ type: z.literal("context"), size: z.number().int().positive() }),
        }),
      )
      .optional(),
  }),
  limit: z.strictObject({
    context: z.number().int(),
    input: z.number().int().optional(),
    output: z.number().int(),
  }),
  family: z.string().min(1).optional(),
  supported_endpoints: z.array(z.string().min(1)).optional(),
  release_date: z.iso.date().optional(),
  status: z.enum(["alpha", "active", "beta", "deprecated"]).optional(),
  temperature: z.boolean().optional(),
  zdr: z.boolean().optional(),
  attachment: z.boolean().optional(),
  modalities: z
    .strictObject({
      input: z.array(z.string()),
      output: z.array(z.string()),
    })
    .optional(),
});

/** Canonical catalog manifest. Single source of truth — src/manifest.ts derives its CatalogManifest type from here via z.infer; never redeclare the shape there. */
export const ManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  pluginVersion: z.string(),
  commandCodeVersion: z.string(),
  commandCodeTarball: z.string(),
  modelCount: z.number().int(),
  reasoningModelCount: z.number().int(),
  extraction: z.strictObject({
    modelCatalog: z.enum(["ok", "failed"]),
    costCatalog: z.enum(["cli", "docs", "thirdParty", "free", "fallback", "missing"]),
    costCatalogError: z.string().nullable(),
  }),
  costSources: z.strictObject({
    cli: z.number().int(),
    officialDocs: z.number().int(),
    thirdParty: z.number().int(),
    free: z.number().int(),
    fallback: z.number().int(),
    unmatched: z.number().int(),
  }),
  review: z
    .strictObject({
      thirdParty: z.array(z.string()),
      free: z.array(z.string()),
      unmatched: z.array(z.string()),
      /** Live provider IDs with no CLI candidate, synthesized from the official pricing page. */
      apiOnly: z.array(z.string()).optional(),
      /** Rolling wire IDs displaying a dated official snapshot label, without changing the wire ID. */
      datedSnapshots: z
        .array(
          z.strictObject({
            id: z.string(),
            officialRowId: z.string(),
            name: z.string(),
          }),
        )
        .optional(),
      unavailable: z
        .array(
          z.strictObject({
            id: z.string(),
            reason: z.literal("not-listed-by-provider-api"),
          }),
        )
        .optional(),
    })
    .optional(),
  status: z.enum(["healthy", "degraded", "broken"]),
});

/**
 * OpenAI-style `{ object: "list", data: [{ id }] }` availability payload.
 * Items stay lenient (the provider API returns extra per-model fields);
 * duplicate ids are rejected.
 */
export const AvailabilityPayloadSchema = z
  .object({
    object: z.literal("list"),
    data: z
      .array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1).optional().catch(undefined),
          context_length: z.number().int().positive().optional().catch(undefined),
          supported_endpoints: z.array(z.string().min(1)).optional().catch(undefined),
        }),
      )
      .min(1),
  })
  .superRefine((payload, ctx) => {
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
export const ClientCatalogModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional().catch(undefined),
  hidden: z.boolean().optional().catch(undefined),
  zdr: z.boolean().optional().catch(undefined),
  inputModalities: z.array(z.string().min(1)).optional().catch(undefined),
  reasoningEfforts: z.array(z.string().min(1)).nullable().optional().catch(undefined),
  maxOutputTokens: z.number().int().positive().nullable().optional().catch(undefined),
  context_length: z.number().int().positive().optional().catch(undefined),
});

/**
 * Rich client catalog (`GET /provider/v1/models?view=client`). Kept lenient
 * about extra fields and per-field invalid values; a payload needs schema v1
 * and at least one model with unique ids to be usable for enrichment.
 */
export const ClientCatalogPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    data: z.array(ClientCatalogModelSchema).min(1),
  })
  .superRefine((payload, ctx) => {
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
 * provider-compliance default on rather than silently disabling it.
 */
export const PluginFileConfigSchema = z.object({
  disableModelSync: z.boolean().optional().default(false).catch(false),
  commandCodePackagePath: z.string().optional().default("").catch(""),
  debugStartupLogs: z.boolean().optional().default(false).catch(false),
  zdr: z.boolean().optional().default(false).catch(true),
  sessionIdHeader: z.boolean().optional().default(true).catch(true),
});
