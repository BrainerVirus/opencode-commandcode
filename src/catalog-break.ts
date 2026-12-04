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
    .replace(/(?:[A-Za-z]:\\|\/)[^\s:]+/g, "<path>")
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
  const match = body.match(/<!-- cc-alert-state:(\{[^]*?\}) -->/);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as Partial<CatalogBreakState>;
    if (
      typeof parsed.fingerprint !== "string" ||
      typeof parsed.version !== "string" ||
      typeof parsed.firstSeen !== "string" ||
      typeof parsed.lastSeen !== "string" ||
      typeof parsed.consecutive !== "number"
    ) {
      return null;
    }
    return parsed as CatalogBreakState;
  } catch {
    return null;
  }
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
  const fingerprint = input.fingerprint ?? catalogBreakFingerprint(version, input.error);
  const state: CatalogBreakState =
    input.state ??
    ({
      fingerprint,
      version,
      firstSeen: (input.now ?? new Date()).toISOString(),
      lastSeen: (input.now ?? new Date()).toISOString(),
      consecutive: 1,
    } satisfies CatalogBreakState);
  const kind = classifyCatalogError(input.error);
  const likelyCause =
    kind === "extractor-regression"
      ? "The minified bundle shape changed: a binding the catalog references is no longer defined. Add a fixture for the new shape and extend the extractor."
      : "Transient registry/network failure while fetching the bundle. Re-run the sync; only escalate after repeated failures.";
  const age = input.bundledGeneratedAt
    ? (() => {
        const hours = Math.max(
          0,
          Math.floor((Date.now() - Date.parse(input.bundledGeneratedAt!)) / 3_600_000),
        );
        return `${hours} hours (generated at ${input.bundledGeneratedAt})`;
      })()
    : "unknown";
  const lines = [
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
    `- Catalog age at last successful write: ${age}`,
    `- Likely cause: ${likelyCause}`,
    "",
    "## Error",
    "",
    "```",
    input.error.trim().slice(0, 4000),
    "```",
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
  ];
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function catalogBreakRecurrenceComment(input: {
  fingerprint: string;
  previousFingerprint: string | null;
  version: string;
  error: string;
}): string {
  const previous = input.previousFingerprint
    ? `Previous fingerprint: \`${input.previousFingerprint}\`.`
    : "No previous fingerprint was recorded.";
  return [
    `A different catalog failure signature was observed for \`command-code@${input.version}\`.`,
    "",
    `New fingerprint: \`${input.fingerprint}\`. ${previous}`,
    "",
    "```",
    input.error.trim().slice(0, 2000),
    "```",
    "",
    renderCatalogBreakState({
      fingerprint: input.fingerprint,
      version: input.version.trim().replace(/^v/, ""),
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      consecutive: 1,
    }),
  ].join("\n");
}

export function catalogBreakResolvedComment(input: { commit: string; tag: string }): string {
  return `Catalog sync recovered. Fix commit: \`${input.commit}\`. Release: \`${input.tag}\`.`;
}
