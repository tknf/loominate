import type { Attr, AttrValue, Diagnostic, Loc } from "./ast.ts";
import { parseExpr, parseString, plainText, stringExpr } from "./expr.ts";
import { isIdentPart, isIdentStart, lineEnd } from "./source.ts";

/** Parsed element head (`tag.class(attrs)`). */
export type ElementHead = {
  readonly tag: string;
  readonly attrs: Attr[];
  readonly end: number;
};

/**
 * Parse an element head starting at `pos`. Defaults the tag to `div` when omitted before `.class`.
 * Returns `undefined` if `pos` does not start an element head.
 */
export const parseElementHead = (
  source: string,
  pos: number,
  locate: (offset: number) => Loc,
  diagnostics: Diagnostic[],
): ElementHead | undefined => {
  let p = pos;
  let tag = "div";
  if (isIdentStart(source[p])) {
    const begin = p;
    while (isIdentPart(source[p])) p++;
    tag = source.slice(begin, p);
  } else if (source[p] !== "." || !isIdentStart(source[p + 1])) {
    // A lone `.` does not start a class selector element.
    return undefined;
  }
  const classes: string[] = [];
  while (source[p] === "." && isIdentStart(source[p + 1])) {
    const begin = ++p;
    while (isIdentPart(source[p])) p++;
    classes.push(source.slice(begin, p));
  }
  const attrs: Attr[] = [];
  if (classes.length > 0) {
    attrs.push({
      name: "class",
      value: { kind: "static", value: classes.join(" ") },
      loc: locate(pos),
    });
  }
  /** Returns the offset after whitespace, `// ...` comments, and, when `commas` is true, commas. */
  const skip = (from: number, commas: boolean): number => {
    let q = from;
    for (;;) {
      const c = source[q];
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || (commas && c === ",")) q++;
      else if (c === "/" && source[q + 1] === "/") q = lineEnd(source, q);
      else return q;
    }
  };
  /** Reads an optional `if cond` after an attribute and adds the attribute. Returns false on an error. */
  const add = (name: string, value: AttrValue, loc: Loc): boolean => {
    const q = skip(p, false);
    if (!(source.startsWith("if", q) && /[\s(]/.test(source[q + 2] ?? ""))) {
      attrs.push({ name, value, loc });
      return true;
    }
    const result = parseExpr(source, q + 2, locate);
    if (!result.ok) {
      diagnostics.push(result.diagnostic);
      return false;
    }
    attrs.push({ name, value, when: result.expr, loc });
    p = result.end;
    return true;
  };
  /** Skips to the end of the attribute list after an error. */
  const recover = (): void => {
    const close = source.indexOf(")", p);
    p = close === -1 ? source.length : close + 1;
  };
  if (source[p] === "(") {
    p++;
    for (;;) {
      p = skip(p, true);
      if (source[p] === ")") {
        p++;
        break;
      }
      if (!isIdentStart(source[p])) {
        diagnostics.push({
          code: "syntax/attribute",
          message: "expected an attribute name",
          loc: locate(p),
        });
        recover();
        break;
      }
      const begin = p;
      while (isIdentPart(source[p])) p++;
      const name = source.slice(begin, p);
      const loc = locate(begin);
      if (source[p] !== "=") {
        if (add(name, { kind: "static", value: "", bare: true }, loc)) continue;
        recover();
        break;
      }
      p++;
      if (source[p] === '"') {
        const string = parseString(source, p, true, locate);
        if (!string.ok) {
          diagnostics.push(
            string.message === undefined
              ? {
                  code: "syntax/unclosed-string",
                  message: `unclosed quote in attribute \`${name}\``,
                  loc,
                }
              : {
                  code: "syntax/embed",
                  message: string.message,
                  loc: locate(string.offset),
                  ...(string.fix === undefined ? {} : { fix: string.fix }),
                },
          );
          p = string.end;
          if (string.message === undefined) break;
          recover();
          break;
        }
        // A string followed by a filter, such as `title="nav.home" | t`, is an expression.
        let afterString = string.end;
        while (source[afterString] === " " || source[afterString] === "\t") afterString++;
        const hasPipe = source[afterString] === "|" && source[afterString + 1] !== "|";
        if (!hasPipe) {
          const written = source.slice(p + 2, string.end - 2).trim();
          const quote = p;
          p = string.end;
          const text = plainText(string.parts);
          const [only] = string.parts;
          if (string.parts.length === 1 && only !== undefined && typeof only !== "string") {
            // A value alone needs no quotes; quotes are for text around embedded values.
            diagnostics.push({
              code: "syntax/quoted-expression",
              message: `write \`${name}=${written}\` without quotes and braces; quotes are for text with embedded values, like \`${name}="item-{id}"\``,
              loc,
              // An inline `if` as a whole value is written in parentheses.
              fix: {
                start: quote,
                end: string.end,
                text: /^if[\s(]/.test(written) ? `(${written})` : written,
              },
            });
          }
          const value: AttrValue =
            text === undefined
              ? { kind: "expr", expr: stringExpr(string.parts, loc) }
              : { kind: "static", value: text };
          if (add(name, value, loc)) continue;
          recover();
          break;
        }
        const initialExpr = stringExpr(string.parts, locate(p));
        const initial = {
          expr:
            string.raw === true && initialExpr.kind === "literal"
              ? { ...initialExpr, raw: true as const }
              : initialExpr,
          end: string.end,
        };
        const result = parseExpr(source, p, locate, false, initial);
        if (!result.ok) {
          diagnostics.push(result.diagnostic);
          recover();
          break;
        }
        p = result.end;
        if (add(name, { kind: "expr", expr: result.expr }, loc)) continue;
        recover();
        break;
      }
      const result = parseExpr(source, p, locate);
      if (!result.ok) {
        diagnostics.push(result.diagnostic);
        recover();
        break;
      }
      p = result.end;
      if (add(name, { kind: "expr", expr: result.expr }, loc)) continue;
      recover();
      break;
    }
  }
  return { tag, attrs, end: p };
};
