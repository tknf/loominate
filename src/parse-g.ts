import type {
  BaseForm,
  Diagnostic,
  Expr,
  Fix,
  Literal,
  Loc,
  Node,
  ParseResult,
  StructType,
} from "./ast.ts";
import {
  parseExpr,
  parseString,
  plainText,
  SINGLE_QUOTES,
  singleQuotedAt,
  stringExpr,
  type StringParts,
} from "./expr.ts";
import { parseElementHead } from "./parse-inline.ts";
import { FOREIGN_REPLACEMENTS, FOREIGN_WORDS } from "./hints.ts";
import { isComponentTag, VOID_ELEMENTS } from "./html.ts";
import { PARSE_LIMITS } from "./limits.ts";
import { ownValue } from "./own.ts";
import { createLocator, isIdentPart, isIdentStart, lineEnd } from "./source.ts";

/** Maximum allowed recursion depth for components, matching the default nesting limit. */
const MAX_DEPTH = 32;

/** Structure keywords accepted by each base shape, besides element heads in tree formats. */
const STRUCTS: Readonly<Record<BaseForm, readonly StructType[]>> = {
  tree: [],
  data: ["object", "array"],
  table: ["row"],
  text: ["line"],
};

/**
 * Parses a Loominate template. Element children are enclosed in `{` and `}`, strings in `"`,
 * and value outputs are written as `=expr`.
 */
export const parseG = (source: string, base: BaseForm = "tree", file?: string): ParseResult => {
  const locate = createLocator(source, file);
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
  const report = (code: string, message: string, offset: number, fix?: Fix): void => {
    diagnostics.push({ code, message, loc: locate(offset), ...(fix === undefined ? {} : { fix }) });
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
    else report("syntax/embed", string.message, string.offset, string.fix);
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

  /** Cached next occurrence of a delimiter token (`source.length` when absent) to keep error recovery O(N). */
  const nextToken = new Map<string, number>();
  const nextOccurrence = (token: string, from: number): number => {
    let at = nextToken.get(token);
    if (at === undefined || at < from) {
      const found = source.indexOf(token, from);
      at = found === -1 ? source.length : found;
      nextToken.set(token, at);
    }
    return at;
  };
  const lineEndAt = (from: number): number => nextOccurrence("\n", from);

  /** Returns the offset after `close` if it appears on the same line as `from`, otherwise `fallback`. */
  const afterOnLine = (close: string, from: number, fallback: number): number => {
    const at = nextOccurrence(close, from);
    if (at === source.length) return fallback;
    return at > lineEndAt(from) ? fallback : at + close.length;
  };

  /** Advances past a failed expression without swallowing enclosing block braces. */
  const recoverExpr = (end: number): void => {
    const ch = source[end];
    pos = ch === undefined || ch === "}" || ch === "{" ? end : end + 1;
  };
  /** Advances past a failed default expression without swallowing prop-list delimiters. */
  const recoverPropExpr = (end: number): void => {
    const ch = source[end];
    pos = ch === undefined || ch === ")" || ch === "," || ch === "{" || ch === "}" ? end : end + 1;
  };

  /**
   * Recognizes syntax from other template languages, PHP, or JavaScript at the current position.
   * Returns the Loominate equivalent and the offset to resume from, or `undefined`.
   */
  const foreignAt = ():
    | { readonly message: string; readonly end: number; readonly fix?: Fix }
    | undefined => {
    if (source.startsWith("<!--", pos) || source.startsWith("/*", pos)) {
      const open = source.startsWith("<!--", pos) ? "<!--" : "/*";
      const close = open === "<!--" ? "-->" : "*/";
      const at = source.indexOf(close, pos + open.length);
      const end = at === -1 ? source.length : at + close.length;
      const lineStop = lineEnd(source, pos);
      // A single-line comment with nothing following it on the line converts cleanly to `//`.
      const whole = at !== -1 && end <= lineStop && source.slice(end, lineStop).trim() === "";
      const text = whole ? source.slice(pos + open.length, at).trim() : "";
      return {
        message: "comments are written as `// ...` to the end of the line",
        end,
        ...(whole ? { fix: { start: pos, end, text: text === "" ? "//" : `// ${text}` } } : {}),
      };
    }
    if (source[pos] === "<") {
      return {
        message:
          'elements are written without angle brackets and closing tags, like `div.card(id="a") { }`',
        end: afterOnLine(">", pos, pos + 1),
      };
    }
    if (source.startsWith("{{", pos)) {
      const end = afterOnLine("}}", pos, pos + 2);
      // A name alone, like `{{ work.title }}`, is the same value here.
      const name = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\}\}$/.exec(
        source.slice(pos, end),
      );
      return {
        message: "output a value with `=value`; `{{ }}` is not used",
        end,
        ...(name === null ? {} : { fix: { start: pos, end, text: `=${name[1] ?? ""}` } }),
      };
    }
    if (source.startsWith("{%", pos)) {
      return {
        message:
          "blocks are written as `if cond { }` and `each item in list { }`; `{% %}` is not used",
        end: afterOnLine("%}", pos, pos + 2),
      };
    }
    if (source[pos] === "'") {
      const quoted = singleQuotedAt(source, pos);
      return {
        message: SINGLE_QUOTES,
        end: (quoted?.end ?? pos) + 1,
        ...(quoted?.fix === undefined ? {} : { fix: quoted.fix }),
      };
    }
    if (source[pos] === "$") {
      return {
        message: "write names without `$`, like `=title`",
        end: pos + 1,
        fix: { start: pos, end: pos + 1, text: "" },
      };
    }
    const word = /[A-Za-z_][A-Za-z0-9_]*/y;
    word.lastIndex = pos;
    const match = word.exec(source);
    const hint = match === null ? undefined : ownValue(FOREIGN_WORDS, match[0]);
    if (match === null || hint === undefined) return undefined;
    // An element is followed by `{`, `(`, `.`, or the end of its line; a statement by its operands.
    let p = pos + match[0].length;
    if (source[p] !== " " && source[p] !== "\t") return undefined;
    while (source[p] === " " || source[p] === "\t") p++;
    if (!/[A-Za-z0-9_"$(!]/.test(source[p] ?? "")) return undefined;
    const brace = nextOccurrence("{", p);
    const end = lineEndAt(p);
    const replacement = ownValue(FOREIGN_REPLACEMENTS, match[0]);
    return {
      message: `\`${match[0]}\` is not used; ${hint}`,
      end: brace < end ? brace : end,
      ...(replacement === undefined
        ? {}
        : { fix: { start: pos, end: pos + match[0].length, text: replacement } }),
    };
  };

  /**
   * Computes a fix wrapping inline content after an element head in `{ ... }` up to the end of
   * the line. Returns `undefined` when `{` or `}` appears after content on the same line, or when
   * an inline string or expression extends past the line end.
   */
  const inlineContentFix = (headEnd: number, contentStart: number): Fix | undefined => {
    const lineStop = lineEnd(source, contentStart);
    let q = contentStart;
    let lastEnd = contentStart;
    while (q < lineStop) {
      const ch = source[q];
      if (ch === " " || ch === "\t" || ch === "\r") {
        q++;
        continue;
      }
      if (source.startsWith("//", q)) break;
      if (ch === "{" || ch === "}") return undefined;
      if (ch === '"') {
        const str = parseString(source, q, true, locate);
        if (!str.ok || str.end > lineStop) return undefined;
        q = str.end;
        lastEnd = q;
        continue;
      }
      if (ch === "=") {
        const expr = parseExpr(source, q + 1, locate);
        if (!expr.ok || expr.end > lineStop) return undefined;
        q = expr.end;
        lastEnd = q;
        continue;
      }
      q++;
      lastEnd = q;
    }
    if (lastEnd <= contentStart) return undefined;
    return {
      start: headEnd,
      end: lastEnd,
      text: ` { ${source.slice(contentStart, lastEnd)} }`,
    };
  };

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
      recoverExpr(result.end);
      return undefined;
    }
    pos = result.end;
    skipWs();
    if (source[pos] === "=" && source[pos + 1] !== "=") {
      report(
        "syntax/expression",
        "write `==` to compare values; a single `=` outputs a value",
        pos,
        { start: pos, end: pos + 1, text: "==" },
      );
      pos++;
      return undefined;
    }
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

  /**
   * Parses component prop definitions, such as `(title, tone = "plain")`, starting at `(`.
   * Default values must be literals.
   */
  const parseProps = (): {
    readonly props: string[];
    readonly defaults: { readonly name: string; readonly value: Literal }[];
  } => {
    const props: string[] = [];
    const defaults: { readonly name: string; readonly value: Literal }[] = [];
    if (source[pos] !== "(") return { props, defaults };
    pos++;
    for (;;) {
      skipWs();
      const c = source[pos];
      if (c === undefined) {
        report("syntax/block", "expected `)` after component props", pos);
        break;
      }
      if (c === ")") {
        pos++;
        break;
      }
      if (c === ",") {
        pos++;
        continue;
      }
      const begin = pos;
      if (isIdentStart(c)) {
        while (isIdentPart(source[pos])) pos++;
      } else {
        while (
          pos < source.length &&
          !/[,)=\s]/.test(source[pos] ?? "") &&
          !source.startsWith("//", pos)
        ) {
          pos++;
        }
      }
      const name = source.slice(begin, pos).trim();
      if (name !== "") props.push(name);
      skipWs();
      if (source[pos] === "=") {
        if (name === "") {
          report("syntax/component", "expected a prop name before `=`", begin);
        }
        const result = parseExpr(source, pos + 1, locate);
        if (!result.ok) {
          diagnostics.push(result.diagnostic);
          recoverPropExpr(result.end);
        } else {
          pos = result.end;
          if (name === "") {
            // Error already reported above; skip recording a nameless default.
          } else if (result.expr.kind === "literal") {
            defaults.push({ name, value: result.expr.value });
          } else {
            report(
              "syntax/default",
              `default value for prop \`${name}\` must be a plain string, number, \`true\`, \`false\`, or \`null\``,
              begin,
            );
          }
        }
        skipWs();
      }
      if (source[pos] !== undefined && source[pos] !== "," && source[pos] !== ")") {
        report("syntax/component", "component props must be separated by commas", pos);
      }
    }
    return { props, defaults };
  };

  /** Parses the value of an object member: `=expr`, `"string"`, `object { }`, or `array { }`. */
  const parseValue = (depth: number): Node | undefined => {
    skipWs();
    const loc = locate(pos);
    if (source[pos] === "=") {
      const result = parseExpr(source, pos + 1, locate);
      if (!result.ok) {
        diagnostics.push(result.diagnostic);
        recoverExpr(result.end);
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
    if (source[pos] === "{" && !source.startsWith("{{", pos)) {
      // Braces alone, as in JSON. Read them as the object they stand for.
      report("syntax/entry", "an object is written as `object { }`", pos, {
        start: pos,
        end: pos,
        text: "object ",
      });
      return { kind: "struct", type: "object", children: parseBraced("object", depth), loc };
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
          recoverExpr(result.end);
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
            recoverExpr(result.end);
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
            recoverExpr(result.end);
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
        const header = /component\s+([A-Z][A-Za-z0-9]*)\s*/y;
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
        const { props, defaults } = parseProps();
        const depthPattern = /\s*depth\s+(\d+)/y;
        depthPattern.lastIndex = pos;
        const depthMatch = depthPattern.exec(source);
        if (depthMatch !== null) pos += depthMatch[0].length;
        const componentDepth = depthMatch?.[1] === undefined ? undefined : Number(depthMatch[1]);
        if (componentDepth !== undefined && (componentDepth < 1 || componentDepth > MAX_DEPTH)) {
          report("syntax/depth", `depth limit must be an integer from 1 to ${MAX_DEPTH}`, pos);
        }
        const body = parseBraced("component", depth);
        nodes.push({
          kind: "component",
          name: match[1],
          props,
          ...(defaults.length === 0 ? {} : { defaults }),
          depth: componentDepth,
          body,
          loc,
        });
      } else {
        const foreign = foreignAt();
        if (foreign !== undefined) {
          report("syntax/foreign", foreign.message, pos, foreign.fix);
          pos = foreign.end;
          // Read the block of a statement so its braces do not look unmatched.
          if (
            source[pos] === "{" &&
            !source.startsWith("{{", pos) &&
            !source.startsWith("{%", pos)
          ) {
            parseBraced("block", depth);
          }
          continue;
        }
        const head = parseElementHead(source, pos, locate, diagnostics);
        if (head === undefined) {
          if (source[pos] === "{") {
            // A block without a name. Read it so its braces do not look unmatched.
            report(
              "syntax/item",
              'a `{ }` block needs a name before it, like `div { }`; outside a block, output a value with `=value` and text with `"text"`',
              pos,
            );
            parseBraced("block", depth);
            continue;
          }
          report("syntax/item", "expected an element, block, string, or `=expr`", pos);
          pos++;
          continue;
        }
        if (form() !== "tree" && !isComponentTag(head.tag)) {
          report(
            "syntax/item",
            letDepth > 0
              ? `a \`let\` value cannot contain elements (\`${head.tag}\`)`
              : `elements are not allowed in ${base} formats (\`${head.tag}\`)`,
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
        } else if (
          form() === "tree" &&
          !isComponentTag(head.tag) &&
          !VOID_ELEMENTS.has(head.tag.toLowerCase()) &&
          (source[p] === '"' || source[p] === "=")
        ) {
          const fix = inlineContentFix(pos, p);
          const headText = source.slice(begin, pos);
          const written = fix === undefined ? "" : source.slice(begin, fix.end);
          const message =
            fix !== undefined && !headText.includes("\n") && !written.includes("`")
              ? `Content after an element must be inside braces. Write \`${headText}${fix.text}\` instead of \`${written}\`.`
              : "Content after an element must be inside braces.";
          report("syntax/foreign", message, p, fix);
        }
        nodes.push({ kind: "element", tag: head.tag, attrs: head.attrs, children, loc });
      }
    }
  };

  const nodes = parseItems(0);
  return { nodes, diagnostics };
};
