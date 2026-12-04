import { describe, expect, test } from "bun:test";
import {
  reportCatalogBreak,
  resolveCatalogBreaks,
  type GhRunner,
} from "@/src/catalog-break-reporter.ts";
import { parseCatalogBreakState, renderCatalogBreakBody } from "@/src/catalog-break.ts";

type Issue = {
  number: number;
  title: string;
  body: string;
  labels: Array<{ name: string }>;
  pull_request?: object;
  open: boolean;
  comments: Array<{ body: string }>;
};

const failure = {
  commandCodeVersion: "1.93.7",
  error: "Could not evaluate model catalog: Q_ is not defined",
  workflowUrl: "https://example.org/actions/runs/1",
  bundledCommandCodeVersion: "1.93.6",
  bundledGeneratedAt: "2026-12-03T00:00:00.000Z",
  now: new Date("2026-12-04T06:00:00.000Z"),
};

function fakeGithub() {
  const calls: Array<{ args: readonly string[]; stdin?: string }> = [];
  const issues: Issue[] = [];
  const newIssue = {
    title: "[catalog-break] command-code@1.93.6 — model extraction failed",
    body: "legacy report with no marker",
  };
  function seed(overrides: Partial<Issue> = {}): Issue {
    const issue: Issue = {
      ...newIssue,
      number: issues.length + 1,
      labels: [],
      open: true,
      comments: [],
      ...overrides,
    };
    issues.push(issue);
    return issue;
  }

  const gh: GhRunner = (args, stdin) => {
    calls.push({ args, stdin });
    const [command, action, target] = args;
    if (command === "api" && action === "repos/{owner}/{repo}/issues?state=open&per_page=100") {
      expect(args).toEqual(["api", action, "--paginate", "--slurp"]);
      return JSON.stringify(issues.filter((issue) => issue.open).map((issue) => [issue]));
    }
    if (command !== "issue") throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    if (action === "create") {
      expect(args.slice(-8)).toEqual([
        "--body-file",
        "-",
        "--label",
        "catalog-break",
        "--label",
        "automation",
        "--assignee",
        "BrainerVirus",
      ]);
      const issue = seed({
        title: args[args.indexOf("--title") + 1],
        body: stdin,
        labels: [{ name: "catalog-break" }, { name: "automation" }],
      });
      return `https://example.org/issues/${issue.number}\n`;
    }
    const issue = issues.find(
      (candidate) => String(candidate.number) === target?.split("/").at(-1),
    );
    if (!issue) throw new Error(`Unknown issue: ${target}`);
    switch (action) {
      case "view":
        if (args[4] === "labels") return JSON.stringify({ labels: issue.labels });
        if (args[4] === "comments") return JSON.stringify({ comments: issue.comments });
        break;
      case "edit":
        expect(args.slice(-2)).toEqual(["--body-file", "-"]);
        issue.title = args[args.indexOf("--title") + 1] ?? issue.title;
        issue.body = stdin!;
        return "";
      case "comment":
        expect(args.slice(-2)).toEqual(["--body-file", "-"]);
        issue.comments.push({ body: stdin! });
        return "";
      case "close":
        expect(args.slice(-2)).toEqual(["--reason", "completed"]);
        issue.open = false;
        return "";
    }
    throw new Error(`Unexpected gh call: ${args.join(" ")}`);
  };
  return { gh, calls, issues, seed };
}

describe("catalog incident reporting", () => {
  test("Given a repeated extraction error, when the next run fails, then it edits one issue without a comment", () => {
    const { gh, calls, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    expect(calls.map(({ args }) => args[1])).toContain("view");
    expect(issues[0]?.title).toBe("[catalog-break] command-code@1.93.7 — model extraction failed");
    // An old report may not have labels; its title still identifies it.
    issues[0]!.labels = [];
    reportCatalogBreak(gh, { ...failure, now: new Date("2026-12-04T12:00:00.000Z") });

    expect(issues).toHaveLength(1);
    expect(issues[0]?.comments).toEqual([]);
    expect(parseCatalogBreakState(issues[0]!.body)).toMatchObject({
      consecutive: 2,
      firstSeen: "2026-12-04T06:00:00.000Z",
      lastSeen: "2026-12-04T12:00:00.000Z",
    });
  });

  test("Given an active issue, when the failure signature changes, then the same issue records one recurrence", () => {
    const { gh, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const first = parseCatalogBreakState(issues[0]!.body);
    const next = {
      ...failure,
      commandCodeVersion: "1.93.8",
      error: "Could not evaluate model catalog: $R is not defined",
      now: new Date("2026-12-04T12:00:00.000Z"),
    };
    reportCatalogBreak(gh, next);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.title).toBe("[catalog-break] command-code@1.93.8 — model extraction failed");
    expect(issues[0]?.body).toContain(next.error);
    const changed = parseCatalogBreakState(issues[0]!.body);
    expect(changed?.fingerprint).not.toBe(first?.fingerprint);
    expect(changed).toMatchObject({ consecutive: 1, firstSeen: next.now.toISOString() });
    expect(issues[0]?.comments).toHaveLength(1);
    expect(issues[0]?.comments[0]?.body).toContain(
      `Previous fingerprint: \`${first?.fingerprint}\``,
    );
    expect(issues[0]?.comments[0]?.body).toContain(next.error);

    reportCatalogBreak(gh, next);
    expect(issues[0]?.comments).toHaveLength(1);
  });

  test("Given a failed edit after a recurrence comment, when reporting retries, then no comment is duplicated", () => {
    const { gh, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const next = { ...failure, error: "Unexpected token *" };
    const offline: GhRunner = (args, stdin) => {
      if (args[1] === "edit") throw new Error("edit failed");
      return gh(args, stdin);
    };
    expect(() => reportCatalogBreak(offline, next)).toThrow("edit failed");
    reportCatalogBreak(gh, next);
    expect(issues[0]?.body).toContain(next.error);
    expect(issues[0]?.comments).toHaveLength(1);
  });

  test("Given an unlabeled legacy issue, when extraction fails, then it becomes the tracked issue", () => {
    const { gh, issues, seed } = fakeGithub();
    const issue = seed();
    reportCatalogBreak(gh, failure);
    expect(issues).toHaveLength(1);
    expect(issue.comments).toHaveLength(0);
    expect(parseCatalogBreakState(issue.body)).toMatchObject({ consecutive: 1 });
  });

  test("Given GitHub creates an issue but omits a label, when labels are verified, then reporting surfaces the omission", () => {
    const { gh, issues } = fakeGithub();
    const omitLabel: GhRunner = (args, stdin) => {
      if (args[1] === "view") issues[0]!.labels = [{ name: "automation" }];
      return gh(args, stdin);
    };
    expect(() => reportCatalogBreak(omitLabel, failure)).toThrow("missing labels: catalog-break");
    expect(issues).toHaveLength(1);
  });

  test("Given backticks, dollar bindings and quotes, when GitHub receives the report, then stdin preserves every byte", () => {
    const { gh, calls, issues } = fakeGithub();
    const input = {
      ...failure,
      error: "Could not evaluate model catalog: `$R` is not defined at \"CLI\"\n\n\n  at 'foo'",
    };
    reportCatalogBreak(gh, input);
    const create = calls.find(({ args }) => args[1] === "create");
    expect(create?.args.join(" ")).not.toContain(input.error);
    expect(issues[0]?.body).toContain(input.error);
    expect(issues[0]?.body).toBe(renderCatalogBreakBody(input));
  });

  test("Given a successful sync, when resolving incidents, then all matching open issues close with recovery details", () => {
    const { gh, seed } = fakeGithub();
    const labeled = seed({ labels: [{ name: "catalog-break" }] });
    const unlabeled = seed();
    const unrelated = seed({
      title: "Discussion about catalog-break",
      labels: [{ name: "catalog-break" }],
    });
    const pullRequest = seed({ pull_request: {} });
    resolveCatalogBreaks(gh, { commit: "abc123", tag: "v0.12.53" });

    for (const issue of [labeled, unlabeled]) {
      expect(issue.open).toBe(false);
      expect(issue.comments).toHaveLength(1);
      expect(issue.comments[0]?.body).toContain("abc123");
      expect(issue.comments[0]?.body).toContain("v0.12.53");
    }
    expect(unrelated.open).toBe(true);
    expect(pullRequest.open).toBe(true);
  });
});
