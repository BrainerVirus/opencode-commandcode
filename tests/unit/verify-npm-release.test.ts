import { expect, test } from "bun:test";
import { waitForNpmVersion } from "../../scripts/verify-npm-release.js";

const packageName = "@brainervirus/opencode-commandcode";
const version = "1.2.3";
const title = "[release-stalled] @brainervirus/opencode-commandcode@1.2.3";

test("Given open stalled issues for different versions, when npm serves one version, then it comments on and closes only that version's issues", async () => {
  const calls: Array<{ args: readonly string[]; body?: string }> = [];
  const urls: string[] = [];
  const result = await waitForNpmVersion({
    packageName,
    version,
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response(null, { status: 200 });
    },
    gh: (args, body) => {
      calls.push({ args, body });
      return JSON.stringify([
        [
          { number: 10, title },
          { number: 11, title: "Unrelated issue" },
          { number: 12, title, pull_request: {} },
        ],
        [
          { number: 13, title: "[release-stalled] @brainervirus/opencode-commandcode@1.2.30" },
          { number: 14, title },
        ],
      ]);
    },
    sleep: async () => {
      throw new Error("A first-attempt success must not sleep");
    },
  });

  expect(result).toBe(true);
  expect(urls).toEqual(["https://registry.npmjs.org/%40brainervirus%2Fopencode-commandcode/1.2.3"]);
  expect(calls.slice(1).map(({ args }) => args)).toEqual([
    ["issue", "comment", "10", "--body-file", "-"],
    ["issue", "close", "10", "--reason", "completed"],
    ["issue", "comment", "14", "--body-file", "-"],
    ["issue", "close", "14", "--reason", "completed"],
  ]);
  expect(calls[1].body).toContain("npm now serves @brainervirus/opencode-commandcode@1.2.3");
  expect(calls[3].body).toContain("npm now serves @brainervirus/opencode-commandcode@1.2.3");
});

test("Given repeated 404s, when the watchdog times out twice and later sees a 200, then one issue is created, updated and resolved", async () => {
  const env = process.env;
  const sleepCalls: number[] = [];
  const writes: Array<{ args: readonly string[]; body?: string }> = [];
  const openIssues = [
    { number: 7, title: "[release-stalled] @brainervirus/opencode-commandcode@1.2.2" },
  ];
  let registryStatus = 404;
  let attempts = 0;
  const options: Parameters<typeof waitForNpmVersion>[0] = {
    packageName,
    version,
    intervalMs: 30_000,
    timeoutMs: 70_000,
    fetchImpl: async () => {
      attempts += 1;
      return new Response(null, { status: registryStatus });
    },
    sleep: async (ms) => {
      sleepCalls.push(ms);
    },
    gh: (args, body) => {
      if (args[0] === "api") return JSON.stringify([openIssues]);
      writes.push({ args, body });
      if (args[1] === "create") {
        openIssues.push({ number: 42, title: args[args.indexOf("--title") + 1]! });
      } else if (args[1] === "close") {
        const index = openIssues.findIndex(({ number }) => String(number) === args[2]);
        if (index >= 0) openIssues.splice(index, 1);
      }
      return "";
    },
  };

  try {
    process.env = {
      ...env,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "BrainerVirus/opencode-commandcode",
      GITHUB_RUN_ID: "123",
    };

    expect(await waitForNpmVersion(options)).toBe(false);
    expect(attempts).toBe(3);
    expect(sleepCalls).toEqual([30_000, 30_000, 10_000]);
    expect(writes).toHaveLength(1);
    const [created] = writes;
    expect(created.args).toEqual([
      "issue",
      "create",
      "--title",
      title,
      "--label",
      "release-stalled,automation",
      "--assignee",
      "BrainerVirus",
      "--body-file",
      "-",
    ]);
    expect(created.body).toContain("Package: `@brainervirus/opencode-commandcode`");
    expect(created.body).toContain("Version: `1.2.3`");
    expect(created.body).toContain("Tag: `v1.2.3`");
    expect(created.body).toContain(
      "https://github.com/BrainerVirus/opencode-commandcode/actions/runs/123",
    );
    expect(created.body).toContain("after 70000 ms");
    expect(created.body).toContain("HTTP 404: version not yet visible");
    expect(created.body).toContain("Next step:");

    process.env.GITHUB_RUN_ID = "456";
    expect(await waitForNpmVersion(options)).toBe(false);
    expect(attempts).toBe(6);
    expect(writes).toHaveLength(2);
    const edited = writes[1];
    expect(edited.args).toEqual([
      "issue",
      "edit",
      "42",
      "--add-label",
      "release-stalled,automation",
      "--add-assignee",
      "BrainerVirus",
      "--body-file",
      "-",
    ]);
    expect(edited.body).toContain("/actions/runs/456");
    expect(openIssues.filter((issue) => issue.title === title)).toHaveLength(1);

    registryStatus = 200;
    expect(await waitForNpmVersion(options)).toBe(true);
    expect(attempts).toBe(7);
    expect(openIssues).toEqual([
      { number: 7, title: "[release-stalled] @brainervirus/opencode-commandcode@1.2.2" },
    ]);
    expect(writes).toContainEqual({
      args: ["issue", "comment", "42", "--body-file", "-"],
      body: "Resolved: npm now serves @brainervirus/opencode-commandcode@1.2.3.",
    });
  } finally {
    process.env = env;
  }
});

test("Given a network error and a 503, when a later request succeeds, then it resolves without raising an issue", async () => {
  const statuses = [null, 503, 200];
  const calls: Array<readonly string[]> = [];
  expect(
    await waitForNpmVersion({
      packageName,
      version,
      fetchImpl: async () => {
        const status = statuses.shift();
        if (status === null) throw new Error("connection reset");
        if (status === undefined) throw new Error("unexpected extra attempt");
        return new Response(null, { status });
      },
      gh: (args) => {
        calls.push(args);
        return "[[]]";
      },
      sleep: async () => {},
    }),
  ).toBe(true);
  expect(statuses).toEqual([]);
  expect(calls.map(([command]) => command)).toEqual(["api"]);
});
