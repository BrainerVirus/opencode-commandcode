#!/usr/bin/env bun
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  githubCli,
  reportCatalogBreak,
  resolveCatalogBreaks,
  type GhRunner,
} from "@/src/catalog-break-reporter.js";
import { decideCatalogSync } from "@/src/publish-policy.js";
import { npmLatestVersion, npmPackageVersions } from "./npm-registry.js";

const ROOT = join(import.meta.dir, "..");
const CATALOG_FILES = ["models.json", "_version.txt", "manifest.json"];
const CATALOG_BRANCH = "chore/catalog-sync";
const [, ...CATALOG_AUTO_MERGE_ARGS] = "gh pr merge --auto --squash --delete-branch".split(" ");

// The extraction child only needs tool/network basics. Secrets (GH_TOKEN,
// GITHUB_TOKEN, CATALOG_ISSUES_TOKEN, npm tokens) never reach its environment.
const EXTRACTION_ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "CI",
  "GITHUB_ACTIONS",
  "GITHUB_STEP_SUMMARY",
  "RUNNER_TEMP",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
]);

export function extractionEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const key of EXTRACTION_ENV_ALLOWLIST) {
    const value = env[key];
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

function bundledCommandCodeVersion(): string | null {
  const path = join(ROOT, "_version.txt");
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf-8").split("\n")[0]?.trim() || null;
}

function bundledGeneratedAt(): string | null {
  try {
    const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf-8")) as {
      generatedAt?: unknown;
    };
    return typeof manifest.generatedAt === "string" ? manifest.generatedAt : null;
  } catch {
    return null;
  }
}

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function workflowUrl(): string {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  return GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
    ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
    : "(local)";
}

function pushCatalogBranchWithToken(): void {
  const token = process.env.GH_TOKEN?.trim();
  if (!token) throw new Error("GH_TOKEN is required to push the catalog branch");
  const repository = process.env.GITHUB_REPOSITORY?.trim();
  if (!repository) throw new Error("GITHUB_REPOSITORY is required to push the catalog branch");
  const cleanUrl = `https://github.com/${repository}.git`;
  const authenticatedUrl = `https://x-access-token:${token}@github.com/${repository}.git`;
  git("remote", "set-url", "origin", authenticatedUrl);
  try {
    git("push", "-u", "origin", CATALOG_BRANCH, "--force");
  } finally {
    git("remote", "set-url", "origin", cleanUrl);
  }
}

function openCatalogPr(gh: GhRunner, commandCodeVersion: string): void {
  const subject = `fix(catalog): sync command-code@${commandCodeVersion}`;
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  git("checkout", "-B", CATALOG_BRANCH);
  git("add", "--", ...CATALOG_FILES);
  console.log(git("commit", "-m", subject));
  pushCatalogBranchWithToken();
  const existing = gh([
    "pr",
    "list",
    "--head",
    CATALOG_BRANCH,
    "--base",
    "main",
    "--json",
    "number",
  ]);
  const prs = JSON.parse(existing) as Array<{ number: number }>;
  if (prs.length > 0) {
    console.log(`updated catalog PR #${prs[0].number}`);
  } else {
    const url = gh(
      [
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        CATALOG_BRANCH,
        "--title",
        subject,
        "--body-file",
        "-",
      ],
      `Automated catalog refresh from command-code@${commandCodeVersion}. Auto-merges when CI is green; semantic-release publishes the patch.`,
    );
    console.log(url.trim());
  }
  gh(CATALOG_AUTO_MERGE_ARGS);
}

export function catalogExtractionError({
  stderr,
  error,
  signal,
  status,
}: Pick<SpawnSyncReturns<string>, "stderr" | "error" | "signal" | "status">): string {
  return stderr || (error?.message ?? `Catalog extraction exited with ${signal ?? status}`);
}

async function main(): Promise<void> {
  const force = process.env.FORCE === "true" || process.argv.includes("--force");
  const pkgPath = join(ROOT, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { name: string; version: string };
  const latestCc = await npmLatestVersion("command-code");
  const published = await npmPackageVersions(pkg.name);
  const beforeVersion = bundledCommandCodeVersion();
  const decision = decideCatalogSync({
    force,
    latestCommandCodeVersion: latestCc,
    bundledCommandCodeVersion: beforeVersion,
    pluginVersion: pkg.version,
    publishedPluginVersions: published,
  });

  console.log(JSON.stringify({ latestCc, pluginVersion: pkg.version, decision }));

  if (!decision.extract) {
    console.log("no catalog extract (release job owns unpublished plugin versions)");
    return;
  }

  // sync-models.ts validates availability and the model-count floor before the
  // first artifact write, so any failure there leaves the last-good catalog
  // untouched and routes here through the catalog-break issue path.
  const generatedAt = bundledGeneratedAt();
  const ci = process.env.CI === "true";
  // PR creation needs the PAT so GitHub starts CI on the branch. Issue writes
  // use the workflow's GITHUB_TOKEN (issues: write); the PAT may not carry
  // Issues permission, and an addComment denial must not mask a healthy sync.
  const gh = githubCli(ROOT);
  const issueGh = githubCli(ROOT, process.env.CATALOG_ISSUES_TOKEN);
  const extraction = spawnSync(
    process.execPath,
    ["run", "scripts/sync-models.ts", "--", "--remote"],
    {
      cwd: ROOT,
      encoding: "utf-8",
      env: extractionEnv(process.env),
      stdio: ["ignore", "inherit", "pipe"],
    },
  );
  if (extraction.stderr) process.stderr.write(extraction.stderr);
  if (extraction.status !== 0) {
    const error = catalogExtractionError(extraction);
    if (!extraction.stderr) console.error(error);
    if (ci) {
      try {
        reportCatalogBreak(issueGh, {
          commandCodeVersion: latestCc,
          error,
          workflowUrl: workflowUrl(),
          bundledCommandCodeVersion: beforeVersion,
          bundledGeneratedAt: generatedAt,
        });
      } catch (issueErr) {
        console.error("failed to report catalog-break issue", issueErr);
      }
    }
    process.exitCode = 1;
    return;
  }

  if (!ci) return;

  try {
    // Link the checkout that proved recovery, not a catalog PR commit or a
    // future release tag that semantic-release has not created yet.
    const commit = git("rev-parse", "HEAD");
    const tags = git("tag", "--merged", commit, "--list", "v[0-9]*", "--sort=-version:refname");
    resolveCatalogBreaks(issueGh, { commit, tag: tags.split("\n")[0] || null });
  } catch (issueErr) {
    console.error("failed to resolve catalog-break issues", issueErr);
    process.exitCode = 1;
  }
  if (!git("status", "--porcelain", "--", ...CATALOG_FILES)) {
    console.log("extract produced no catalog changes");
    return;
  }
  openCatalogPr(gh, bundledCommandCodeVersion() ?? latestCc);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
