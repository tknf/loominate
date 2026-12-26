import { isEscaped, RAW_QUOTE } from "./source.ts";

/**
 * Lexical context at a template position: code, `// ...` comment, string, embedded expression
 * (`{ }`), or string inside an embedded expression.
 */
export type ScanContext = "code" | "comment" | "string" | "embed" | "inner-string";

export type Bracket = { readonly open: "{" | "("; readonly offset: number };

/** State of the scanner at a position. */
export type ScanState = {
  readonly context: ScanContext;
  /** The open brackets of the code around the position, outermost first, with their offsets. */
  readonly brackets: readonly Bracket[];
};

/**
 * Internal linear-time line scanner that reports line start offset, context, and bracket depth
 * without copying the bracket stack on every line.
 */
export const scanLines = (
  source: string,
  end: number,
  onLine?: (offset: number, context: ScanContext, depth: number) => void,
  onStateLine?: (offset: number, state: ScanState) => void,
): ScanState => {
  let context: ScanContext = "code";
  /** True inside a raw string (`"""..."""`), which only its closing quotes end. */
  let raw = false;
  const brackets: Bracket[] = [];
  onLine?.(0, context, brackets.length);
  onStateLine?.(0, { context, brackets: [...brackets] });
  for (let p = 0; p < end; p++) {
    const c = source[p];
    if (c === "\n") {
      if (context === "comment") context = "code";
      onLine?.(p + 1, context, brackets.length);
      onStateLine?.(p + 1, { context, brackets: [...brackets] });
      continue;
    }
    switch (context) {
      case "comment":
        break;
      case "code":
        if (c === '"') {
          context = "string";
          raw = source.startsWith(RAW_QUOTE, p);
          if (raw) p += RAW_QUOTE.length - 1;
        } else if (c === "/" && source[p + 1] === "/") context = "comment";
        else if (c === "{" || c === "(") brackets.push({ open: c, offset: p });
        else if (c === "}" || c === ")") brackets.pop();
        break;
      case "string":
        if (raw) {
          if (source.startsWith(RAW_QUOTE, p)) {
            context = "code";
            raw = false;
            p += RAW_QUOTE.length - 1;
          }
        } else if (c === "\\" && isEscaped(source[p + 1])) p++;
        else if (c === '"') context = "code";
        else if (c === "{") context = "embed";
        break;
      case "embed":
        if (c === '"') {
          context = "inner-string";
          raw = source.startsWith(RAW_QUOTE, p);
          if (raw) p += RAW_QUOTE.length - 1;
        } else if (c === "}") context = "string";
        break;
      case "inner-string":
        if (raw) {
          if (source.startsWith(RAW_QUOTE, p)) {
            context = "embed";
            raw = false;
            p += RAW_QUOTE.length - 1;
          }
        } else if (c === "\\" && isEscaped(source[p + 1])) p++;
        else if (c === '"') context = "embed";
        break;
    }
  }
  return { context, brackets: [...brackets] };
};

/**
 * Scans a template from the start and calls `onLine` at the start of every line with the state
 * there. Returns the state at `end`. The scanner only distinguishes code, comments, and strings,
 * so it works on a template that does not parse yet.
 */
export const scan = (
  source: string,
  end: number = source.length,
  onLine?: (offset: number, state: ScanState) => void,
): ScanState => scanLines(source, end, undefined, onLine);
