export const CATALOG_BREAK_LABEL = "catalog-break";

export function catalogBreakTitle(commandCodeVersion: string): string {
  const version = commandCodeVersion.trim().replace(/^v/, "");
  return `[catalog-break] command-code@${version} — model extraction failed`;
}

export type CatalogBreakClass = "extractor-regression" | "transient";

/** Classify a sync failure so a transient 5xx does not read like a bundle-shape break. */
export function classifyCatalogError(message: string): CatalogBreakClass {
  return /(?:is not defined|could not evaluate model catalog|unexpected token|no candidate span|model count|anchor)/i.test(
    message,
  )
    ? "extractor-regression"
    : "transient";
}

/** A stable, low-cardinality signature: strip timestamps and absolute paths. */
export function errorSignature(message: string): string {
  const line =
    message
      .split("\n")
      .map((value) => value.trim())
      .find((value) => /error|not defined|failed|unexpected/i.test(value)) ??
    message.split("\n")[0] ??
    "";
  return line
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, "<ts>")
    .replace(/(?:^|(?<=[\s("']))(?:[A-Za-z]:\\|\/(?!\/))[^\s:)]+/g, "<path>")
    .replace(/\s+/g, " ")
    .slice(0, 240);
}

export function catalogBreakFingerprint(commandCodeVersion: string, error: string): string {
  const version = commandCodeVersion.trim().replace(/^v/, "");
  const input = `${version}\0${errorSignature(error)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export type CatalogBreakState = {
  fingerprint: string;
  version: string;
  firstSeen: string;
  lastSeen: string;
  consecutive: number;
};

export function renderCatalogBreakState(state: CatalogBreakState): string {
  return `<!-- cc-alert-state:${JSON.stringify(state)} -->`;
}

export function parseCatalogBreakState(body: string): CatalogBreakState | null {
  const match = body
    .trimEnd()
    .split("\n")
    .at(-1)
    ?.match(/^<!-- cc-alert-state:(\{.*\}) -->$/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as Partial<CatalogBreakState>;
    if (
      typeof parsed.fingerprint !== "string" ||
      typeof parsed.version !== "string" ||
      typeof parsed.firstSeen !== "string" ||
      typeof parsed.lastSeen !== "string" ||
      typeof parsed.consecutive !== "number" ||
      !Number.isSafeInteger(parsed.consecutive) ||
      parsed.consecutive < 1
    ) {
      return null;
    }
    return parsed as CatalogBreakState;
  } catch {
    return null;
  }
}

const GITHUB_BODY_LIMIT = 65_536;

function characterCount(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

function errorBlock(text: string): string {
  let backticks = 3;
  let tildes = 3;
  for (const [run] of text.matchAll(/`+|~+/g)) {
    if (run.startsWith("`")) backticks = Math.max(backticks, run.length + 1);
    else tildes = Math.max(tildes, run.length + 1);
  }
  const fence = backticks <= tildes ? "`".repeat(backticks) : "~".repeat(tildes);
  return `${fence}\n${text}\n${fence}`;
}

function withErrorBlock(before: string[], error: string, after: string[]): string {
  const format = (text: string) => [...before, errorBlock(text), ...after].join("\n");
  const chars = Array.from(error);
  if (chars.length <= GITHUB_BODY_LIMIT) {
    const full = format(error);
    if (characterCount(full) <= GITHUB_BODY_LIMIT) return full;
  }

  // Fit the longest prefix without cutting a Unicode character or removing
  // surrounding Markdown and state markers. Count omitted code points.
  let low = 0;
  let high = Math.min(chars.length - 1, GITHUB_BODY_LIMIT);
  let best: string | undefined;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const clipped = `${chars.slice(0, count).join("")}\n[truncated: ${chars.length - count} chars omitted]`;
    const body = format(clipped);
    if (characterCount(body) <= GITHUB_BODY_LIMIT) {
      best = body;
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  if (best === undefined)
    throw new Error("Catalog-break issue metadata exceeds GitHub's body limit");
  return best;
}

export function renderCatalogBreakBody(input: {
  commandCodeVersion: string;
  error: string;
  workflowUrl: string;
  bundledCommandCodeVersion: string | null;
  bundledGeneratedAt?: string | null;
  fingerprint?: string;
  state?: CatalogBreakState;
  now?: Date;
}): string {
  const bundled = input.bundledCommandCodeVersion ?? "(none)";
  const version = input.commandCodeVersion.trim().replace(/^v/, "");
  const now = input.now ?? new Date();
  const fingerprint = input.fingerprint ?? catalogBreakFingerprint(version, input.error);
  const state: CatalogBreakState =
    input.state ??
    ({
      fingerprint,
      version,
      firstSeen: now.toISOString(),
      lastSeen: now.toISOString(),
      consecutive: 1,
    } satisfies CatalogBreakState);
  const kind = classifyCatalogError(input.error);
  const likelyCause =
    kind === "extractor-regression"
      ? "The minified bundle shape or callable inventory changed. Check bindings, anchors, and the model count; add a fixture if the extractor needs to change."
      : "Likely a registry, provider API, or network failure. Re-run the sync and check the workflow logs if it repeats.";
  const generatedAt = Date.parse(input.bundledGeneratedAt ?? "");
  const age = Number.isFinite(generatedAt)
    ? `${Math.max(0, Math.floor((now.getTime() - generatedAt) / 3_600_000))} hours (generated at ${input.bundledGeneratedAt})`
    : "unknown";
  return withErrorBlock(
    [
      `Model catalog extraction failed for \`command-code@${version}\`.`,
      "",
      "## Diagnosis",
      "",
      `- Fingerprint: \`${state.fingerprint}\``,
      `- Classification: \`${kind}\``,
      `- Consecutive failures: **${state.consecutive}**`,
      `- First seen: ${state.firstSeen}`,
      `- Last seen: ${state.lastSeen}`,
      `- Tarball: https://registry.npmjs.org/command-code/-/command-code-${version}.tgz`,
      `- Bundled catalog: \`command-code@${bundled}\``,
      `- Bundled catalog age: ${age}`,
      `- Likely cause: ${likelyCause}`,
      "",
      "## Error",
      "",
    ],
    input.error,
    [
      "",
      "## Workflow",
      "",
      input.workflowUrl,
      "",
      "## Still serving",
      "",
      `Bundled catalog is still \`command-code@${bundled}\`. No npm release was published.`,
      "",
      "## Manual fix",
      "",
      "- [ ] Check extraction anchors in `src/catalog.ts`",
      "- [ ] Add/adjust unit fixtures under `tests/fixtures/command-code/`",
      "- [ ] Re-run **Catalog sync** with `force=true`",
      "",
      renderCatalogBreakState(state),
    ],
  );
}

export function catalogBreakRecurrenceComment(input: {
  fingerprint: string;
  previousFingerprint: string;
  version: string;
  error: string;
  marker?: string;
}): string {
  return withErrorBlock(
    [
      `A different catalog failure signature was observed for \`command-code@${input.version}\`.`,
      "",
      `New fingerprint: \`${input.fingerprint}\`. Previous fingerprint: \`${input.previousFingerprint}\`.`,
      "",
    ],
    input.error,
    input.marker ? ["", input.marker] : [],
  );
}

export function catalogBreakResolvedComment(input: { commit: string; tag: string | null }): string {
  const tag = input.tag ? `\`${input.tag}\`` : "none on this checkout";
  return `Catalog sync recovered at commit \`${input.commit}\`. Latest release tag on this checkout: ${tag}.`;
}
