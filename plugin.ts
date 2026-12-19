// OpenCode V2-only plugin entrypoint. Legacy OpenCode V1 server/config support is removed.
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { z } from "zod";
import { loadCatalogFromLocalCommandCodeResult, type ModelEntry } from "./src/catalog.js";
import { readCatalogCacheResult, writeCatalogCache, writeStartupSummary } from "./src/startup.js";
import { liveEnv, resolveStateDir, type EnvDeps } from "./src/env.js";
import { causeMessage, errResult, okResult, type LoadResult } from "./src/load-result.js";
import type { CatalogManifest } from "./src/manifest.js";
import { generateV2Models } from "./src/v2models.js";
import { catalogPaths } from "./src/paths.js";
import { ManifestSchema, ModelEntrySchema, PluginFileConfigSchema } from "./src/schemas.js";
import { applySessionIdHeader } from "./src/session.js";
import { findZdrHeader, withZdrHeaders, zdrEnabled, zdrFromEnvValue } from "./src/zdr.js";

const { models: MODELS_PATH, manifest: MANIFEST_PATH, version: VERSION_PATH } = catalogPaths();

// V2 uses OpenCode's native runtime so provider settings such as baseURL survive
// registry materialization.
const V2_PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible";
const PROVIDER_API_BASE_URL = "https://api.commandcode.ai/provider/v1";

type PluginFileConfig = z.infer<typeof PluginFileConfigSchema>;

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Plugin config precedence: OpenCode object-form `plugins[].options` overrides
 * the per-user JSON file, which overrides schema defaults. Unknown keys are
 * stripped and each field keeps the lenient/fail-safe schema behavior.
 */
function loadPluginConfig(deps: EnvDeps = liveEnv, options?: unknown): PluginFileConfig {
  const dir = join(deps.homedir(), ".config", "opencode");
  const configPath = [
    join(dir, "opencode-commandcode.json"),
    join(dir, "commandcode-go-opencode-provider.json"),
  ].find((p) => existsSync(p));
  let fileRaw: Record<string, unknown> = {};
  if (configPath) {
    try {
      const raw = JSON.parse(readFileSync(configPath, "utf-8")) as unknown;
      fileRaw = recordValue(raw) ?? {};
    } catch {
      fileRaw = {};
    }
  }
  const optionRaw = recordValue(options);
  const merged: Record<string, unknown> = { ...fileRaw };
  if (optionRaw) {
    for (const [key, value] of Object.entries(optionRaw)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  const parsed = PluginFileConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : PluginFileConfigSchema.parse({});
}

export type { ModelEntry };

type BundledModels = { models: ModelEntry[]; dropped: number; dropReasons: string[] };

/** Explicit bundled read: parsed models plus the reason when unavailable. */
function loadBundledModels(): LoadResult<BundledModels> {
  let raw: string;
  try {
    raw = readFileSync(MODELS_PATH, "utf-8");
  } catch (error) {
    return errResult(`bundled models.json unreadable: ${causeMessage(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    return errResult(`bundled models.json invalid JSON: ${causeMessage(error)}`);
  }
  if (!Array.isArray(parsed)) return errResult("bundled models.json is not an array");
  const models: ModelEntry[] = [];
  const dropReasons: string[] = [];
  for (let index = 0; index < parsed.length; index++) {
    const result = ModelEntrySchema.safeParse(parsed[index]);
    if (result.success) models.push(result.data);
    else if (dropReasons.length < 3) {
      const detail = result.error.issues.map((issue) => issue.message).join("; ");
      dropReasons.push(`entry ${index}: ${detail}`);
    }
  }
  return okResult({ models, dropped: parsed.length - models.length, dropReasons });
}

/** Explicit manifest read: `ok(null)` is a missing file (version falls back). */
function readBundledManifest(): LoadResult<CatalogManifest | null> {
  if (!existsSync(MANIFEST_PATH)) return okResult(null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as unknown;
  } catch (error) {
    return errResult(`bundled manifest.json unreadable: ${causeMessage(error)}`);
  }
  const result = ManifestSchema.safeParse(parsed);
  if (!result.success) {
    const detail = result.error.issues.map((issue) => issue.message).join("; ");
    return errResult(`bundled manifest.json invalid: ${detail}`);
  }
  return okResult(result.data);
}

/** Explicit version read: manifest first, `_version.txt` fallback, else a reason. */
function readBundledVersion(): LoadResult<string | null> {
  const manifest = readBundledManifest();
  if (manifest.ok && manifest.value?.commandCodeVersion) {
    return okResult(manifest.value.commandCodeVersion);
  }
  if (!existsSync(VERSION_PATH)) return errResult("version file missing");
  try {
    const first = readFileSync(VERSION_PATH, "utf-8").split("\n")[0]?.trim();
    if (!first) return errResult("version file empty");
    return okResult(first);
  } catch (error) {
    return errResult(`version file unreadable: ${causeMessage(error)}`);
  }
}

export type CatalogLoad = {
  models: ModelEntry[];
  catalogSource: "bundled" | "cache" | "opt-in-local";
  commandCodeVersion: string | null;
  degraded: boolean;
  degradedReason: string | null;
};

export function loadCatalogEntries(deps: EnvDeps = liveEnv, options?: unknown): CatalogLoad {
  const pluginCfg = loadPluginConfig(deps, options);
  const override =
    pluginCfg.commandCodePackagePath?.trim() ||
    deps.getEnv("COMMANDCODE_PACKAGE_PATH")?.trim() ||
    "";

  let models: ModelEntry[] = [];
  let catalogSource: CatalogLoad["catalogSource"] = "bundled";
  let commandCodeVersion: string | null = null;
  let degraded = false;
  const reasons: string[] = [];

  if (override) {
    const local = loadCatalogFromLocalCommandCodeResult({ packagePath: override }, deps);
    if (local.ok && local.value && local.value.models.length > 0) {
      models = local.value.models;
      catalogSource = "opt-in-local";
      commandCodeVersion = local.value.version;
    } else if (!local.ok) {
      reasons.push(`local override failed (${local.reason})`);
    } else {
      reasons.push("local override produced no models");
    }
  }

  if (models.length === 0) {
    const bundled = loadBundledModels();
    if (bundled.ok) {
      models = bundled.value.models;
      catalogSource = "bundled";
      const version = readBundledVersion();
      commandCodeVersion = version.ok ? version.value : null;
      const manifest = readBundledManifest();
      if (
        manifest.ok &&
        manifest.value &&
        (manifest.value.status === "degraded" || manifest.value.status === "broken")
      ) {
        degraded = true;
        reasons.push(
          manifest.value.status === "broken"
            ? "bundled catalog marked broken"
            : "bundled catalog has models with no listed price",
        );
      }
      if (bundled.value.dropped > 0) {
        degraded = true;
        const details =
          bundled.value.dropReasons.length > 0 ? `: ${bundled.value.dropReasons.join("; ")}` : "";
        reasons.push(
          `dropped ${bundled.value.dropped} invalid bundled model ${bundled.value.dropped === 1 ? "entry" : "entries"}${details}`,
        );
      }
    } else {
      const cached = readCatalogCacheResult(undefined, deps);
      if (cached.ok) {
        models = cached.value;
        catalogSource = "cache";
        degraded = true;
        reasons.push(`bundled models.json failed (${bundled.reason}); using last-good cache`);
      } else {
        degraded = true;
        reasons.push(`no bundled catalog (${bundled.reason}) and no cache (${cached.reason})`);
      }
    }
  }

  // Override notes only sharpen an already-degraded report; a healthy
  // bundled load stays non-degraded exactly as before.
  return {
    models,
    catalogSource,
    commandCodeVersion,
    degraded,
    degradedReason: degraded ? reasons.join("; ") : null,
  };
}

function persistCatalogSideEffects(
  load: CatalogLoad,
  debug: boolean,
  deps: EnvDeps = liveEnv,
): void {
  if (load.models.length > 0) {
    try {
      writeCatalogCache(resolveStateDir(deps), load.models);
    } catch {
      // ignore cache write
    }
  }

  const summary = {
    catalogSource: load.catalogSource,
    commandCodeVersion: load.commandCodeVersion,
    modelCount: load.models.length,
    reasoningModelCount: load.models.filter((m) => m.reasoning).length,
    degraded: load.degraded,
    degradedReason: load.degradedReason,
  };
  try {
    writeStartupSummary(resolveStateDir(deps), summary);
  } catch {
    // ignore
  }
  if (debug) {
    console.warn("[commandcode]", JSON.stringify(summary));
  }
}

/** V2 setup: provider inventory, models, API-key integration, and per-session request headers. */
async function setup(ctx: any): Promise<void> {
  const pluginCfg = loadPluginConfig(liveEnv, ctx?.options);
  const debug = pluginCfg.debugStartupLogs === true;
  const zdr = zdrEnabled(pluginCfg);
  const sessionIdHeader = pluginCfg.sessionIdHeader !== false;
  const load = loadCatalogEntries(liveEnv, ctx?.options);
  persistCatalogSideEffects(load, debug);
  const v2models = generateV2Models(load.models);
  const v2modelsZdrSafe = generateV2Models(load.models.filter((model) => model.zdr !== false));

  await ctx.provider.transform((editor: any) => {
    const existing = editor.get("commandcode");
    // An explicit user x-cmd-zdr: 0 override (preserved below) means requests
    // are not ZDR-routed, so keep the full catalog visible in that case.
    const userZdr = findZdrHeader(existing?.headers);
    const zdrActive = zdr && (userZdr === undefined || zdrFromEnvValue(String(userZdr)));
    const modelsForProvider = zdrActive ? v2modelsZdrSafe : v2models;
    if (!existing) {
      editor.add({
        info: {
          id: "commandcode",
          name: "Command Code",
          activation: "auto",
          integrationID: "commandcode",
          package: V2_PROVIDER_PACKAGE,
          compatibility: { supportsPromptCacheKey: false },
          // Provider headers reach every model of the provider, including the
          // Messages/Responses package a model may select instead of the default.
          ...(zdr ? { headers: withZdrHeaders(undefined, true) } : {}),
          settings: {
            baseURL: PROVIDER_API_BASE_URL,
          },
        },
        models: modelsForProvider,
      });
      return;
    }
    editor.update("commandcode", (provider: any) => {
      provider.name = provider.name ?? "Command Code";
      provider.activation = provider.activation ?? "auto";
      provider.integrationID = provider.integrationID ?? "commandcode";
      provider.compatibility = {
        supportsPromptCacheKey: false,
        ...recordValue(provider.compatibility),
      };
      if (zdr) provider.headers = withZdrHeaders(provider.headers, true);
      provider.settings = provider.settings ?? {};
      if (typeof provider.settings === "object") {
        if (!provider.settings.baseURL) provider.settings.baseURL = PROVIDER_API_BASE_URL;
      }
    });
    editor.models.set("commandcode", modelsForProvider);
  });

  await ctx.integration.transform((editor: any) => {
    if (typeof editor.update === "function") {
      editor.update("commandcode", (integration: any) => {
        if (!integration.name || integration.name === "commandcode") {
          integration.name = "Command Code";
        }
      });
    }
    editor.method.update({
      integrationID: "commandcode",
      method: { type: "key", label: "API Key" },
    });
    editor.method.update({
      integrationID: "commandcode",
      method: { type: "env", names: ["COMMANDCODE_API_KEY", "CMD_API_KEY"] },
    });
  });

  if (sessionIdHeader && typeof ctx.session?.hook === "function") {
    await ctx.session.hook(
      "model.request",
      async (event: any) => {
        applySessionIdHeader(event);
      },
      { providerID: "commandcode" },
    );
  }
}

export default { id: "commandcode", setup };
