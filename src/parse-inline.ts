import type { Attr, Diagnostic, Loc } from "./ast.ts";
import { parseExpr } from "./expr.ts";
import { isIdentPart, isIdentStart } from "./source.ts";

/** Parsed element head (`tag.class(attrs)`) shared by indent and brace syntax. */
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
  if (source[p] === "(") {
    p++;
    for (;;) {
      while (source[p] === " " || source[p] === ",") p++;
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
        const close = source.indexOf(")", p);
        p = close === -1 ? source.length : close + 1;
        break;
      }
      const begin = p;
      while (isIdentPart(source[p])) p++;
      const name = source.slice(begin, p);
      const loc = locate(begin);
      if (source[p] !== "=") {
        attrs.push({ name, value: { kind: "static", value: "", bare: true }, loc });
        continue;
      }
      p++;
      if (source[p] === '"') {
        const close = source.indexOf('"', p + 1);
        if (close === -1) {
          diagnostics.push({
            code: "syntax/unclosed-string",
            message: `unclosed quote in attribute \`${name}\``,
            loc,
          });
          p = source.length;
          break;
        }
        attrs.push({ name, value: { kind: "static", value: source.slice(p + 1, close) }, loc });
        p = close + 1;
        continue;
      }
      const result = parseExpr(source, p, locate);
      if (!result.ok) {
        diagnostics.push(result.diagnostic);
        const close = source.indexOf(")", p);
        p = close === -1 ? source.length : close + 1;
        break;
      }
      attrs.push({ name, value: { kind: "expr", expr: result.expr }, loc });
      p = result.end;
    }
  }
  return { tag, attrs, end: p };
};
