import { execFileSync } from "node:child_process";
import {
  CATALOG_BREAK_LABEL,
  catalogBreakFingerprint,
  catalogBreakRecurrenceComment,
  catalogBreakResolvedComment,
  catalogBreakTitle,
  parseCatalogBreakState,
  renderCatalogBreakBody,
} from "./catalog-break.js";

export type GhRunner = (args: readonly string[], stdin?: string) => string;

export function ghEnvironment(
  token: string | undefined,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return token ? { ...base, GH_TOKEN: token, GITHUB_TOKEN: token } : base;
}

export function githubCli(cwd: string, token?: string): GhRunner {
  const env = ghEnvironment(token);
  return (args, input) =>
    execFileSync("gh", args, {
      cwd,
      input,
      encoding: "utf-8",
      env,
      maxBuffer: 16 * 1024 * 1024,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
    });
}

const LABELS = [CATALOG_BREAK_LABEL, "automation"];
const ASSIGNEE = "BrainerVirus";
const TITLE = /^\[catalog-break\] command-code@\S+ — model extraction failed$/;

type OpenIssue = { number: number; title: string; body: string | null; pull_request?: object };
type Failure = Omit<Parameters<typeof renderCatalogBreakBody>[0], "state" | "fingerprint">;
type Recovery = Parameters<typeof catalogBreakResolvedComment>[0];

function openCatalogBreaks(gh: GhRunner): OpenIssue[] {
  // Scan live issue titles, not labels or the eventually consistent search index.
  const pages = gh([
    "api",
    "repos/{owner}/{repo}/issues?state=open&per_page=100",
    "--paginate",
    "--slurp",
  ]);
  return (JSON.parse(pages) as OpenIssue[][])
    .flat()
    .filter((issue) => !issue.pull_request && TITLE.test(issue.title));
}

function commentOnce(gh: GhRunner, issue: string, body: string, marker?: string): void {
  const result = gh(["issue", "view", issue, "--json", "comments"]);
  const { comments } = JSON.parse(result) as { comments: Array<{ body: string }> };
  const exists = comments.some(({ body: existing }) =>
    marker ? existing.trimEnd().endsWith(`\n${marker}`) : existing.trim() === body,
  );
  if (!exists) {
    gh(["issue", "comment", issue, "--body-file", "-"], body);
  }
}

function verifyIssueMetadata(gh: GhRunner, issue: string): void {
  const result = gh(["issue", "view", issue, "--json", "labels,assignees"]);
  const { labels, assignees } = JSON.parse(result) as {
    labels: Array<{ name: string }>;
    assignees: Array<{ login: string }>;
  };
  const missing = LABELS.filter((name) => !labels.some((label) => label.name === name));
  if (missing.length)
    throw new Error(`Catalog-break issue ${issue} is missing labels: ${missing.join(", ")}`);
  if (!assignees.some(({ login }) => login === ASSIGNEE))
    throw new Error(`Catalog-break issue ${issue} is missing assignee: ${ASSIGNEE}`);
}

export function reportCatalogBreak(gh: GhRunner, input: Failure): void {
  const version = input.commandCodeVersion.trim().replace(/^v/, "");
  const fingerprint = catalogBreakFingerprint(version, input.error);
  const now = input.now ?? new Date();
  const seenAt = now.toISOString();
  const title = catalogBreakTitle(version);
  const open = openCatalogBreaks(gh).map((issue) => ({
    issue,
    state: parseCatalogBreakState(issue.body ?? ""),
  }));
  const current =
    open.find(({ state }) => state?.fingerprint === fingerprint) ??
    open.find(({ state }) => state !== null) ??
    open[0];
  const previous = current?.state;
  const repeated = previous?.fingerprint === fingerprint;
  const state = {
    fingerprint,
    version,
    firstSeen: repeated ? previous.firstSeen : seenAt,
    lastSeen: seenAt,
    consecutive: repeated ? previous.consecutive + 1 : 1,
  };
  const body = renderCatalogBreakBody({ ...input, state, now });

  if (!current) {
    const issue = gh(
      [
        "issue",
        "create",
        "--title",
        title,
        "--body-file",
        "-",
        ...LABELS.flatMap((label) => ["--label", label]),
        "--assignee",
        ASSIGNEE,
      ],
      body,
    ).trim();
    if (!issue) throw new Error("gh issue create did not return the catalog-break issue URL");
    verifyIssueMetadata(gh, issue);
    return;
  }

  const issue = String(current.issue.number);
  if (previous && !repeated) {
    // Post before editing. On a failed edit, the next run can recognize this
    // transition without posting a second comment or losing the alert.
    const marker = `<!-- cc-alert-transition:${JSON.stringify([previous.fingerprint, previous.firstSeen, fingerprint])} -->`;
    const comment = catalogBreakRecurrenceComment({
      fingerprint,
      previousFingerprint: previous.fingerprint,
      version,
      error: input.error,
      marker,
    });
    commentOnce(gh, issue, comment, marker);
  }
  gh(
    [
      "issue",
      "edit",
      issue,
      "--title",
      title,
      "--body-file",
      "-",
      ...LABELS.flatMap((label) => ["--add-label", label]),
      "--add-assignee",
      ASSIGNEE,
    ],
    body,
  );
  verifyIssueMetadata(gh, issue);

  for (const { issue: duplicate } of open) {
    if (duplicate.number === current.issue.number) continue;
    const number = String(duplicate.number);
    commentOnce(
      gh,
      number,
      `Closing this duplicate catalog-break report. Follow #${issue} for updates.`,
    );
    gh(["issue", "close", number, "--reason", "duplicate", "--duplicate-of", issue]);
  }
}

export function resolveCatalogBreaks(gh: GhRunner, input: Recovery): void {
  const comment = catalogBreakResolvedComment(input);
  for (const { number } of openCatalogBreaks(gh)) {
    const issue = String(number);
    commentOnce(gh, issue, comment);
    gh(["issue", "close", issue, "--reason", "completed"]);
  }
}
