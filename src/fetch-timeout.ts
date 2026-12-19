/**
 * Sync-only fetch wrapper with an abort timeout covering headers and body.
 * Runtime request paths keep their own timeouts (for example src/model.ts).
 */

export const SYNC_FETCH_TIMEOUT_MS = 30_000;

export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs: number = SYNC_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const callerSignal = init.signal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    // Keep the timeout active until the body is consumed; resolving headers
    // alone must not clear it. Sync callers all consume the body immediately.
    const body = await response.arrayBuffer();
    const nullBodyStatus =
      response.status === 204 || response.status === 205 || response.status === 304;
    return new Response(nullBodyStatus ? null : body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}
