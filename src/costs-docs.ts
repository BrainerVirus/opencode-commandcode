import type { ModelEntry } from "./catalog.js";
import { fetchWithTimeout } from "./fetch-timeout.js";

export type DocCostRow = {
  name: string;
  id?: string;
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
};

export function parseMoneyCell(cell: string): number | undefined {
  const trimmed = cell.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-") return undefined;
  if (/^free$/i.test(trimmed)) return 0;
  const amounts = [...trimmed.matchAll(/\$([0-9]+(?:\.[0-9]+)?)/g)].map((m) => Number(m[1]));
  if (amounts.length === 0) return undefined;
  return amounts[amounts.length - 1];
}

type CellRow = { cells: string[]; id?: string };

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function visibleCellText(innerHtml: string): string {
  const trunc = innerHtml.match(/<span class="truncate[^"]*"[^>]*>([^<]*)<\/span>/i);
  if (trunc?.[1]) return decodeEntities(trunc[1]).trim();
  return stripTags(innerHtml);
}

function headerName(cell: string): string {
  return cell.replace(/↕/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function colIndex(headers: string[], name: string): number {
  return headers.findIndex((h) => h === name || h.startsWith(`${name} `) || h.startsWith(name));
}

function pipeRows(markdown: string): CellRow[] {
  const rows: CellRow[] = [];
  for (const line of markdown.split("\n")) {
    if (!line.includes("|")) continue;
    const cells = line
      .split("|")
      .map((c) => c.trim())
      .filter((c, i, arr) => !(i === 0 && c === "") && !(i === arr.length - 1 && c === ""));
    if (cells.length) rows.push({ cells });
  }
  return rows;
}

function htmlTableRows(html: string): CellRow[] {
  const rows: CellRow[] = [];
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  for (const table of tables) {
    const trs = table.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    for (const tr of trs) {
      const rawCells = [...tr.matchAll(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi)].map((m) => m[0]);
      if (rawCells.length === 0) continue;
      const cells = rawCells.map((raw) => {
        const inner = raw.replace(/^<t[dh]\b[^>]*>/i, "").replace(/<\/t[dh]>$/i, "");
        return visibleCellText(inner);
      });
      const href = tr.match(/href="\/models\/([^"?#]+)"/i)?.[1];
      rows.push({ cells, ...(href ? { id: href } : {}) });
    }
  }
  return rows;
}

function rowsFromGroup(group: CellRow[]): DocCostRow[] {
  if (group.length === 0) return [];

  let modelI = 0;
  let inputI = 2;
  let outputI = 3;
  let cacheReadI = 4;
  let cacheWriteI = 5;
  let start = 0;

  const headerIdx = group.findIndex((r) => /^model\b/i.test(headerName(r.cells[0] ?? "")));
  if (headerIdx >= 0) {
    const headers = group[headerIdx]!.cells.map(headerName);
    const foundInput = colIndex(headers, "input");
    const foundOutput = colIndex(headers, "output");
    if (foundInput >= 0 && foundOutput >= 0) {
      const foundModel = colIndex(headers, "model");
      if (foundModel >= 0) modelI = foundModel;
      inputI = foundInput;
      outputI = foundOutput;
      cacheReadI = colIndex(headers, "cache read");
      cacheWriteI = colIndex(headers, "cache write");
      start = headerIdx + 1;
    }
  }

  const rows: DocCostRow[] = [];
  for (let i = start; i < group.length; i++) {
    const { cells, id } = group[i]!;
    if (cells.length < 2) continue;
    const first = headerName(cells[0] ?? "");
    if (first === "model" || (cells[0] ?? "").startsWith("---")) continue;
    const input = parseMoneyCell(cells[inputI] ?? "");
    const output = parseMoneyCell(cells[outputI] ?? "");
    if (input === undefined || output === undefined) continue;
    const name = (cells[modelI] ?? "").trim();
    if (!name) continue;
    const row: DocCostRow = { name, input, output };
    if (id) row.id = id;
    if (cacheReadI >= 0) {
      const cacheRead = parseMoneyCell(cells[cacheReadI] ?? "");
      if (cacheRead !== undefined) row.cache_read = cacheRead;
    }
    if (cacheWriteI >= 0) {
      const cacheWrite = parseMoneyCell(cells[cacheWriteI] ?? "");
      if (cacheWrite !== undefined) row.cache_write = cacheWrite;
    }
    rows.push(row);
  }
  return rows;
}

export function parseModelsTable(markdown: string): DocCostRow[] {
  return [...rowsFromGroup(pipeRows(markdown)), ...rowsFromGroup(htmlTableRows(markdown))];
}

export function applyDocCosts(
  models: ModelEntry[],
  rows: DocCostRow[],
  cliIds: Set<string> = new Set(),
  filledIds?: Set<string>,
): number {
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  const byId = new Map(rows.filter((r) => r.id).map((r) => [r.id!.toLowerCase(), r]));
  let filled = 0;
  for (const model of models) {
    if (cliIds.has(model.id)) continue;
    const row = byId.get(model.id.toLowerCase()) ?? byName.get(model.name.toLowerCase());
    if (!row) continue;
    model.cost = { input: row.input, output: row.output };
    if (row.cache_read !== undefined) model.cost.cache_read = row.cache_read;
    if (row.cache_write !== undefined) model.cost.cache_write = row.cache_write;
    filledIds?.add(model.id);
    filled++;
  }
  return filled;
}

export const OFFICIAL_PRICING_URL = "https://commandcode.ai/docs/resources/pricing-limits";

export type OfficialRates = {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
};

export type OfficialTier = { context?: string; rates: OfficialRates };

/** One model object embedded in the official pricing page (billed `rates`, never `listRates`). */
export type OfficialModelRow = {
  id: string;
  name: string;
  category?: string;
  contextWindow?: number;
  caps?: { text: boolean; vision: boolean; reasoning: boolean };
  free: boolean;
  deprecated: boolean;
  tiers: OfficialTier[];
};

export type OfficialContextTier = OfficialRates & { tier: { type: "context"; size: number } };

/** Decode and join the Next.js flight chunks (`self.__next_f.push([1,"..."])`) of a page. */
export function extractNextFlight(html: string): string {
  const chunks: string[] = [];
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      const chunk: unknown = JSON.parse(match[1]!);
      if (typeof chunk === "string") chunks.push(chunk);
    } catch {
      // skip a malformed chunk; the rows check below decides if the page parsed
    }
  }
  return chunks.join("");
}

/** Return the balanced `[...]` / `{...}` span starting at `start`, skipping JSON strings. */
function balancedSpan(text: string, start: number): string | undefined {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseRates(value: unknown): OfficialRates | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (!finite(raw.input) || !finite(raw.output)) return undefined;
  const rates: OfficialRates = { input: raw.input, output: raw.output };
  if (finite(raw.cacheRead)) rates.cache_read = raw.cacheRead;
  if (finite(raw.cacheWrite)) rates.cache_write = raw.cacheWrite;
  return rates;
}

function parseOfficialRow(value: unknown): OfficialModelRow | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id || typeof raw.name !== "string" || !raw.name) {
    return undefined;
  }
  const rawTiers = Array.isArray(raw.tiers)
    ? raw.tiers
    : Array.isArray(raw.contextTiers)
      ? raw.contextTiers
      : [];
  const tiers = rawTiers.flatMap((item: unknown): OfficialTier[] => {
    if (!item || typeof item !== "object") return [];
    const tier = item as Record<string, unknown>;
    const rates = parseRates(tier.rates);
    if (!rates) return [];
    return [typeof tier.context === "string" ? { context: tier.context, rates } : { rates }];
  });
  if (tiers.length === 0) return undefined;
  const row: OfficialModelRow = {
    id: raw.id,
    name: raw.name,
    free: (raw.deal as { free?: unknown } | undefined)?.free === true,
    deprecated: raw.deprecated === true,
    tiers,
  };
  if (typeof raw.category === "string") row.category = raw.category;
  if (Number.isInteger(raw.contextWindow) && (raw.contextWindow as number) > 0) {
    row.contextWindow = raw.contextWindow as number;
  }
  const caps = raw.caps as Record<string, unknown> | undefined;
  if (caps && typeof caps === "object") {
    row.caps = {
      text: caps.text === true,
      vision: caps.vision === true,
      reasoning: caps.reasoning === true,
    };
  }
  return row;
}

/**
 * Parse the model rows embedded in the official pricing page. Returns [] when
 * no embedded `rows` array with at least two priced models is found.
 */
export function parseOfficialPricingRows(html: string): OfficialModelRow[] {
  for (const source of [extractNextFlight(html), html]) {
    for (const match of source.matchAll(/"rows":\[/g)) {
      const span = balancedSpan(source, match.index + '"rows":'.length);
      if (!span) continue;
      let items: unknown;
      try {
        items = JSON.parse(span);
      } catch {
        continue;
      }
      if (!Array.isArray(items)) continue;
      const rows = items.flatMap((item) => parseOfficialRow(item) ?? []);
      if (rows.length >= 2) return rows;
    }
  }
  return [];
}

/** Parse a tier context label such as `≤ 512K` or `> 272K` into a token boundary. */
export function parseTierBoundary(
  label: string | undefined,
): { op: "le" | "gt"; size: number } | undefined {
  const match = label?.match(/^\s*(≤|<=|<|>|≥|>=)\s*([0-9]+(?:\.[0-9]+)?)\s*([KkMm])?\b/);
  if (!match) return undefined;
  const unit = match[3]?.toLowerCase();
  const size = Math.round(Number(match[2]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1));
  if (!Number.isInteger(size) || size <= 0) return undefined;
  return { op: match[1] === ">" || match[1] === "≥" || match[1] === ">=" ? "gt" : "le", size };
}

const sameRates = (a: OfficialRates, b: OfficialRates) =>
  a.input === b.input &&
  a.output === b.output &&
  a.cache_read === b.cache_read &&
  a.cache_write === b.cache_write;

/**
 * Map official bands to the catalog cost shape: the first band is the base
 * cost; each later band becomes a context tier priced above the previous
 * band's upper bound. Bands billed like the previous band add no tier.
 */
export function officialCost(row: OfficialModelRow): {
  base: OfficialRates;
  tiers: OfficialContextTier[];
} {
  const base = row.tiers[0]!.rates;
  const tiers: OfficialContextTier[] = [];
  let previous = base;
  for (let i = 1; i < row.tiers.length; i++) {
    const band = row.tiers[i]!;
    const own = parseTierBoundary(band.context);
    const prior = parseTierBoundary(row.tiers[i - 1]!.context);
    const size = own?.op === "gt" ? own.size : prior?.op === "le" ? prior.size : undefined;
    if (size === undefined || sameRates(band.rates, previous)) continue;
    tiers.push({ ...band.rates, tier: { type: "context", size } });
    previous = band.rates;
  }
  return { base: { ...base }, tiers };
}

function officialKey(value: string): string {
  const segment = value.slice(value.lastIndexOf("/") + 1);
  return segment.toLowerCase().replace(/[^a-z0-9:]/g, "");
}

/**
 * Match live provider models to official rows: exact id, then the
 * vendor-less id ignoring case and punctuation (`Qwen/Qwen3.7-Max` ↔
 * `qwen-3.7-max`), then the display name. Ambiguous keys never match.
 */
export function matchOfficialRows(
  models: Array<{ id: string; name?: string }>,
  rows: OfficialModelRow[],
): Map<string, OfficialModelRow> {
  const index = (key: (row: OfficialModelRow) => string) => {
    const map = new Map<string, OfficialModelRow[]>();
    for (const row of rows) {
      const k = key(row);
      map.set(k, [...(map.get(k) ?? []), row]);
    }
    return map;
  };
  const byId = index((row) => row.id.toLowerCase());
  const byKey = index((row) => officialKey(row.id));
  const byName = index((row) => officialKey(row.name));
  const matches = new Map<string, OfficialModelRow>();
  const used = new Set<OfficialModelRow>();
  const lookups: Array<(model: { id: string; name?: string }) => OfficialModelRow[] | undefined> = [
    (model) => byId.get(model.id.toLowerCase()),
    (model) => byKey.get(officialKey(model.id)),
    (model) => (model.name ? byName.get(officialKey(model.name)) : undefined),
  ];
  for (const lookup of lookups) {
    for (const model of models) {
      if (matches.has(model.id)) continue;
      const found = lookup(model);
      if (found?.length !== 1 || used.has(found[0]!)) continue;
      matches.set(model.id, found[0]!);
      used.add(found[0]!);
    }
  }
  return matches;
}

/**
 * Apply official billed rates, context tiers and context windows to matched
 * models. Official tiers replace any earlier tier data, including a flat
 * official price clearing a third-party long-context tier.
 */
export function applyOfficialPricing(
  models: ModelEntry[],
  matches: ReadonlyMap<string, OfficialModelRow>,
  filledIds?: Set<string>,
): number {
  let filled = 0;
  for (const model of models) {
    const row = matches.get(model.id);
    if (!row) continue;
    const { base, tiers } = officialCost(row);
    model.cost = { ...base, ...(tiers.length ? { tiers } : {}) };
    if (row.contextWindow !== undefined) {
      model.limit.context = row.contextWindow;
      if (model.limit.output > model.limit.context) model.limit.output = model.limit.context;
    }
    if (row.caps) {
      model.attachment = row.caps.vision;
      model.modalities = {
        input: row.caps.vision ? ["text", "image"] : ["text"],
        output: [...(model.modalities?.output ?? ["text"])],
      };
      model.reasoning = row.caps.reasoning;
      if (!row.caps.reasoning) delete model.reasoningEfforts;
    }
    if (row.deprecated) model.status = "deprecated";
    else if (model.status === "deprecated") delete model.status;
    filledIds?.add(model.id);
    filled++;
  }
  return filled;
}

export type DatedSnapshotAlias = {
  id: string;
  officialRowId: string;
  metadataId?: string;
  name: string;
};

const LATEST_ROW_NAME = /\(latest\)\s*$/i;
const DATED_SNAPSHOT_SUFFIX = /^-(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/;

function sameCaps(a: OfficialModelRow, b: OfficialModelRow): boolean {
  const keys = ["text", "vision", "reasoning"] as const;
  return keys.every((key) => (a.caps?.[key] ?? false) === (b.caps?.[key] ?? false));
}

function sameOfficialPricing(a: OfficialModelRow, b: OfficialModelRow): boolean {
  const ca = officialCost(a);
  const cb = officialCost(b);
  if (!sameRates(ca.base, cb.base) || ca.tiers.length !== cb.tiers.length) return false;
  return ca.tiers.every((tier, index) => {
    const other = cb.tiers[index]!;
    return (
      tier.tier.type === other.tier.type &&
      tier.tier.size === other.tier.size &&
      sameRates(tier, other)
    );
  });
}

/**
 * Resolve display-only dated snapshot aliases for rolling `(latest)` models.
 * Command Code can expose one callable wire id while the official pricing page
 * carries both `<base>` ("... (latest)") and `<base>-MMDD` rows. A dated row is
 * accepted only when it is active, unique, unmatched to another live model, and
 * prices/context/caps match the rolling row; the wire id never changes.
 */
export function resolveDatedSnapshots(
  liveModels: Array<{ id: string; name?: string }>,
  rows: OfficialModelRow[],
  matches: ReadonlyMap<string, OfficialModelRow>,
): Map<string, DatedSnapshotAlias> {
  const aliases = new Map<string, DatedSnapshotAlias>();
  const usedRows = new Set(matches.values());
  const liveById = new Map(liveModels.map((model) => [model.id, model] as const));

  for (const [wireId, baseRow] of matches) {
    const live = liveById.get(wireId);
    if (!live || !LATEST_ROW_NAME.test(baseRow.name)) continue;
    if (live.name !== undefined && !LATEST_ROW_NAME.test(live.name)) continue;

    const name = baseRow.name.replace(LATEST_ROW_NAME, "").trim();
    const date = /\s(\d{4})$/.exec(name)?.[1];
    if (!baseRow.deprecated && date && DATED_SNAPSHOT_SUFFIX.test(`-${date}`)) {
      const month = Number(date.slice(0, 2));
      const day = Number(date.slice(2));
      // Allow February 29; the label doesn't specify a year.
      if (day <= new Date(Date.UTC(2000, month, 0)).getUTCDate()) {
        aliases.set(wireId, {
          id: wireId,
          officialRowId: baseRow.id,
          metadataId: `${baseRow.id}-${date}`,
          name,
        });
        continue;
      }
    }

    const candidates = rows.filter((row) => {
      if (row.id === baseRow.id || usedRows.has(row) || row.deprecated) return false;
      if (!row.id.startsWith(baseRow.id)) return false;
      const suffix = row.id.slice(baseRow.id.length);
      return DATED_SNAPSHOT_SUFFIX.test(suffix);
    });
    if (candidates.length !== 1) continue;
    const dated = candidates[0]!;
    if (dated.free !== baseRow.free) continue;
    if (!sameOfficialPricing(baseRow, dated)) continue;
    if (baseRow.contextWindow !== dated.contextWindow) continue;
    if (!sameCaps(baseRow, dated)) continue;
    aliases.set(wireId, { id: wireId, officialRowId: dated.id, name: dated.name });
  }
  return aliases;
}

/** Apply dated snapshot display names to rolling `(latest)` catalog entries. */
export function applyDatedSnapshots(
  entries: ModelEntry[],
  aliases: ReadonlyMap<string, DatedSnapshotAlias>,
): DatedSnapshotAlias[] {
  const applied: DatedSnapshotAlias[] = [];
  for (const entry of entries) {
    const alias = aliases.get(entry.id);
    if (!alias || !LATEST_ROW_NAME.test(entry.name)) continue;
    entry.name = alias.name;
    applied.push(alias);
  }
  return applied;
}

/** Default output cap for synthesized rows, matching the CLI catalog default. */
const SYNTHESIZED_OUTPUT_LIMIT = 65536;

/**
 * Build catalog entries for live provider models that have no CLI catalog
 * candidate, from the live inventory plus the official pricing row. Models
 * without an official row or any known context window are skipped.
 */
export function synthesizeApiOnlyEntries(input: {
  liveModels: Array<{
    id: string;
    name?: string;
    context_length?: number;
    supported_endpoints?: string[];
  }>;
  candidateIds: ReadonlySet<string>;
  matches: ReadonlyMap<string, OfficialModelRow>;
}): { entries: ModelEntry[]; skipped: string[] } {
  const entries: ModelEntry[] = [];
  const skipped: string[] = [];
  for (const live of input.liveModels) {
    if (input.candidateIds.has(live.id)) continue;
    const row = input.matches.get(live.id);
    const context = row?.contextWindow ?? live.context_length;
    if (!row || context === undefined) {
      skipped.push(live.id);
      continue;
    }
    const vision = row.caps?.vision === true;
    const { base, tiers } = officialCost(row);
    entries.push({
      id: live.id,
      name: live.name ?? row.name,
      tier: row.category === "premium" ? "premium" : "open-source",
      reasoning: row.caps?.reasoning === true,
      tool_call: true,
      cost: { ...base, ...(tiers.length ? { tiers } : {}) },
      limit: { context, output: Math.min(context, SYNTHESIZED_OUTPUT_LIMIT) },
      ...(live.supported_endpoints ? { supported_endpoints: [...live.supported_endpoints] } : {}),
      attachment: vision,
      modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    });
  }
  return { entries, skipped };
}

export async function fetchOfficialPricingHtml(): Promise<string> {
  try {
    const resp = await fetchWithTimeout(OFFICIAL_PRICING_URL);
    return resp.ok ? await resp.text() : "";
  } catch {
    return "";
  }
}

export async function fetchOfficialModelsMarkdown(): Promise<string> {
  const urls = [
    "https://commandcode.ai/models",
    "https://commandcode.ai/docs/resources/pricing-limits",
  ];
  for (const url of urls) {
    try {
      const resp = await fetchWithTimeout(url);
      if (!resp.ok) continue;
      const text = await resp.text();
      if (parseModelsTable(text).length > 0) return text;
    } catch {
      // try next
    }
  }
  return "";
}
