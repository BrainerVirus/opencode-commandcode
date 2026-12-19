import { expect, test, describe } from "bun:test";
import { fetchWithTimeout } from "@/src/fetch-timeout.ts";

describe("fetchWithTimeout", () => {
  test("aborts a stalled request at the configured timeout", async () => {
    const originalFetch = globalThis.fetch;
    try {
      let aborted = false;
      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("aborted by test"));
            },
            { once: true },
          );
        })) as typeof fetch;
      const started = performance.now();
      await expect(fetchWithTimeout("https://example.test", {}, 10)).rejects.toThrow(
        "aborted by test",
      );
      expect(aborted).toBe(true);
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("keeps the timeout active while the response body streams", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"));
              setTimeout(() => {
                try {
                  controller.close();
                } catch {
                  // request aborted/server stopped before the body finished
                }
              }, 200);
            },
          }),
        );
      },
    });
    try {
      const started = performance.now();
      await expect(fetchWithTimeout(`http://127.0.0.1:${server.port}/`, {}, 25)).rejects.toThrow(
        /timed out|abort/i,
      );
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      await server.stop(true);
    }
  });

  test("clears the timeout once a response resolves", async () => {
    const originalFetch = globalThis.fetch;
    try {
      let capturedSignal: AbortSignal | null | undefined;
      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
        capturedSignal = init?.signal;
        return Promise.resolve(new Response("ok"));
      }) as typeof fetch;
      const response = await fetchWithTimeout("https://example.test", {}, 5);
      expect(await response.text()).toBe("ok");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(capturedSignal?.aborted).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
