import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import type { ModelEntry } from "./catalog.js";
import { liveEnv, resolveStateDir, type EnvDeps } from "./env.js";
import { causeMessage, errResult, okResult, type LoadResult } from "./load-result.js";
import { ModelEntrySchema } from "./schemas.js";

export type { ModelEntry } from "./catalog.js";

export type StartupSummary = {
  catalogSource: "bundled" | "cache" | "opt-in-local";
  commandCodeVersion: string | null;
  modelCount: number;
  reasoningModelCount: number;
  degraded: boolean;
  degradedReason: string | null;
};

export function pluginStateDir(deps: EnvDeps = liveEnv): string {
  return resolveStateDir(deps);
}

/**
 * Explicit cache read: hit yields the models, anything else yields the
 * reason (missing file, empty/invalid content, unreadable JSON).
 */
export function readCatalogCacheResult(
  dir?: string,
  deps: EnvDeps = liveEnv,
): LoadResult<ModelEntry[]> {
  const cacheDir = dir ?? resolveStateDir(deps);
  const path = join(cacheDir, "catalog-cache.json");
  if (!existsSync(path)) return errResult("catalog cache missing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  } catch (error) {
    return errResult(`catalog cache unreadable: ${causeMessage(error)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return errResult("catalog cache empty");
  const models: ModelEntry[] = [];
  for (let index = 0; index < parsed.length; index++) {
    const result = ModelEntrySchema.safeParse(parsed[index]);
    if (!result.success) {
      const detail = result.error.issues.map((issue) => issue.message).join("; ");
      return errResult(`catalog cache invalid: entry ${index}: ${detail}`);
    }
    models.push(result.data);
  }
  return okResult(models);
}

/** Compat wrapper: explicit-dir callers that only need value-or-null. */
export function readCatalogCache(dir?: string, deps: EnvDeps = liveEnv): ModelEntry[] | null {
  const result = readCatalogCacheResult(dir, deps);
  return result.ok ? result.value : null;
}

function writeIfChanged(path: string, content: string): void {
  try {
    if (readFileSync(path, "utf-8") === content) return;
  } catch {
    // missing or unreadable existing file: write below
  }
  writeFileSync(path, content, "utf-8");
}

export function writeCatalogCache(dir: string, models: ModelEntry[]): void {
  mkdirSync(dir, { recursive: true });
  writeIfChanged(join(dir, "catalog-cache.json"), JSON.stringify(models) + "\n");
}

export function writeStartupSummary(dir: string, summary: StartupSummary): void {
  mkdirSync(dir, { recursive: true });
  writeIfChanged(join(dir, "startup.json"), JSON.stringify(summary) + "\n");
}
