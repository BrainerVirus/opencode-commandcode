import { expect, test } from "bun:test";
import {
  applySessionIdHeader,
  normalizeSessionId,
  resolveSessionId,
  SESSION_ID_HEADER,
} from "@/src/session.ts";

test("Given a printable ASCII session ID, When normalized, Then it is accepted unchanged", () => {
  const id = "ses_0123456789abcdef";
  expect(normalizeSessionId(id)).toBe(id);
  expect(normalizeSessionId("a".repeat(256))).toBe("a".repeat(256));
});

test.each([
  ["", "empty"],
  ["   ", "whitespace-only"],
  ["null", "literal null"],
  ["undefined", "literal undefined"],
  [" null ", "padded literal null"],
  ["a".repeat(257), "over 256 characters"],
  ["a".repeat(256) + " ", "over 256 characters with trailing space"],
  ["bad\nvalue", "newline"],
  ["ses_x\n", "trailing newline"],
  ["\tabc", "leading tab"],
  ["abc\r", "trailing carriage return"],
  ["abc\u00A0", "non-breaking space"],
  ["bad\u0000value", "control character"],
  ["sés", "non-ASCII"],
  [123, "non-string"],
  [null, "null value"],
])("Given the invalid session ID %j (%s), When normalized, Then it is rejected", (value) => {
  expect(normalizeSessionId(value)).toBeUndefined();
});

test("Given OpenCode affinity headers, When resolving, Then x-session-id wins over the child sessionID", () => {
  expect(
    resolveSessionId({
      sessionID: "ses_child",
      headers: { "X-Session-Id": "ses_parent", "x-session-affinity": "ses_other" },
    }),
  ).toBe("ses_parent");
  expect(
    resolveSessionId({
      sessionID: "ses_child",
      headers: { "x-session-affinity": "ses_parent" },
    }),
  ).toBe("ses_parent");
  expect(resolveSessionId({ sessionID: "ses_child", headers: {} })).toBe("ses_child");
});

test("Given an invalid affinity header, When resolving, Then the hook sessionID is used", () => {
  expect(resolveSessionId({ sessionID: "ses_child", headers: { "x-session-id": "null" } })).toBe(
    "ses_child",
  );
});

test.each(["CommandCode-Session-Id", "commandcode-session-id", "COMMANDCODE-SESSION-ID"])(
  "Given a static %s header, When applying, Then the per-session value replaces it in one canonical key",
  (staticKey) => {
    const headers: Record<string, string> = {
      [staticKey]: "static-value",
      "X-Session-Id": "ses_parent",
    };
    applySessionIdHeader({ sessionID: "ses_child", headers });
    const sessionKeys = Object.keys(headers).filter(
      (key) => key.toLowerCase() === SESSION_ID_HEADER.toLowerCase(),
    );
    expect(sessionKeys).toEqual([SESSION_ID_HEADER]);
    expect(headers[SESSION_ID_HEADER]).toBe("ses_parent");
  },
);

test("Given a missing or invalid session ID, When applying, Then no header is written", () => {
  const headers: Record<string, string> = {};
  applySessionIdHeader({ sessionID: "", headers });
  expect(headers).toEqual({});
  expect(() => applySessionIdHeader({ sessionID: "ses_child" })).not.toThrow();
});
