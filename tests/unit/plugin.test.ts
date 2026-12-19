import { expect, test, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { writeCatalogCache, type ModelEntry } from "@/src/startup.ts";

type SetupPlugin = {
  id: string;
  setup: (ctx: unknown) => Promise<unknown>;
};

let plugin: SetupPlugin;
let testStateDir: string;
let prevStateDir: string | undefined;

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const modelsPath = join(repoRoot, "models.json");
const modelsBackup = join(repoRoot, "models.json.test-bak");

const cacheSample: ModelEntry[] = [
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    tier: "premium",
    reasoning: true,
    tool_call: true,
    cost: { input: 3, output: 15 },
    limit: { context: 200000, output: 16000 },
  },
];

function hideBundledCatalog(): void {
  if (existsSync(modelsPath)) renameSync(modelsPath, modelsBackup);
}

function restoreBundledCatalog(): void {
  if (existsSync(modelsBackup)) renameSync(modelsBackup, modelsPath);
}

type SetupCapture = { added: any; models: any };

function makeSetupCtx(): { ctx: any; captured: SetupCapture } {
  const captured: SetupCapture = { added: null, models: null };
  const ctx = {
    provider: {
      transform: async (fn: (editor: any) => void) => {
        fn({
          get: () => undefined,
          add: (input: any) => {
            captured.added = input;
          },
          update: (_id: string, fn2: (provider: any) => void) => {
            fn2({ id: "commandcode", settings: {} });
          },
          models: {
            set: (_id: string, models: any) => {
              captured.models = models;
            },
          },
        });
      },
    },
    integration: {
      transform: async (fn: (editor: any) => void) => {
        fn({ method: { update: () => {} } });
      },
    },
    session: {
      hook: async () => {},
    },
  };
  return { ctx, captured };
}

beforeAll(async () => {
  testStateDir = mkdtempSync(join(tmpdir(), "cc-plugin-state-"));
  prevStateDir = process.env.COMMANDCODE_PROVIDER_STATE_DIR;
  process.env.COMMANDCODE_PROVIDER_STATE_DIR = testStateDir;
  const mod = await import("@/plugin.ts");
  plugin = mod.default;
});

afterAll(() => {
  if (prevStateDir === undefined) delete process.env.COMMANDCODE_PROVIDER_STATE_DIR;
  else process.env.COMMANDCODE_PROVIDER_STATE_DIR = prevStateDir;
  rmSync(testStateDir, { recursive: true, force: true });
  restoreBundledCatalog();
});

test("startup summary uses bundled manifest version and status", async () => {
  const { ctx } = makeSetupCtx();
  await plugin.setup(ctx);
  const summary = JSON.parse(readFileSync(join(testStateDir, "startup.json"), "utf-8"));
  const manifest = JSON.parse(readFileSync(join(repoRoot, "manifest.json"), "utf-8")) as {
    status: string;
    commandCodeVersion: string;
  };
  expect(summary.catalogSource).toBe("bundled");
  expect(summary.commandCodeVersion).toBe(manifest.commandCodeVersion);
  expect(summary.commandCodeVersion).toMatch(/^\d+\.\d+\.\d+/);
  expect(summary.degraded).toBe(manifest.status === "degraded" || manifest.status === "broken");
  expect(summary.modelCount).toBeGreaterThan(20);
});

test("hermetic: loadCatalogEntries with injected env matches the live bundled load", async () => {
  const mod = await import("@/plugin.ts");
  const load = mod.loadCatalogEntries({
    homedir: () => testStateDir,
    getEnv: () => undefined,
  });
  const manifest = JSON.parse(readFileSync(join(repoRoot, "manifest.json"), "utf-8")) as {
    status: string;
    commandCodeVersion: string;
  };
  expect(load.catalogSource).toBe("bundled");
  expect(load.commandCodeVersion).toBe(manifest.commandCodeVersion);
  expect(load.degraded).toBe(manifest.status === "degraded" || manifest.status === "broken");
  expect(load.models.length).toBeGreaterThan(20);
});

test("V2 setup does not write to stdout or stderr by default", async () => {
  const logs: unknown[][] = [];
  const warns: unknown[][] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => {
    logs.push(args);
  };
  console.warn = (...args: unknown[]) => {
    warns.push(args);
  };
  try {
    const { ctx, captured } = makeSetupCtx();
    await plugin.setup(ctx);
    expect(logs).toEqual([]);
    expect(warns).toEqual([]);
    expect(captured.added.models.length).toBeGreaterThan(0);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
  }
});

test("V2 setup attaches route-aware reasoning effort variants when available", async () => {
  const { ctx, captured } = makeSetupCtx();
  await plugin.setup(ctx);
  const models = captured.added.models as Array<{
    package?: string;
    variants?: Array<{ id: string; settings: Record<string, unknown> }>;
  }>;
  const withVariants = models.filter(
    (model) => Array.isArray(model.variants) && model.variants.length > 0,
  );
  expect(withVariants.length).toBeGreaterThan(0);
  for (const model of withVariants) {
    const variant = model.variants![0];
    expect(typeof variant.id).toBe("string");
    if (model.package === "@opencode/ai/providers/anthropic") {
      expect(variant.settings).toHaveProperty("thinking");
      if (variant.id !== "off" && variant.id !== "none") {
        expect(variant.settings.effort).toBe(variant.id);
      }
    } else if (model.package === "@opencode/ai/providers/openai/responses") {
      expect(variant.settings.reasoningEffort).toBe(variant.id);
      expect(variant.settings.reasoningSummary).toBe("auto");
    } else {
      expect(variant.settings.reasoningEffort).toBe(variant.id);
    }
  }
});

test("CA-04: registers an empty model list when bundled and cache miss", async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "cc-ca04-"));
  const prev = process.env.COMMANDCODE_PROVIDER_STATE_DIR;
  process.env.COMMANDCODE_PROVIDER_STATE_DIR = emptyDir;
  hideBundledCatalog();
  try {
    const { ctx, captured } = makeSetupCtx();
    await plugin.setup(ctx);

    expect(captured.added.info.id).toBe("commandcode");
    expect(captured.added.info.name).toBe("Command Code");
    expect(captured.added.info.env).toBeUndefined();
    expect(captured.added.info.settings.baseURL).toBe("https://api.commandcode.ai/provider/v1");
    expect(captured.added.models).toEqual([]);

    const summary = JSON.parse(readFileSync(join(emptyDir, "startup.json"), "utf-8"));
    expect(summary.degraded).toBe(true);
    expect(summary.modelCount).toBe(0);
  } finally {
    restoreBundledCatalog();
    if (prev === undefined) delete process.env.COMMANDCODE_PROVIDER_STATE_DIR;
    else process.env.COMMANDCODE_PROVIDER_STATE_DIR = prev;
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("CA-05: falls back to last-good cache when bundled catalog unreadable", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "cc-ca05-"));
  writeCatalogCache(cacheDir, cacheSample);
  const prev = process.env.COMMANDCODE_PROVIDER_STATE_DIR;
  process.env.COMMANDCODE_PROVIDER_STATE_DIR = cacheDir;
  hideBundledCatalog();
  try {
    const { ctx, captured } = makeSetupCtx();
    await plugin.setup(ctx);
    expect(captured.added.models.length).toBeGreaterThan(0);

    const summary = JSON.parse(readFileSync(join(cacheDir, "startup.json"), "utf-8"));
    expect(summary.catalogSource).toBe("cache");
    expect(summary.degraded).toBe(true);
    expect(summary.degradedReason).toContain("last-good cache");
    expect(summary.modelCount).toBe(1);
  } finally {
    restoreBundledCatalog();
    if (prev === undefined) delete process.env.COMMANDCODE_PROVIDER_STATE_DIR;
    else process.env.COMMANDCODE_PROVIDER_STATE_DIR = prev;
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
