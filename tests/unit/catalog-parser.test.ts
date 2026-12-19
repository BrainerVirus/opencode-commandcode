import { expect, test, describe } from "bun:test";
import { parseLiteralValue } from "@/src/catalog-parser.ts";
import { loadCatalogFromBundle } from "@/src/catalog.ts";

describe("parseLiteralValue", () => {
  test("parses nested objects, arrays, strings, numbers and unary operators", () => {
    const value = parseLiteralValue(
      `{ id: "claude-sonnet-4-6", 'single': 'it\\'s', hex: 0x10, exp: 2e5, neg: -1.5, list: ["text", "image"], ok: !0, no: !1, none: null, empty: !0 }`,
    );
    expect(value).toEqual({
      id: "claude-sonnet-4-6",
      single: "it's",
      hex: 16,
      exp: 200000,
      neg: -1.5,
      list: ["text", "image"],
      ok: true,
      no: false,
      none: null,
      empty: true,
    });
  });

  test("resolves identifier, enum and member bindings with bracket access", () => {
    const bindings = {
      $R: "vercel-ai-gateway",
      providers: { ANTHROPIC: "anthropic", OPENROUTER: "openrouter" },
      spec: "chatComplete",
      list: ["first", "second"],
      alias: "chatComplete",
    };
    const value = parseLiteralValue(
      `{ provider: $R, other: providers.ANTHROPIC, spec: alias, second: list[1], parenthesized: (providers).OPENROUTER }`,
      bindings,
    );
    expect(value).toEqual({
      provider: "vercel-ai-gateway",
      other: "anthropic",
      spec: "chatComplete",
      second: "second",
      parenthesized: "openrouter",
    });
  });

  test("skips getter, setter and method bodies without executing them", () => {
    const globalState = globalThis as { __ccParserExecuted?: boolean };
    delete globalState.__ccParserExecuted;
    const value = parseLiteralValue(
      `{
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        get hidden(){ globalThis.__ccParserExecuted = true; return 1 },
        get label() { return "ignored" },
        compute(){ globalThis.__ccParserExecuted = true; return 2 },
        normal: !0
      }`,
    );
    expect(globalState.__ccParserExecuted).toBeUndefined();
    expect(value).toEqual({
      id: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      normal: true,
    });
  });

  test("throws on unbound identifiers naming them", () => {
    expect(() => parseLiteralValue(`{ provider: $TOTALLY_MISSING }`)).toThrow(
      /\$TOTALLY_MISSING is not defined/,
    );
  });

  test("throws on unsupported syntax instead of evaluating it", () => {
    expect(() => parseLiteralValue("{ a: 1 + 2 }")).toThrow(/expected "," or "}"/);
    expect(() => parseLiteralValue("{ a: function () { return 1 } }")).toThrow(/unexpected token/);
  });
});

describe("loadCatalogFromBundle literal regression", () => {
  test("accepts hidden getters like command-code 1.100.1 without executing them", () => {
    const globalState = globalThis as { __ccParserExecuted?: boolean };
    delete globalState.__ccParserExecuted;
    const source = [
      '(Wt={ANTHROPIC:"anthropic",OPENAI:"openai",VERCEL_AI_GATEWAY:"vercel-ai-gateway"});',
      'var Aa="chatComplete",Ba="responses",qt=Vt[0];',
      "var Sn=(Wt=>({",
      'SONNET_4_6:{id:"claude-sonnet-4-6",provider:Wt.ANTHROPIC,spec:Aa,label:"Sonnet",name:"Claude Sonnet 4.6",description:"d",reasoning:!0,reasoningEfforts:["low","high"],get hidden(){ globalThis.__ccParserExecuted = true; return !isMiniMaxM31FlashLaunched() }},',
      'GPT_X:{id:"gpt-5.5",provider:Wt.OPENAI,spec:Ba,label:"GPT",name:"GPT-5.5",description:"d",get hidden(){return!isSubqSavant14FreeLive()}}',
      "}))(Wt);",
    ].join("");
    const entries = loadCatalogFromBundle(source);
    expect(globalState.__ccParserExecuted).toBeUndefined();
    expect(entries.map((entry) => entry.id).sort()).toEqual(["claude-sonnet-4-6", "gpt-5.5"]);
  });
});
