import { describe, expect, test } from "bun:test";
import {
  ghEnvironment,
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
  assignees: string[];
  pull_request?: object;
  open: boolean;
  comments: Array<{ body: string }>;
  duplicateOf?: number;
};

describe("ghEnvironment", () => {
  test("uses the issue token for both gh variables when supplied", () => {
    const env = ghEnvironment("issues-token", {
      GH_TOKEN: "release-sync-pat",
      GITHUB_TOKEN: "release-sync-pat",
      PATH: "/bin",
    });
    expect(env.GH_TOKEN).toBe("issues-token");
    expect(env.GITHUB_TOKEN).toBe("issues-token");
    expect(env.PATH).toBe("/bin");
  });

  test("leaves the base environment untouched without an issue token", () => {
    const base = { GH_TOKEN: "release-sync-pat" };
    expect(ghEnvironment(undefined, base)).toBe(base);
  });
});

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
      assignees: [],
      open: true,
      comments: [],
      ...overrides,
    };
    issues.push(issue);
    return issue;
  }

  const valuesFor = (args: readonly string[], flag: string) =>
    args.flatMap((arg, index) => (arg === flag ? [args[index + 1]!] : []));

  const gh: GhRunner = (args, stdin) => {
    calls.push({ args, stdin });
    const [command, action, target] = args;
    if (command === "api" && action === "repos/{owner}/{repo}/issues?state=open&per_page=100") {
      expect(args).toEqual(["api", action, "--paginate", "--slurp"]);
      return JSON.stringify(
        issues
          .filter((issue) => issue.open)
          .reverse()
          .map((issue) => [issue]),
      );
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
        assignees: valuesFor(args, "--assignee"),
      });
      return `https://example.org/issues/${issue.number}\n`;
    }
    const issue = issues.find(
      (candidate) => String(candidate.number) === target?.split("/").at(-1),
    );
    if (!issue) throw new Error(`Unknown issue: ${target}`);
    switch (action) {
      case "view":
        if (args[4] === "labels,assignees") {
          return JSON.stringify({
            labels: issue.labels,
            assignees: issue.assignees.map((login) => ({ login })),
          });
        }
        if (args[4] === "comments") return JSON.stringify({ comments: issue.comments });
        break;
      case "edit":
        expect(valuesFor(args, "--body-file")).toEqual(["-"]);
        issue.title = args[args.indexOf("--title") + 1] ?? issue.title;
        issue.body = stdin!;
        for (const name of valuesFor(args, "--add-label")) {
          if (!issue.labels.some((label) => label.name === name)) issue.labels.push({ name });
        }
        issue.assignees = [...new Set([...issue.assignees, ...valuesFor(args, "--add-assignee")])];
        return "";
      case "comment":
        expect(args.slice(-2)).toEqual(["--body-file", "-"]);
        issue.comments.push({ body: stdin! });
        return "";
      case "close":
        if (!["completed", "duplicate"].includes(args[4] ?? "")) {
          throw new Error(`Unexpected close reason: ${args.join(" ")}`);
        }
        if (args[4] === "duplicate") {
          issue.duplicateOf = Number(valuesFor(args, "--duplicate-of")[0]);
        }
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
    issues[0]!.assignees = [];
    reportCatalogBreak(gh, { ...failure, now: new Date("2026-12-04T12:00:00.000Z") });

    expect(issues).toHaveLength(1);
    expect(issues[0]?.comments).toEqual([]);
    expect(issues[0]?.labels.map(({ name }) => name).sort()).toEqual([
      "automation",
      "catalog-break",
    ]);
    expect(issues[0]?.assignees).toContain("BrainerVirus");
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

  test("Given an unlabeled legacy issue, when extraction fails, then it is adopted and its labels and assignee are verified", () => {
    const { gh, calls, issues, seed } = fakeGithub();
    const issue = seed();
    reportCatalogBreak(gh, failure);
    expect(issues).toHaveLength(1);
    expect(issue.comments).toHaveLength(0);
    expect(parseCatalogBreakState(issue.body)).toMatchObject({ consecutive: 1 });
    expect(issue.labels.map(({ name }) => name).sort()).toEqual(["automation", "catalog-break"]);
    expect(issue.assignees).toContain("BrainerVirus");
    expect(calls.slice(-2).map(({ args }) => args[1])).toEqual(["edit", "view"]);
  });

  test("Given an edited issue is missing a required label, when it is verified, then the reporter fails visibly", () => {
    const { gh, seed } = fakeGithub();
    const issue = seed();
    const omitLabel: GhRunner = (args, stdin) => {
      if (args[1] === "view") issue.labels = [{ name: "automation" }];
      return gh(args, stdin);
    };
    expect(() => reportCatalogBreak(omitLabel, failure)).toThrow("missing labels: catalog-break");
  });

  test("Given duplicate incidents, when reporting again, then only the matching tracked incident remains open", () => {
    const { gh, seed, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const survivor = issues[0]!;
    const tracked = seed({
      body: renderCatalogBreakBody({ ...failure, error: "Unexpected token" }),
    });
    const legacy = seed();
    const pullRequest = seed({ pull_request: {} });
    const unrelated = seed({ title: "Question about catalog-break" });

    reportCatalogBreak(gh, failure);
    expect(issues.filter((issue) => issue.open).map(({ number }) => number)).toEqual([
      survivor.number,
      pullRequest.number,
      unrelated.number,
    ]);
    expect(parseCatalogBreakState(survivor.body)).toMatchObject({ consecutive: 2 });
    expect(survivor.comments).toHaveLength(0);
    for (const issue of [tracked, legacy]) {
      expect(issue.duplicateOf).toBe(survivor.number);
      expect(issue.comments).toHaveLength(1);
      expect(issue.comments[0]?.body).toContain(`#${survivor.number}`);
    }
  });

  test("Given a duplicate close fails, when reporting retries, then the duplicate closes without another redirect comment", () => {
    const { gh, seed, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const duplicate = seed();
    const noClose: GhRunner = (args, stdin) => {
      if (args[1] === "close") throw new Error("close failed");
      return gh(args, stdin);
    };
    expect(() => reportCatalogBreak(noClose, failure)).toThrow("close failed");
    reportCatalogBreak(gh, failure);
    expect(issues.filter((issue) => issue.open)).toEqual([issues[0]]);
    expect(duplicate.comments).toHaveLength(1);
  });

  test("Given a long changed error, when the reporter comments and edits, then both retain the full diagnostic", () => {
    const { gh, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const error = `Unexpected token\n${"line of output\n".repeat(4_250)}End of error \`$R\``;
    expect(error.length).toBeGreaterThan(60_000);
    reportCatalogBreak(gh, { ...failure, error });
    expect(issues[0]?.body).toContain(error);
    expect(issues[0]?.comments[0]?.body).toContain(error);
  });

  test("Given an oversized error, when reporting recurs, then both payloads fit with the exact omission count and keep their tracking markers", () => {
    const { gh, issues } = fakeGithub();
    reportCatalogBreak(gh, failure);
    const heading = "Unexpected token\n";
    const error = `${heading}${"x".repeat(70_000)}`;
    reportCatalogBreak(gh, { ...failure, error });
    const issue = issues[0]!;
    for (const text of [issue.body, issue.comments[0]!.body]) {
      expect(text.length).toBeLessThanOrEqual(65_536);
      const match = text.match(/Unexpected token\n(x+)\n\[truncated: (\d+) chars omitted\]/);
      expect(match).not.toBeNull();
      expect(match![1]!.length + Number(match![2])).toBe(70_000);
      expect(match![1]!.length).toBeGreaterThan(60_000);
    }
    expect(parseCatalogBreakState(issue.body)).toMatchObject({ consecutive: 1 });
    reportCatalogBreak(gh, { ...failure, error });
    expect(issue.comments).toHaveLength(1);
    expect(parseCatalogBreakState(issue.body)).toMatchObject({ consecutive: 2 });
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

  test.each(["create", "edit"])(
    "Given GitHub omits BrainerVirus after %s, when the issue is verified, then reporting fails visibly",
    (action) => {
      const { gh, calls, issues, seed } = fakeGithub();
      if (action === "edit") seed();
      const omitAssignee: GhRunner = (args, stdin) => {
        if (args[1] === "view") issues[0]!.assignees = ["other-user"];
        return gh(args, stdin);
      };
      expect(() => reportCatalogBreak(omitAssignee, failure)).toThrow(
        "missing assignee: BrainerVirus",
      );
      expect(calls.slice(-2).map(({ args }) => args[1])).toEqual([action, "view"]);
    },
  );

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
