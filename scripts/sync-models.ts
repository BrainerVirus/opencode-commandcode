import {
  appendFileSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { execFileSync } from "child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fetchWithTimeout } from "@/src/fetch-timeout.js";
import {
  NPM_PACKAGE,
  MODELS_API_URL,
  filterCatalogByAvailability,
  loadCatalogFromBundle,
  loadCatalogFromLocalCommandCode,
  parseAvailabilityModels,
  sortModelEntries,
  type ModelEntry,
  type ProviderModelMetadata,
} from "@/src/catalog.js";
import { ModelEntrySchema } from "@/src/schemas.js";
import {
  applyClientEnrichment,
  fetchClientCatalog,
  type ClientCatalogModel,
} from "@/src/client-catalog.js";
import {
  OFFICIAL_PRICING_URL,
  applyDatedSnapshots,
  applyDocCosts,
  applyOfficialPricing,
  fetchOfficialModelsMarkdown,
  fetchOfficialPricingHtml,
  matchOfficialRows,
  parseModelsTable,
  parseOfficialPricingRows,
  resolveDatedSnapshots,
  synthesizeApiOnlyEntries,
  type DatedSnapshotAlias,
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
  const resp = await fetchWithTimeout(MODELS_API_URL);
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
  datedSnapshots?: DatedSnapshotAlias[];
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
  const datedSnapshots = [...(input.datedSnapshots ?? [])]
    .filter((alias) => retainedIds.has(alias.id))
    .map(({ id, officialRowId, name }) => ({ id, officialRowId, name }))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (datedSnapshots.length > 0) {
    manifest.review = {
      ...(manifest.review ?? { thirdParty: [], free: [], unmatched: [] }),
      datedSnapshots,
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
 * Parse the official pricing page. A missing or unparseable page is a hard
 * failure: sync exits non-zero so catalog-break reports it, and no artifact is
 * written (the previous committed artifacts stay published).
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
    throw new Error(official.warning);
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

const PROJECT_ROOT = join(import.meta.dir, "..");
const MODELS_JSON = join(PROJECT_ROOT, "models.json");
const VERSION_PATH = join(PROJECT_ROOT, "_version.txt");
const MANIFEST_PATH = join(PROJECT_ROOT, "manifest.json");
const PACKAGE_JSON = join(PROJECT_ROOT, "package.json");
type FetchedBundle = { source: string; version: string };
const NPM_REGISTRY_HOST = "registry.npmjs.org";
const INTEGRITY_ALGORITHMS = ["sha512", "sha384", "sha256", "sha1"] as const;

export function validateRegistryTarballUrl(tarballUrl: string, version: string): URL {
  let url: URL;
  try {
    url = new URL(tarballUrl);
  } catch {
    throw new Error(`invalid tarball URL from npm registry: ${tarballUrl}`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`tarball URL must use https: ${tarballUrl}`);
  }
  if (url.hostname !== NPM_REGISTRY_HOST) {
    throw new Error(`tarball URL host must be ${NPM_REGISTRY_HOST}: ${url.hostname}`);
  }
  if (url.username || url.password) {
    throw new Error("tarball URL must not include credentials");
  }
  const expectedPath = `/${NPM_PACKAGE}/-/${NPM_PACKAGE}-${version}.tgz`;
  if (url.pathname !== expectedPath) {
    throw new Error(`unexpected tarball path: ${url.pathname}`);
  }
  return url;
}

export function verifyTarballIntegrity(buffer: Uint8Array, integrity: unknown): void {
  if (typeof integrity !== "string" || integrity.trim() === "") {
    throw new Error("npm registry metadata missing dist.integrity");
  }
  const tokens = integrity.trim().split(/\s+/);
  let supported = 0;
  let matched = false;
  for (const token of tokens) {
    const separator = token.indexOf("-");
    if (separator <= 0) continue;
    const algorithm = token.slice(0, separator);
    const expected = token.slice(separator + 1);
    if (!(INTEGRITY_ALGORITHMS as readonly string[]).includes(algorithm)) continue;
    supported++;
    const actual = createHash(algorithm).update(buffer).digest("base64");
    if (actual === expected) matched = true;
  }
  if (supported === 0) {
    throw new Error("dist.integrity has no supported digest algorithm");
  }
  if (!matched) {
    throw new Error("downloaded tarball does not match npm dist.integrity");
  }
}

async function fetchLatestBundle(): Promise<FetchedBundle> {
  console.log(`Fetching latest ${NPM_PACKAGE} metadata...`);
  const metaResp = await fetchWithTimeout(`https://registry.npmjs.org/${NPM_PACKAGE}/latest`);
  if (!metaResp.ok) throw new Error(`npm registry returned ${metaResp.status}`);
  const meta = (await metaResp.json()) as {
    version?: unknown;
    dist?: { tarball?: unknown; integrity?: unknown };
  };
  if (typeof meta.version !== "string" || meta.version.trim() === "") {
    throw new Error("npm registry metadata missing version");
  }
  const version = meta.version;
  if (typeof meta.dist?.tarball !== "string") {
    throw new Error("npm registry metadata missing dist.tarball");
  }
  if (typeof meta.dist.integrity !== "string" || meta.dist.integrity.trim() === "") {
    throw new Error("npm registry metadata missing dist.integrity");
  }
  const tarballUrl = validateRegistryTarballUrl(meta.dist.tarball, version);
  console.log(`  Latest version: ${version}`);
  console.log(`  Tarball: ${tarballUrl.toString()}`);

  console.log("Downloading tarball...");
  const tarballResp = await fetchWithTimeout(tarballUrl.toString());
  if (!tarballResp.ok) throw new Error(`tarball download returned ${tarballResp.status}`);
  const buffer = Buffer.from(await tarballResp.arrayBuffer());
  verifyTarballIntegrity(buffer, meta.dist.integrity);

  const workDir = mkdtempSync(join(tmpdir(), "cc-model-sync-"));
  try {
    const tgzPath = join(workDir, `${NPM_PACKAGE}.tgz`);
    writeFileSync(tgzPath, buffer);

    console.log("Extracting...");
    execFileSync("tar", ["-xzf", tgzPath, "-C", workDir], { stdio: "pipe" });

    const pkgRoot = join(workDir, "package");
    const candidates = [join(pkgRoot, "dist", "cli.mjs"), join(pkgRoot, "dist", "index.mjs")];
    const bundlePath =
      candidates.find((p) => existsSync(p) && statSync(p).size >= 4096) ??
      candidates.find((p) => existsSync(p));
    if (!bundlePath) throw new Error(`Bundle not found under ${pkgRoot}/dist`);

    const source = readFileSync(bundlePath, "utf-8");
    return { source, version };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

type FetchOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

async function settleFetch<T>(promise: Promise<T>): Promise<FetchOutcome<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const forceRemote = args.includes("--remote");

  console.log("Fetching availability, client catalog, pricing, docs, models.dev and CLI bundle...");
  const bundlePromise: Promise<FetchOutcome<FetchedBundle> | null> = forceRemote
    ? settleFetch(fetchLatestBundle())
    : Promise.resolve(null);
  const [availability, client, pricingHtml, docsMd, modelsDevJson, prefetchedBundle] =
    await Promise.all([
      settleFetch(fetchAvailabilityModels()),
      settleFetch(fetchClientCatalog()),
      settleFetch(fetchOfficialPricingHtml()),
      settleFetch(fetchOfficialModelsMarkdown()),
      settleFetch(fetchModelsDevJson()),
      bundlePromise,
    ]);

  if (!availability.ok) throw new Error(availability.error);
  const vendorModels = availability.value;
  console.log(`  Callable models: ${vendorModels.length}`);

  let clientModels: ClientCatalogModel[] = [];
  if (client.ok) {
    clientModels = client.value;
    console.log(`  Client catalog models: ${clientModels.length}`);
  } else {
    console.log(`  Client catalog enrichment skipped: ${client.error}`);
  }

  let modelsDevRows: ReturnType<typeof parseModelsDev> = [];
  let modelsDevError: string | null = null;
  if (modelsDevJson.ok) {
    try {
      modelsDevRows = parseModelsDev(modelsDevJson.value);
    } catch (err) {
      modelsDevError = err instanceof Error ? err.message : String(err);
    }
  } else {
    modelsDevError = modelsDevJson.error;
  }

  const official = resolveOfficialPricing(pricingHtml.ok ? pricingHtml.value : "");
  await runOfficialPricingStep(official, (rows) =>
    syncCatalog(vendorModels, rows, {
      forceRemote,
      clientModels,
      docsMd: docsMd.ok ? docsMd.value : "",
      modelsDevRows,
      modelsDevError,
      prefetchedBundle,
    }),
  );
}

async function syncCatalog(
  vendorModels: ProviderModelMetadata[],
  officialRows: OfficialModelRow[],
  {
    forceRemote,
    clientModels,
    docsMd,
    modelsDevRows,
    modelsDevError,
    prefetchedBundle,
  }: {
    forceRemote: boolean;
    clientModels: ClientCatalogModel[];
    docsMd: string;
    modelsDevRows: ReturnType<typeof parseModelsDev>;
    modelsDevError: string | null;
    prefetchedBundle: FetchOutcome<FetchedBundle> | null;
  },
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

  const local = !forceRemote ? loadCatalogFromLocalCommandCode({ vendorContextLengths }) : null;
  let candidates: ModelEntry[];
  if (local) {
    candidates = local.models;
    version = local.version;
    sourceLabel = `local ${local.root}`;
    console.log(`Loaded catalog from local command-code@${version}`);
    console.log(`  Path: ${local.root}`);
    console.log(`  Models: ${candidates.length}`);
  } else {
    const bundle = prefetchedBundle
      ? prefetchedBundle.ok
        ? prefetchedBundle.value
        : (() => {
            throw new Error(prefetchedBundle.error);
          })()
      : await fetchLatestBundle();
    version = bundle.version;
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
  const datedAliases = resolveDatedSnapshots(vendorModels, officialRows, officialMatches);
  const appliedDatedSnapshots = applyDatedSnapshots(entries, datedAliases);
  console.log(
    `  Applied dated snapshot labels to ${appliedDatedSnapshots.length} rolling models` +
      (appliedDatedSnapshots.length
        ? ` (${appliedDatedSnapshots.map((alias) => `${alias.id} -> ${alias.officialRowId}`).join(", ")})`
        : ""),
  );
  const snapshotIds = new Map(
    appliedDatedSnapshots.map(
      (alias) => [alias.id, alias.metadataId ?? alias.officialRowId] as const,
    ),
  );

  // The CLI bundle no longer carries cost rows; official docs, free SKUs and
  // models.dev fill every price, and the official pricing page overrides them.
  const cliIds = new Set<string>();
  const docIds = new Set<string>();
  if (docsMd) {
    const filled = applyDocCosts(entries, parseModelsTable(docsMd), cliIds, docIds);
    console.log(`  Applied official-docs costs to ${filled} models`);
  } else {
    console.log("  Official docs returned no parseable cost table; keeping other cost sources");
  }

  const priced = new Set([...cliIds, ...docIds]);
  const freeIds = new Set<string>();
  const freeFilled = applyFreeCosts(entries, priced, freeIds);
  console.log(`  Applied free SKU $0 to ${freeFilled} models`);

  const thirdPartyIds = new Set<string>();
  const skipAfterFree = new Set([...priced, ...freeIds]);
  if (modelsDevError) {
    console.log(`  models.dev fill skipped: ${modelsDevError}`);
  } else {
    const filled = applyModelsDevCosts(entries, modelsDevRows, skipAfterFree, thirdPartyIds);
    console.log(`  Applied models.dev costs to ${filled} models`);
  }
  const modalityFilled = applyModelsDevModalities(entries, modelsDevRows);
  console.log(`  Applied models.dev modalities to ${modalityFilled} models`);
  const metadataFilled = applyModelsDevMetadata(entries, modelsDevRows, snapshotIds);
  console.log(`  Applied models.dev metadata to ${metadataFilled} models`);
  const clientFilled = applyClientEnrichment(entries, clientModels);
  console.log(`  Applied client catalog metadata to ${clientFilled} models`);
  // Official billed rates, tiers, context windows, capabilities and
  // deprecation status override every earlier source for listed models.
  const officialIds = new Set<string>();
  const officialFilled = applyOfficialPricing(entries, officialMatches, officialIds);
  console.log(`  Applied official pricing-page rates and context to ${officialFilled} models`);
  for (const id of officialIds) {
    cliIds.delete(id);
    docIds.add(id);
    thirdPartyIds.delete(id);
    freeIds.delete(id);
  }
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
    datedSnapshots: appliedDatedSnapshots,
    generatedAt: new Date().toISOString(),
  });

  console.log(
    `\nWriting ${MODELS_JSON} with ${artifacts.models.length} models from ${sourceLabel}...`,
  );
  writeFileSync(MODELS_JSON, JSON.stringify(artifacts.models, null, 2) + "\n", "utf-8");
  writeFileSync(VERSION_PATH, `${artifacts.version}\n`, "utf-8");
  writeManifest(MANIFEST_PATH, artifacts.manifest);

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

  console.log("\nDone.");
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
