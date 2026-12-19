import type { ModelEntry } from "./catalog.js";
import { fetchWithTimeout } from "./fetch-timeout.js";
import { ClientCatalogPayloadSchema } from "./schemas.js";

export const CLIENT_MODELS_API_URL = "https://api.commandcode.ai/provider/v1/models?view=client";

export type ClientCatalogModel = {
  id: string;
  name?: string;
  hidden?: boolean;
  zdr?: boolean;
  inputModalities?: string[];
  reasoningEfforts?: string[] | null;
  maxOutputTokens?: number | null;
  context_length?: number;
};

/** Validate the rich client catalog payload; throws a descriptive error when unusable. */
export function parseClientCatalog(payload: unknown): ClientCatalogModel[] {
  const parsed = ClientCatalogPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `client catalog payload invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return parsed.data.data as ClientCatalogModel[];
}

export async function fetchClientCatalog(): Promise<ClientCatalogModel[]> {
  const resp = await fetchWithTimeout(CLIENT_MODELS_API_URL);
  if (!resp.ok) throw new Error(`client catalog endpoint returned ${resp.status}`);
  let payload: unknown;
  try {
    payload = await resp.json();
  } catch {
    throw new Error("client catalog endpoint returned invalid JSON");
  }
  return parseClientCatalog(payload);
}

function sameArray(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Apply client-catalog enrichment for usable fields: ZDR eligibility, allowed
 * input modalities, reasoning efforts and output token cap. Hidden entries are
 * ignored; callability remains owned by the bare `/models` availability gate.
 */
export function applyClientEnrichment(
  models: ModelEntry[],
  clientModels: ClientCatalogModel[],
): number {
  const byId = new Map(
    clientModels
      .filter((model) => model.hidden !== true)
      .map((model) => [model.id, model] as const),
  );
  let changedCount = 0;
  for (const model of models) {
    const client = byId.get(model.id);
    if (!client) continue;
    let changed = false;

    if (typeof client.zdr === "boolean" && model.zdr !== client.zdr) {
      model.zdr = client.zdr;
      changed = true;
    }

    if (Array.isArray(client.inputModalities)) {
      const allowed = client.inputModalities.filter((item) => item === "text" || item === "image");
      if (allowed.length > 0) {
        const input = allowed.includes("image") ? ["text", "image"] : ["text"];
        if (!model.modalities || !sameArray(model.modalities.input, input)) {
          model.modalities = {
            input,
            output: [...(model.modalities?.output ?? ["text"])],
          };
          changed = true;
        }
        if (model.attachment !== input.includes("image")) {
          model.attachment = input.includes("image");
          changed = true;
        }
      }
    }

    if (client.reasoningEfforts !== undefined) {
      const efforts = Array.isArray(client.reasoningEfforts)
        ? client.reasoningEfforts.filter((item): item is string => typeof item === "string")
        : [];
      if (efforts.length > 0) {
        if (!sameArray(model.reasoningEfforts, efforts)) {
          model.reasoningEfforts = efforts;
          changed = true;
        }
      } else if (model.reasoningEfforts !== undefined) {
        delete model.reasoningEfforts;
        changed = true;
      }
    }

    if (typeof client.maxOutputTokens === "number") {
      const output = Math.min(client.maxOutputTokens, model.limit.context);
      if (model.limit.output !== output) {
        model.limit.output = output;
        changed = true;
      }
    }

    if (changed) changedCount++;
  }
  return changedCount;
}
