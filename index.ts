import { resolveApiKey } from "./src/auth.js";
import { CommandCodeLanguageModel as CommandCodeModel } from "./src/model.js";
import { findZdrHeader, zdrFromEnvValue } from "./src/zdr.js";
import plugin from "./plugin.js";

// Re-export the plugin definition so a directory plugin entry (<dir>/index.ts)
// loads the V2 plugin. No cycle: plugin.ts only imports from src/.
// The default export is typed structurally so the package's public declaration
// (`dist/index.d.ts`) does not pull in plugin.ts's internal zod schema types.
export default plugin as {
  id: string;
  setup: (ctx: unknown) => Promise<void>;
};

export interface CommandCodeProviderOptions {
  name?: string;
  apiKey?: string;
  baseURL?: string;
  headers?: Record<string, string>;
  authPaths?: string[];
}

/**
 * ZDR is documented for the Provider API (`/provider/v1/*`) only, and this SDK
 * calls `/alpha/generate`. A caller ZDR header (any casing) decides, so an
 * explicit `x-cmd-zdr: 0` opts out of `CMD_ZDR`; otherwise `CMD_ZDR` decides.
 */
function zdrRequested(headers: Record<string, string> | undefined): boolean {
  return zdrFromEnvValue(findZdrHeader(headers) ?? process.env.CMD_ZDR);
}

export interface CommandCodeLanguageModel {
  readonly specificationVersion: "v3";
  readonly provider: "commandcode";
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]>;
  // Self-contained public shape: avoids shipping @ai-sdk/provider in the
  // package's declaration graph while remaining assignable to AI SDK models.
  doStream(options: any): Promise<any>;
  doGenerate(options: any): Promise<any>;
}

export function createCommandCode(options: CommandCodeProviderOptions = {}): {
  languageModel(modelId: string): CommandCodeLanguageModel;
} {
  const apiKey = resolveApiKey({ apiKey: options.apiKey, authPaths: options.authPaths });
  if (!apiKey) {
    throw new Error(
      "Command Code API key not found. Set COMMANDCODE_API_KEY or CMD_API_KEY env var, create ~/.commandcode/auth.json, or pass apiKey option.",
    );
  }

  const headers =
    typeof options.headers === "object" && options.headers !== null
      ? (options.headers as Record<string, string>)
      : undefined;

  return {
    languageModel(modelId: string): CommandCodeLanguageModel {
      // Fail closed before any request: sending without enforced ZDR would leak the
      // prompt the caller asked to keep out of retention. Every caller (direct import,
      // or OpenCode's `create*` lookup on a provider `npm` set to this package)
      // resolves a model here before it can send one.
      if (zdrRequested(headers)) {
        throw new Error(
          "Zero data retention is only supported on the Command Code Provider API (/provider/v1/*); createCommandCode uses /alpha/generate. Unset CMD_ZDR, or use the OpenCode provider plugin.",
        );
      }
      return new CommandCodeModel(modelId, {
        apiKey,
        baseURL: typeof options.baseURL === "string" ? options.baseURL : undefined,
        headers,
      });
    },
  };
}
