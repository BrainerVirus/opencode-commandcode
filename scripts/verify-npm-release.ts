#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { githubCli, type GhRunner } from "../src/catalog-break-reporter.js";

const ROOT = join(import.meta.dir, "..");
const LABEL = "release-stalled";
const LABELS = `${LABEL},automation`;
const ASSIGNEE = "BrainerVirus";
const liveGh = githubCli(ROOT);
const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

type OpenIssue = { number: number; title: string; pull_request?: object };

function stalledIssueTitle(release: string): string {
  return `[${LABEL}] ${release}`;
}

function openStalledIssues(gh: GhRunner, title: string): OpenIssue[] {
  const pages = gh([
    "api",
    "repos/{owner}/{repo}/issues?state=open&per_page=100",
    "--paginate",
    "--slurp",
  ]);
  return (JSON.parse(pages) as OpenIssue[][])
    .flat()
    .filter((issue) => !issue.pull_request && issue.title === title);
}

function resolveStalledIssues(gh: GhRunner, release: string): void {
  for (const { number } of openStalledIssues(gh, stalledIssueTitle(release))) {
    const issue = String(number);
    gh(["issue", "comment", issue, "--body-file", "-"], `Resolved: npm now serves ${release}.`);
    gh(["issue", "close", issue, "--reason", "completed"]);
  }
}

function workflowUrl(): string {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  return GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
    ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
    : "(local run)";
}

function reportStalledRelease(gh: GhRunner, title: string, body: string): void {
  const [existing, ...duplicates] = openStalledIssues(gh, title);
  if (!existing) {
    gh(
      [
        "issue",
        "create",
        "--title",
        title,
        "--label",
        LABELS,
        "--assignee",
        ASSIGNEE,
        "--body-file",
        "-",
      ],
      body,
    );
    return;
  }

  const issue = String(existing.number);
  gh(
    ["issue", "edit", issue, "--add-label", LABELS, "--add-assignee", ASSIGNEE, "--body-file", "-"],
    body,
  );
  for (const { number } of duplicates) {
    gh(["issue", "close", String(number), "--reason", "duplicate", "--duplicate-of", issue]);
  }
}

export async function waitForNpmVersion({
  packageName,
  version,
  timeoutMs = 600_000,
  intervalMs = 15_000,
  fetchImpl = fetch,
  gh = liveGh,
  sleep = defaultSleep,
  tag = `v${version}`,
}: {
  packageName: string;
  version: string;
  timeoutMs?: number;
  intervalMs?: number;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Pick<Response, "status">>;
  gh?: GhRunner;
  sleep?: (ms: number) => Promise<void>;
  tag?: string;
}): Promise<boolean> {
  const release = `${packageName}@${version}`;
  const registryUrl = `https://registry.npmjs.org/${encodeURIComponent(packageName)}/${version}`;
  const start = performance.now();
  let scheduledWaitMs = 0;
  let lastResult = "No registry response.";

  // Charge injected sleeps against the budget as well as real elapsed time.
  const elapsedMs = () => Math.max(Math.floor(performance.now() - start), scheduledWaitMs);
  while (elapsedMs() < timeoutMs) {
    let status: number | undefined;
    try {
      const response = await fetchImpl(registryUrl, {
        signal: AbortSignal.timeout(Math.ceil(Math.min(intervalMs, timeoutMs - elapsedMs()))),
      });
      status = response.status;
      lastResult = status === 404 ? "HTTP 404: version not yet visible." : `HTTP ${status}.`;
    } catch (error) {
      lastResult = `Registry request failed: ${String(error)}`;
    }

    if (status === 200) {
      resolveStalledIssues(gh, release);
      return true;
    }

    const delay = Math.min(intervalMs, timeoutMs - elapsedMs());
    if (delay <= 0) break;
    await sleep(delay);
    scheduledWaitMs += delay;
  }

  reportStalledRelease(
    gh,
    stalledIssueTitle(release),
    [
      `npm did not return HTTP 200 for the tagged release after ${elapsedMs()} ms.`,
      "",
      `- Package: \`${packageName}\``,
      `- Version: \`${version}\``,
      `- Tag: \`${tag}\``,
      `- Workflow run: ${workflowUrl()}`,
      `- Registry URL: ${registryUrl}`,
      `- Last result: ${lastResult}`,
      "",
      "Next step: Review the semantic-release publish logs and npm registry status, then retry the watchdog job.",
    ].join("\n"),
  );
  return false;
}

async function main(): Promise<void> {
  const { name: packageName } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as {
    name: string;
  };
  const tag = execFileSync("git", ["describe", "--tags", "--abbrev=0"], {
    cwd: ROOT,
    encoding: "utf-8",
  }).trim();
  const version = tag.replace(/^v/, "");
  if (await waitForNpmVersion({ packageName, version, tag })) {
    console.log(`npm now serves ${packageName}@${version}`);
  } else {
    console.error(`npm did not serve ${packageName}@${version} before the watchdog timed out`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
