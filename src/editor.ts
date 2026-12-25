import type { Node } from "./ast.ts";
import { check, type CheckOptions } from "./check.ts";
import { BUILTIN_FILTERS } from "./filters.ts";
import { baseOf, resolveFormat, BUILTIN_FORMATS } from "./formats.ts";
import { KNOWN_ELEMENTS, isComponentTag } from "./html.ts";
import { resolveSecurity } from "./security.ts";
import { parse } from "./parse.ts";
import { scan } from "./scan.ts";
import { describe, isHtml, isUri, type JsonSchema } from "./schema.ts";
import { linkShared } from "./shared.ts";

/** A suggestion for the text at a position of a template. */
export type Completion = {
  readonly label: string;
  readonly kind: "value" | "filter" | "keyword" | "element" | "component" | "prop";
  /** The type of a value, or the way to write a filter or a component. */
  readonly detail?: string;
  /** The description of a value in the data schema. */
  readonly documentation?: string;
};

/** What a reference at a position of a template is. `start` and `end` are offsets. */
export type Hover = {
  readonly name: string;
  readonly type: string;
  readonly description: string | undefined;
  readonly start: number;
  readonly end: number;
};

/** A name that cannot be written in a template, used in place of the text being completed. */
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

/** Checks a template that may not parse yet, so the observer sees as much of it as possible. */
const observe = (
  source: string,
  options: CheckOptions,
  observer: Parameters<typeof check>[2],
): readonly Node[] => {
  const format = resolveFormat(options.format ?? "html", options.formats);
  if (format === undefined) return [];
  const base = baseOf(format);
  const parsed = parse(source, base);
  const linked = linkShared(parsed.nodes, options.shared, base);
  check(linked.nodes, options, observer);
  return linked.nodes;
};

const toCompletion = (name: string, schema: JsonSchema): Completion => ({
  label: name,
  kind: "value",
  detail: typeLabel(schema),
  documentation: schema.description,
});

/** The props of a component the template can place: its own, a shared one, or a platform one. */
const propsOf = (
  name: string,
  nodes: readonly Node[],
  options: CheckOptions,
): readonly string[] => {
  for (const node of nodes) {
    if (node.kind === "component" && node.name === name) return node.props;
  }
  const platform = options.platformComponents ?? {};
  return Object.hasOwn(platform, name) ? (platform[name]?.props ?? []) : [];
};

/** Names of the components a template can place, with the way to write each. */
const componentCompletions = (source: string, options: CheckOptions): Completion[] => {
  const format = resolveFormat(options.format ?? "html", options.formats);
  if (format === undefined) return [];
  const base = baseOf(format);
  const definitions = new Map<string, readonly string[]>();
  const sources = [...Object.values(options.shared ?? {}), source];
  for (const text of sources) {
    for (const node of parse(text, base).nodes) {
      if (node.kind === "component") definitions.set(node.name, node.props);
    }
  }
  for (const [name, { props }] of Object.entries(options.platformComponents ?? {})) {
    definitions.set(name, props);
  }
  return [...definitions].map(([name, props]) => ({
    label: name,
    kind: "component",
    detail: `${name}(${props.map((prop) => `${prop}=`).join(" ")})`,
  }));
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
    // `name=(` starts a parenthesized expression; `tag(` starts an attribute list.
    (previous === "(" && /[=(]\s*$/.test(source.slice(0, before)));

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
    // Inside the parentheses of a component placement, suggest the props not written yet.
    const head = /([A-Za-z][A-Za-z0-9_-]*)(?:\.[A-Za-z0-9_.-]*)?$/.exec(
      source.slice(0, innermost.offset),
    );
    const tag = head?.[1];
    if (tag === undefined || !isComponentTag(tag)) return [];
    const written = new Set(
      [...source.slice(innermost.offset + 1, start).matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=/g)].map(
        (match) => match[1],
      ),
    );
    return propsOf(tag, observe(source, options, undefined), options)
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
