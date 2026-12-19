import { expect, test, beforeEach } from "bun:test";
import { resolveApiKey } from "@/src/auth.js";

beforeEach(() => {
  delete process.env.COMMANDCODE_API_KEY;
  delete process.env.CMD_API_KEY;
});

test("resolves from explicit apiKey option", () => {
  const result = resolveApiKey({ apiKey: "sk-explicit" });
  expect(result).toBe("sk-explicit");
});

test("resolves from COMMANDCODE_API_KEY env var", () => {
  process.env.COMMANDCODE_API_KEY = "sk-from-env";
  const result = resolveApiKey({});
  expect(result).toBe("sk-from-env");
});

test("resolves from CMD_API_KEY env var as an alias", () => {
  process.env.CMD_API_KEY = "sk-from-cmd-env";
  expect(resolveApiKey({})).toBe("sk-from-cmd-env");
  expect(resolveApiKey({ env: { CMD_API_KEY: "sk-from-options-cmd-env" } })).toBe(
    "sk-from-options-cmd-env",
  );
});

test("COMMANDCODE_API_KEY wins over CMD_API_KEY when both are set", () => {
  process.env.COMMANDCODE_API_KEY = "sk-primary";
  process.env.CMD_API_KEY = "sk-alias";
  expect(resolveApiKey({})).toBe("sk-primary");
});

test("an empty COMMANDCODE_API_KEY falls through to a valid CMD_API_KEY", () => {
  process.env.COMMANDCODE_API_KEY = "";
  process.env.CMD_API_KEY = "sk-alias";
  expect(resolveApiKey({})).toBe("sk-alias");
  expect(resolveApiKey({ env: { COMMANDCODE_API_KEY: "", CMD_API_KEY: "sk-options-alias" } })).toBe(
    "sk-options-alias",
  );
});

test("explicit apiKey takes priority over env var", () => {
  process.env.COMMANDCODE_API_KEY = "sk-from-env";
  const result = resolveApiKey({ apiKey: "sk-explicit" });
  expect(result).toBe("sk-explicit");
});

test("returns undefined when no key found", () => {
  const result = resolveApiKey({ authPaths: [] });
  expect(result).toBeUndefined();
});

test("uses env override from options.env over process.env", () => {
  process.env.COMMANDCODE_API_KEY = "sk-from-process-env";
  const result = resolveApiKey({ env: { COMMANDCODE_API_KEY: "sk-from-options-env" } });
  expect(result).toBe("sk-from-options-env");
});

test("falls through to process.env when options.env is missing key", () => {
  process.env.COMMANDCODE_API_KEY = "sk-from-process-env";
  const result = resolveApiKey({ env: {} });
  expect(result).toBe("sk-from-process-env");
});
