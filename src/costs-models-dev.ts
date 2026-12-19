import type { ModelEntry } from "./catalog.js";
import { fetchWithTimeout } from "./fetch-timeout.js";

export const MODELS_DEV_URL = "https://models.dev/api.json";
export const FREE_COST = { input: 0, output: 0 } as const;
export const TEXT_ONLY_MODALITIES = { input: ["text"], output: ["text"] } as const;

export type ModelsDevPrice = {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
};

export type ModelsDevContextTier = ModelsDevPrice & {
  tier: { type: "context"; size: number };
};

export type ModelsDevCost = ModelsDevPrice & {
  context_over_200k?: ModelsDevPrice;
  tiers?: ModelsDevContextTier[];
};

export type ModelsDevRow = {
  id: string;
  name: string;
  provider?: string;
  cost?: ModelsDevCost;
  attachment?: boolean;
  modalities?: { input: string[]; output: string[] };
  family?: string;
  release_date?: string;
  status?: "alpha" | "beta" | "deprecated";
  temperature?: boolean;
  limit?: { input?: number };
};

type ModelsDevPriceInput = Partial<ModelsDevPrice>;

type ModelsDevModel = {
  id?: string;
  name?: string;
  cost?: ModelsDevPriceInput & {
    context_over_200k?: ModelsDevPriceInput;
    tiers?: Array<ModelsDevPriceInput & { tier?: { type?: string; size?: number } }>;
  };
  attachment?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  family?: string;
  release_date?: string;
  status?: string;
  temperature?: boolean;
  limit?: { input?: number };
};

type ModelsDevProvider = { models?: Record<string, ModelsDevModel> };

function lastSegment(id: string): string {
  const i = id.lastIndexOf("/");
  return i >= 0 ? id.slice(i + 1) : id;
}

export function isFreeSku(model: { id: string; name: string }): boolean {
  if (/-free$/i.test(model.id)) return true;
  return /\bfree\b/i.test(`${model.id} ${model.name}`);
}

export function parseModelsDev(json: string): ModelsDevRow[] {
  const data = JSON.parse(json) as Record<string, ModelsDevProvider>;
  const rows: ModelsDevRow[] = [];
  for (const provider of Object.keys(data).sort()) {
    const models = data[provider]?.models ?? {};
    for (const model of Object.values(models)) {
      if (!model?.id) continue;
      const row: ModelsDevRow = { id: model.id, name: model.name ?? model.id, provider };
      const baseCost = parsePrice(model.cost);
      if (baseCost) {
        const cost: ModelsDevCost = baseCost;
        const over = parsePrice(model.cost?.context_over_200k);
        if (over) cost.context_over_200k = over;
        const tiers = model.cost?.tiers?.flatMap((item) => {
          if (
            item.tier?.type !== "context" ||
            !Number.isInteger(item.tier.size) ||
            !item.tier.size
          ) {
            return [];
          }
          const price = parsePrice(item);
          return price
            ? [{ ...price, tier: { type: "context" as const, size: item.tier.size! } }]
            : [];
        });
        if (tiers?.length) cost.tiers = tiers;
        row.cost = cost;
      }
      if (typeof model.attachment === "boolean") row.attachment = model.attachment;
      const input = model.modalities?.input?.filter((x) => typeof x === "string");
      const output = model.modalities?.output?.filter((x) => typeof x === "string");
      if (input?.length || output?.length) {
        row.modalities = {
          input: input?.length ? input : [...TEXT_ONLY_MODALITIES.input],
          output: output?.length ? output : [...TEXT_ONLY_MODALITIES.output],
        };
      }
      if (typeof model.family === "string" && model.family.trim()) row.family = model.family;
      if (
        typeof model.release_date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(model.release_date)
      ) {
        const date = new Date(`${model.release_date}T00:00:00.000Z`);
        if (!Number.isNaN(date.valueOf()) && date.toISOString().startsWith(model.release_date)) {
          row.release_date = model.release_date;
        }
      }
      if (model.status === "alpha" || model.status === "beta" || model.status === "deprecated") {
        row.status = model.status;
      }
      if (typeof model.temperature === "boolean") row.temperature = model.temperature;
      if (
        typeof model.limit?.input === "number" &&
        Number.isInteger(model.limit.input) &&
        model.limit.input > 0
      ) {
        row.limit = { input: model.limit.input };
      }
      rows.push(row);
    }
  }
  return rows;
}

function parsePrice(value: ModelsDevPriceInput | undefined): ModelsDevPrice | undefined {
  if (
    !value ||
    typeof value.input !== "number" ||
    !Number.isFinite(value.input) ||
    typeof value.output !== "number" ||
    !Number.isFinite(value.output)
  ) {
    return undefined;
  }
  const price: ModelsDevPrice = { input: value.input, output: value.output };
  if (typeof value.cache_read === "number" && Number.isFinite(value.cache_read)) {
    price.cache_read = value.cache_read;
  }
  if (typeof value.cache_write === "number" && Number.isFinite(value.cache_write)) {
    price.cache_write = value.cache_write;
  }
  return price;
}

function indexRows(rows: ModelsDevRow[]) {
  const byId = new Map<string, ModelsDevRow[]>();
  const bySegment = new Map<string, ModelsDevRow[]>();
  const byName = new Map<string, ModelsDevRow[]>();
  const tiersById = new Map<string, ModelsDevRow[]>();
  const tiersBySegment = new Map<string, ModelsDevRow[]>();
  const tiersByName = new Map<string, ModelsDevRow[]>();
  const add = (index: Map<string, ModelsDevRow[]>, key: string, row: ModelsDevRow) => {
    const matches = index.get(key);
    if (matches) matches.push(row);
    else index.set(key, [row]);
  };
  for (const row of rows) {
    const idKey = row.id.toLowerCase();
    add(byId, idKey, row);
    const segment = lastSegment(row.id).toLowerCase();
    add(bySegment, segment, row);
    const nameKey = row.name.toLowerCase();
    add(byName, nameKey, row);
    if (row.cost?.tiers?.length || row.cost?.context_over_200k) {
      add(tiersById, idKey, row);
      add(tiersBySegment, segment, row);
      add(tiersByName, nameKey, row);
    }
  }
  return { byId, bySegment, byName, tiersById, tiersBySegment, tiersByName };
}

/**
 * Candidate rows for a model at the first matching key tier (exact id, then
 * segment, then name). Provider preference is applied per field so Command
 * Code's own models.dev row wins without losing fields only third-party rows
 * populate (e.g. input limits).
 */
function candidateRows(model: ModelEntry, index: ReturnType<typeof indexRows>): ModelsDevRow[] {
  const seen = new Set<ModelsDevRow>();
  const collect = (groups: Array<ModelsDevRow[] | undefined>) => {
    for (const group of groups) {
      for (const row of group ?? []) {
        if (seen.has(row)) continue;
        seen.add(row);
      }
    }
  };
  const byIdAndSegment = [
    ...(index.byId.get(model.id.toLowerCase()) ?? []),
    ...(index.bySegment.get(lastSegment(model.id).toLowerCase()) ?? []),
  ];
  if (byIdAndSegment.length > 0) {
    collect([byIdAndSegment]);
    return [...seen];
  }
  collect([index.byName.get(model.name.toLowerCase())]);
  return [...seen];
}

function preferCommandCode(rows: ModelsDevRow[]): ModelsDevRow[] {
  const own = rows.filter((row) => row.provider === "commandcode");
  return own.length ? own : rows;
}

function fieldValue<T>(
  rows: ModelsDevRow[],
  pick: (row: ModelsDevRow) => T | undefined,
  fallbackOnMissing = true,
): T | undefined {
  const own = rows.filter((row) => row.provider === "commandcode");
  if (own.length > 0) {
    const ownValue = consensus(own, pick);
    if (ownValue !== undefined) return ownValue;
    if (!fallbackOnMissing) return undefined;
  }
  return consensus(
    rows.filter((row) => row.provider !== "commandcode"),
    pick,
  );
}

function orderedRows(rows: ModelsDevRow[] | undefined): ModelsDevRow[] | undefined {
  if (!rows) return undefined;
  const own = rows.filter((row) => row.provider === "commandcode");
  const rest = rows.filter((row) => row.provider !== "commandcode");
  return [...own, ...rest];
}

function consensus<T>(
  rows: ModelsDevRow[],
  pick: (row: ModelsDevRow) => T | undefined,
): T | undefined {
  const counts = new Map<string, { value: T; count: number }>();
  let total = 0;
  for (const row of rows) {
    const next = pick(row);
    if (next === undefined) continue;
    total++;
    const key = JSON.stringify(next);
    const found = counts.get(key);
    if (found) found.count++;
    else counts.set(key, { value: next, count: 1 });
  }
  if (total === 0) return undefined;
  if (counts.size === 1) return [...counts.values()][0]!.value;
  const ranked = [...counts.values()].sort((a, b) => b.count - a.count);
  // Accept a strict majority only; split/conflicting third-party values stay unknown.
  return ranked[0]!.count * 2 > total ? ranked[0]!.value : undefined;
}

function findSnapshotRow(
  snapshotId: string,
  index: ReturnType<typeof indexRows>,
): ModelsDevRow | undefined {
  const key = snapshotId.toLowerCase();
  for (const rows of [
    index.bySegment.get(lastSegment(snapshotId).toLowerCase()),
    index.byId.get(key),
    index.byName.get(key),
  ]) {
    if (!rows?.length) continue;
    return preferCommandCode(rows)[0];
  }
  return undefined;
}

export function applyFreeCosts(
  models: ModelEntry[],
  skipIds: Set<string>,
  filledIds?: Set<string>,
): number {
  let filled = 0;
  for (const model of models) {
    if (skipIds.has(model.id) || !isFreeSku(model)) continue;
    model.cost = { ...FREE_COST };
    filledIds?.add(model.id);
    filled++;
  }
  return filled;
}

export function applyModelsDevModalities(models: ModelEntry[], rows: ModelsDevRow[]): number {
  const index = indexRows(rows);
  let filled = 0;
  for (const model of models) {
    const matched = candidateRows(model, index);
    const referenceInput = fieldValue(matched, (row) => row.modalities?.input);
    const referenceOutput = fieldValue(matched, (row) => row.modalities?.output);
    const reference =
      referenceInput || referenceOutput
        ? { input: referenceInput, output: referenceOutput }
        : undefined;
    const current = model.modalities;
    const cliVision = current?.input.includes("image") ?? false;
    const referenceVision = reference?.input?.includes("image") ?? false;
    const vision = cliVision || referenceVision;
    // The Provider API only accepts text and image inputs.
    model.modalities = {
      input: vision ? ["text", "image"] : [...TEXT_ONLY_MODALITIES.input],
      output: [...(current?.output ?? reference?.output ?? TEXT_ONLY_MODALITIES.output)],
    };
    model.attachment = vision;
    if (reference && (!current || (!cliVision && referenceVision))) filled++;
  }
  return filled;
}

export function applyModelsDevMetadata(
  models: ModelEntry[],
  rows: ModelsDevRow[],
  snapshotIds?: ReadonlyMap<string, string>,
): number {
  const index = indexRows(rows);
  let filled = 0;
  for (const model of models) {
    const snapshotId = snapshotIds?.get(model.id);
    const snapshot = snapshotId ? findSnapshotRow(snapshotId, index) : undefined;
    const matched = snapshot ? [snapshot] : candidateRows(model, index);
    if (matched.length === 0) continue;
    const family = fieldValue(matched, (row) => row.family);
    const release_date = fieldValue(matched, (row) => row.release_date);
    const status = fieldValue(matched, (row) => row.status, false);
    const temperature = fieldValue(matched, (row) => row.temperature);
    const limitInput = fieldValue(matched, (row) => row.limit?.input);
    let changed = false;
    if (family !== undefined) {
      model.family = family;
      changed = true;
    }
    if (release_date !== undefined) {
      model.release_date = release_date;
      changed = true;
    }
    if (status !== undefined) {
      model.status = status;
      changed = true;
    }
    if (temperature !== undefined) {
      model.temperature = temperature;
      changed = true;
    }
    const input = Math.min(limitInput ?? 0, model.limit.context);
    if (input > 0) {
      model.limit.input = input;
      changed = true;
    }
    if (changed) filled++;
  }
  return filled;
}

export function applyModelsDevCostTiers(models: ModelEntry[], rows: ModelsDevRow[]): number {
  const index = indexRows(rows);
  let filled = 0;
  for (const model of models) {
    const sameBasePrice = (row: ModelsDevRow) =>
      row.cost?.input === model.cost.input && row.cost.output === model.cost.output;
    const costRow =
      orderedRows(index.tiersById.get(model.id.toLowerCase()))?.find(sameBasePrice) ??
      orderedRows(index.tiersBySegment.get(lastSegment(model.id).toLowerCase()))?.find(
        sameBasePrice,
      ) ??
      orderedRows(index.tiersByName.get(model.name.toLowerCase()))?.find(sameBasePrice);
    const cost = costRow?.cost;
    if (!cost) continue;
    let changed = false;
    if (cost.tiers?.length) {
      model.cost.tiers = cost.tiers.map((tier) => ({ ...tier, tier: { ...tier.tier } }));
      changed = true;
    }
    if (cost.context_over_200k) {
      model.cost.context_over_200k = { ...cost.context_over_200k };
      changed = true;
    }
    if (changed) filled++;
  }
  return filled;
}

export function applyModelsDevCosts(
  models: ModelEntry[],
  rows: ModelsDevRow[],
  skipIds: Set<string>,
  filledIds?: Set<string>,
): number {
  const index = indexRows(rows);
  let filled = 0;
  for (const model of models) {
    if (skipIds.has(model.id) || isFreeSku(model)) continue;
    const row = orderedRows(candidateRows(model, index))?.find((item) => Boolean(item.cost));
    if (!row?.cost) continue;
    model.cost = { input: row.cost.input, output: row.cost.output };
    if (row.cost.cache_read !== undefined) model.cost.cache_read = row.cost.cache_read;
    if (row.cost.cache_write !== undefined) model.cost.cache_write = row.cost.cache_write;
    filledIds?.add(model.id);
    filled++;
  }
  return filled;
}

export async function fetchModelsDevJson(): Promise<string> {
  const resp = await fetchWithTimeout(MODELS_DEV_URL, {
    headers: {
      // ponytail: models.dev returns 403 without a browser-like UA; upgrade if they add a real API token
      "User-Agent":
        "Mozilla/5.0 (compatible; opencode-commandcode/0.5; +https://github.com/BrainerVirus/opencode-commandcode)",
      Accept: "application/json",
    },
  });
  if (!resp.ok) throw new Error(`models.dev returned ${resp.status}`);
  return resp.text();
}
