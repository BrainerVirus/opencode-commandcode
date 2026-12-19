import { expect, test, describe } from "bun:test";
import {
  applyClientEnrichment,
  parseClientCatalog,
  type ClientCatalogModel,
} from "@/src/client-catalog.ts";
import type { ModelEntry } from "@/src/catalog.ts";

function entry(id: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id,
    name: id,
    tier: "open-source",
    reasoning: true,
    reasoningEfforts: ["high"],
    tool_call: true,
    cost: { input: 1, output: 2 },
    limit: { context: 1000000, output: 16000 },
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
    ...overrides,
  };
}

describe("parseClientCatalog", () => {
  test("accepts schema v1 and keeps only valid model objects", () => {
    const models = parseClientCatalog({
      schemaVersion: 1,
      catalogVersion: "abc",
      refreshAfterSeconds: 900,
      roles: { default: "given/model" },
      data: [
        {
          id: "given/model",
          name: "Given Model",
          zdr: false,
          hidden: false,
          inputModalities: ["text", "image", "file"],
          reasoningEfforts: ["low", "max"],
          maxOutputTokens: 8192,
          pricing: { inputCost: 1 },
        },
      ],
    });
    expect(models).toEqual([
      {
        id: "given/model",
        name: "Given Model",
        zdr: false,
        hidden: false,
        inputModalities: ["text", "image", "file"],
        reasoningEfforts: ["low", "max"],
        maxOutputTokens: 8192,
      },
    ]);
  });

  test.each([
    ["wrong schema version", { schemaVersion: 2, data: [{ id: "given/model" }] }],
    ["empty data", { schemaVersion: 1, data: [] }],
    ["duplicate ids", { schemaVersion: 1, data: [{ id: "a" }, { id: "a" }] }],
  ])("rejects %s", (_label, payload) => {
    expect(() => parseClientCatalog(payload)).toThrow();
  });
});

describe("applyClientEnrichment", () => {
  test("applies usable client fields and intersects modalities to text/image", () => {
    const models = [entry("given/model", { zdr: true })];
    const client: ClientCatalogModel[] = [
      {
        id: "given/model",
        zdr: false,
        inputModalities: ["text", "image", "file"],
        reasoningEfforts: ["low", "max"],
        maxOutputTokens: 8192,
      },
    ];
    expect(applyClientEnrichment(models, client)).toBe(1);
    expect(models[0]).toMatchObject({
      zdr: false,
      attachment: true,
      modalities: { input: ["text", "image"], output: ["text"] },
      reasoningEfforts: ["low", "max"],
      limit: { context: 1000000, output: 8192 },
    });
  });

  test("skips hidden entries and ignores unsupported-only modalities", () => {
    const models = [
      entry("given/hidden"),
      entry("given/unsupported", {
        attachment: true,
        modalities: { input: ["text", "image"], output: ["text"] },
        zdr: true,
      }),
    ];
    const client: ClientCatalogModel[] = [
      { id: "given/hidden", hidden: true, zdr: false },
      { id: "given/unsupported", inputModalities: ["file"], zdr: false },
    ];
    expect(applyClientEnrichment(models, client)).toBe(1);
    expect(models[0].zdr).toBeUndefined();
    expect(models[1].zdr).toBe(false);
    expect(models[1].attachment).toBe(true);
    expect(models[1].modalities).toEqual({ input: ["text", "image"], output: ["text"] });
  });

  test("clears reasoning efforts on an explicit null and leaves unmapped models untouched", () => {
    const models = [entry("given/model"), entry("given/unmapped")];
    const client: ClientCatalogModel[] = [{ id: "given/model", reasoningEfforts: null }];
    applyClientEnrichment(models, client);
    expect(models[0].reasoningEfforts).toBeUndefined();
    expect(models[1].reasoningEfforts).toEqual(["high"]);
  });
});
