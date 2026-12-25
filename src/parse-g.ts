import type { BaseForm, Diagnostic, Expr, Loc, Node, ParseResult, StructType } from "./ast.ts";
import { parseExpr, parseString, plainText, stringExpr, type StringParts } from "./expr.ts";
import { parseElementHead } from "./parse-inline.ts";
import { PARSE_LIMITS } from "./limits.ts";
import { createLocator, lineEnd } from "./source.ts";

/** Maximum allowed recursion depth for components, matching the default nesting limit. */
const MAX_DEPTH = 32;

/**
 * Parses syntax G. Element children are enclosed in `{` and `}`, strings in `"`,
 * and value outputs are written as `=expr`.
 */
/** The structure nodes each base form accepts, besides element heads in the tree form. */
const STRUCTS: Readonly<Record<BaseForm, readonly StructType[]>> = {
  tree: [],
  data: ["object", "array"],
  table: ["row"],
  text: ["line"],
};

export const parseG = (source: string, base: BaseForm = "tree"): ParseResult => {
  const locate = createLocator(source);
  const diagnostics: Diagnostic[] = [];
  let pos = 0;
  /** Number of enclosing `let` values. Inside one, the data form's syntax applies. */
  let letDepth = 0;
  const form = (): BaseForm => (letDepth > 0 ? "data" : base);
  /** True when parsing aborted because nesting exceeded the limit. */
  let aborted = false;
  /** Reports an error and aborts parsing if nesting exceeds the limit. */
  const exceeds = (depth: number): boolean => {
    if (depth <= PARSE_LIMITS.nesting) return false;
    if (!aborted) {
      report(
        "limit/depth",
        `nesting and \`else if\` chains are limited to ${PARSE_LIMITS.nesting} levels`,
        pos,
      );
    }
    aborted = true;
    pos = source.length;
    return true;
  };
  const report = (code: string, message: string, offset: number): void => {
    diagnostics.push({ code, message, loc: locate(offset) });
  };
  /** Skips whitespace and `// ...` comments. */
  const skipWs = (): void => {
    for (;;) {
      while (/\s/.test(source[pos] ?? "")) pos++;
      if (!source.startsWith("//", pos)) return;
      pos = lineEnd(source, pos);
    }
  };
  /**
   * Reads the string at the current position. Reports an error and returns `undefined` if the
   * string is not closed or an embedded value is malformed.
   */
  const readText = (): StringParts | undefined => {
    const string = parseString(source, pos, true, locate);
    pos = string.end;
    if (string.ok) return string.parts;
    if (string.message === undefined) report("syntax/string", "unclosed string", string.offset);
    else report("syntax/embed", string.message, string.offset);
    return undefined;
  };
  /** A string as a node: text, or a value output when the string embeds values. */
  const textNode = (parts: StringParts, loc: Loc): Node => {
    const text = plainText(parts);
    return text === undefined
      ? { kind: "output", expr: stringExpr(parts, loc), loc }
      : { kind: "text", value: text, loc };
  };
  const wordAt = (word: string): boolean =>
    source.startsWith(word, pos) && /[\s({]/.test(source[pos + word.length] ?? "");

  /** Reads `{` and parses children up to `}`. Returns an empty array if `{` is missing. */
  const parseBraced = (owner: string, depth: number): Node[] => {
    skipWs();
    if (source[pos] !== "{") {
      report("syntax/brace", `missing \`{\` after ${owner}`, pos);
      return [];
    }
    if (exceeds(depth + 1)) return [];
    const open = pos;
    pos++;
    const children = parseItems(depth + 1);
    if (source[pos] === "}") pos++;
    else if (!aborted) report("structure/unclosed", `unclosed \`{\` for ${owner}`, open);
    return children;
  };

  /** Parses `if cond { } else if cond { } else { }`. `else if` is stored as an `if` inside `else`. */
  const parseIf = (depth: number): Extract<Node, { kind: "if" }> | undefined => {
    if (exceeds(depth)) return undefined;
    const loc = locate(pos);
    const result = parseExpr(source, pos + 2, locate);
    if (!result.ok) {
      diagnostics.push(result.diagnostic);
      pos = result.end + 1;
      return undefined;
    }
    pos = result.end;
    const consequent = parseBraced("if", depth);
    skipWs();
    let alternate: Node[] = [];
    if (wordAt("else")) {
      pos += 4;
      skipWs();
      if (wordAt("if")) {
        // Count `else if` chains toward nesting depth because they are parsed recursively.
        const nested = parseIf(depth + 1);
        alternate = nested === undefined ? [] : [{ ...nested, elseIf: true }];
      } else {
        alternate = parseBraced("else", depth);
      }
    }
    return { kind: "if", test: result.expr, consequent, alternate, loc };
  };

  /** Returns the structure keyword of the base form at the current position. */
  const structAt = (): StructType | undefined => STRUCTS[form()].find((type) => wordAt(type));

  /** Parses the value of an object member: `=expr`, `"string"`, `object { }`, or `array { }`. */
  const parseValue = (depth: number): Node | undefined => {
    skipWs();
    const loc = locate(pos);
    if (source[pos] === "=") {
      const result = parseExpr(source, pos + 1, locate);
      if (!result.ok) {
        diagnostics.push(result.diagnostic);
        pos = result.end + 1;
        return undefined;
      }
      pos = result.end;
      return { kind: "output", expr: result.expr, loc };
    }
    if (source[pos] === '"') {
      const parts = readText();
      return parts === undefined ? undefined : textNode(parts, loc);
    }
    const type = structAt();
    if (type === "object" || type === "array") {
      pos += type.length;
      return { kind: "struct", type, children: parseBraced(type, depth), loc };
    }
    report(
      "syntax/entry",
      'write the value of a member as `=expr`, `"string"`, `object { }`, or `array { }`',
      pos,
    );
    return undefined;
  };

  const parseItems = (depth: number): Node[] => {
    const nodes: Node[] = [];
    for (;;) {
      skipWs();
      const c = source[pos];
      if (c === undefined) return nodes;
      if (c === "}") {
        if (depth > 0) return nodes;
        report("structure/stray-close", "unexpected `}` without a matching `{`", pos);
        pos++;
        continue;
      }
      const begin = pos;
      const loc: Loc = locate(begin);
      if (c === '"') {
        const parts = readText();
        if (parts === undefined) continue;
        let p = pos;
        while (source[p] === " " || source[p] === "\t") p++;
        if (form() === "data" && source[p] === ":") {
          const key = plainText(parts);
          if (key === undefined) {
            report(
              "syntax/embed",
              "a key cannot embed a value; write `\\{` for a literal `{` in a key",
              begin,
            );
          }
          pos = p + 1;
          const entryValue = parseValue(depth);
          if (entryValue !== undefined)
            nodes.push({ kind: "entry", key: key ?? "", value: entryValue, loc });
          continue;
        }
        nodes.push(textNode(parts, loc));
      } else if (c === "=") {
        const result = parseExpr(source, pos + 1, locate);
        if (!result.ok) {
          diagnostics.push(result.diagnostic);
          pos = result.end + 1;
          continue;
        }
        nodes.push({ kind: "output", expr: result.expr, loc });
        pos = result.end;
      } else if (structAt() !== undefined) {
        const type = structAt();
        if (type === undefined) continue;
        pos += type.length;
        nodes.push({ kind: "struct", type, children: parseBraced(type, depth), loc });
      } else if (wordAt("let")) {
        const header = /let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=[ \t]*/y;
        header.lastIndex = pos;
        const match = header.exec(source);
        if (match === null || match[1] === undefined) {
          report("syntax/let", "expected `let name = value`", pos);
          pos += 3;
          continue;
        }
        pos += match[0].length;
        const name = match[1];
        letDepth++;
        const valueLoc = locate(pos);
        const type = structAt();
        let value: Extract<Node, { kind: "let" }>["value"] | undefined;
        if (type === "object" || type === "array") {
          pos += type.length;
          value = { kind: "struct", type, children: parseBraced(type, depth), loc: valueLoc };
        } else {
          const result = parseExpr(source, pos, locate);
          if (result.ok) {
            value = { kind: "output", expr: result.expr, loc: valueLoc };
            pos = result.end;
          } else {
            diagnostics.push(result.diagnostic);
            pos = result.end + 1;
          }
        }
        letDepth--;
        if (value !== undefined) nodes.push({ kind: "let", name, value, loc });
      } else if (wordAt("if")) {
        const node = parseIf(depth);
        if (node !== undefined) nodes.push(node);
      } else if (wordAt("else")) {
        report("structure/else", "`else` must immediately follow the closing `}` of an `if`", pos);
        pos += 4;
        parseBraced("else", depth);
      } else if (wordAt("each")) {
        const header = /each\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+/y;
        header.lastIndex = pos;
        const match = header.exec(source);
        if (match === null || match[1] === undefined) {
          report("syntax/block", "expected `each name in list { }`", pos);
          pos += 4;
          continue;
        }
        const listStart = pos + match[0].length;
        const rangePattern = /(-?\d+)\.\.(-?\d+)/y;
        rangePattern.lastIndex = listStart;
        const range = rangePattern.exec(source);
        let list: Expr;
        if (range !== null) {
          const from = Number(range[1]);
          const to = Number(range[2]);
          if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) {
            report("syntax/range", "range bounds must be safe integers", listStart);
          }
          list = {
            kind: "range",
            from,
            to,
            loc: locate(listStart),
          };
          pos = listStart + range[0].length;
        } else {
          const result = parseExpr(source, listStart, locate);
          if (!result.ok) {
            diagnostics.push(result.diagnostic);
            pos = result.end + 1;
            continue;
          }
          list = result.expr;
          pos = result.end;
        }
        const body = parseBraced("each", depth);
        skipWs();
        let alternate: Node[] = [];
        if (wordAt("else")) {
          pos += 4;
          alternate = parseBraced("else", depth);
        }
        nodes.push({ kind: "each", list, item: match[1], body, alternate, loc });
      } else if (wordAt("component")) {
        const header = /component\s+([A-Z][A-Za-z0-9]*)\s*(?:\(([^)]*)\))?(?:\s+depth\s+(\d+))?/y;
        header.lastIndex = pos;
        const match = header.exec(source);
        if (match === null || match[1] === undefined) {
          report("syntax/block", "expected `component Name(props) { }`", pos);
          pos += 9;
          continue;
        }
        if (depth !== 0) {
          report(
            "structure/component-position",
            "components must be defined at the top level of the template",
            pos,
          );
        }
        pos += match[0].length;
        const props = (match[2] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
        const componentDepth = match[3] === undefined ? undefined : Number(match[3]);
        if (componentDepth !== undefined && (componentDepth < 1 || componentDepth > MAX_DEPTH)) {
          report("syntax/depth", `depth limit must be an integer from 1 to ${MAX_DEPTH}`, pos);
        }
        const body = parseBraced("component", depth);
        nodes.push({ kind: "component", name: match[1], props, depth: componentDepth, body, loc });
      } else {
        const head = parseElementHead(source, pos, locate, diagnostics);
        if (head === undefined) {
          report("syntax/item", "expected an element, block, string, or `=expr`", pos);
          pos++;
          continue;
        }
        if (form() !== "tree" && !/^[A-Z]/.test(head.tag)) {
          report(
            "syntax/item",
            letDepth > 0
              ? `a \`let\` value cannot contain elements; \`${head.tag}\` is not available`
              : `the ${base} form has no elements; \`${head.tag}\` is not available`,
            pos,
          );
        }
        pos = head.end;
        let p = pos;
        while (source[p] === " " || source[p] === "\t") p++;
        let children: Node[] = [];
        if (source[p] === "{") {
          pos = p;
          children = parseBraced(`<${head.tag}>`, depth);
        }
        nodes.push({ kind: "element", tag: head.tag, attrs: head.attrs, children, loc });
      }
    }
  };

  const nodes = parseItems(0);
  return { nodes, diagnostics };
};
