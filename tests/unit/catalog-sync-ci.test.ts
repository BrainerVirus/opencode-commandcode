import { expect, test, describe } from "bun:test";
import { extractionEnv } from "@/scripts/catalog-sync-ci.ts";

describe("catalog sync extraction env", () => {
  test("strips PAT and workflow tokens while keeping tool basics", () => {
    const env = extractionEnv({
      PATH: "/usr/bin",
      HOME: "/tmp/home",
      CI: "true",
      GITHUB_STEP_SUMMARY: "/tmp/summary",
      HTTPS_PROXY: "https://proxy.example",
      GH_TOKEN: "pat-secret",
      GITHUB_TOKEN: "ghs-secret",
      CATALOG_ISSUES_TOKEN: "ghs-issues",
      RELEASE_SYNC_TOKEN: "pat-secret",
      NPM_TOKEN: "npm-secret",
      NODE_AUTH_TOKEN: "node-secret",
      UNRELATED_SECRET: "secret",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/tmp/home",
      CI: "true",
      GITHUB_STEP_SUMMARY: "/tmp/summary",
      HTTPS_PROXY: "https://proxy.example",
    });
  });

  test("does not pass undefined variables through", () => {
    expect(extractionEnv({ PATH: "/usr/bin", HOME: undefined })).toEqual({ PATH: "/usr/bin" });
  });
});
