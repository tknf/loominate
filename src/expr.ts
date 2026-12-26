import { PARSE_LIMITS } from "./limits.ts";
import type { ArgSpan, Diagnostic, Expr, Fix, Literal, Loc, NamedValue } from "./ast.ts";
import { ARITHMETIC, PLUS } from "./hints.ts";
import { isEscaped, RAW_QUOTE, readRawString, readString, skipSpace } from "./source.ts";

export type ExprResult =
  | { readonly ok: true; readonly expr: Expr; readonly end: number }
  | { readonly ok: false; readonly diagnostic: Diagnostic; readonly end: number };

const isStart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z_]/.test(c);
const isPart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_]/.test(c);
const isBlank = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
const KEYWORDS = new Set(["and", "or", "not", "true", "false", "null", "if", "then", "else"]);

class ExprError extends Error {
  readonly offset: number;
  readonly code: string;
  /** Offset where callers can resume parsing. */
  readonly end: number;
  readonly fix: Fix | undefined;
  constructor(
    offset: number,
    message: string,
    code = "syntax/expression",
    end = offset,
    fix?: Fix,
  ) {
    super(message);
    this.offset = offset;
    this.code = code;
    this.end = end;
    this.fix = fix;
  }
}

/** The parts of a string: text and embedded values in written order. A plain string has one part. */
export type StringParts = readonly (string | Expr)[];

export type StringResult =
  | {
      readonly ok: true;
      readonly parts: StringParts;
      readonly end: number;
      /** True for a raw string. */
      readonly raw?: true;
    }
  /** `message` is undefined when the string is unclosed. `end` is where callers can resume parsing. */
  | {
      readonly ok: false;
      readonly message: string | undefined;
      readonly offset: number;
      readonly end: number;
      /** Unambiguous auto-fix for a problem in an embedded value, if one exists. */
      readonly fix?: Fix;
    };

export const SINGLE_QUOTES = 'strings are written with double quotes, like `"text"`';

/**
 * Reads a single-quoted string starting at `start` and returns its closing quote offset, plus an
 * auto-fix when double quotes preserve the exact text.
 */
export const singleQuotedAt = (
  source: string,
  start: number,
): { readonly end: number; readonly fix?: Fix } | undefined => {
  const match = /^'([^'\n]*)'/.exec(source.slice(start, start + 4096));
  if (match === null) return undefined;
  const end = start + match[0].length - 1;
  const text = match[1] ?? "";
  // A double quote, a backslash, or a brace would be read differently in double quotes.
  return /["\\{]/.test(text) ? { end } : { end, fix: { start, end: end + 1, text: `"${text}"` } };
};

const EMBED_HINT = "`{value}` embeds a value in a string; write `\\{` for a literal `{`";

/**
 * Reads a string whose opening `"` is at `start`. `{expr}` embeds the value of an expression,
 * and `\"`, `\\`, and `\{` stand for `"`, `\`, and `{`. A string inside an embedded expression
 * cannot embed again, so the nesting of strings is bounded. A raw string (`"""..."""`) is text as
 * written: it has no escapes and embeds nothing.
 */
export const parseString = (
  source: string,
  start: number,
  multiline: boolean,
  locate: (offset: number) => Loc,
): StringResult => {
  if (source.startsWith(RAW_QUOTE, start)) {
    const raw = readRawString(source, start, multiline);
    return raw === undefined
      ? { ok: false, message: undefined, offset: start, end: source.length }
      : { ok: true, parts: [raw.value], end: raw.end, raw: true };
  }
  const parts: (string | Expr)[] = [];
  let text = "";
  let p = start + 1;
  for (;;) {
    const c = source[p];
    if (c === undefined || (c === "\n" && !multiline)) {
      return { ok: false, message: undefined, offset: start, end: source.length };
    }
    if (c === '"') {
      if (text !== "" || parts.length === 0) parts.push(text);
      return { ok: true, parts, end: p + 1 };
    }
    if (c === "\\" && isEscaped(source[p + 1])) {
      text += source[p + 1] ?? "";
      p += 2;
      continue;
    }
    if (c !== "{") {
      text += c;
      p++;
      continue;
    }
    const result = parseExpr(source, p + 1, locate, true);
    let close = result.end;
    while (source[close] === " " || source[close] === "\t") close++;
    if (!result.ok || source[close] !== "}") {
      // An unclosed string swallows the braces of the template, so report the missing quote.
      const whole = readString(source, start, multiline);
      if (whole === undefined) {
        return { ok: false, message: undefined, offset: start, end: source.length };
      }
      const reason = result.ok ? "missing `}` after the value" : result.diagnostic.message;
      return {
        ok: false,
        message: `${reason}; ${EMBED_HINT}`,
        offset: p,
        end: whole.end,
        ...(result.ok || result.diagnostic.fix === undefined ? {} : { fix: result.diagnostic.fix }),
      };
    }
    if (text !== "") parts.push(text);
    text = "";
    parts.push(result.expr);
    p = close + 1;
  }
};

/** Returns the text of a string without embedded values, or `undefined` if it embeds a value. */
export const plainText = (parts: StringParts): string | undefined => {
  const [only] = parts;
  return parts.length === 1 && typeof only === "string" ? only : undefined;
};

/** Converts the parts of a string to a literal or, with embedded values, a `concat` expression. */
export const stringExpr = (parts: StringParts, loc: Loc): Expr => {
  const plain = plainText(parts);
  if (plain !== undefined) return { kind: "literal", value: plain, loc };
  return {
    kind: "concat",
    parts: parts.map((part) =>
      typeof part === "string" ? { kind: "literal", value: part, loc } : part,
    ),
    loc,
  };
};

/**
 * Parse one expression from `source` starting at `start`.
 * Does not consume trailing whitespace; stops before characters that cannot continue an expression
 * (such as `}`, `{`, `)`, or newline). `embedded` is true for an expression inside `{ }` in a
 * string, where a string cannot embed another value.
 */
export const parseExpr = (
  source: string,
  start: number,
  locate: (offset: number) => Loc,
  embedded = false,
  initial?: { readonly expr: Expr; readonly end: number },
): ExprResult => {
  let pos = start;
  let initialPrimary = initial;
  let nodes = 0;
  /** Number of open parentheses. Inside parentheses, an expression may span lines. */
  let parens = 0;
  /** Returns the offset after spaces and, inside parentheses, after newlines and comments. */
  const skip = (from: number): number =>
    parens > 0 ? skipSpace(source, from, true) : skipBlanks(from);
  /** Outside parentheses a comment ends the expression, so only spaces and tabs are skipped. */
  const skipBlanks = (from: number): number => {
    let p = from;
    while (source[p] === " " || source[p] === "\t") p++;
    return p;
  };
  /** Count values, `not`, and filters in an expression and abort when the limit is exceeded. */
  const count = (): void => {
    nodes += 1;
    if (nodes > PARSE_LIMITS.exprNodes) {
      throw new ExprError(
        pos,
        `a single expression can contain at most ${PARSE_LIMITS.exprNodes} values, \`not\` operators, and filters`,
      );
    }
  };

  const skipSpaces = (): void => {
    pos = skip(pos);
  };

  /** Peek the next word after whitespace without advancing `pos`. Returns `undefined` if none. */
  const peekWord = (): { word: string; next: number } | undefined => {
    let p = skip(pos);
    if (!isStart(source[p])) return undefined;
    const begin = p;
    while (isPart(source[p])) p++;
    return { word: source.slice(begin, p), next: p };
  };

  const peekSymbol = (symbol: string): number | undefined => {
    const p = skip(pos);
    return source.startsWith(symbol, p) ? p + symbol.length : undefined;
  };

  /** Parse an integer or decimal number. Does not treat `..` in `1..5` as a decimal point. */
  const parseNumber = (): number => {
    const begin = pos;
    if (source[pos] === "-") pos++;
    if (!/[0-9]/.test(source[pos] ?? "")) throw new ExprError(begin, "expected a number");
    while (/[0-9]/.test(source[pos] ?? "")) pos++;
    if (source[pos] === "." && /[0-9]/.test(source[pos + 1] ?? "")) {
      pos++;
      while (/[0-9]/.test(source[pos] ?? "")) pos++;
    }
    const value = Number(source.slice(begin, pos));
    if (!Number.isFinite(value)) throw new ExprError(begin, "number is out of representable range");
    return value;
  };

  /** Peek `name=` of a named filter value. Returns the offset after `=`, or `undefined` if none. */
  const peekName = (): { word: string; next: number } | undefined => {
    const word = peekWord();
    if (word === undefined) return undefined;
    const p = skip(word.next);
    return source[p] === "=" && source[p + 1] !== "="
      ? { word: word.word, next: p + 1 }
      : undefined;
  };

  /** Parse a literal filter argument and its source span. */
  const parseLiteral = (filter: string): { readonly value: Literal; readonly span: ArgSpan } => {
    const argBegin = skip(pos);
    const expr = parsePrimary();
    if (expr.kind !== "literal") {
      throw new ExprError(
        argBegin,
        filter === "t"
          ? "arguments to `t` must be named, like `t(count=cart.count)`"
          : "filter arguments must be literals",
        undefined,
        pos,
      );
    }
    return {
      value: expr.value,
      span: {
        start: argBegin,
        end: pos,
        loc: expr.loc,
        ...(expr.raw === true ? { raw: true } : {}),
      },
    };
  };

  /**
   * Reports bracket indexing (`list[0]`) from other languages. A literal non-negative integer
   * converts to 1-based `nth` when no property or nested index follows.
   */
  const indexError = (list: string): ExprError => {
    const index = /^\[\s*(\d{1,9})\s*\]/.exec(source.slice(pos, pos + 16));
    const position = index === null ? undefined : Number(index[1]) + 1;
    // Resume parsing after the brackets and any chained property accesses.
    const rest = /^\[[^\]\n]*\]?[A-Za-z0-9_.[\]]*/.exec(source.slice(pos, pos + 256));
    const end = pos + (rest === null ? 1 : rest[0].length) - 1;
    if (index === null || position === undefined) {
      return new ExprError(
        pos,
        `\`[ ]\` indexing is not supported; use \`${list} | nth(1)\` with a 1-based literal integer`,
        undefined,
        end,
      );
    }
    const after = source[pos + index[0].length];
    if (after === "." || after === "[") {
      return new ExprError(
        pos,
        `\`[ ]\` indexing is not supported; bind the item with \`let item = ${list} | nth(${position})\` and guard it with \`if item { }\``,
        undefined,
        end,
      );
    }
    return new ExprError(
      pos,
      `write \`${list} | nth(${position})\` instead of \`${list}${index[0]}\`; positions are 1-based`,
      undefined,
      end,
      { start: pos, end: pos + index[0].length, text: ` | nth(${position})` },
    );
  };

  const parsePrimary = (): Expr => {
    count();
    if (initialPrimary !== undefined) {
      const pre = initialPrimary;
      initialPrimary = undefined;
      pos = pre.end;
      return pre.expr;
    }
    skipSpaces();
    const begin = pos;
    const loc = locate(begin);
    const c = source[pos];
    if (c === '"' && embedded) {
      const raw = source.startsWith(RAW_QUOTE, begin);
      const string = readString(source, pos, false);
      if (string === undefined) throw new ExprError(begin, "unclosed string");
      if (string.brace) {
        throw new ExprError(begin, "a string inside `{ }` cannot embed another value");
      }
      pos = string.end;
      return raw
        ? { kind: "literal", value: string.value, loc, raw: true }
        : { kind: "literal", value: string.value, loc };
    }
    if (c === '"') {
      const string = parseString(source, pos, false, locate);
      if (!string.ok) {
        if (string.message === undefined) throw new ExprError(begin, "unclosed string");
        throw new ExprError(
          string.offset,
          string.message,
          "syntax/embed",
          string.end - 1,
          string.fix,
        );
      }
      pos = string.end;
      // Each embedded value counts toward the size of the expression.
      for (let i = 1; i < string.parts.length; i++) count();
      const expr = stringExpr(string.parts, loc);
      return string.raw === true && expr.kind === "literal" ? { ...expr, raw: true } : expr;
    }
    if (c === "-" || (c !== undefined && /[0-9]/.test(c))) {
      return { kind: "literal", value: parseNumber(), loc };
    }
    if (c === "'") {
      const quoted = singleQuotedAt(source, begin);
      throw new ExprError(begin, SINGLE_QUOTES, undefined, quoted?.end ?? begin, quoted?.fix);
    }
    if (c === "!") {
      throw new ExprError(begin, "write `not value` instead of `!value`", undefined, begin, {
        start: begin,
        end: begin + 1,
        text: isBlank(source[begin + 1]) ? "not" : "not ",
      });
    }
    if (c === "$" && isStart(source[pos + 1])) {
      throw new ExprError(begin, "write names without `$`, like `title`", undefined, begin, {
        start: begin,
        end: begin + 1,
        text: "",
      });
    }
    if (c === "(") {
      pos++;
      parens++;
      const inner = parseExpression();
      rejectOperator();
      const close = peekSymbol(")");
      if (close === undefined) throw new ExprError(pos, "missing `)`");
      parens--;
      pos = close;
      return inner;
    }
    if (!isStart(c)) throw new ExprError(begin, "expected an expression");
    const segments: string[] = [];
    for (;;) {
      const segBegin = pos;
      if (!isStart(source[pos])) throw new ExprError(pos, "expected a property name after `.`");
      while (isPart(source[pos])) pos++;
      segments.push(source.slice(segBegin, pos));
      if (source[pos] === "." && isStart(source[pos + 1])) {
        pos++;
        continue;
      }
      break;
    }
    if (source[pos] === "[") throw indexError(segments.join("."));
    const first = segments[0];
    if (segments.length === 1 && first !== undefined && KEYWORDS.has(first)) {
      if (first === "true") return { kind: "literal", value: true, loc };
      if (first === "false") return { kind: "literal", value: false, loc };
      if (first === "null") return { kind: "literal", value: null, loc };
      if (first === "if") {
        throw new ExprError(
          begin,
          "wrap an inline `if` in parentheses here, like `(if cond then a else b)`",
        );
      }
      throw new ExprError(begin, `expected an expression before \`${first}\``);
    }
    return { kind: "path", segments, loc };
  };

  const parseUnary = (): Expr => {
    if (initialPrimary !== undefined) return parseCompare();
    const word = peekWord();
    if (word?.word === "not") {
      count();
      const loc = locate(skip(pos));
      pos = word.next;
      return { kind: "not", operand: parseUnary(), loc };
    }
    return parseCompare();
  };

  /** Parse `input | name(arg, ...)` from left to right. */
  const parsePipe = (): Expr => {
    let input = parsePrimary();
    for (;;) {
      const bar = peekSymbol("|");
      if (bar === undefined || source[bar] === "|") return input;
      pos = bar;
      const word = peekWord();
      if (word === undefined) throw new ExprError(pos, "expected a filter name after `|`");
      count();
      const loc = locate(skip(pos));
      pos = word.next;
      const args: Literal[] = [];
      const argSpans: ArgSpan[] = [];
      const named: NamedValue[] = [];
      if (source[pos] === "(") {
        pos++;
        parens++;
        if (peekSymbol(")") === undefined) {
          for (;;) {
            const name = peekName();
            if (name === undefined) {
              const literal = parseLiteral(word.word);
              args.push(literal.value);
              argSpans.push(literal.span);
            } else {
              const nameLoc = locate(skip(pos));
              pos = name.next;
              named.push({ name: name.word, value: parseExpression(), loc: nameLoc });
              rejectOperator();
            }
            const comma = peekSymbol(",");
            if (comma === undefined) break;
            pos = comma;
          }
        }
        const close = peekSymbol(")");
        if (close === undefined) throw new ExprError(pos, "missing `)`");
        parens--;
        pos = close;
      }
      input = {
        kind: "filter",
        input,
        name: word.word,
        args,
        ...(argSpans.length === 0 ? {} : { argSpans }),
        ...(named.length === 0 ? {} : { named }),
        loc,
      };
    }
  };

  /** Parse `left ?? right` (left-associative), returning `right` when `left` is null. */
  const parseCoalesce = (): Expr => {
    let left = parsePipe();
    for (;;) {
      const next = peekSymbol("??");
      if (next === undefined) return left;
      pos = next;
      left = { kind: "binary", op: "??", left, right: parsePipe(), loc: left.loc };
    }
  };

  const parseCompare = (): Expr => {
    const left = parseCoalesce();
    for (const op of ["==", "!=", "<=", ">=", "<", ">"] as const) {
      const next = peekSymbol(op);
      if (next !== undefined) {
        if ((op === "==" || op === "!=") && source[next] === "=") {
          throw new ExprError(next, `write \`${op}\` instead of \`${op}=\``, undefined, next, {
            start: next,
            end: next + 1,
            text: "",
          });
        }
        pos = next;
        return { kind: "binary", op, left, right: parseCoalesce(), loc: left.loc };
      }
    }
    return left;
  };

  const parseAnd = (): Expr => {
    let left = parseUnary();
    for (;;) {
      const word = peekWord();
      if (word?.word !== "and") return left;
      pos = word.next;
      left = { kind: "binary", op: "and", left, right: parseUnary(), loc: left.loc };
    }
  };

  const parseOr = (): Expr => {
    let left = parseAnd();
    for (;;) {
      const word = peekWord();
      if (word?.word !== "or") return left;
      pos = word.next;
      left = { kind: "binary", op: "or", left, right: parseAnd(), loc: left.loc };
    }
  };

  /** Parses `if test then a else if test then b else c`. `else` is optional. */
  const parseConditional = (): Expr => {
    count();
    skipSpaces();
    const loc = locate(pos);
    pos += 2;
    const test = parseOr();
    const then = peekWord();
    if (then?.word !== "then") {
      throw new ExprError(pos, "an inline `if` needs `then`, like `if cond then a else b`");
    }
    pos = then.next;
    const consequent = parseOr();
    const otherwise = peekWord();
    if (otherwise?.word !== "else")
      return { kind: "cond", test, consequent, alternate: undefined, loc };
    pos = otherwise.next;
    const alternate = peekWord()?.word === "if" ? parseConditional() : parseOr();
    return { kind: "cond", test, consequent, alternate, loc };
  };

  const parseExpression = (): Expr =>
    initialPrimary === undefined && peekWord()?.word === "if" ? parseConditional() : parseOr();

  /** Reports an operator from another language after an expression with its Loominate equivalent. */
  const rejectOperator = (): void => {
    const p = skip(pos);
    const c = source[p];
    const next = source[p + 1];
    if ((c === "&" && next === "&") || (c === "|" && next === "|")) {
      const word = c === "&" ? "and" : "or";
      // The word needs a space on each side; the operator did not.
      const text = `${isBlank(source[p - 1]) ? "" : " "}${word}${isBlank(source[p + 2]) ? "" : " "}`;
      throw new ExprError(p, `write \`${word}\` instead of \`${c}${c}\``, undefined, p, {
        start: p,
        end: p + 2,
        text,
      });
    }
    if (c === "?" && next !== "?") {
      throw new ExprError(p, "write `if cond then a else b` instead of `cond ? a : b`");
    }
    if (c === "+") throw new ExprError(p, PLUS);
    if (c === "-" || c === "*" || c === "%" || (c === "/" && next !== "/")) {
      throw new ExprError(p, ARITHMETIC);
    }
  };

  try {
    const expr = parseExpression();
    rejectOperator();
    return { ok: true, expr, end: pos };
  } catch (error) {
    if (error instanceof ExprError) {
      return {
        ok: false,
        diagnostic: {
          code: error.code,
          message: error.message,
          loc: locate(error.offset),
          ...(error.fix === undefined ? {} : { fix: error.fix }),
        },
        end: error.end,
      };
    }
    throw error;
  }
};

/** Flatten `a ?? b ?? c` left-to-right regardless of grouping. */
export const coalesceOperands = (expr: Expr): Expr[] =>
  expr.kind === "binary" && expr.op === "??"
    ? [...coalesceOperands(expr.left), ...coalesceOperands(expr.right)]
    : [expr];
