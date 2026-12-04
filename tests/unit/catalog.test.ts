import { expect, test, describe } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  buildModelEntry,
  disambiguateModelNames,
  filterCatalogByAvailability,
  generateOpencodeModels,
  loadCatalogFromBundle,
  loadCatalogFromLocalCommandCodeResult,
  modelApi,
  parseAvailabilityModels,
  parseAvailabilityIds,
  resolveCommandCodePackage,
  type CostEntry,
  type ModelEntry,
  type SnEntry,
} from "@/src/catalog.ts";
import type { EnvDeps } from "@/src/env.ts";

function costMapOf(entries: CostEntry[]): Map<string, CostEntry> {
  const map = new Map<string, CostEntry>();
  for (const entry of entries) {
    const colonIdx = entry.id.indexOf(":");
    const bareId = colonIdx >= 0 ? entry.id.slice(colonIdx + 1) : entry.id;
    map.set(bareId, entry);
  }
  return map;
}

const sampleCost: CostEntry = {
  id: "anthropic:claude-sonnet-4-6",
  provider: "anthropic",
  category: "premium",
  promptCost: 3,
  completionCost: 15,
  cacheWrite5mCost: 3.75,
  cacheWrite1hCost: 6,
  cacheHitCost: 0.3,
};

describe("buildModelEntry", () => {
  test("preserves reasoningEfforts and sets reasoning true", () => {
    const sn: SnEntry = {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      spec: "chatComplete",
      label: "Sonnet",
      name: "Claude Sonnet 4.6",
      description: "test",
      reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    };
    const entry = buildModelEntry(sn, costMapOf([sampleCost]));
    expect(entry).not.toBeNull();
    expect(entry!.reasoning).toBe(true);
    expect(entry!.reasoningEfforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(entry!.tier).toBe("premium");
  });

  test("omits reasoningEfforts when absent and reasoning false", () => {
    const sn: SnEntry = {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      spec: "chatComplete",
      label: "Sonnet",
      name: "Claude Sonnet 4.6",
      description: "test",
    };
    const entry = buildModelEntry(sn, costMapOf([sampleCost]));
    expect(entry).not.toBeNull();
    expect(entry!.reasoning).toBe(false);
    expect(entry!.reasoningEfforts).toBeUndefined();
  });

  test("sets reasoning true from explicit flag without efforts", () => {
    const sn: SnEntry = {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      spec: "chatComplete",
      label: "Sonnet",
      name: "Claude Sonnet 4.6",
      description: "test",
      reasoning: true,
    };
    const entry = buildModelEntry(sn, costMapOf([sampleCost]));
    expect(entry!.reasoning).toBe(true);
    expect(entry!.reasoningEfforts).toBeUndefined();
  });

  test("keeps models without cost data using default cost", () => {
    const sn: SnEntry = {
      id: "new-provider/new-reasoning-model",
      provider: "openrouter",
      spec: "chatComplete",
      label: "X",
      name: "X",
      description: "x",
      reasoningEfforts: ["low", "high"],
    };
    const entry = buildModelEntry(sn, new Map());
    expect(entry).not.toBeNull();
    expect(entry!.reasoning).toBe(true);
    expect(entry!.reasoningEfforts).toEqual(["low", "high"]);
    expect(entry!.cost).toEqual({ input: 0.5, output: 2 });
  });

  test("maps CLI inputModalities to attachment and modalities for every SKU", () => {
    const vision = buildModelEntry(
      {
        id: "google/gemini-3.5-flash",
        provider: "vercel-ai-gateway",
        spec: "chatComplete",
        label: "Gemini",
        name: "Gemini 3.5 Flash",
        description: "d",
        inputModalities: ["text", "image"],
        contextWindow: 1e6,
      },
      new Map(),
    );
    const text = buildModelEntry(
      {
        id: "tencent/hy4-preview",
        provider: "vercel-ai-gateway",
        spec: "chatComplete",
        label: "Hy4",
        name: "Tencent Hy4 Preview",
        description: "d",
        inputModalities: ["text"],
        contextWindow: 1048576,
        maxOutputTokens: 64000,
      },
      new Map(),
    );
    expect(vision!.attachment).toBe(true);
    expect(vision!.modalities).toEqual({ input: ["text", "image"], output: ["text"] });
    expect(text!.attachment).toBe(false);
    expect(text!.modalities).toEqual({ input: ["text"], output: ["text"] });
    expect(text!.limit).toEqual({ context: 1048576, output: 64000 });
  });

  test("clamps fallback context limits to vendor values but keeps explicit CLI limits", () => {
    const vendor = parseAvailabilityModels(
      JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/vendor-models.json"), "utf-8")),
    );
    const lengths = new Map(
      vendor.flatMap((model) =>
        model.context_length !== undefined
          ? [[model.id.toLowerCase(), model.context_length] as const]
          : [],
      ),
    );
    const ids = ["Qwen/Qwen3.6-Max-Preview", "Qwen/Qwen3.6-Plus", "MiniMaxAI/MiniMax-M2.7"];
    const entries = ids.map((id) =>
      buildModelEntry(
        {
          id,
          provider: "vercel-ai-gateway",
          spec: "chatComplete",
          label: id,
          name: id,
          description: id,
        },
        new Map(),
        lengths.get(id.toLowerCase()),
      ),
    );
    expect(entries.map((entry) => entry?.limit.context)).toEqual(ids.map(() => 200000));

    const explicit = buildModelEntry(
      {
        id: "Qwen/Qwen3.6-Plus",
        provider: "vercel-ai-gateway",
        spec: "chatComplete",
        label: "Qwen",
        name: "Qwen 3.6 Plus",
        description: "d",
        contextWindow: 1000000,
      },
      new Map(),
      200000,
    );
    expect(explicit?.limit.context).toBe(1000000);
  });

  test("does not invent a billed rate for models missing from the CLI cost map", () => {
    const sn: SnEntry = {
      id: "google/gemini-3.5-flash",
      provider: "openrouter",
      spec: "chatComplete",
      label: "Gemini",
      name: "Gemini 3.5 Flash",
      description: "x",
    };
    const entry = buildModelEntry(sn, new Map());
    expect(entry!.cost).toEqual({ input: 0.5, output: 2 });
  });
});

describe("disambiguateModelNames", () => {
  test("distinguishes models with the same upstream display name", () => {
    const entries = [
      {
        id: "MiniMaxAI/MiniMax-M3-Free",
        name: "MiniMax M3",
        tier: "open-source" as const,
        reasoning: true,
        tool_call: true,
        cost: { input: 0.5, output: 2 },
        limit: { context: 1000000, output: 65536 },
      },
      {
        id: "MiniMaxAI/MiniMax-M3",
        name: "MiniMax M3",
        tier: "open-source" as const,
        reasoning: true,
        tool_call: true,
        cost: { input: 0.5, output: 2 },
        limit: { context: 1000000, output: 65536 },
      },
    ];

    disambiguateModelNames(entries);
    expect(entries.map((entry) => entry.name).sort()).toEqual(["MiniMax M3", "MiniMax M3 Free"]);
  });
});

describe("generateOpencodeModels", () => {
  test("emits variants from reasoningEfforts", () => {
    const models = generateOpencodeModels([
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        tier: "premium",
        reasoning: true,
        reasoningEfforts: ["low", "high"],
        tool_call: true,
        cost: { input: 3, output: 15 },
        limit: { context: 200000, output: 16000 },
      },
    ]);
    const entry = models["claude-sonnet-4-6"] as Record<string, unknown>;
    expect(entry.reasoningEfforts).toEqual(["low", "high"]);
    expect(entry.variants).toEqual({
      low: { reasoningEffort: "low" },
      high: { reasoningEffort: "high" },
    });
  });

  test("keeps short map key and full Command Code wire id", () => {
    const models = generateOpencodeModels([
      {
        id: "deepseek/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        tier: "open-source",
        reasoning: true,
        tool_call: true,
        cost: { input: 0.15, output: 0.6 },
        limit: { context: 1000000, output: 65536 },
      },
    ]);
    expect(Object.keys(models)).toEqual(["deepseek-v4.1-flash"]);
    const entry = models["deepseek-v4.1-flash"] as Record<string, unknown>;
    expect(entry.id).toBe("deepseek/deepseek-v4.1-flash");
    expect(entry.name).toBe("DeepSeek V4.1 Flash");
    expect(entry.provider).toBeUndefined();
  });

  test("routes Claude entries through the Anthropic Messages SDK per model", () => {
    const ids = [
      "claude-sonnet-5",
      "claude-sonnet-4-6",
      "claude-fable-5",
      "claude-fable-5-1",
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-opus-5",
      "claude-opus-4-8",
      "claude-opus-4-7",
      "claude-haiku-4-5-20251001",
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ];
    const models = generateOpencodeModels(
      ids.map((id) => ({
        id,
        name: id,
        tier: "premium" as const,
        reasoning: false,
        tool_call: true,
        cost: { input: 1, output: 2 },
        limit: { context: 200000, output: 16000 },
        supported_endpoints: ["/messages"],
      })),
    );
    for (const id of ids) {
      const entry = models[id] as Record<string, unknown>;
      expect(entry.provider).toEqual({ npm: "@ai-sdk/anthropic" });
    }
  });

  test("uses Responses only when no Chat Completions route is advertised", () => {
    const models = generateOpencodeModels([
      {
        id: "deepseek/deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        tier: "open-source",
        reasoning: true,
        tool_call: true,
        cost: { input: 0.15, output: 0.6 },
        limit: { context: 1000000, output: 65536 },
        supported_endpoints: ["/provider/v1/chat/completions", "/provider/v1/responses"],
      },
      {
        id: "openai/gpt-5.5",
        name: "GPT 5.5",
        tier: "premium",
        reasoning: true,
        tool_call: true,
        cost: { input: 1, output: 2 },
        limit: { context: 200000, output: 16000 },
        supported_endpoints: ["responses"],
      },
      {
        id: "vendor/messages-model",
        name: "Messages Model",
        tier: "premium",
        reasoning: false,
        tool_call: true,
        cost: { input: 1, output: 2 },
        limit: { context: 200000, output: 16000 },
        supported_endpoints: ["/v1/messages"],
      },
      {
        id: "google/gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        tier: "open-source",
        reasoning: false,
        tool_call: true,
        cost: { input: 1, output: 2 },
        limit: { context: 100000, output: 16000 },
        supported_endpoints: ["/v1/chat/completions"],
      },
    ]);
    expect((models["deepseek-v4-flash"] as Record<string, any>).provider).toBeUndefined();
    expect((models["gpt-5.5"] as Record<string, any>).provider).toEqual({
      npm: "@ai-sdk/openai",
    });
    expect((models["messages-model"] as Record<string, any>).provider).toEqual({
      npm: "@ai-sdk/anthropic",
    });
    expect((models["gemini-3.5-flash"] as Record<string, any>).provider).toBeUndefined();
  });

  const chatResponsesMessages = ["/chat/completions", "/responses", "/messages"];
  test.each([
    ["deepseek/deepseek-v4-flash", chatResponsesMessages, "chat"],
    ["deepseek/deepseek-v4.1-flash", chatResponsesMessages, "chat"],
    ["moonshotai/Kimi-K3", chatResponsesMessages, "chat"],
    ["z-ai/glm-5.3-flash", ["/chat/completions", "/messages"], "chat"],
    ["amazon/ergo-1.0", chatResponsesMessages, "chat"],
    ["claude-sonnet-4-6", ["/messages"], "messages"],
    ["anthropic/claude-sonnet-4-6", chatResponsesMessages, "messages"],
    ["vendor/messages-only", ["/v1/messages"], "messages"],
    ["vendor/responses-only", ["/v1/responses"], "responses"],
    ["vendor/messages-and-responses", ["/v1/messages", "/v1/responses"], "messages"],
    ["deepseek/model", ["/v1/chat/completions", "/v1/responses"], "chat"],
    ["claude-sonnet-4-6", ["/v1/chat/completions"], "chat"],
    ["claude-sonnet-4-6", undefined, "messages"],
    ["vendor/model", undefined, "chat"],
  ] as const)("routes %s with endpoints %j through %s", (id, endpoints, expected) => {
    expect(modelApi({ id, supported_endpoints: endpoints && [...endpoints] })).toBe(expected);
  });

  test("emits attachment and modalities, defaulting to text-only", () => {
    const models = generateOpencodeModels([
      {
        id: "google/gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        tier: "open-source",
        reasoning: false,
        tool_call: true,
        cost: { input: 1.5, output: 9 },
        limit: { context: 1048576, output: 65536 },
        attachment: true,
        modalities: { input: ["text", "image"], output: ["text"] },
      },
      {
        id: "tencent/hy4-preview",
        name: "Tencent Hy4 Preview",
        tier: "open-source",
        reasoning: true,
        tool_call: true,
        cost: { input: 0.834, output: 2.501 },
        limit: { context: 1048576, output: 64000 },
      },
    ]);
    const gemini = models["gemini-3.5-flash"] as Record<string, unknown>;
    const hy4 = models["hy4-preview"] as Record<string, unknown>;
    expect(gemini.attachment).toBe(true);
    expect(gemini.modalities).toEqual({ input: ["text", "image"], output: ["text"] });
    expect(hy4.attachment).toBe(false);
    expect(hy4.modalities).toEqual({ input: ["text"], output: ["text"] });
  });

  test("emits family, release date, status, and input limit metadata", () => {
    const models = generateOpencodeModels([
      {
        id: "Qwen/Qwen3.6-Plus",
        name: "Qwen 3.6 Plus",
        tier: "open-source",
        reasoning: true,
        tool_call: true,
        cost: { input: 0.5, output: 3 },
        limit: { context: 200000, input: 200000, output: 131072 },
        family: "qwen",
        release_date: "2026-04-02",
        status: "beta",
      },
    ]);
    expect(models["qwen3.6-plus"]).toMatchObject({
      family: "qwen",
      release_date: "2026-04-02",
      status: "beta",
      limit: { context: 200000, input: 200000, output: 131072 },
    });
  });

  test("maps only an exact 200K tier to the V1 legacy cost field", () => {
    const models = generateOpencodeModels([
      {
        id: "provider/model",
        name: "Model",
        tier: "open-source",
        reasoning: false,
        tool_call: true,
        cost: {
          input: 1,
          output: 2,
          tiers: [
            {
              input: 10,
              output: 20,
              tier: { type: "context", size: 200000 },
            },
            {
              input: 30,
              output: 40,
              tier: { type: "context", size: 272000 },
            },
          ],
        },
        limit: { context: 512000, output: 16000 },
      },
    ]);
    const entry = models.model as { cost: Record<string, unknown> };
    expect(entry.cost.context_over_200k).toEqual({ input: 10, output: 20 });
    expect(entry.cost.tiers).toBeUndefined();
  });
});

describe("loadCatalogFromBundle", () => {
  test("extracts models and reasoningEfforts from minified-like fixture", () => {
    // Mirrors command-code bundle shape: (Wt={...}), spec consts, (e=>({CATALOG})), costs
    const source = [
      '(Wt={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway"});',
      'var Aa="chatComplete",Ba="responses",qt=Vt[0];',
      "var Sn=(Wt=>({",
      'SONNET_4_6:{id:"claude-sonnet-4-6",provider:Wt.ANTHROPIC,spec:Aa,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",inputModalities:["text","image"],reasoning:!0,reasoningEfforts:["low","medium","high"],contextWindow:2e5},',
      'GPT_X:{id:"gpt-5.5",provider:Wt.OPENAI,spec:Ba,label:"GPT",name:"GPT-5.5",description:"d",inputModalities:["text"],reasoningEfforts:["low","high"],contextWindow:256000}',
      "}))(Wt);",
      'var costs={anthropic:[{id:"anthropic:claude-sonnet-4-6",provider:"anthropic",category:"p",promptCost:3,completionCost:15,cacheWrite5mCost:3.75,cacheWrite1hCost:6,cacheHitCost:.3}],openai:[{id:"openai:gpt-5.5",provider:"openai",category:"p",promptCost:1,completionCost:2,cacheWrite5mCost:0,cacheWrite1hCost:0,cacheHitCost:0}]};',
    ].join("");

    const entries = loadCatalogFromBundle(source);
    expect(entries.length).toBeGreaterThanOrEqual(2);

    const sonnet = entries.find((e) => e.id === "claude-sonnet-4-6");
    expect(sonnet).toBeDefined();
    expect(sonnet!.reasoning).toBe(true);
    expect(sonnet!.reasoningEfforts).toEqual(["low", "medium", "high"]);
    expect(sonnet!.tier).toBe("premium");
    expect(sonnet!.limit.context).toBe(200000);
    expect(sonnet!.attachment).toBe(true);
    expect(sonnet!.modalities).toEqual({ input: ["text", "image"], output: ["text"] });

    const gpt = entries.find((e) => e.id === "gpt-5.5");
    expect(gpt).toBeDefined();
    expect(gpt!.reasoning).toBe(true);
    expect(gpt!.reasoningEfforts).toEqual(["low", "high"]);
    expect(gpt!.attachment).toBe(false);
    expect(gpt!.modalities).toEqual({ input: ["text"], output: ["text"] });
  });

  test("binds string vars prefixed with $ (minifier shape) for catalog eval", () => {
    // command-code 1.40 bundles provider/spec constants into $R="..."-style vars;
    // a \b boundary skips "$" and breaks evaluation of the model catalog object.
    const source = [
      'var $R="vercel-ai-gateway",KR="chatComplete",qR="responses";',
      'var Sn=($R=>({SONNET_4_6:{id:"claude-sonnet-4-6",provider:$R,spec:KR,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",reasoning:!0,reasoningEfforts:["low","high"],contextWindow:2e5},GPT_X:{id:"gpt-5.5",provider:"openai",spec:qR,label:"GPT",name:"GPT-5.5",description:"d",inputModalities:["text"]}}))($R);',
    ].join("");

    const entries = loadCatalogFromBundle(source);
    const sonnet = entries.find((e) => e.id === "claude-sonnet-4-6");
    expect(sonnet).toBeDefined();
    expect(sonnet!.reasoningEfforts).toEqual(["low", "high"]);
  });

  test("binds the inline provider enum assigned inside an outer member read (1.94 shape)", () => {
    // command-code 1.94.0: an earlier rich `Bi={...}` enum wins extractBestProviderEnum,
    // while the catalog reads the inline `X_=(Q_={...}).VERCEL_AI_GATEWAY` enum.
    const source = [
      'zs=[(qs={ANTHROPIC:"anthropic",COPILOT:"github-copilot"}).ANTHROPIC,qs.COPILOT],',
      '__name(getLabel,"getLabel"),Bi={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway",OPENROUTER:"openrouter"},Ui={[qs.ANTHROPIC]:{models:[Bi.ANTHROPIC]}};',
      'x$=__esm({"constants.ts"(){__name(getBinaryCommand,"getBinaryCommand"),',
      'X_=(Q_={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway",OPENROUTER:"openrouter"}).VERCEL_AI_GATEWAY,',
      'n$="responses",o$=t$="chatComplete",r$={',
      'SONNET_4_6:{id:"claude-sonnet-4-6",inputModalities:["text","image"],provider:Q_.ANTHROPIC,spec:t$,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",reasoningEfforts:["low","high"],contextWindow:1e6},',
      'GPT_X:{id:"gpt-5.5",provider:Q_.OPENAI,spec:n$,label:"GPT",name:"GPT-5.5",description:"d",inputModalities:["text"]},',
      'GLM_X:{id:"zai-org/GLM-5.1",provider:X_,spec:t$,label:"GLM",name:"GLM-5.1",description:"d"}',
      "}}});",
    ].join("");

    const entries = loadCatalogFromBundle(source);
    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get("claude-sonnet-4-6")?.tier).toBe("premium");
    expect(byId.get("claude-sonnet-4-6")?.limit.context).toBe(1000000);
    expect(byId.get("gpt-5.5")?.tier).toBe("premium");
    expect(byId.get("zai-org/GLM-5.1")?.tier).toBe("open-source");
  });

  test("surfaces the real eval error when no candidate evaluates", () => {
    // Bundle shape where the catalog references an unbindable identifier:
    // the thrown error must name it, not the generic extraction failure.
    const source = [
      'var KR="chatComplete",qR="responses";',
      'var Sn={SONNET_4_6:{id:"claude-sonnet-4-6",provider:$TOTALLY_MISSING,spec:KR,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d"},GPT_X:{id:"gpt-5.5",provider:"openai",spec:KR,label:"GPT",name:"GPT-5.5",description:"d"}};',
    ].join("");

    expect(() => loadCatalogFromBundle(source)).toThrow(/\$TOTALLY_MISSING/);
  });

  test("returns models when cost extraction fails", () => {
    const source = [
      '(Wt={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway"});',
      'var Aa="chatComplete",Ba="responses",qt=Vt[0];',
      "var Sn=(Wt=>({",
      'SONNET_4_6:{id:"claude-sonnet-4-6",provider:Wt.ANTHROPIC,spec:Aa,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",inputModalities:["text","image"],reasoning:!0,reasoningEfforts:["low","medium","high"],contextWindow:2e5},',
      'GPT_X:{id:"gpt-5.5",provider:Wt.OPENAI,spec:Ba,label:"GPT",name:"GPT-5.5",description:"d",inputModalities:["text"],reasoningEfforts:["low","high"],contextWindow:256000}',
      "}))(Wt);",
    ].join("");

    const entries = loadCatalogFromBundle(source);
    const sonnet = entries.find((e) => e.id === "claude-sonnet-4-6");
    expect(sonnet).toBeDefined();
    expect(sonnet!.reasoningEfforts).toEqual(["low", "medium", "high"]);
    expect(sonnet!.cost).toEqual({ input: 0.5, output: 2 });
  });
});

describe("resolveCommandCodePackage", () => {
  test("returns null for missing explicit path without throwing", () => {
    const prev = process.env.COMMANDCODE_PACKAGE_PATH;
    delete process.env.COMMANDCODE_PACKAGE_PATH;
    try {
      const result = resolveCommandCodePackage({
        packagePath: "D:\\definitely-not-a-real-command-code-path-xyz",
      });
      // May still find a global install; explicit bad path alone is ignored after fail
      // and resolution continues. Ensure no throw and shape is valid when present.
      if (result) {
        expect(result.root).toBeTruthy();
        expect(result.bundlePath).toBeTruthy();
        expect(result.version).toBeTruthy();
      } else {
        expect(result).toBeNull();
      }
    } finally {
      if (prev !== undefined) process.env.COMMANDCODE_PACKAGE_PATH = prev;
    }
  });

  test("resolves explicit package root when valid", () => {
    // If command-code is installed globally/locally, resolve it and re-resolve via path
    const found = resolveCommandCodePackage();
    if (!found) {
      expect(found).toBeNull();
      return;
    }
    const again = resolveCommandCodePackage({ packagePath: found.root });
    expect(again).not.toBeNull();
    expect(again!.root).toBe(found.root);
    expect(again!.bundlePath).toBe(found.bundlePath);
  });
});

describe("parseAvailabilityIds", () => {
  const ok = (data: unknown[]) => ({ object: "list", data });

  test("returns ids from a valid list response", () => {
    expect(parseAvailabilityIds(ok([{ id: "a" }, { id: "b/c" }]))).toEqual(["a", "b/c"]);
  });

  test("rejects non-2xx-shaped, empty, blank, and duplicate payloads", () => {
    expect(() => parseAvailabilityIds(null)).toThrow();
    expect(() => parseAvailabilityIds({ object: "other", data: [{ id: "a" }] })).toThrow();
    expect(() => parseAvailabilityIds(ok([]))).toThrow();
    expect(() => parseAvailabilityIds(ok([{ id: "" }]))).toThrow();
    expect(() => parseAvailabilityIds(ok([{ id: "a" }, { id: "a" }]))).toThrow();
    expect(() => parseAvailabilityIds(ok([{ nope: 1 }]))).toThrow();
  });
});

describe("loadCatalogFromLocalCommandCodeResult", () => {
  const noEnv: EnvDeps = { homedir: () => "/fake/home", getEnv: () => undefined };
  // Self-contained bundle fixture (mirrors the cost-failure shape above):
  // two modelish entries so isModelCatalog accepts it.
  const bundleSource = [
    '(Wt={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway"});',
    'var Aa="chatComplete",Ba="responses",qt=Vt[0];',
    "var Sn=(Wt=>({",
    'SONNET_4_6:{id:"claude-sonnet-4-6",provider:Wt.ANTHROPIC,spec:Aa,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",inputModalities:["text","image"],reasoning:!0,reasoningEfforts:["low"],contextWindow:2e5},',
    'GPT_X:{id:"gpt-5.5",provider:Wt.OPENAI,spec:Ba,label:"GPT",name:"GPT-5.5",description:"d",inputModalities:["text"],contextWindow:256000}',
    "}))(Wt);",
  ].join("");

  test("ok with models for a fabricated package (explicit path, no env)", () => {
    const root = mkdtempSync(join(tmpdir(), "cc-local-ok-"));
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "command-code", version: "9.9.9" }),
        "utf-8",
      );
      mkdirSync(join(root, "dist"), { recursive: true });
      // Bundle picker skips stubs under 4KB — pad the fixture past that.
      writeFileSync(join(root, "dist", "cli.mjs"), `${bundleSource}\n${" ".repeat(5000)}`, "utf-8");
      const result = loadCatalogFromLocalCommandCodeResult({ packagePath: root }, noEnv);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(result.value?.version).toBe("9.9.9");
      expect(result.value?.models.length).toBeGreaterThan(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("err with a reason for an unevaluatable bundle file", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-local-bad-"));
    try {
      const file = join(dir, "bundle.mjs");
      writeFileSync(file, `not a bundle {{{${" ".repeat(5000)}`, "utf-8");
      const result = loadCatalogFromLocalCommandCodeResult({ packagePath: file }, noEnv);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.reason).toContain("local command-code");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("filterCatalogByAvailability", () => {
  const entry = (id: string): ModelEntry => ({
    id,
    name: id,
    tier: "open-source",
    reasoning: false,
    tool_call: true,
    cost: { input: 0, output: 0 },
    limit: { context: 1, output: 1 },
  });

  test("three candidates with two API ids retain exactly the matches without synthesis", () => {
    const { retained, unavailable } = filterCatalogByAvailability(
      [entry("keep-a"), entry("keep-b"), entry("retired")],
      ["keep-a", "keep-b", "api-only"],
    );
    expect(retained.map((e) => e.id)).toEqual(["keep-a", "keep-b"]);
    expect(unavailable).toEqual(["retired"]);
    expect(retained.some((e) => e.id === "api-only")).toBe(false);
  });

  test("matching is exact and case-sensitive", () => {
    const { retained, unavailable } = filterCatalogByAvailability(
      [entry("claude-sonnet-4-6"), entry("GPT-5.5"), entry("retired-promo")],
      ["claude-sonnet-4-6", "gpt-5.5"],
    );
    expect(retained.map((e) => e.id)).toEqual(["claude-sonnet-4-6"]);
    expect(unavailable).toEqual(["GPT-5.5", "retired-promo"]);
  });

  test("namespaced ids match only on the full id, not a prefix or bare suffix", () => {
    const { retained, unavailable } = filterCatalogByAvailability(
      [entry("vendor/model-x"), entry("model-y"), entry("vendor/model-z")],
      ["vendor/model-x", "vendor/model-y", "model-z"],
    );
    expect(retained.map((e) => e.id)).toEqual(["vendor/model-x"]);
    expect(unavailable).toEqual(["model-y", "vendor/model-z"]);
  });
});
