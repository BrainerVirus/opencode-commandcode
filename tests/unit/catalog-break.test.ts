import { expect, test, describe } from "bun:test";
import { catalogExtractionError } from "@/scripts/catalog-sync-ci.ts";
import {
  catalogBreakFingerprint,
  catalogBreakResolvedComment,
  catalogBreakTitle,
  parseCatalogBreakState,
  renderCatalogBreakBody,
} from "@/src/catalog-break.ts";

describe("catalogExtractionError", () => {
  const error = new Error("Could not launch extraction");

  test.each(["Could not evaluate model catalog: Q_ is not defined\n", " \n"])(
    "Given nonempty stderr %j, when capturing the diagnostic, then its bytes are unchanged",
    (stderr) => {
      expect(catalogExtractionError({ stderr, error, signal: null, status: 1 })).toBe(stderr);
    },
  );

  test("Given empty stderr, when capturing the diagnostic, then it uses the spawn error message", () => {
    expect(catalogExtractionError({ stderr: "", error, signal: null, status: null })).toBe(
      "Could not launch extraction",
    );
  });
});

describe("catalogBreakTitle", () => {
  test("includes the failed command-code version", () => {
    expect(catalogBreakTitle("1.39.0")).toBe(
      "[catalog-break] command-code@1.39.0 — model extraction failed",
    );
  });

  test("survives npm version tags with leading v", () => {
    expect(catalogBreakTitle("v1.39.0")).toBe(
      "[catalog-break] command-code@1.39.0 — model extraction failed",
    );
  });
});

describe("renderCatalogBreakBody", () => {
  test("includes version, error, workflow URL, and bundled version still in use", () => {
    const body = renderCatalogBreakBody({
      commandCodeVersion: "1.39.0",
      error: "Could not evaluate model catalog",
      workflowUrl: "https://github.com/BrainerVirus/opencode-commandcode/actions/runs/1",
      bundledCommandCodeVersion: "1.38.1",
    });
    expect(body).toContain("command-code@1.39.0");
    expect(body).toContain("Could not evaluate model catalog");
    expect(body).toContain("https://github.com/BrainerVirus/opencode-commandcode/actions/runs/1");
    expect(body).toContain("1.38.1");
    expect(body).toContain("src/catalog.ts");
  });

  test("diagnoses the failed bundle and reports the age of the last-good catalog", () => {
    const error = "SyntaxError: unexpected token `x`\n\n\n    at foo";
    const body = renderCatalogBreakBody({
      commandCodeVersion: "1.40.1",
      error,
      workflowUrl: "https://example.com/run",
      bundledCommandCodeVersion: "1.39.8",
      bundledGeneratedAt: "2026-12-03T00:45:00Z",
      now: new Date("2026-12-04T06:00:00Z"),
    });
    expect(body).toContain(error);
    expect(body).toContain("https://registry.npmjs.org/command-code/-/command-code-1.40.1.tgz");
    expect(body).toContain("Classification: `extractor-regression`");
    expect(body).toContain("Consecutive failures: **1**");
    expect(body).toContain("Bundled catalog: `command-code@1.39.8`");
    expect(body).toContain("Bundled catalog age: 29 hours (generated at 2026-12-03T00:45:00Z)");
    expect(body).toContain(
      "Likely cause: The minified bundle shape or callable inventory changed.",
    );
  });

  test("keeps multiline diagnostics inside a code fence and reads only the final state marker", () => {
    const body = renderCatalogBreakBody({
      commandCodeVersion: "1.40.1",
      error: "npm returned 503\n```\n<!-- cc-alert-state:{} -->",
      workflowUrl: "https://example.com/run",
      bundledCommandCodeVersion: null,
      bundledGeneratedAt: "not a timestamp",
    });
    expect(body).toContain("Classification: `transient`");
    expect(body).toContain("Bundled catalog age: unknown");
    expect(body).toContain("~~~\nnpm returned 503\n```\n<!-- cc-alert-state:{} -->\n~~~");
    expect(parseCatalogBreakState(body)).toMatchObject({ version: "1.40.1", consecutive: 1 });
    expect(parseCatalogBreakState(`${body}\n\nThis is no longer the final marker.`)).toBeNull();
  });

  test("counts diagnostic characters, not UTF-16 code units, toward GitHub's size limit", () => {
    const error = `Unexpected token\n${"🧪".repeat(35_000)}`;
    const body = renderCatalogBreakBody({
      commandCodeVersion: "1.40.1",
      error,
      workflowUrl: "https://example.com/run",
      bundledCommandCodeVersion: null,
    });
    expect(body).toContain(error);
    expect(body).not.toContain("[truncated:");
  });
});

describe("catalogBreakFingerprint", () => {
  test("ignores timestamps and paths, but distinguishes versions and missing bindings", () => {
    const first = "2026-12-03T22:08:57.251Z Error: Q_ is not defined in /tmp/alpha/cli.mjs";
    const retry = "2026-12-04T04:08:57.251Z Error: Q_ is not defined in /tmp/beta/cli.mjs";
    const fingerprint = catalogBreakFingerprint("v1.40.1", first);
    expect(catalogBreakFingerprint("1.40.1", retry)).toBe(fingerprint);
    expect(catalogBreakFingerprint("1.40.2", retry)).not.toBe(fingerprint);
    expect(catalogBreakFingerprint("1.40.1", retry.replace("Q_", "$R"))).not.toBe(fingerprint);
  });
});

describe("catalogBreakResolvedComment", () => {
  test("points at the fix commit and release tag", () => {
    const comment = catalogBreakResolvedComment({
      commit: "abc1234",
      tag: "v0.5.1",
    });
    expect(comment).toContain("abc1234");
    expect(comment).toContain("v0.5.1");
  });
});
