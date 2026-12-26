import type { Node } from "./ast.ts";
import { checkAndCompile, type CheckObserver, type CheckOptions } from "./check.ts";
import { BUILTIN_FILTERS } from "./filters.ts";
import { baseOf, resolveFormat, BUILTIN_FORMATS } from "./formats.ts";
import { KNOWN_ELEMENTS, isComponentTag } from "./html.ts";
import { resolveSecurity } from "./security.ts";
import { parse } from "./parse.ts";
import { scan, type ScanContext } from "./scan.ts";
import { isEscaped, RAW_QUOTE } from "./source.ts";
import { describe, isHtml, isUri, type JsonSchema } from "./schema.ts";
import { linkShared } from "./shared.ts";

/** Completion item for a position in a template. */
export type Completion = {
  readonly label: string;
  readonly kind: "value" | "filter" | "keyword" | "element" | "component" | "prop";
  /** Value type or signature for a filter or component. */
  readonly detail?: string;
  /** Field description from the data schema. */
  readonly documentation?: string;
};

/** Information about a resolved reference at a position in a template. `start` and `end` are offsets. */
export type Hover = {
  readonly name: string;
  readonly type: string;
  readonly description: string | undefined;
  readonly start: number;
  readonly end: number;
};

/** Sentinel identifier substituted at the cursor to collect in-scope completion candidates. */
const PLACEHOLDER = "loominate_completion_";

/** The arguments a built-in filter is written with. */
const FILTER_ARGUMENTS: Readonly<Record<string, string>> = {
  truncate: "(length)",
  nth: "(position)",
  take: "(count)",
  skip: "(count)",
  where: "(field, value)",
  join: "(separator)",
  date: "(format)",
};

const EXPRESSION_WORDS = new Set(["if", "in", "and", "or", "not", "then", "else"]);
const BLOCK_WORDS = ["if", "each", "let", "component"];
const STRUCT_WORDS = { tree: [], data: ["object", "array"], table: ["row"], text: ["line"] };

const isNamePart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_]/.test(c);

/** Returns a short label for a type, such as `string (URL) or null` or `list of object (up to 50)`. */
export const typeLabel = (schema: JsonSchema): string => {
  const described = describe(schema);
  const { kind } = described;
  let label: string = kind;
  if (kind === "string" && isHtml(described.schema)) label = "string (HTML)";
  else if (kind === "string" && isUri(described.schema)) label = "string (URL)";
  else if (kind === "string" && described.schema.format !== undefined) {
    label = `string (${described.schema.format})`;
  } else if (kind === "array") {
    const { items, maxItems } = described.schema;
    const item = items === undefined ? "values" : describe(items).kind;
    const bound = maxItems !== undefined && Number.isFinite(maxItems);
    label = `list of ${item}${bound ? ` (up to ${maxItems})` : ""}`;
  }
  return described.nullable && kind !== "null" ? `${label} or null` : label;
};

/** Checks a template that may not parse yet, skipping IR compilation since only observations are needed. */
const observe = (
  source: string,
  options: CheckOptions,
  observer: CheckObserver | undefined,
): readonly Node[] => {
  const format = resolveFormat(options.format ?? "html", options.formats);
  if (format === undefined) return [];
  const base = baseOf(format);
  const parsed = parse(source, base);
  const linked = linkShared(parsed.nodes, options.shared, base);
  checkAndCompile(linked.nodes, options, observer, false);
  return linked.nodes;
};

const toCompletion = (name: string, schema: JsonSchema): Completion => ({
  label: name,
  kind: "value",
  detail: typeLabel(schema),
  documentation: schema.description,
});

/** Returns all component prop lists visible to the template (local, shared, and platform). */
const allComponentProps = (
  source: string,
  options: CheckOptions,
): Map<string, readonly string[]> => {
  const definitions = new Map<string, readonly string[]>();
  const format = resolveFormat(options.format ?? "html", options.formats);
  if (format === undefined) return definitions;
  const base = baseOf(format);
  for (const text of [...Object.values(options.shared ?? {}), source]) {
    for (const node of parse(text, base).nodes) {
      if (node.kind === "component") definitions.set(node.name, node.props);
    }
  }
  for (const [name, { props }] of Object.entries(options.platformComponents ?? {})) {
    definitions.set(name, props);
  }
  return definitions;
};

/** Completion items for all components available to the template. */
const componentCompletions = (source: string, options: CheckOptions): Completion[] =>
  [...allComponentProps(source, options)].map(([name, props]) => ({
    label: name,
    kind: "component",
    detail: `${name}(${props.map((prop) => `${prop}=`).join(" ")})`,
  }));

/** Returns true if the `(` at `parenOffset` starts a parenthesized expression rather than an attribute list. */
const isExpressionParen = (source: string, parenOffset: number): boolean => {
  let i = parenOffset - 1;
  while (
    i >= 0 &&
    (source[i] === " " || source[i] === "\t" || source[i] === "\n" || source[i] === "\r")
  ) {
    i--;
  }
  const ch = source[i];
  if (ch === undefined || "=<>!?(".includes(ch)) return true;
  if (isNamePart(ch)) {
    let begin = i;
    while (begin > 0 && isNamePart(source[begin - 1])) begin--;
    return EXPRESSION_WORDS.has(source.slice(begin, i + 1));
  }
  return false;
};

/**
 * Extracts the tag name immediately preceding `(` (before any `.class` suffixes) in linear time,
 * avoiding regex backtracking on long identifier-like prefixes.
 */
const tagBeforeParen = (source: string, parenOffset: number): string | undefined => {
  let start = parenOffset;
  while (start > 0 && /[A-Za-z0-9_.-]/.test(source[start - 1] ?? "")) start--;
  const head = source.slice(start, parenOffset);
  if (head === "" || !/[A-Za-z]/.test(head[0] ?? "")) return undefined;
  const dot = head.indexOf(".");
  return dot === -1 ? head : head.slice(0, dot);
};

/**
 * Finds prop names already written inside the `(...)` list starting at `openParen`, ignoring
 * strings (including raw `"""..."""` and embedded `{ ... }` strings) and comments.
 */
const writtenPropsIn = (source: string, openParen: number): Set<string> => {
  const written = new Set<string>();
  let depth = 0;
  let context: ScanContext = "code";
  let raw = false;
  for (let i = openParen + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\n") {
      if (context === "comment") context = "code";
      continue;
    }
    if (context === "comment") continue;
    if (context === "string") {
      if (raw) {
        if (source.startsWith(RAW_QUOTE, i)) {
          context = "code";
          raw = false;
          i += RAW_QUOTE.length - 1;
        }
      } else if (ch === "\\" && isEscaped(source[i + 1])) i++;
      else if (ch === '"') context = "code";
      else if (ch === "{") context = "embed";
      continue;
    }
    if (context === "embed") {
      if (ch === '"') {
        context = "inner-string";
        raw = source.startsWith(RAW_QUOTE, i);
        if (raw) i += RAW_QUOTE.length - 1;
      } else if (ch === "}") context = "string";
      continue;
    }
    if (context === "inner-string") {
      if (raw) {
        if (source.startsWith(RAW_QUOTE, i)) {
          context = "embed";
          raw = false;
          i += RAW_QUOTE.length - 1;
        }
      } else if (ch === "\\" && isEscaped(source[i + 1])) i++;
      else if (ch === '"') context = "embed";
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      context = "comment";
      i++;
      continue;
    }
    if (ch === '"') {
      context = "string";
      raw = source.startsWith(RAW_QUOTE, i);
      if (raw) i += RAW_QUOTE.length - 1;
      continue;
    }
    if (ch === "(") {
      depth++;
      continue;
    }
    if (ch === ")") {
      if (depth === 0) break;
      depth--;
      continue;
    }
    if (depth === 0 && ch !== undefined && /[A-Za-z_]/.test(ch)) {
      const begin = i;
      while (isNamePart(source[i])) i++;
      const name = source.slice(begin, i);
      let q = i;
      while (source[q] === " " || source[q] === "\t") q++;
      if (source[q] === "=" && source[q + 1] !== "=") written.add(name);
      i--;
    }
  }
  return written;
};

/**
 * Returns the suggestions for the text at `offset`: values and their properties in an
 * expression, filters after `|`, props inside a component placement, and blocks, elements, and
 * components where a node starts. The template does not have to parse.
 */
export const completeTemplate = (
  source: string,
  offset: number,
  options: CheckOptions,
): Completion[] => {
  const state = scan(source, offset);
  if (state.context !== "code" && state.context !== "embed") return [];
  let start = offset;
  while (isNamePart(source[start - 1]) || source[start - 1] === ".") start--;
  let end = offset;
  while (isNamePart(source[end])) end++;
  const chain = source.slice(start, offset);
  const dot = chain.lastIndexOf(".");
  const partial = chain.slice(dot + 1);
  const matches = (item: Completion): boolean => item.label.startsWith(partial);

  let before = start - 1;
  while (source[before] === " " || source[before] === "\t") before--;
  const previous = source[before];
  let wordStart = before;
  while (isNamePart(source[wordStart])) wordStart--;
  const previousWord = source.slice(wordStart + 1, before + 1);

  if (previous === "|" && source[before - 1] !== "|" && dot === -1) {
    const names = [...Object.keys(BUILTIN_FILTERS), ...Object.keys(options.filters ?? {})];
    return names
      .map((name): Completion => ({
        label: name,
        kind: "filter",
        detail: `${name}${Object.hasOwn(FILTER_ARGUMENTS, name) ? (FILTER_ARGUMENTS[name] ?? "") : ""}`,
      }))
      .filter(matches);
  }

  const innermost = state.brackets[state.brackets.length - 1];
  const inExpression =
    state.context === "embed" ||
    dot !== -1 ||
    (previous !== undefined && "=<>!?".includes(previous)) ||
    EXPRESSION_WORDS.has(previousWord) ||
    // `name=(` and `if (` start a parenthesized expression; `tag(` starts an attribute list.
    (previous === "(" && isExpressionParen(source, before));

  if (inExpression) {
    const found = new Map<string, JsonSchema>();
    const patched =
      source.slice(0, start) + chain.slice(0, dot + 1) + PLACEHOLDER + source.slice(end);
    observe(patched, options, {
      unknown: (_, name, candidates) => {
        if (name !== PLACEHOLDER) return;
        for (const [candidate, schema] of candidates) found.set(candidate, schema);
      },
    });
    return [...found].map(([name, schema]) => toCompletion(name, schema)).filter(matches);
  }

  if (innermost?.open === "(") {
    // Inside the parentheses of a component placement, suggest props not written yet.
    const tag = tagBeforeParen(source, innermost.offset);
    if (tag === undefined || !isComponentTag(tag)) return [];
    const written = writtenPropsIn(source, innermost.offset);
    const props = allComponentProps(source, options).get(tag) ?? [];
    return props
      .filter((prop) => !written.has(prop))
      .map((prop): Completion => ({ label: prop, kind: "prop", detail: `${prop}=` }))
      .filter(matches);
  }

  const format = resolveFormat(options.format ?? "html", options.formats);
  if (format === undefined) return [];
  const security = resolveSecurity(options.security);
  const elements =
    format === BUILTIN_FORMATS.html
      ? [...KNOWN_ELEMENTS].filter((name) => !security.forbidsElement(name))
      : format.base === "tree"
        ? (format.elements ?? [])
        : [];
  return [
    ...[...BLOCK_WORDS, ...STRUCT_WORDS[format.base]].map((label): Completion => ({
      label,
      kind: "keyword",
    })),
    ...elements.map((label): Completion => ({ label, kind: "element" })),
    ...componentCompletions(source, options),
  ].filter(matches);
};

/**
 * Returns the name, type, and description of the reference at `offset`, or `undefined` if the
 * position is not on a reference the checker resolved.
 */
export const hoverTemplate = (
  source: string,
  offset: number,
  options: CheckOptions,
): Hover | undefined => {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  let hover: Hover | undefined;
  observe(source, options, {
    path: (loc, segments, types) => {
      // Positions inside a shared source belong to another text.
      if (hover !== undefined || loc.file !== undefined) return;
      let start = (lineStarts[loc.line - 1] ?? 0) + loc.column - 1;
      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i] ?? "";
        const type = types[i];
        const end = start + segment.length;
        if (type !== undefined && offset >= start && offset <= end) {
          hover = {
            name: segments.slice(0, i + 1).join("."),
            type: typeLabel(type),
            description: type.description,
            start,
            end,
          };
          return;
        }
        start = end + 1;
      }
    },
  });
  return hover;
};
