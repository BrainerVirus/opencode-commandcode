import { expect, test } from "bun:test";
import { generateV2Models, toV2Model } from "@/src/v2models.ts";
import { toConfigKey, type ModelEntry } from "@/src/catalog.ts";

const base: ModelEntry = {
  id: "anthropic/claude-sonnet-4-6",
  name: "Claude Sonnet 4.6",
  tier: "premium",
  reasoning: true,
  reasoningEfforts: ["low", "high"],
  tool_call: true,
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
  limit: { context: 200000, output: 16000 },
  attachment: true,
  modalities: { input: ["text", "image"], output: ["text"] },
};

test.each([
  { name: "Cat Jam", cost: { input: 0, output: 0 }, expected: "Cat Jam (Free)" },
  { name: "Cat Jam (Free)", cost: { input: 0, output: 0 }, expected: "Cat Jam (Free)" },
  { name: "Cat Jam Free", cost: { input: 0, output: 0 }, expected: "Cat Jam Free" },
  { name: "Carefree", cost: { input: 0, output: 0 }, expected: "Carefree (Free)" },
  { name: "Paid", cost: { input: 0, output: 1 }, expected: "Paid" },
  { name: "Paid", cost: { input: 1, output: 0 }, expected: "Paid" },
  { name: "Cached", cost: { input: 0, output: 0, cache_write: 1 }, expected: "Cached" },
  { name: "Read", cost: { input: 0, output: 0, cache_read: 1 }, expected: "Read" },
  {
    name: "Tiered",
    cost: {
      input: 0,
      output: 0,
      tiers: [{ input: 0, output: 1, tier: { type: "context" as const, size: 100000 } }],
    },
    expected: "Tiered",
  },
  {
    name: "Tiered",
    cost: { input: 0, output: 0, context_over_200k: { input: 1, output: 2 } },
    expected: "Tiered",
  },
])("Given $name pricing, V2 shows $expected without changing IDs", ({ name, cost, expected }) => {
  const entry = { ...base, id: "stealth/cat-jam:free", name, cost };
  const v2 = toV2Model(entry);
  expect(v2.name).toBe(expected);
  expect(v2.modelID).toBe("stealth/cat-jam:free");
  expect(v2.id).toBe("cat-jam:free");
  expect(entry.name).toBe(name);
});

test("toV2Model maps a catalog entry to V2 capabilities/cost/limit", () => {
  const m = toV2Model(base);
  expect(m.id).toBe(toConfigKey(base.id));
  expect(m.modelID).toBe(base.id);
  expect(m.providerID).toBe("commandcode");
  expect(m.name).toBe(base.name);
  expect(m.capabilities).toEqual({ tools: true, input: ["text", "image"], output: ["text"] });
  expect(m.cost).toEqual([{ input: 3, output: 15, cache: { read: 0.3, write: 3.75 } }]);
  expect(m.limit).toEqual({ context: 200000, output: 16000 });
  expect(m.variants).toEqual([
    {
      id: "low",
      settings: {
        thinking: { type: "adaptive", display: "summarized" },
        effort: "low",
      },
    },
    {
      id: "high",
      settings: {
        thinking: { type: "adaptive", display: "summarized" },
        effort: "high",
      },
    },
  ]);
  expect(m.status).toBe("active");
  expect(m.enabled).toBe(true);
});

test("V2 emits route-aware variant settings for Chat, Responses and Messages", () => {
  const chat = toV2Model({
    ...base,
    id: "deepseek/deepseek-v4.1-flash",
    supported_endpoints: ["/chat/completions"],
    reasoningEfforts: ["off", "high"],
  });
  expect(chat.variants).toEqual([
    { id: "off", settings: { reasoningEffort: "off" } },
    { id: "high", settings: { reasoningEffort: "high" } },
  ]);

  const responses = toV2Model({
    ...base,
    id: "vendor/responses-only",
    supported_endpoints: ["/responses"],
    reasoningEfforts: ["high"],
  });
  expect(responses.variants).toEqual([
    {
      id: "high",
      settings: {
        reasoningEffort: "high",
        reasoningSummary: "auto",
        include: ["reasoning.encrypted_content"],
      },
    },
  ]);

  const messages = toV2Model({
    ...base,
    reasoningEfforts: ["off", "high"],
  });
  expect(messages.variants).toEqual([
    { id: "off", settings: { thinking: { type: "disabled" } } },
    {
      id: "high",
      settings: {
        thinking: { type: "adaptive", display: "summarized" },
        effort: "high",
      },
    },
  ]);
});

test.each([true, false])("V2 maps capabilities.temperature %s", (temperature) => {
  expect(toV2Model({ ...base, temperature }).capabilities.temperature).toBe(temperature);
});

test("V2 omits capabilities.temperature when unknown and accepts alpha status", () => {
  const model = toV2Model({ ...base, status: "alpha" });
  expect(model.capabilities).not.toHaveProperty("temperature");
  expect(model.status).toBe("alpha");
});

test("toV2Model keeps short UI id and full Command Code wire modelID", () => {
  const m = toV2Model({ ...base, id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" });
  expect(m.id).toBe("deepseek-v4.1-flash");
  expect(m.modelID).toBe("deepseek/deepseek-v4.1-flash");
  expect(m.name).toBe("DeepSeek V4.1 Flash");
  expect(m.package).toBeUndefined();
});

test("Claude catalog models use the Anthropic Messages package", () => {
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
  const models = generateV2Models(
    ids.map((id) => ({ ...base, id, supported_endpoints: ["/messages"] })),
  );
  expect(models.map((model) => model.package)).toEqual(
    ids.map(() => "@opencode/ai/providers/anthropic"),
  );
});

test.each([
  ["deepseek/deepseek-v4-flash", "deepseek-v4-flash"],
  ["deepseek/deepseek-v4.1-flash", "deepseek-v4.1-flash"],
  ["moonshotai/Kimi-K3", "kimi-k3"],
  ["z-ai/glm-5.3-flash", "glm-5.3-flash"],
  ["amazon/ergo-1.0", "ergo-1.0"],
])("%s keeps the default Chat package on V2 even with Messages", (id, key) => {
  const entry = { ...base, id, supported_endpoints: ["/chat/completions", "/messages"] };
  const v2 = toV2Model(entry);
  expect(v2.id).toBe(key);
  expect(v2.package).toBeUndefined();
});

test("V2 maps advertised Responses and Messages packages", () => {
  expect(
    toV2Model({
      ...base,
      id: "deepseek/deepseek-v4-flash",
      supported_endpoints: ["/provider/v1/responses"],
    }).package,
  ).toBe("@opencode/ai/providers/openai/responses");
  expect(
    toV2Model({
      ...base,
      id: "deepseek/deepseek-v4.1-flash",
      supported_endpoints: ["/provider/v1/chat/completions", "/provider/v1/responses"],
    }).package,
  ).toBeUndefined();
  expect(
    toV2Model({
      ...base,
      id: "vendor/messages-model",
      supported_endpoints: ["/v1/messages"],
    }).package,
  ).toBe("@opencode/ai/providers/anthropic");
});

test("V2 maps a dated snapshot display name without changing wire or config identity", () => {
  const model = toV2Model({
    ...base,
    id: "deepseek/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash 1214",
    release_date: "2026-12-14",
  });
  expect(model.id).toBe("deepseek-v4.1-flash");
  expect(model.modelID).toBe("deepseek/deepseek-v4.1-flash");
  expect(model.name).toBe("DeepSeek V4.1 Flash 1214");
  expect(model.time.released).toBe(Date.UTC(2026, 11, 14));
});

test("V2 maps models.dev release and catalog metadata", () => {
  const model = toV2Model({
    ...base,
    family: "claude-sonnet",
    release_date: "2026-02-17",
    status: "beta",
    limit: { context: 200000, input: 195000, output: 16000 },
  });
  expect(model.family).toBe("claude-sonnet");
  expect(model.time.released).toBe(Date.UTC(2026, 1, 17));
  expect(model.status).toBe("beta");
  expect(model.limit).toEqual({ context: 200000, input: 195000, output: 16000 });
});

test("V2 emits context cost tiers and avoids duplicating the 200K legacy tier", () => {
  const model = toV2Model({
    ...base,
    cost: {
      input: 5,
      output: 25,
      cache_read: 0.5,
      context_over_200k: { input: 10, output: 37.5, cache_read: 1 },
      tiers: [
        {
          input: 10,
          output: 37.5,
          cache_read: 1,
          tier: { type: "context", size: 200000 },
        },
        {
          input: 12,
          output: 45,
          cache_read: 1.2,
          tier: { type: "context", size: 272000 },
        },
      ],
    },
  });
  expect(model.cost).toEqual([
    { input: 5, output: 25, cache: { read: 0.5, write: 0 } },
    {
      input: 10,
      output: 37.5,
      cache: { read: 1, write: 0 },
      tier: { type: "context", size: 200000 },
    },
    {
      input: 12,
      output: 45,
      cache: { read: 1.2, write: 0 },
      tier: { type: "context", size: 272000 },
    },
  ]);

  const legacy = toV2Model({
    ...base,
    cost: { input: 3, output: 15, context_over_200k: { input: 6, output: 30 } },
  });
  expect(legacy.cost[1]).toEqual({
    input: 6,
    output: 30,
    cache: { read: 0, write: 0 },
    tier: { type: "context", size: 200000 },
  });
});

test("toV2Model defaults to text-only when no modality metadata", () => {
  const m = toV2Model({
    ...base,
    attachment: undefined,
    modalities: undefined,
    tool_call: false,
    reasoningEfforts: undefined,
    cost: { input: 1, output: 2 },
  });
  expect(m.capabilities).toEqual({ tools: false, input: ["text"], output: ["text"] });
  expect(m.cost[0].cache).toEqual({ read: 0, write: 0 });
  expect(m.variants).toEqual([]);
});

test("toV2Model derives image input from attachment flag", () => {
  const m = toV2Model({ ...base, modalities: undefined, attachment: true });
  expect(m.capabilities.input).toEqual(["text", "image"]);
});

test("generateV2Models maps every entry", () => {
  const out = generateV2Models([base, { ...base, id: "openai/gpt-5.5" }]);
  expect(out.length).toBe(2);
  expect(out.map((m) => m.id)).toEqual(["claude-sonnet-4-6", "gpt-5.5"]);
  expect(out.map((m) => m.modelID)).toEqual(["anthropic/claude-sonnet-4-6", "openai/gpt-5.5"]);
});
