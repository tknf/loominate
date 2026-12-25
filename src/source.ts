import type { Loc } from "./ast.ts";

/**
 * Create a function that converts a character offset to line and column numbers. Positions of a
 * shared source carry its name in `file`.
 */
export const createLocator = (source: string, file?: string): ((offset: number) => Loc) => {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") lineStarts.push(i + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const start = lineStarts[mid] ?? 0;
      if (start <= offset) low = mid;
      else high = mid - 1;
    }
    const loc = { line: low + 1, column: offset - (lineStarts[low] ?? 0) + 1 };
    return file === undefined ? loc : { ...loc, file };
  };
};

export const isIdentStart = (c: string | undefined): boolean =>
  c !== undefined && /[A-Za-z_]/.test(c);

export const isIdentPart = (c: string | undefined): boolean =>
  c !== undefined && /[A-Za-z0-9_-]/.test(c);

/**
 * Returns the offset after the spaces, tabs, and `// ...` comments at `pos`. A comment runs to the
 * end of its line. Newlines are skipped only when `multiline` is true.
 */
export const skipSpace = (source: string, pos: number, multiline: boolean): number => {
  let p = pos;
  for (;;) {
    const c = source[p];
    if (c === " " || c === "\t" || (multiline && (c === "\n" || c === "\r"))) p++;
    else if (c === "/" && source[p + 1] === "/") p = lineEnd(source, p);
    else return p;
  }
};

/** Returns the offset of the newline that ends the line of `pos`, or the end of the source. */
export const lineEnd = (source: string, pos: number): number => {
  const end = source.indexOf("\n", pos);
  return end === -1 ? source.length : end;
};

/** Returns whether a backslash followed by `c` is an escape (`\"`, `\\`, or `\{`). */
export const isEscaped = (c: string | undefined): boolean => c === '"' || c === "\\" || c === "{";

/** Three quotes open and close a raw string: its text is taken as written. */
export const RAW_QUOTE = '"""';

/**
 * Reads a raw string whose opening `"""` is at `start`. The text runs to the next `"""`, with no
 * escapes and no embedded values. Returns `undefined` if the string is not closed, or if
 * `multiline` is false and it spans lines. `end` is the offset after the closing `"""`.
 */
export const readRawString = (
  source: string,
  start: number,
  multiline: boolean,
): { readonly value: string; readonly end: number } | undefined => {
  const from = start + RAW_QUOTE.length;
  const close = source.indexOf(RAW_QUOTE, from);
  if (close === -1) return undefined;
  const value = source.slice(from, close);
  if (!multiline && value.includes("\n")) return undefined;
  return { value, end: close + RAW_QUOTE.length };
};

/**
 * Reads a string whose opening `"` is at `start`, without embedded values. `\"`, `\\`, and `\{`
 * stand for `"`, `\`, and `{`; any other backslash is kept. Returns `undefined` if the string is
 * not closed, or if `multiline` is false and a newline comes first. `end` is the offset after the
 * closing `"`, and `brace` is true when the string has a `{` written without a backslash. A raw
 * string (`"""..."""`) is read as written.
 */
export const readString = (
  source: string,
  start: number,
  multiline: boolean,
): { readonly value: string; readonly end: number; readonly brace: boolean } | undefined => {
  if (source.startsWith(RAW_QUOTE, start)) {
    const raw = readRawString(source, start, multiline);
    return raw === undefined ? undefined : { ...raw, brace: false };
  }
  let value = "";
  let brace = false;
  let from = start + 1;
  for (let p = from; p < source.length; p++) {
    const c = source[p];
    if (c === '"') return { value: value + source.slice(from, p), end: p + 1, brace };
    if (c === "\n" && !multiline) return undefined;
    if (c === "{") brace = true;
    if (c === "\\" && isEscaped(source[p + 1])) {
      value += source.slice(from, p);
      from = p + 1;
      p++;
    }
  }
  return undefined;
};
