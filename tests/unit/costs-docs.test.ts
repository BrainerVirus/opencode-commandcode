import { expect, test, describe } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import {
  applyDatedSnapshots,
  applyDocCosts,
  applyOfficialPricing,
  matchOfficialRows,
  officialCost,
  parseModelsTable,
  parseMoneyCell,
  parseOfficialPricingRows,
  parseTierBoundary,
  resolveDatedSnapshots,
  synthesizeApiOnlyEntries,
  type OfficialModelRow,
} from "@/src/costs-docs.ts";
import { parseAvailabilityModels, type ModelEntry } from "@/src/catalog.ts";

describe("parseMoneyCell", () => {
  test("reads billed amount when a deal shows two prices", () => {
    expect(parseMoneyCell("$1.50$0.75")).toBe(0.75);
    expect(parseMoneyCell("$3.00")).toBe(3);
    expect(parseMoneyCell("Free")).toBe(0);
    expect(parseMoneyCell("—")).toBeUndefined();
  });
});

describe("parseModelsTable", () => {
  test("parses display names and billed rates", () => {
    const md = readFileSync(
      join(import.meta.dir, "../fixtures/command-code/models-page.md"),
      "utf-8",
    );
    const rows = parseModelsTable(md);
    expect(rows.find((r) => r.name === "Claude Sonnet 4.6")).toEqual({
      name: "Claude Sonnet 4.6",
      input: 3,
      output: 15,
      cache_read: 0.3,
      cache_write: 3.75,
    });
    const gemini = rows.find((r) => r.name === "Gemini 3.7 Flash-50%");
    expect(gemini?.input).toBe(0.75);
    expect(gemini?.output).toBe(3.75);
    expect(rows.find((r) => r.name === "Laguna S 2.1FREE")?.input).toBe(0);
  });

  test("parses live HTML using header names not column indexes", () => {
    const html = readFileSync(
      join(import.meta.dir, "../fixtures/command-code/models-page.live.md"),
      "utf-8",
    );
    const rows = parseModelsTable(html);
    const sonnet = rows.find((r) => r.name === "Claude Sonnet 4.6");
    expect(sonnet).toEqual({
      name: "Claude Sonnet 4.6",
      id: "claude-sonnet-4-6",
      input: 3,
      output: 15,
      cache_read: 0.3,
      cache_write: 3.75,
    });
    const gemini = rows.find((r) => r.name === "Gemini 3.7 Flash");
    expect(gemini?.input).toBe(0.75);
    expect(gemini?.output).toBe(3.75);
    expect(rows.find((r) => r.name === "Laguna S 2.1")?.input).toBe(0);
    const hy4 = rows.find((r) => r.name === "Tencent Hy4 Preview");
    expect(hy4?.input).toBe(0.834);
    expect(hy4?.output).toBe(2.501);
  });
});

describe("applyDocCosts", () => {
  test("fills by exact name and skips models that already have cli costs", () => {
    const models: ModelEntry[] = [
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        tier: "premium",
        reasoning: true,
        tool_call: true,
        cost: { input: 0.5, output: 2 },
        limit: { context: 200000, output: 16000 },
      },
      {
        id: "keep/cli",
        name: "Keep Cli",
        tier: "open-source",
        reasoning: false,
        tool_call: true,
        cost: { input: 9, output: 9 },
        limit: { context: 1000, output: 1000 },
      },
    ];
    const filled = applyDocCosts(
      models,
      parseModelsTable(
        readFileSync(join(import.meta.dir, "../fixtures/command-code/models-page.md"), "utf-8"),
      ),
      new Set(["keep/cli"]),
    );
    expect(filled).toBe(1);
    expect(models[0].cost).toEqual({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 });
    expect(models[1].cost).toEqual({ input: 9, output: 9 });
  });
});

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "../fixtures/command-code", name), "utf-8");
const officialRows = () => parseOfficialPricingRows(fixture("pricing-limits.html.txt"));
const liveModels = () =>
  parseAvailabilityModels(JSON.parse(fixture("provider-models.json")) as unknown);

function entry(id: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id,
    name: id,
    tier: "premium",
    reasoning: true,
    tool_call: true,
    cost: { input: 0.5, output: 2 },
    limit: { context: 200000, output: 16000 },
    ...overrides,
  };
}

describe("parseOfficialPricingRows", () => {
  test("parses every embedded model row from the split Next.js flight chunks", () => {
    const rows = officialRows();
    expect(rows).toHaveLength(115);
    expect(rows.filter((row) => row.contextWindow !== undefined)).toHaveLength(111);
    const live = liveModels();
    expect(live).toHaveLength(111);
    const matches = matchOfficialRows(live, rows);
    expect(matches.size).toBe(111);
    expect(matches.get("Qwen/Qwen3.7-Max")?.id).toBe("qwen-3.7-max");
    expect(matches.get("claude-haiku-4-5-20251001")?.id).toBe("claude-haiku-4-5");
    expect(matches.get("nvidia/nemotron-3-ultra-550b-a55b")?.id).toBe("nemotron-3-ultra");
  });

  test("reads billed rates, never list rates", () => {
    const m3 = officialRows().find((row) => row.id === "minimax-m3")!;
    expect(m3.tiers[0]!.rates).toEqual({ input: 0.3, output: 1.2, cache_read: 0.06 });
  });

  test("returns no rows for a page without embedded model data", () => {
    expect(parseOfficialPricingRows("<html><table></table></html>")).toEqual([]);
    expect(
      parseOfficialPricingRows('self.__next_f.push([1,"{\\"rows\\":[{\\"id\\":1}]}"])'),
    ).toEqual([]);
  });

  test("accepts contextTiers as the tier list", () => {
    const html = JSON.stringify({
      rows: [
        { id: "a", name: "A", contextTiers: [{ rates: { input: 1, output: 2 } }] },
        { id: "b", name: "B", contextTiers: [{ rates: { input: 3, output: 4 } }] },
      ],
    });
    expect(parseOfficialPricingRows(html).map((row) => row.tiers[0]!.rates.input)).toEqual([1, 3]);
  });
});

describe("parseTierBoundary", () => {
  test("parses token bands", () => {
    expect(parseTierBoundary("≤ 512K")).toEqual({ op: "le", size: 512000 });
    expect(parseTierBoundary("> 272K")).toEqual({ op: "gt", size: 272000 });
    expect(parseTierBoundary("≤ 1M")).toEqual({ op: "le", size: 1000000 });
    expect(parseTierBoundary(undefined)).toBeUndefined();
  });
});

describe("officialCost", () => {
  test("maps three bands to tiers priced above each previous upper bound", () => {
    const flash = officialRows().find((row) => row.id === "qwen-3.7-flash")!;
    const { base, tiers } = officialCost(flash);
    expect(base).toEqual({ input: 0.03, output: 0.13, cache_read: 0.006, cache_write: 0.038 });
    expect(tiers.map((tier) => [tier.tier.size, tier.input, tier.output])).toEqual([
      [32000, 0.1, 0.4],
      [256000, 0.2, 0.8],
    ]);
  });

  test("drops a long-context band billed like the base band", () => {
    const m3 = officialRows().find((row) => row.id === "minimax-m3")!;
    expect(officialCost(m3).tiers).toEqual([]);
  });
});

describe("applyOfficialPricing", () => {
  function priced(id: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
    const model = entry(id, overrides);
    applyOfficialPricing([model], matchOfficialRows(liveModels(), officialRows()));
    return model;
  }

  test("a flat official price clears a third-party long-context tier", () => {
    const sonnet = priced("claude-sonnet-4-6", {
      cost: {
        input: 3,
        output: 15,
        tiers: [{ input: 6, output: 22.5, tier: { type: "context", size: 200000 } }],
        context_over_200k: { input: 6, output: 22.5 },
      },
    });
    expect(sonnet.cost).toEqual({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 });
    expect(sonnet.limit.context).toBe(1000000);
  });

  test("official spot checks", () => {
    const gpt = priced("gpt-5.5", {
      cost: {
        input: 5,
        output: 30,
        tiers: [{ input: 10, output: 45, tier: { type: "context", size: 272000 } }],
      },
    });
    expect(gpt.cost).toEqual({ input: 5, output: 30, cache_read: 0.5, cache_write: 0 });
    expect(gpt.limit.context).toBe(400000);

    expect(priced("MiniMaxAI/MiniMax-M3").cost).toEqual({
      input: 0.3,
      output: 1.2,
      cache_read: 0.06,
    });

    const qwen = priced("Qwen/Qwen3.7-Max", {
      cost: {
        input: 2.5,
        output: 7.5,
        tiers: [
          { input: 3, output: 9, tier: { type: "context", size: 32000 } },
          { input: 4, output: 12, tier: { type: "context", size: 128000 } },
        ],
      },
    });
    expect(qwen.cost.tiers).toBeUndefined();
    expect(qwen.cost).toMatchObject({ input: 2.5, output: 7.5 });

    const astra = priced("gpt-6-astra");
    expect(astra.cost.tiers).toEqual([
      {
        input: 20,
        output: 75,
        cache_read: 2,
        cache_write: 25,
        tier: { type: "context", size: 272000 },
      },
    ]);
  });

  test("leaves models without an official row untouched", () => {
    const model = entry("unlisted/model");
    expect(applyOfficialPricing([model], new Map())).toBe(0);
    expect(model.cost).toEqual({ input: 0.5, output: 2 });
  });

  test("official capabilities and deprecation override earlier metadata", () => {
    const officialRow = (overrides: Partial<OfficialModelRow> = {}): OfficialModelRow => ({
      id: "vendor/model",
      name: "Model",
      free: false,
      deprecated: false,
      contextWindow: 1000000,
      caps: { text: true, vision: false, reasoning: false },
      tiers: [{ rates: { input: 1, output: 2 } }],
      ...overrides,
    });
    const model = entry("vendor/model", {
      reasoning: true,
      reasoningEfforts: ["high"],
      attachment: true,
      modalities: { input: ["text", "image"], output: ["text"] },
      status: "deprecated",
    });
    applyOfficialPricing([model], new Map([["vendor/model", officialRow()]]));
    expect(model).toMatchObject({
      reasoning: false,
      attachment: false,
      modalities: { input: ["text"], output: ["text"] },
    });
    expect(model.reasoningEfforts).toBeUndefined();
    expect(model.status).toBeUndefined();

    const deprecated = entry("vendor/model");
    applyOfficialPricing(
      [deprecated],
      new Map([["vendor/model", officialRow({ deprecated: true })]]),
    );
    expect(deprecated.status).toBe("deprecated");
  });
});

describe("dated snapshot aliases", () => {
  const officialRow = (
    id: string,
    name: string,
    overrides: Partial<OfficialModelRow> = {},
  ): OfficialModelRow => ({
    id,
    name,
    free: false,
    deprecated: false,
    contextWindow: 1000000,
    caps: { text: true, vision: true, reasoning: true },
    tiers: [{ rates: { input: 0.15, output: 0.6, cache_read: 0.003 } }],
    ...overrides,
  });
  const rolling = () => ({
    base: officialRow("deepseek-v4.1-flash", "DeepSeek V4.1 Flash (latest)"),
    dated: officialRow("deepseek-v4.1-flash-1214", "DeepSeek V4.1 Flash 1214"),
    live: [{ id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash (latest)" }],
  });

  test("an inline snapshot takes priority over an older separate row and keeps the rolling ID", () => {
    const { base, dated, live } = rolling();
    base.name = "DeepSeek V4.1 Flash 1221 (latest)";
    const rows = [base, dated];
    const aliases = resolveDatedSnapshots(live, rows, matchOfficialRows(live, rows));
    const entries = [entry(live[0].id, { name: live[0].name })];
    expect(applyDatedSnapshots(entries, aliases)).toEqual([
      {
        id: live[0].id,
        officialRowId: base.id,
        metadataId: "deepseek-v4.1-flash-1221",
        name: "DeepSeek V4.1 Flash 1221",
      },
    ]);
    expect(entries[0].id).toBe("deepseek/deepseek-v4.1-flash");
    expect(entries[0].name).toBe("DeepSeek V4.1 Flash 1221");
  });

  test("a rolling model without a separate row uses only valid inline dates", () => {
    const { base, live } = rolling();
    const resolve = (date: string) => {
      const rows = [{ ...base, name: `DeepSeek V4.1 Flash ${date} (latest)` }];
      return resolveDatedSnapshots(live, rows, matchOfficialRows(live, rows));
    };
    expect(resolve("1214").get(live[0].id)?.name).toBe("DeepSeek V4.1 Flash 1214");
    expect(resolve("1332").size).toBe(0);
    expect(resolve("0231").size).toBe(0);
  });

  test("Given a priced matching dated row, When resolved, Then the rolling wire id gets a dated display alias", () => {
    const { base, dated, live } = rolling();
    const rows = [base, dated];
    const matches = matchOfficialRows(live, rows);
    expect(matches.get(live[0].id)?.id).toBe("deepseek-v4.1-flash");
    const aliases = resolveDatedSnapshots(live, rows, matches);
    const alias = {
      id: "deepseek/deepseek-v4.1-flash",
      officialRowId: "deepseek-v4.1-flash-1214",
      name: "DeepSeek V4.1 Flash 1214",
    };
    expect(aliases.get(live[0].id)).toEqual(alias);

    const entries: ModelEntry[] = [
      entry("deepseek/deepseek-v4.1-flash", { name: "DeepSeek V4.1 Flash (latest)" }),
    ];
    expect(applyDatedSnapshots(entries, aliases)).toEqual([alias]);
    expect(entries[0].id).toBe("deepseek/deepseek-v4.1-flash");
    expect(entries[0].name).toBe("DeepSeek V4.1 Flash 1214");
  });

  test.each([
    [
      "mismatched rates",
      (r: OfficialModelRow) => ({ ...r, tiers: [{ rates: { input: 0.2, output: 0.6 } }] }),
    ],
    ["mismatched context", (r: OfficialModelRow) => ({ ...r, contextWindow: 200000 })],
    [
      "mismatched caps",
      (r: OfficialModelRow) => ({ ...r, caps: { text: true, vision: false, reasoning: true } }),
    ],
    ["deprecated dated row", (r: OfficialModelRow) => ({ ...r, deprecated: true })],
    ["non-date suffix", (r: OfficialModelRow) => ({ ...r, id: "deepseek-v4.1-flash-beta" })],
  ])("Given a dated row with %s, When resolved, Then no alias is emitted", (_label, mutate) => {
    const { base, dated, live } = rolling();
    const rows = [base, mutate(dated)];
    expect(resolveDatedSnapshots(live, rows, matchOfficialRows(live, rows)).size).toBe(0);
  });

  test("skips ambiguous duplicate dated rows and rows already matched to another live model", () => {
    const { base, dated, live } = rolling();
    const older = officialRow("deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash 1017");
    const duplicateRows = [base, older, dated];
    expect(
      resolveDatedSnapshots(live, duplicateRows, matchOfficialRows(live, duplicateRows)).size,
    ).toBe(0);

    const datedLive = [
      ...live,
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" },
    ];
    const matchedRows = [base, dated];
    expect(
      resolveDatedSnapshots(datedLive, matchedRows, matchOfficialRows(datedLive, matchedRows)).size,
    ).toBe(0);
  });

  test("requires a rolling (latest) base row and entry", () => {
    const { dated, live } = rolling();
    const stableBase = officialRow("deepseek-v4.1-flash", "DeepSeek V4.1 Flash");
    const stableRows = [stableBase, dated];
    expect(resolveDatedSnapshots(live, stableRows, matchOfficialRows(live, stableRows)).size).toBe(
      0,
    );

    const entries = [entry("deepseek/deepseek-v4.1-flash", { name: "DeepSeek V4.1 Flash" })];
    const aliases = new Map([
      [
        "deepseek/deepseek-v4.1-flash",
        { id: "deepseek/deepseek-v4.1-flash", officialRowId: dated.id, name: dated.name },
      ],
    ]);
    expect(applyDatedSnapshots(entries, aliases)).toEqual([]);
    expect(entries[0].name).toBe("DeepSeek V4.1 Flash");
  });
});

describe("synthesizeApiOnlyEntries", () => {
  test("builds the live models absent from the CLI catalog from official rows", () => {
    const live = liveModels();
    const apiOnly = [
      "minimax/minimax-m4",
      "recursive/flint-v1.1:free",
      "reflection/beam-contributor:free",
      "subquadratic/subq-savant-1.4",
      "thinkingmachines/inkling-2-small",
    ];
    const candidateIds = new Set(live.map((m) => m.id).filter((id) => !apiOnly.includes(id)));
    const { entries, skipped } = synthesizeApiOnlyEntries({
      liveModels: live,
      candidateIds,
      matches: matchOfficialRows(live, officialRows()),
    });
    expect(skipped).toEqual([]);
    expect(entries.map((e) => e.id).sort()).toEqual([...apiOnly].sort());
    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get("subquadratic/subq-savant-1.4")?.limit.context).toBe(4194304);
    expect(byId.get("subquadratic/subq-savant-1.4")?.cost).toEqual({
      input: 0.1,
      output: 0.5,
      cache_read: 0.01,
    });
    expect(byId.get("recursive/flint-v1.1:free")?.cost).toEqual({
      input: 0,
      output: 0,
      cache_read: 0,
    });
    expect(byId.get("reflection/beam-contributor:free")?.cost.input).toBe(0);
    expect(byId.get("reflection/beam-contributor:free")?.modalities?.input).toEqual(["text"]);
    expect(byId.get("minimax/minimax-m4")?.modalities?.input).toEqual(["text", "image"]);
    expect(byId.get("minimax/minimax-m4")?.supported_endpoints?.length).toBeGreaterThan(0);
  });

  test("skips a live model with no official row instead of inventing one", () => {
    const { entries, skipped } = synthesizeApiOnlyEntries({
      liveModels: [{ id: "vendor/unknown", context_length: 1000 }],
      candidateIds: new Set(),
      matches: new Map(),
    });
    expect(entries).toEqual([]);
    expect(skipped).toEqual(["vendor/unknown"]);
  });
});
