/**
 * Command Code Provider API session affinity header. From 2026-12-23 00:00 UTC
 * the Provider API requires one stable printable-ASCII session ID (1-256 chars)
 * per conversation on `/provider/v1/chat/completions`, `/responses`, and
 * `/messages`.
 */
export const SESSION_ID_HEADER = "CommandCode-Session-Id";
export const SESSION_ID_MAX_LENGTH = 256;

/** Return a provider-valid session ID, or undefined when the value cannot be sent safely. */
export function normalizeSessionId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > SESSION_ID_MAX_LENGTH) return undefined;
  if (!/^[\x20-\x7E]+$/.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === "null" || trimmed === "undefined") return undefined;
  return value;
}

function readHeader(headers: unknown, name: string): unknown {
  if (typeof headers !== "object" || headers === null) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/**
 * Prefer OpenCode's stable session-affinity header (shared across parent/fork
 * sessions) when present, then the hook's own sessionID. Command Code accepts
 * any stable printable-ASCII value; the fallback keeps older hosts working.
 */
export function resolveSessionId(event: {
  sessionID?: unknown;
  headers?: unknown;
}): string | undefined {
  const fromHeaders =
    normalizeSessionId(readHeader(event.headers, "x-session-id")) ??
    normalizeSessionId(readHeader(event.headers, "x-session-affinity"));
  return fromHeaders ?? normalizeSessionId(event.sessionID);
}

/** Mutate the outgoing OpenCode V2 request headers with the canonical session header. */
export function applySessionIdHeader(event: { sessionID?: unknown; headers?: unknown }): void {
  if (typeof event.headers !== "object" || event.headers === null) return;
  const value = resolveSessionId(event);
  if (value === undefined) return;
  const headers = event.headers as Record<string, unknown>;
  const lower = SESSION_ID_HEADER.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key];
  }
  headers[SESSION_ID_HEADER] = value;
}
