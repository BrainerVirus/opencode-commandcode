import {
  appendFileSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from "fs";
import { join } from "path";
import { homedir, tmpdir } from "os";
import { execSync } from "child_process";
import { isDeepStrictEqual } from "node:util";
import {
  NPM_PACKAGE,
  MODELS_API_URL,
  extractCostData,
  buildCostMap,
  filterCatalogByAvailability,
  generateOpencodeModels,
  loadCatalogFromBundle,
  loadCatalogFromLocalCommandCode,
  parseAvailabilityModels,
  sortModelEntries,
  type ModelEntry,
  type ProviderModelMetadata,
} from "@/src/catalog.js";
import { ModelEntrySchema } from "@/src/schemas.js";
import {
  OFFICIAL_PRICING_URL,
  applyDocCosts,
  applyOfficialPricing,
  fetchOfficialModelsMarkdown,
  fetchOfficialPricingHtml,
  matchOfficialRows,
  parseModelsTable,
  parseOfficialPricingRows,
  synthesizeApiOnlyEntries,
  type OfficialModelRow,
} from "@/src/costs-docs.js";
import {
  applyFreeCosts,
  applyModelsDevCosts,
  applyModelsDevCostTiers,
  applyModelsDevMetadata,
  applyModelsDevModalities,
  fetchModelsDevJson,
  parseModelsDev,
} from "@/src/costs-models-dev.js";
import {
  buildManifest,
  commandCodeTarballUrl,
  countCostSources,
  lastSuccessfulModelCount,
  meetsModelCountFloor,
  withUnavailableIds,
  writeManifest,
  type CatalogManifest,
} from "@/src/manifest.js";

export type SyncArtifacts = {
  models: ModelEntry[];
  version: string;
  manifest: CatalogManifest;
};

function readPriorManifest(): CatalogManifest | null {
  if (!existsSync(MANIFEST_PATH)) return null;
  try {
    return JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as CatalogManifest;
  } catch {
    return null;
  }
}

function readPriorModels(): ModelEntry[] {
  if (!existsSync(MODELS_JSON)) return [];
  try {
    const entries: unknown = JSON.parse(readFileSync(MODELS_JSON, "utf-8"));
    return Array.isArray(entries)
      ? entries.flatMap((entry) => {
          const parsed = ModelEntrySchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [];
  } catch {
    return [];
  }
}

async function fetchAvailabilityModels(): Promise<ReturnType<typeof parseAvailabilityModels>> {
  const resp = await fetch(MODELS_API_URL);
  if (!resp.ok) throw new Error(`models endpoint returned ${resp.status}`);
  let payload: unknown;
  try {
    payload = await resp.json();
  } catch {
    throw new Error("models endpoint returned invalid JSON");
  }
  return parseAvailabilityModels(payload);
}

/** Build all model, version, and manifest contents before the first write. */
export function buildSyncArtifacts(input: {
  candidates: ModelEntry[];
  version: string;
  sourceLabel: string;
  pluginVersion: string;
  availabilityModels: ProviderModelMetadata[];
  priorModels: ModelEntry[];
  priorManifest: CatalogManifest | null;
  cliIds: Set<string>;
  docIds: Set<string>;
  thirdPartyIds: Set<string>;
  freeIds: Set<string>;
  apiOnlyIds?: Set<string>;
  generatedAt: string;
}): SyncArtifacts {
  const { retained, unavailable } = filterCatalogByAvailability(
    input.candidates,
    input.availabilityModels.map((model) => model.id),
  );
  const last = lastSuccessfulModelCount(input.priorManifest);
  if (!meetsModelCountFloor(retained.length, last)) {
    throw new Error(`filtered model count ${retained.length} below floor (lastSuccessful=${last})`);
  }
  const availabilityById = new Map(
    input.availabilityModels.map((model) => [model.id, model] as const),
  );
  const priorById = new Map(input.priorModels.map((model) => [model.id, model] as const));
  const models = retained.map((entry) => {
    const endpoints =
      availabilityById.get(entry.id)?.supported_endpoints ??
      entry.supported_endpoints ??
      priorById.get(entry.id)?.supported_endpoints;
    return endpoints === undefined ? entry : { ...entry, supported_endpoints: endpoints };
  });
  const costSources = countCostSources({
    modelIds: retained.map((e) => e.id),
    cliIds: input.cliIds,
    officialDocIds: input.docIds,
    thirdPartyIds: input.thirdPartyIds,
    freeIds: input.freeIds,
  });
  const unmatchedIds = retained
    .filter(
      (e) =>
        !input.cliIds.has(e.id) &&
        !input.docIds.has(e.id) &&
        !input.freeIds.has(e.id) &&
        !input.thirdPartyIds.has(e.id),
    )
    .map((e) => e.id);
  const manifest = buildManifest({
    pluginVersion: input.pluginVersion,
    commandCodeVersion: input.version,
    commandCodeTarball: commandCodeTarballUrl(input.version),
    modelCount: retained.length,
    reasoningModelCount: retained.filter((e) => e.reasoning).length,
    modelCatalogOk: true,
    costSources,
    review: withUnavailableIds(
      {
        thirdParty: [...input.thirdPartyIds],
        free: [...input.freeIds],
        unmatched: unmatchedIds,
      },
      unavailable,
    ),
    generatedAt: input.generatedAt,
  });
  const retainedIds = new Set(retained.map((e) => e.id));
  const apiOnly = [...(input.apiOnlyIds ?? [])].filter((id) => retainedIds.has(id)).sort();
  if (apiOnly.length > 0) {
    manifest.review = {
      ...(manifest.review ?? { thirdParty: [], free: [], unmatched: [] }),
      apiOnly,
    };
  }
  if (
    input.priorManifest &&
    isDeepStrictEqual(models, input.priorModels) &&
    isDeepStrictEqual({ ...manifest, generatedAt: "" }, { ...input.priorManifest, generatedAt: "" })
  ) {
    manifest.generatedAt = input.priorManifest.generatedAt;
  }
  return { models, version: input.version, manifest };
}

export type OfficialPricingResult =
  | { ok: true; rows: OfficialModelRow[] }
  | { ok: false; warning: string };

/**
 * Parse the official pricing page. A missing or unparseable page is a soft
 * failure: the caller keeps the previous artifacts and reports the warning.
 */
export function resolveOfficialPricing(html: string): OfficialPricingResult {
  const rows = html ? parseOfficialPricingRows(html) : [];
  if (rows.length > 0) return { ok: true, rows };
  return {
    ok: false,
    warning: `Official pricing page ${OFFICIAL_PRICING_URL} returned no parseable model rows; kept the previous models.json and manifest.json.`,
  };
}

/** Append a warning to the GitHub Actions step summary when one is available. */
export function appendStepSummaryWarning(
  warning: string,
  summaryPath: string | undefined = process.env.GITHUB_STEP_SUMMARY,
): void {
  console.warn(`WARNING: ${warning}`);
  if (!summaryPath) return;
  appendFileSync(summaryPath, `> [!WARNING]\n> ${warning}\n\n`, "utf-8");
}

/** Run the artifact-producing part of sync only when official pricing is available. */
export async function runOfficialPricingStep(
  official: OfficialPricingResult,
  sync: (rows: OfficialModelRow[]) => Promise<void>,
  summaryPath?: string,
): Promise<boolean> {
  if (!official.ok) {
    appendStepSummaryWarning(official.warning, summaryPath);
    return false;
  }
  console.log(`  Official model rows: ${official.rows.length}`);
  await sync(official.rows);
  return true;
}

/** Live context windows that disagree with the official catalog context. */
export function contextMismatches(
  models: ModelEntry[],
  liveModels: ProviderModelMetadata[],
): string[] {
  const live = new Map(liveModels.map((model) => [model.id, model.context_length] as const));
  return models.flatMap((model) => {
    const length = live.get(model.id);
    return length !== undefined && length !== model.limit.context
      ? [`${model.id} (catalog ${model.limit.context}, live ${length})`]
      : [];
  });
}

function cliCostIds(source: string): Set<string> {
  try {
    return new Set(buildCostMap(extractCostData(source)).keys());
  } catch {
    return new Set();
  }
}

const PROJECT_ROOT = join(import.meta.dir, "..");
const MODELS_JSON = join(PROJECT_ROOT, "models.json");
const VERSION_PATH = join(PROJECT_ROOT, "_version.txt");
const MANIFEST_PATH = join(PROJECT_ROOT, "manifest.json");
const PACKAGE_JSON = join(PROJECT_ROOT, "package.json");
const GLOBAL_CONFIG = join(homedir(), ".config", "opencode", "opencode.jsonc");
const TMP_DIR = join(tmpdir(), "cc-model-sync");

async function fetchLatestBundle(): Promise<{ source: string; version: string }> {
  console.log(`Fetching latest ${NPM_PACKAGE} metadata...`);
  const metaResp = await fetch(`https://registry.npmjs.org/${NPM_PACKAGE}/latest`);
  if (!metaResp.ok) throw new Error(`npm registry returned ${metaResp.status}`);
  const meta = await metaResp.json();
  const version = meta.version as string;
  const tarball = meta.dist.tarball as string;
  console.log(`  Latest version: ${version}`);
  console.log(`  Tarball: ${tarball}`);

  mkdirSync(TMP_DIR, { recursive: true });
  const tgzPath = join(TMP_DIR, `${NPM_PACKAGE}.tgz`);

  console.log("Downloading tarball...");
  const tarballResp = await fetch(tarball);
  if (!tarballResp.ok) throw new Error(`tarball download returned ${tarballResp.status}`);
  const buffer = Buffer.from(await tarballResp.arrayBuffer());
  writeFileSync(tgzPath, buffer);

  console.log("Extracting...");
  execSync(`tar -xzf "${tgzPath}" -C "${TMP_DIR}"`, { stdio: "pipe" });

  const pkgRoot = join(TMP_DIR, "package");
  const candidates = [join(pkgRoot, "dist", "cli.mjs"), join(pkgRoot, "dist", "index.mjs")];
  const bundlePath =
    candidates.find((p) => existsSync(p) && statSync(p).size >= 4096) ??
    candidates.find((p) => existsSync(p));
  if (!bundlePath) throw new Error(`Bundle not found under ${pkgRoot}/dist`);

  const source = readFileSync(bundlePath, "utf-8");

  rmSync(TMP_DIR, { recursive: true, force: true });

  return { source, version };
}

function stripJsonc(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') {
      const start = i;
      i++;
      while (i < input.length && input[i] !== '"') {
        if (input[i] === "\\") i++;
        i++;
      }
      i++;
      out += input.slice(start, i);
    } else if (ch === "/" && input[i + 1] === "/") {
      while (i < input.length && input[i] !== "\n") i++;
    } else if (ch === "/" && input[i + 1] === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function updateGlobalConfig(modelsObj: Record<string, unknown>) {
  if (!existsSync(GLOBAL_CONFIG)) {
    console.log(`  Global config not found at ${GLOBAL_CONFIG}, skipping`);
    return;
  }

  const raw = readFileSync(GLOBAL_CONFIG, "utf-8");
  const jsonStr = stripJsonc(raw);

  let config: any;
  try {
    config = JSON.parse(jsonStr);
  } catch {
    console.error("  Failed to parse global config as JSON after stripping comments");
    return;
  }

  if (!config.provider) config.provider = {};
  if (!config.provider.commandcode) {
    config.provider.commandcode = {
      // V1 `npm` is an AI SDK package (not this plugin package) and the
      // OpenAI-compatible SDK needs the Provider API base URL.
      npm: "@ai-sdk/openai-compatible",
      name: "Command Code",
      env: ["COMMANDCODE_API_KEY"],
      options: { baseURL: "https://api.commandcode.ai/provider/v1" },
    };
  }
  config.provider.commandcode.models = modelsObj;

  const output = JSON.stringify(config, null, 2) + "\n";
  writeFileSync(GLOBAL_CONFIG, output, "utf-8");
  console.log(`  Updated ${GLOBAL_CONFIG}`);
}

async function main() {
  const args = process.argv.slice(2);
  const shouldUpdateGlobal = args.includes("--update-global");
  const forceRemote = args.includes("--remote");

  console.log("Fetching callable model availability...");
  const vendorModels = await fetchAvailabilityModels();
  console.log(`  Callable models: ${vendorModels.length}`);

  console.log("Fetching official pricing page...");
  const official = resolveOfficialPricing(await fetchOfficialPricingHtml());
  await runOfficialPricingStep(official, (rows) =>
    syncCatalog(vendorModels, rows, { forceRemote, shouldUpdateGlobal }),
  );
}

async function syncCatalog(
  vendorModels: ProviderModelMetadata[],
  officialRows: OfficialModelRow[],
  { forceRemote, shouldUpdateGlobal }: { forceRemote: boolean; shouldUpdateGlobal: boolean },
) {
  const availableIds = vendorModels.map((model) => model.id);
  const vendorContextLengths = new Map<string, number>();
  for (const model of vendorModels) {
    if (model.context_length !== undefined) {
      vendorContextLengths.set(model.id.toLowerCase(), model.context_length);
    }
  }

  let version: string;
  let sourceLabel: string;
  let bundleSource: string | null = null;

  const local = !forceRemote ? loadCatalogFromLocalCommandCode({ vendorContextLengths }) : null;
  let candidates: ModelEntry[];
  if (local) {
    candidates = local.models;
    version = local.version;
    bundleSource = local.bundleSource;
    sourceLabel = `local ${local.root}`;
    console.log(`Loaded catalog from local command-code@${version}`);
    console.log(`  Path: ${local.root}`);
    console.log(`  Models: ${candidates.length}`);
  } else {
    const bundle = await fetchLatestBundle();
    version = bundle.version;
    bundleSource = bundle.source;
    sourceLabel = `npm tarball v${version}`;
    console.log(`Read CLI bundle v${version} (${(bundle.source.length / 1024).toFixed(0)} KB)`);
    console.log("Extracting model catalog...");
    candidates = loadCatalogFromBundle(bundle.source, vendorContextLengths);
    console.log(`  Found ${candidates.length} models`);
  }

  const priorManifest = readPriorManifest();
  const priorModels = readPriorModels();
  // Enrichment mutates entries in place, so filter the extracted candidates
  // first and run the floor gate before any cost work or artifact write.
  const prefiltered = filterCatalogByAvailability(candidates, availableIds);
  console.log(
    `  Retained ${prefiltered.retained.length}, excluded ${prefiltered.unavailable.length} unavailable`,
  );
  const last = lastSuccessfulModelCount(priorManifest);
  if (!meetsModelCountFloor(prefiltered.retained.length, last)) {
    throw new Error(
      `filtered model count ${prefiltered.retained.length} below floor (lastSuccessful=${last}); leaving generated artifacts unchanged`,
    );
  }
  const officialMatches = matchOfficialRows(vendorModels, officialRows);
  const synthesized = synthesizeApiOnlyEntries({
    liveModels: vendorModels,
    candidateIds: new Set(prefiltered.retained.map((e) => e.id)),
    matches: officialMatches,
  });
  const apiOnlyIds = new Set(synthesized.entries.map((e) => e.id));
  console.log(
    `  Synthesized ${apiOnlyIds.size} API-only models from the official pricing page` +
      (synthesized.skipped.length ? ` (skipped ${synthesized.skipped.join(", ")})` : ""),
  );
  const entries = sortModelEntries([...prefiltered.retained, ...synthesized.entries]);

  const bundleCliIds = bundleSource ? cliCostIds(bundleSource) : new Set<string>();
  const cliIds = new Set([...bundleCliIds].filter((id) => !apiOnlyIds.has(id)));
  const docIds = new Set<string>();
  const docsMd = await fetchOfficialModelsMarkdown();
  if (docsMd) {
    const filled = applyDocCosts(entries, parseModelsTable(docsMd), cliIds, docIds);
    console.log(
      `  Applied official-docs costs to ${filled} models (${cliIds.size} kept CLI costs)`,
    );
  } else {
    console.log("  Official docs returned no parseable cost table; keeping CLI costs");
  }

  const priced = new Set([...cliIds, ...docIds]);
  const freeIds = new Set<string>();
  const freeFilled = applyFreeCosts(entries, priced, freeIds);
  console.log(`  Applied free SKU $0 to ${freeFilled} models`);

  const thirdPartyIds = new Set<string>();
  const skipAfterFree = new Set([...priced, ...freeIds]);
  let modelsDevRows: ReturnType<typeof parseModelsDev> = [];
  try {
    const modelsDevJson = await fetchModelsDevJson();
    modelsDevRows = parseModelsDev(modelsDevJson);
    const filled = applyModelsDevCosts(entries, modelsDevRows, skipAfterFree, thirdPartyIds);
    console.log(`  Applied models.dev costs to ${filled} models`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`  models.dev fill skipped: ${message}`);
  }
  // Official billed rates, tiers and context windows override every earlier
  // cost source for the models the pricing page lists.
  const officialIds = new Set<string>();
  const officialFilled = applyOfficialPricing(entries, officialMatches, officialIds);
  console.log(`  Applied official pricing-page rates and context to ${officialFilled} models`);
  for (const id of officialIds) {
    cliIds.delete(id);
    docIds.add(id);
    thirdPartyIds.delete(id);
    freeIds.delete(id);
  }
  const modalityFilled = applyModelsDevModalities(entries, modelsDevRows);
  console.log(`  Applied models.dev modalities to ${modalityFilled} models`);
  const metadataFilled = applyModelsDevMetadata(entries, modelsDevRows);
  console.log(`  Applied models.dev metadata to ${metadataFilled} models`);
  const tierFilled = applyModelsDevCostTiers(
    entries.filter((e) => !officialIds.has(e.id)),
    modelsDevRows,
  );
  console.log(`  Applied models.dev cost tiers to ${tierFilled} models without official rows`);
  const mismatches = contextMismatches(entries, vendorModels);
  if (mismatches.length > 0) {
    appendStepSummaryWarning(
      `Official context differs from live /models context_length: ${mismatches.join(", ")}`,
    );
  }

  // Entries are already filtered above; buildSyncArtifacts re-validates the
  // floor and returns every generated payload before the first write.
  const pluginVersion = (JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as { version: string })
    .version;
  const artifacts = buildSyncArtifacts({
    candidates: entries,
    version,
    sourceLabel,
    pluginVersion,
    availabilityModels: vendorModels,
    priorModels,
    priorManifest,
    cliIds,
    docIds,
    thirdPartyIds,
    freeIds,
    apiOnlyIds,
    generatedAt: new Date().toISOString(),
  });

  console.log(
    `\nWriting ${MODELS_JSON} with ${artifacts.models.length} models from ${sourceLabel}...`,
  );
  writeFileSync(MODELS_JSON, JSON.stringify(artifacts.models, null, 2) + "\n", "utf-8");
  writeFileSync(VERSION_PATH, `${artifacts.version}\n`, "utf-8");
  writeManifest(MANIFEST_PATH, artifacts.manifest);

  const modelsObj = generateOpencodeModels(artifacts.models);

  if (shouldUpdateGlobal) {
    console.log("Updating global config...");
    updateGlobalConfig(modelsObj);
  }

  console.log("\nModel list:");
  for (const entry of entries) {
    const cost = `$${entry.cost.input}/$${entry.cost.output}`;
    const efforts = entry.reasoningEfforts?.length
      ? ` efforts=[${entry.reasoningEfforts.join(",")}]`
      : "";
    console.log(
      `  ${entry.tier.padEnd(12)} ${entry.id.padEnd(35)} ${entry.name.padEnd(25)} ${cost}${efforts}`,
    );
  }

  if (!shouldUpdateGlobal) {
    console.log(`\nRun with --update-global to update ${GLOBAL_CONFIG}`);
  }

  console.log("\nDone.");
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
