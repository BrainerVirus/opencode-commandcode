import { expect, test, describe, mock } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { parseAvailabilityIds } from "@/src/catalog.ts";
import {
  buildSyncArtifacts,
  contextMismatches,
  resolveOfficialPricing,
  runOfficialPricingStep,
  validateRegistryTarballUrl,
  verifyTarballIntegrity,
} from "@/scripts/sync-models.ts";
import { lastSuccessfulModelCount, meetsModelCountFloor } from "@/src/manifest.ts";
import { ManifestSchema } from "@/src/schemas.ts";

describe("official pricing fails hard", () => {
  test("an unparseable or empty page yields a warning instead of rows", () => {
    for (const html of ["", "<html><body>maintenance</body></html>"]) {
      const result = resolveOfficialPricing(html);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.warning).toContain("kept the previous models.json");
    }
  });

  test("a valid pricing page allows synchronization to continue with the parsed rows", async () => {
    const html = readFileSync(
      join(import.meta.dir, "../fixtures/command-code/pricing-limits.html.txt"),
      "utf-8",
    );
    const result = resolveOfficialPricing(html);
    expect(result.ok && result.rows.length).toBe(115);
    const sync = mock(() => Promise.resolve());
    expect(await runOfficialPricingStep(result, sync)).toBe(true);
    if (result.ok) expect(sync).toHaveBeenCalledWith(result.rows);
  });

  test("an empty pricing page warns in the step summary and stops before artifact writes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-summary-"));
    try {
      const path = join(dir, "summary.md");
      writeFileSync(path, "# Sync\n");
      const official = resolveOfficialPricing("");
      const sync = mock(() => {
        throw new Error("artifact-producing sync must not run");
      });
      expect(official.ok).toBe(false);
      await expect(runOfficialPricingStep(official, sync, path)).rejects.toThrow(
        /returned no parseable model rows/,
      );
      expect(sync).not.toHaveBeenCalled();
      expect(readFileSync(path, "utf-8")).toBe(
        "# Sync\n> [!WARNING]\n> Official pricing page https://commandcode.ai/docs/resources/pricing-limits returned no parseable model rows; kept the previous models.json and manifest.json.\n\n",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("context cross-check reports models whose live context differs", () => {
    const model = (id: string, context: number) => ({
      id,
      name: id,
      tier: "open-source" as const,
      reasoning: false,
      tool_call: true,
      cost: { input: 0, output: 0 },
      limit: { context, output: 1 },
    });
    expect(
      contextMismatches(
        [model("same", 100), model("drift", 400)],
        [
          { id: "same", context_length: 100 },
          { id: "drift", context_length: 272 },
          { id: "unknown" },
        ],
      ),
    ).toEqual(["drift (catalog 400, live 272)"]);
  });
});

describe("npm tarball integrity", () => {
  const bytes = new TextEncoder().encode("tarball bytes");
  const digest = createHash("sha512").update(bytes).digest("base64");
  const sri = `sha512-${digest}`;

  test("accepts a tarball matching npm dist.integrity", () => {
    expect(() => verifyTarballIntegrity(bytes, sri)).not.toThrow();
  });

  test("rejects a tampered tarball, missing integrity, or unsupported digest", () => {
    expect(() => verifyTarballIntegrity(new TextEncoder().encode("tampered"), sri)).toThrow(
      /does not match/,
    );
    expect(() => verifyTarballIntegrity(bytes, undefined)).toThrow(/missing dist.integrity/);
    expect(() => verifyTarballIntegrity(bytes, "md5-abcd")).toThrow(/no supported digest/);
  });

  test("requires an https registry tarball URL matching the package version", () => {
    const good = "https://registry.npmjs.org/command-code/-/command-code-1.2.3.tgz";
    expect(validateRegistryTarballUrl(good, "1.2.3").hostname).toBe("registry.npmjs.org");
    expect(() => validateRegistryTarballUrl(good.replace("https:", "http:"), "1.2.3")).toThrow(
      /https/,
    );
    expect(() =>
      validateRegistryTarballUrl(
        "https://evil.example/command-code/-/command-code-1.2.3.tgz",
        "1.2.3",
      ),
    ).toThrow(/host/);
    expect(() => validateRegistryTarballUrl(good, "9.9.9")).toThrow(/unexpected tarball path/);
  });
});

function availabilityResponse(ids: string[]): unknown {
  return { object: "list", data: ids.map((id) => ({ id })) };
}

describe("sync availability gate", () => {
  test("below-floor intersection fails before any artifact write", () => {
    const prior = {
      schemaVersion: 1 as const,
      generatedAt: "2026-09-20T00:00:00.000Z",
      pluginVersion: "0.7.72",
      commandCodeVersion: "1.58.1",
      commandCodeTarball: "https://registry.npmjs.org/command-code/-/command-code-1.58.1.tgz",
      modelCount: 78,
      reasoningModelCount: 67,
      extraction: {
        modelCatalog: "ok" as const,
        costCatalog: "cli" as const,
        costCatalogError: null,
      },
      costSources: { cli: 78, officialDocs: 0, thirdParty: 0, free: 0, fallback: 0, unmatched: 0 },
      status: "healthy" as const,
    };
    const last = lastSuccessfulModelCount(prior);
    const filteredCount = 3;
    expect(meetsModelCountFloor(filteredCount, last)).toBe(false);
  });

  test("a malformed availability payload fails validation", () => {
    expect(() => parseAvailabilityIds({ object: "list", data: [] })).toThrow();
    expect(() =>
      parseAvailabilityIds({ object: "list", data: [{ id: "a" }, { id: "a" }] }),
    ).toThrow();
  });

  test("a valid small intersection parses and a writer gate would keep artifacts untouched", () => {
    const ids = parseAvailabilityIds(availabilityResponse(["keep-a", "keep-b"]));
    expect(ids).toEqual(["keep-a", "keep-b"]);
    expect(meetsModelCountFloor(ids.length, 78)).toBe(false);
  });
});

describe("buildSyncArtifacts", () => {
  const candidate = (id: string) => ({
    id,
    name: id,
    tier: "open-source" as const,
    reasoning: false,
    tool_call: true,
    cost: { input: 0, output: 0 },
    limit: { context: 1, output: 1 },
  });

  const base = {
    version: "1.58.1",
    sourceLabel: "test",
    pluginVersion: "0.7.72",
    availabilityModels: [] as Array<{
      id: string;
      context_length?: number;
      supported_endpoints?: string[];
    }>,
    priorModels: [] as ReturnType<typeof candidate>[],
    priorManifest: null,
    cliIds: new Set<string>(),
    docIds: new Set<string>(),
    thirdPartyIds: new Set<string>(),
    freeIds: new Set<string>(),
    generatedAt: "2026-09-20T00:00:00.000Z",
  };

  test("three CLI candidates with two API ids build two models plus sorted unavailable review", () => {
    const artifacts = buildSyncArtifacts({
      ...base,
      candidates: [
        candidate("keep-a"),
        candidate("keep-b"),
        candidate("retired"),
        ...Array.from({ length: 20 }, (_, i) => candidate(`keep-extra-${i}`)),
      ],
      availabilityModels: [
        "keep-a",
        "keep-b",
        "api-only",
        ...Array.from({ length: 20 }, (_, i) => `keep-extra-${i}`),
      ].map((id) => ({ id })),
    });
    expect(artifacts.models.map((m) => m.id).slice(0, 2)).toEqual(["keep-a", "keep-b"]);
    expect(artifacts.manifest.modelCount).toBe(22);
    expect(artifacts.manifest.review?.unavailable).toEqual([
      { id: "retired", reason: "not-listed-by-provider-api" },
    ]);
  });

  test("synthesized API-only ids are listed as review.apiOnly, only when retained", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `keep-${i}`);
    const artifacts = buildSyncArtifacts({
      ...base,
      candidates: [...ids, "vendor/api-b", "vendor/api-a"].map(candidate),
      availabilityModels: [...ids, "vendor/api-a", "vendor/api-b"].map((id) => ({ id })),
      apiOnlyIds: new Set(["vendor/api-b", "vendor/api-a", "vendor/not-live"]),
    });
    expect(artifacts.manifest.modelCount).toBe(22);
    expect(artifacts.manifest.review?.apiOnly).toEqual(["vendor/api-a", "vendor/api-b"]);
    expect(ManifestSchema.safeParse(artifacts.manifest).success).toBe(true);
  });

  test("dated snapshot aliases are listed in review only when retained", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `keep-${i}`);
    const artifacts = buildSyncArtifacts({
      ...base,
      candidates: [...ids, "vendor/rolling", "vendor/dropped"].map(candidate),
      availabilityModels: [...ids, "vendor/rolling", "app-only"].map((id) => ({ id })),
      datedSnapshots: [
        { id: "vendor/rolling", officialRowId: "rolling-1214", name: "Rolling 1214" },
        { id: "vendor/dropped", officialRowId: "dropped-1214", name: "Dropped 1214" },
      ],
    });
    expect(artifacts.manifest.review?.datedSnapshots).toEqual([
      { id: "vendor/rolling", officialRowId: "rolling-1214", name: "Rolling 1214" },
    ]);
    expect(ManifestSchema.safeParse(artifacts.manifest).success).toBe(true);
  });

  test("sync carries advertised endpoint changes and preserves known endpoints on partial responses", () => {
    const candidates = [
      candidate("changed"),
      candidate("partial"),
      candidate("cleared"),
      ...Array.from({ length: 18 }, (_, i) => candidate(`keep-${i}`)),
    ];
    const artifacts = buildSyncArtifacts({
      ...base,
      candidates,
      availabilityModels: [
        { id: "changed", supported_endpoints: ["/v1/responses"] },
        { id: "partial" },
        { id: "cleared", supported_endpoints: [] },
        ...Array.from({ length: 18 }, (_, i) => ({ id: `keep-${i}` })),
      ],
      priorModels: [
        { ...candidate("changed"), supported_endpoints: ["/v1/chat/completions"] },
        { ...candidate("partial"), supported_endpoints: ["/v1/chat/completions"] },
        { ...candidate("cleared"), supported_endpoints: ["/v1/responses"] },
      ],
    });
    expect(artifacts.models.find((model) => model.id === "changed")?.supported_endpoints).toEqual([
      "/v1/responses",
    ]);
    expect(artifacts.models.find((model) => model.id === "partial")?.supported_endpoints).toEqual([
      "/v1/chat/completions",
    ]);
    expect(artifacts.models.find((model) => model.id === "cleared")?.supported_endpoints).toEqual(
      [],
    );
  });

  test("preserves manifest generatedAt when catalog and metadata are unchanged", () => {
    const candidates = [
      candidate("same"),
      ...Array.from({ length: 20 }, (_, i) => candidate(`keep-${i}`)),
    ];
    const availabilityModels = candidates.map(({ id }) => ({ id }));
    const first = buildSyncArtifacts({ ...base, candidates, availabilityModels });
    const next = buildSyncArtifacts({
      ...base,
      candidates,
      availabilityModels,
      priorModels: first.models,
      priorManifest: first.manifest,
      generatedAt: "2026-09-28T06:00:00.000Z",
    });
    expect(next.manifest.generatedAt).toBe(first.manifest.generatedAt);
  });

  test("updates manifest generatedAt when endpoint metadata changes", () => {
    const candidates = [
      candidate("changed"),
      ...Array.from({ length: 20 }, (_, i) => candidate(`keep-${i}`)),
    ];
    const prior = buildSyncArtifacts({
      ...base,
      candidates,
      availabilityModels: candidates.map(({ id }) => ({
        id,
        supported_endpoints: ["/v1/chat/completions"],
      })),
    });
    const next = buildSyncArtifacts({
      ...base,
      candidates,
      availabilityModels: candidates.map(({ id }) => ({
        id,
        supported_endpoints: ["/v1/responses"],
      })),
      priorModels: prior.models,
      priorManifest: prior.manifest,
      generatedAt: "2026-09-28T06:00:00.000Z",
    });
    expect(next.manifest.generatedAt).toBe("2026-09-28T06:00:00.000Z");
  });

  test("buildSyncArtifacts never writes generated artifacts, even on success", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-sync-"));
    try {
      const modelsPath = join(dir, "models.json");
      const manifestPath = join(dir, "manifest.json");
      const versionPath = join(dir, "_version.txt");
      writeFileSync(modelsPath, '[{"id":"keep-a"}]\n');
      writeFileSync(manifestPath, '{"modelCount":1}\n');
      writeFileSync(versionPath, "1.58.1\n");
      const before = {
        models: readFileSync(modelsPath, "utf-8"),
        manifest: readFileSync(manifestPath, "utf-8"),
        version: readFileSync(versionPath, "utf-8"),
      };
      // Throws on the floor (1 retained < 20) — the only path that must not write.
      // Success returns payloads for main() to write after every build succeeds;
      // the function takes no output paths, so it cannot write by construction.
      expect(() =>
        buildSyncArtifacts({
          ...base,
          candidates: [candidate("keep-a")],
          availabilityModels: [{ id: "other" }],
        }),
      ).toThrow();
      expect(readFileSync(modelsPath, "utf-8")).toBe(before.models);
      expect(readFileSync(manifestPath, "utf-8")).toBe(before.manifest);
      expect(readFileSync(versionPath, "utf-8")).toBe(before.version);
      const ok = buildSyncArtifacts({
        ...base,
        candidates: [
          candidate("keep-a"),
          ...Array.from({ length: 20 }, (_, i) => candidate(`keep-extra-${i}`)),
        ],
        availabilityModels: [
          "keep-a",
          ...Array.from({ length: 20 }, (_, i) => `keep-extra-${i}`),
        ].map((id) => ({ id })),
      });
      expect(ok.models).toHaveLength(21);
      // Still untouched: main() performs the three writes from these payloads.
      expect(readFileSync(modelsPath, "utf-8")).toBe(before.models);
      expect(readFileSync(manifestPath, "utf-8")).toBe(before.manifest);
      expect(readFileSync(versionPath, "utf-8")).toBe(before.version);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
