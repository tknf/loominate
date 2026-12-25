import { PARSE_LIMITS } from "./limits.ts";
import type { Diagnostic, Expr, Literal, Loc } from "./ast.ts";
import { readString, skipSpace } from "./source.ts";

export type ExprResult =
  | { readonly ok: true; readonly expr: Expr; readonly end: number }
  | { readonly ok: false; readonly diagnostic: Diagnostic; readonly end: number };

const isStart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z_]/.test(c);
const isPart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_]/.test(c);
const KEYWORDS = new Set(["and", "or", "not", "true", "false", "null", "if", "then", "else"]);

class ExprError extends Error {
  readonly offset: number;
  constructor(offset: number, message: string) {
    super(message);
    this.offset = offset;
  }
}

/**
 * Parse one expression from `source` starting at `start`.
 * Does not consume trailing whitespace; stops before characters that cannot continue an expression
 * (such as `}`, `{`, `)`, or newline).
 */
export const parseExpr = (
  source: string,
  start: number,
  locate: (offset: number) => Loc,
): ExprResult => {
  let pos = start;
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

  /** Parse a literal filter argument. */
  const parseLiteral = (): Literal => {
    const expr = parsePrimary();
    if (expr.kind !== "literal") throw new ExprError(pos, "filter arguments must be literals");
    return expr.value;
  };

  const parsePrimary = (): Expr => {
    count();
    skipSpaces();
    const begin = pos;
    const loc = locate(begin);
    const c = source[pos];
    if (c === '"') {
      const string = readString(source, pos, false);
      if (string === undefined) throw new ExprError(begin, "unclosed string");
      pos = string.end;
      return { kind: "literal", value: string.value, loc };
    }
    if (c === "-" || (c !== undefined && /[0-9]/.test(c))) {
      return { kind: "literal", value: parseNumber(), loc };
    }
    if (c === "(") {
      pos++;
      parens++;
      const inner = parseExpression();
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
    const word = peekWord();
    if (word?.word === "not") {
      count();
      const loc = locate(pos);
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
      const loc = locate(pos);
      pos = word.next;
      const args: Literal[] = [];
      if (source[pos] === "(") {
        pos++;
        if (peekSymbol(")") === undefined) {
          for (;;) {
            args.push(parseLiteral());
            const comma = peekSymbol(",");
            if (comma === undefined) break;
            pos = comma;
          }
        }
        const close = peekSymbol(")");
        if (close === undefined) throw new ExprError(pos, "missing `)`");
        pos = close;
      }
      input = { kind: "filter", input, name: word.word, args, loc };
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

  const parseExpression = (): Expr => (peekWord()?.word === "if" ? parseConditional() : parseOr());

  try {
    const expr = parseExpression();
    return { ok: true, expr, end: pos };
  } catch (error) {
    if (error instanceof ExprError) {
      return {
        ok: false,
        diagnostic: {
          code: "syntax/expression",
          message: error.message,
          loc: locate(error.offset),
        },
        end: error.offset,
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
