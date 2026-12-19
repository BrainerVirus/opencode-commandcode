/**
 * Minimal JS literal reader for the minified command-code catalog spans.
 * Understands object/array/string/number/boolean/null literals, identifier and
 * member bindings, unary `!`/`-`/`+`, parenthesized values, and skips method and
 * getter/setter bodies without executing them. No code from the bundle runs.
 */

export type LiteralBindings = Record<string, unknown>;

type TokenKind = "string" | "number" | "identifier" | "punct" | "eof";

type Token = { kind: TokenKind; value: string; index: number };

const MAX_LITERAL_DEPTH = 256;
const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;
const HEX_DIGIT = /[0-9a-fA-F]/;
const WHITESPACE = /\s/;

function charAt(source: string, index: number): string {
  return source[index] ?? "";
}

function isPunct(token: Token, value: string): boolean {
  return token.kind === "punct" && token.value === value;
}

function isPropertyKeyToken(token: Token): boolean {
  return token.kind === "identifier" || token.kind === "string" || token.kind === "number";
}

function describeToken(token: Token): string {
  if (token.kind === "eof") return "end of input";
  return `${token.kind} ${JSON.stringify(token.value)}`;
}

class LiteralLexer {
  private pos = 0;
  private readonly lookahead: Token[] = [];

  constructor(private readonly source: string) {}

  peek(offset = 0): Token {
    while (this.lookahead.length <= offset) this.lookahead.push(this.readToken());
    return this.lookahead[offset] as Token;
  }

  next(): Token {
    const token = this.peek(0);
    this.lookahead.shift();
    return token;
  }

  private skipIgnored(): void {
    for (;;) {
      const ch = charAt(this.source, this.pos);
      if (WHITESPACE.test(ch)) {
        this.pos++;
        continue;
      }
      if (ch === "/" && charAt(this.source, this.pos + 1) === "/") {
        this.pos += 2;
        while (this.pos < this.source.length && charAt(this.source, this.pos) !== "\n") this.pos++;
        continue;
      }
      if (ch === "/" && charAt(this.source, this.pos + 1) === "*") {
        const end = this.source.indexOf("*/", this.pos + 2);
        if (end < 0) throw new Error("unterminated comment in literal");
        this.pos = end + 2;
        continue;
      }
      return;
    }
  }

  private readToken(): Token {
    this.skipIgnored();
    const index = this.pos;
    const ch = charAt(this.source, index);
    if (!ch) return { kind: "eof", value: "", index };

    if (ch === '"' || ch === "'") return { kind: "string", value: this.readString(ch), index };

    if (DIGIT.test(ch) || (ch === "." && DIGIT.test(charAt(this.source, index + 1)))) {
      return { kind: "number", value: this.readNumber(), index };
    }

    if (IDENT_START.test(ch)) {
      let end = index + 1;
      while (IDENT_PART.test(charAt(this.source, end))) end++;
      const value = this.source.slice(index, end);
      this.pos = end;
      return { kind: "identifier", value, index };
    }

    if (
      ch === "." &&
      charAt(this.source, index + 1) === "." &&
      charAt(this.source, index + 2) === "."
    ) {
      this.pos += 3;
      return { kind: "punct", value: "...", index };
    }

    this.pos++;
    return { kind: "punct", value: ch, index };
  }

  private readString(quote: string): string {
    this.pos++; // opening quote
    let out = "";
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      this.pos++;
      if (ch === quote) return out;
      if (ch !== "\\") {
        if (ch === "\n" || ch === "\r") throw new Error("unterminated string literal");
        out += ch;
        continue;
      }
      const escaped = charAt(this.source, this.pos);
      this.pos++;
      switch (escaped) {
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case "v":
          out += "\v";
          break;
        case "0":
          out += "\0";
          break;
        case "x": {
          const hex = this.source.slice(this.pos, this.pos + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(hex))
            throw new Error("invalid hex escape in string literal");
          out += String.fromCharCode(parseInt(hex, 16));
          this.pos += 2;
          break;
        }
        case "u": {
          if (charAt(this.source, this.pos) === "{") {
            const end = this.source.indexOf("}", this.pos + 1);
            if (end < 0) throw new Error("invalid unicode escape in string literal");
            const code = Number.parseInt(this.source.slice(this.pos + 1, end), 16);
            if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
              throw new Error("invalid unicode escape in string literal");
            }
            out += String.fromCodePoint(code);
            this.pos = end + 1;
          } else {
            const hex = this.source.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new Error("invalid unicode escape in string literal");
            }
            out += String.fromCharCode(parseInt(hex, 16));
            this.pos += 4;
          }
          break;
        }
        case "\n":
          break; // line continuation
        case "\r":
          if (charAt(this.source, this.pos) === "\n") this.pos++;
          break;
        default:
          out += escaped;
      }
    }
    throw new Error("unterminated string literal");
  }

  private readNumber(): string {
    const start = this.pos;
    const ch = charAt(this.source, this.pos);
    if (ch === "0") {
      const radix = charAt(this.source, this.pos + 1).toLowerCase();
      if (radix === "x" || radix === "b" || radix === "o") {
        this.pos += 2;
        const digitsStart = this.pos;
        while (
          (radix === "x" && HEX_DIGIT.test(charAt(this.source, this.pos))) ||
          (radix === "b" && /[01]/.test(charAt(this.source, this.pos))) ||
          (radix === "o" && /[0-7]/.test(charAt(this.source, this.pos))) ||
          charAt(this.source, this.pos) === "_"
        ) {
          this.pos++;
        }
        const digits = this.source.slice(digitsStart, this.pos);
        if (!digits.replace(/_/g, "")) throw new Error("invalid number literal");
        const raw = this.source.slice(start, this.pos).replace(/_/g, "");
        if (!Number.isFinite(Number(raw))) throw new Error("invalid number literal");
        return raw;
      }
    }
    if (ch === ".") {
      this.pos++;
      while (DIGIT.test(charAt(this.source, this.pos)) || charAt(this.source, this.pos) === "_") {
        this.pos++;
      }
    } else {
      while (DIGIT.test(charAt(this.source, this.pos)) || charAt(this.source, this.pos) === "_") {
        this.pos++;
      }
      if (charAt(this.source, this.pos) === ".") {
        this.pos++;
        while (DIGIT.test(charAt(this.source, this.pos)) || charAt(this.source, this.pos) === "_") {
          this.pos++;
        }
      }
    }
    if (charAt(this.source, this.pos) === "e" || charAt(this.source, this.pos) === "E") {
      this.pos++;
      if (charAt(this.source, this.pos) === "+" || charAt(this.source, this.pos) === "-")
        this.pos++;
      const exponentStart = this.pos;
      while (DIGIT.test(charAt(this.source, this.pos)) || charAt(this.source, this.pos) === "_") {
        this.pos++;
      }
      if (this.pos === exponentStart) throw new Error("invalid number literal");
    }
    const raw = this.source.slice(start, this.pos).replace(/_/g, "");
    if (!Number.isFinite(Number(raw))) throw new Error("invalid number literal");
    return raw;
  }
}

class LiteralParser {
  constructor(
    private readonly lexer: LiteralLexer,
    private readonly bindings: LiteralBindings,
  ) {}

  parse(): unknown {
    const value = this.parseValue(0);
    const trailing = this.lexer.peek(0);
    if (trailing.kind !== "eof") {
      throw new Error(`unexpected token ${describeToken(trailing)} after literal`);
    }
    return value;
  }

  private expectPunct(value: string): void {
    const token = this.lexer.next();
    if (!isPunct(token, value)) {
      throw new Error(`expected "${value}", got ${describeToken(token)}`);
    }
  }

  private parseValue(depth: number): unknown {
    if (depth > MAX_LITERAL_DEPTH) throw new Error("literal nesting too deep");
    const token = this.lexer.peek(0);

    if (isPunct(token, "{")) {
      this.lexer.next();
      return this.parseObject(depth + 1);
    }
    if (isPunct(token, "[")) {
      this.lexer.next();
      return this.parseArray(depth + 1);
    }
    if (isPunct(token, "(")) {
      this.lexer.next();
      const value = this.parseValue(depth + 1);
      this.expectPunct(")");
      return this.parseMemberSuffix(value, depth);
    }
    if (isPunct(token, "!")) {
      this.lexer.next();
      return !this.parseValue(depth);
    }
    if (isPunct(token, "-") || isPunct(token, "+")) {
      this.lexer.next();
      const value = this.parseValue(depth);
      if (typeof value !== "number") throw new Error("unary sign applied to a non-number");
      return token.value === "-" ? -value : value;
    }
    if (token.kind === "string") {
      this.lexer.next();
      return token.value;
    }
    if (token.kind === "number") {
      this.lexer.next();
      return Number(token.value);
    }
    if (token.kind === "identifier") {
      this.lexer.next();
      const name = token.value;
      if (name === "true") return true;
      if (name === "false") return false;
      if (name === "null") return null;
      if (name === "undefined") return undefined;
      if (name === "void") {
        this.parseValue(depth);
        return undefined;
      }
      if (
        name === "function" ||
        name === "class" ||
        name === "async" ||
        name === "new" ||
        name === "typeof" ||
        name === "await" ||
        name === "yield" ||
        name === "delete"
      ) {
        throw new Error(`unexpected token ${describeToken(token)}`);
      }
      if (!Object.prototype.hasOwnProperty.call(this.bindings, name)) {
        throw new Error(`${name} is not defined`);
      }
      return this.parseMemberSuffix(this.bindings[name], depth);
    }
    throw new Error(`unexpected token ${describeToken(token)}`);
  }

  private parseMemberSuffix(initial: unknown, depth: number): unknown {
    let value = initial;
    for (;;) {
      const token = this.lexer.peek(0);
      if (isPunct(token, ".")) {
        this.lexer.next();
        const prop = this.lexer.next();
        if (prop.kind !== "identifier") {
          throw new Error(`expected property name after "."`);
        }
        if (value === null || value === undefined) {
          throw new Error(`cannot read property "${prop.value}" of ${String(value)}`);
        }
        value = (value as Record<string, unknown>)[prop.value];
        continue;
      }
      if (isPunct(token, "[")) {
        this.lexer.next();
        const keyValue = this.parseValue(depth + 1);
        this.expectPunct("]");
        if (value === null || value === undefined) {
          throw new Error(`cannot read property ${JSON.stringify(keyValue)} of ${String(value)}`);
        }
        const key = typeof keyValue === "number" ? keyValue : String(keyValue);
        value = (value as Record<string | number, unknown>)[key];
        continue;
      }
      return value;
    }
  }

  private parseArray(depth: number): unknown[] {
    const out: unknown[] = [];
    for (;;) {
      const token = this.lexer.peek(0);
      if (token.kind === "eof") throw new Error("unterminated array literal");
      if (isPunct(token, "]")) {
        this.lexer.next();
        return out;
      }
      if (isPunct(token, "...")) {
        this.lexer.next();
        const spread = this.parseValue(depth);
        if (Array.isArray(spread)) out.push(...spread);
        else if (typeof spread === "string") out.push(...spread);
        else throw new Error("unsupported spread value in array literal");
      } else if (isPunct(token, ",")) {
        this.lexer.next();
        out.push(undefined);
        continue;
      } else {
        out.push(this.parseValue(depth));
      }
      this.consumeSeparator("]");
    }
  }

  private parseObject(depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (;;) {
      const token = this.lexer.peek(0);
      if (token.kind === "eof") throw new Error("unterminated object literal");
      if (isPunct(token, "}")) {
        this.lexer.next();
        return out;
      }
      if (isPunct(token, "...")) {
        this.lexer.next();
        const spread = this.parseValue(depth);
        if (spread !== null && spread !== undefined) {
          if (typeof spread !== "object" || Array.isArray(spread)) {
            throw new Error("unsupported spread value in object literal");
          }
          for (const [key, value] of Object.entries(spread as Record<string, unknown>)) {
            out[key] = value;
          }
        }
        this.consumeSeparator("}");
        continue;
      }

      // Accessors and generator/async methods carry executable bodies; skip
      // them without running anything. `get` / `set` remain ordinary keys when
      // followed by `:` or a separator.
      if (this.looksLikeAccessor()) {
        this.lexer.next(); // get/set
        this.lexer.next(); // accessor name
        this.skipMethodTail();
        this.consumeSeparator("}");
        continue;
      }
      if (this.looksLikeMethod()) {
        this.skipMethodTail();
        this.consumeSeparator("}");
        continue;
      }

      const keyToken = this.lexer.peek(0);
      let key: string;
      let keyIsIdentifier = false;
      if (isPunct(keyToken, "[")) {
        this.lexer.next();
        const computed = this.parseValue(depth);
        this.expectPunct("]");
        key = typeof computed === "number" ? String(computed) : String(computed);
        if (this.lexer.peek(0).kind === "punct" && isPunct(this.lexer.peek(0), "(")) {
          this.skipMethodTail();
          this.consumeSeparator("}");
          continue;
        }
        this.expectPunct(":");
        out[key] = this.parseValue(depth);
      } else if (isPropertyKeyToken(keyToken)) {
        this.lexer.next();
        key = keyToken.kind === "number" ? String(Number(keyToken.value)) : keyToken.value;
        keyIsIdentifier = keyToken.kind === "identifier";
        if (isPunct(this.lexer.peek(0), ":")) {
          this.lexer.next();
          out[key] = this.parseValue(depth);
        } else if (isPunct(this.lexer.peek(0), "(")) {
          this.skipMethodTail();
        } else if (keyIsIdentifier) {
          if (!Object.prototype.hasOwnProperty.call(this.bindings, key)) {
            throw new Error(`${key} is not defined`);
          }
          out[key] = this.bindings[key];
        } else {
          throw new Error(`expected ":" after property key ${JSON.stringify(key)}`);
        }
      } else {
        throw new Error(`expected property key, got ${describeToken(keyToken)}`);
      }
      this.consumeSeparator("}");
    }
  }

  private looksLikeAccessor(): boolean {
    const first = this.lexer.peek(0);
    if (first.kind !== "identifier" || (first.value !== "get" && first.value !== "set"))
      return false;
    const second = this.lexer.peek(1);
    if (!isPropertyKeyToken(second)) return false;
    return isPunct(this.lexer.peek(2), "(");
  }

  private looksLikeMethod(): boolean {
    const first = this.lexer.peek(0);
    // Shorthand method: `foo() {}` or `*foo() {}` or `async foo() {}`.
    if (first.kind === "identifier" && first.value === "async") {
      const second = this.lexer.peek(1);
      if (isPropertyKeyToken(second) && isPunct(this.lexer.peek(2), "(")) return true;
      const star = this.lexer.peek(1);
      if (
        isPunct(star, "*") &&
        isPropertyKeyToken(this.lexer.peek(2)) &&
        isPunct(this.lexer.peek(3), "(")
      ) {
        return true;
      }
    }
    if (
      isPunct(first, "*") &&
      isPropertyKeyToken(this.lexer.peek(1)) &&
      isPunct(this.lexer.peek(2), "(")
    ) {
      return true;
    }
    return isPropertyKeyToken(first) && isPunct(this.lexer.peek(1), "(");
  }

  private skipMethodTail(): void {
    const first = this.lexer.peek(0);
    if (first.kind === "identifier" && first.value === "async") this.lexer.next();
    if (isPunct(this.lexer.peek(0), "*")) this.lexer.next();
    if (isPropertyKeyToken(this.lexer.peek(0))) this.lexer.next();
    this.expectPunct("(");
    this.skipBalanced("(", ")");
    this.expectPunct("{");
    this.skipBalanced("{", "}");
  }

  private skipBalanced(open: string, close: string): void {
    let depth = 1;
    for (;;) {
      const token = this.lexer.next();
      if (token.kind === "eof") throw new Error("unterminated method body");
      if (token.kind !== "punct") continue;
      if (token.value === open) depth++;
      else if (token.value === close) {
        depth--;
        if (depth === 0) return;
      }
    }
  }

  private consumeSeparator(closing: string): void {
    const token = this.lexer.peek(0);
    if (isPunct(token, ",")) {
      this.lexer.next();
      return;
    }
    if (isPunct(token, closing)) return;
    throw new Error(`expected "," or "${closing}", got ${describeToken(token)}`);
  }
}

/** Parse one JS literal expression from source using the supplied bindings. */
export function parseLiteralValue(source: string, bindings: LiteralBindings = {}): unknown {
  const lexer = new LiteralLexer(source);
  return new LiteralParser(lexer, bindings).parse();
}
