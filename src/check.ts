import type { ArgSpan, Attr, Diagnostic, Expr, Fix, Loc, Node, Suggestion } from "./ast.ts";
import { letSchema, type LetHooks } from "./let-schema.ts";
import { messagePlaceholders, type Messages } from "./message.ts";
import {
  FOREIGN_FILTERS,
  FOREIGN_WORDS,
  forbiddenAttributeHint,
  forbiddenElementHint,
} from "./hints.ts";
import { KNOWN_ELEMENTS, RAW_TEXT_ELEMENTS, isComponentTag } from "./html.ts";
import { resolveSecurity, type OptionalRule, type SecurityRules } from "./security.ts";
import {
  BUILTIN_FILTERS,
  checkDateFormat,
  filterKey,
  toFilterDefinition,
  type PlatformFilter,
} from "./filters.ts";
import { coalesceOperands } from "./expr.ts";
import { RAW_QUOTE } from "./source.ts";
import { guardsOf, narrowVariants } from "./guards.ts";
import { compile } from "./compile.ts";
import type { Program } from "./ir.ts";
import { BUILTIN_FORMATS, HTML_FORMAT, resolveFormat, type OutputFormat } from "./formats.ts";
import { checkStructure } from "./structure.ts";
import { placementsIn } from "./nesting.ts";
import { defaultProps } from "./props.ts";
import { createExpansion, isSlotOutput, SLOT, usesSlot } from "./slot.ts";
import type { SharedSources } from "./shared.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import { ownValue } from "./own.ts";
import {
  CSS_URL_ATTRIBUTES,
  EXTERNAL_URL,
  URL_ATTRIBUTES,
  URL_LIST_ATTRIBUTES,
  isSafeCssValue,
  schemeOf,
  urlParts,
} from "./url.ts";
import {
  closestName,
  LOOP_SCHEMA,
  validateSchema,
  literalSchema,
  mergeSchemas,
  writtenStringSchema,
  concatSchema,
  createTypeKey,
  describe,
  extendDescribed,
  isFragmentUrl,
  isHtml,
  isUri,
  linkSchema,
  schemaStructureError,
  assignableTo,
  sameType,
  withNull,
  type Described,
  type JsonSchema,
  type TypedValue,
} from "./schema.ts";

/** Definition of a platform component. */
export type PlatformComponent = { readonly props: readonly string[] };

export type CheckOptions = {
  /**
   * Data schema for this view kind. Without one, every name that is not defined in the template
   * is read from the data, and the types of the values are known only when the template renders.
   */
  readonly schema?: JsonSchema;
  /** Names of top-level fields common to all views and accessible from components. */
  readonly common?: readonly string[];
  readonly platformComponents?: Readonly<Record<string, PlatformComponent>>;
  /** Platform components that must be placed in this view kind. */
  readonly requiredComponents?: readonly string[];
  /** Filters registered by the platform. */
  readonly filters?: Readonly<Record<string, PlatformFilter>>;
  /** Message keys. When provided, keys passed to the `t` filter are validated against this list. */
  readonly messageKeys?: readonly string[];
  /**
   * Localized messages keyed by message ID in a single reference language. When provided, `t`
   * validates message keys and named placeholder arguments. Plural messages use a `PluralMessage`
   * object and require a numeric `count` argument.
   */
  readonly messages?: Messages;
  /** Limits enforced during checking. Omitted limits fall back to defaults. */
  readonly limits?: Partial<Pick<Limits, "ops" | "depth" | "nodes">>;
  /** Output format name. Defaults to `"html"`. */
  readonly format?: string;
  /** Additional output formats registered by the platform. */
  readonly formats?: Readonly<Record<string, OutputFormat>>;
  /**
   * Shared sources by name, each defining components that templates can place. `checkTemplate`
   * and `compileTemplate` add reachable components automatically; `check` expects them in `nodes`.
   */
  readonly shared?: SharedSources;
  /**
   * Security rules for HTML output and table formats (such as CSV formula protection). Omitted
   * rules keep their defaults (`DEFAULT_SECURITY`); `false` disables all rules for trusted
   * templates.
   */
  readonly security?: SecurityRules | false;
  /** Diagnostic codes to disable. */
  readonly disable?: readonly OptionalRule[];
};

/**
 * Receives what the checker learns about references while checking. Editors use it for
 * completion and hover. The same reference may be reported more than once.
 */
export type CheckObserver = {
  /** A resolved reference with the schema at each segment. */
  readonly path?: (loc: Loc, segments: readonly string[], types: readonly JsonSchema[]) => void;
  /** An unresolved name with the available candidates and their schemas. */
  readonly unknown?: (loc: Loc, name: string, candidates: ReadonlyMap<string, JsonSchema>) => void;
};

/**
 * Output position controlling which types are valid:
 * - `attr`, `url`, and `url-list` accept null (omitting the attribute); `attr` also accepts booleans.
 * - `plain-text` is text inside HTML contexts that cannot receive raw HTML (`textarea`, `title`, `svg`, `math`).
 * - `platform` is a prop of a platform component (strings and numbers only, no raw HTML).
 */
type Position =
  | "test"
  | "text"
  | "plain-text"
  | "attr"
  | "url"
  | "url-list"
  | "list"
  | "prop"
  | "data"
  | "platform";

/** HTML container context restricting raw HTML (`contentMediaType: "text/html"`) and child elements. */
type HtmlContext = "normal" | "foreign" | "rcdata";

/** Expression type paired with the key used for null narrowing. */
type Resolved = Described & { readonly key: string };

type Binding = {
  readonly id: string;
  readonly schema: JsonSchema;
  /** True for `loop` inside `each`. `loop` only allows property access and cannot be passed as a value. */
  readonly loop?: boolean;
  /** True for `slot` inside a component: the content the component is placed with. */
  readonly slot?: boolean;
};
type Scope = ReadonlyMap<string, Binding>;

/** Component currently being checked and its prop types, used for recursion checks. */
type StackEntry = {
  readonly name: string;
  readonly props: ReadonlyMap<string, TypedValue>;
  /** HTML context under which this stack frame was entered. */
  readonly htmlContext: HtmlContext;
  /** True when checking an unplaced component body with unknown prop types. */
  readonly unplaced?: boolean;
};

/**
 * Facts learned from conditions: keys known to be non-null and `key=value` equalities.
 */
type Guards = ReadonlySet<string>;

/**
 * Attributes whose URL the browser fetches before display or interaction. `href` fetches
 * on elements other than `a` and `area` (e.g. SVG `image`, `use`, `feImage`), so it is
 * checked by `isResourceAttribute`.
 */
const RESOURCE_ATTRIBUTES = new Set([
  "src",
  "srcset",
  "imagesrcset",
  "poster",
  "data",
  "action",
  "formaction",
  "background",
  "ping",
  "manifest",
  "codebase",
  "archive",
  "icon",
  "attributionsrc",
]);
const LINK_ELEMENTS = new Set(["a", "area"]);
/** HTML5 RCDATA and RAWTEXT/PLAINTEXT elements that only hold text and never parse child elements. */
const RCDATA_ELEMENTS = new Set([
  "textarea",
  "title",
  "iframe",
  "xmp",
  "noembed",
  "noframes",
  "plaintext",
]);
/** HTML5 foreign-content roots and RAWTEXT fallback containers where raw HTML / platform components are disallowed. */
const FOREIGN_ROOT_ELEMENTS = new Set(["svg", "math", "noscript"]);
const RESTRICTED_HTML_LIST =
  "<textarea>, <title>, <svg>, <math>, <noscript>, <iframe>, <xmp>, <noembed>, <noframes>, or <plaintext>";
const TEXT_ONLY_HTML_LIST =
  "<textarea>, <title>, <iframe>, <xmp>, <noembed>, <noframes>, or <plaintext>";
const isResourceAttribute = (tag: string, name: string): boolean =>
  RESOURCE_ATTRIBUTES.has(name) ||
  ((name === "href" || name === "xlink:href") && !LINK_ELEMENTS.has(tag));

/** Strips internal disambiguation suffixes on the leading binding (`name#0` -> `name`) before formatting diagnostics. */
const displayKey = (key: string): string => key.replace(/^([^.#|\s]+)#\d+/, "$1");

/** Combines two HTML contexts, keeping the stricter restriction (`rcdata` > `foreign` > `normal`). */
const stricterHtmlContext = (a: HtmlContext, b: HtmlContext): HtmlContext =>
  a === "rcdata" || b === "rcdata"
    ? "rcdata"
    : a === "foreign" || b === "foreign"
      ? "foreign"
      : "normal";

const childHtmlContext = (tag: string, current: HtmlContext): HtmlContext =>
  RCDATA_ELEMENTS.has(tag)
    ? "rcdata"
    : FOREIGN_ROOT_ELEMENTS.has(tag)
      ? stricterHtmlContext(current, "foreign")
      : current;

/**
 * True for a value that is always null, such as a prop left at a `null` default, inside a
 * condition that checked it. That place is never reached, so its uses are not reported.
 */
const isUnreached = (value: Described, key: string, guards: Guards): boolean =>
  value.kind === "null" && guards.has(key);

const NUMBER_SCHEMA: JsonSchema = { type: "number", description: "number" };
const SLOT_BINDING: Binding = {
  id: SLOT,
  schema: { description: "content passed to the component" },
  slot: true,
};
const BOOLEAN_SCHEMA: JsonSchema = { type: "boolean", description: "boolean" };
const COMPARE_OPS = new Set(["<", "<=", ">", ">="]);
const SCALAR_KINDS = new Set(["string", "number", "boolean"]);

/**
 * Checks a template AST against the data schema and platform options without rendering.
 */
export const check = (
  nodes: readonly Node[],
  options: CheckOptions,
  observer?: CheckObserver,
): Diagnostic[] => checkAndCompile(nodes, options, observer).diagnostics;

/**
 * Checks a template AST and returns the program compiled for the operation bound, when the
 * template has no errors. The caller that needs the program does not compile a second time.
 */
export const checkAndCompile = (
  nodes: readonly Node[],
  options: CheckOptions,
  observer?: CheckObserver,
  compileProgram = true,
): { readonly diagnostics: Diagnostic[]; readonly program?: Program } => {
  const diagnostics: Diagnostic[] = [];
  const report = (
    code: string,
    message: string,
    loc: Loc,
    suggestion?: Suggestion,
    fix?: Fix,
  ): void => {
    diagnostics.push({
      code,
      message,
      loc,
      ...(fix === undefined ? {} : { fix }),
      ...(suggestion === undefined ? {} : { suggestion }),
    });
  };
  /**
   * The suggestion to write `text` in place of the name of `length` code units that starts
   * `offset` code units after `loc`. `undefined` when there is no closest name.
   */
  const suggest = (
    loc: Loc,
    offset: number,
    length: number,
    text: string | undefined,
  ): Suggestion | undefined =>
    text === undefined ? undefined : { loc: { ...loc, column: loc.column + offset }, length, text };
  const formatName = options.format ?? HTML_FORMAT.name;
  const format = resolveFormat(formatName, options.formats);
  if (format === undefined) {
    return {
      diagnostics: [
        {
          code: "format/unknown",
          message: `unknown output format: ${formatName}`,
          loc: { line: 1, column: 1 },
        },
      ],
    };
  }
  for (const [key, registered] of Object.entries(options.formats ?? {})) {
    const name = Object.hasOwn(BUILTIN_FORMATS, key) ? key : registered.name;
    if (Object.hasOwn(BUILTIN_FORMATS, name)) {
      report(
        "format/builtin-name",
        `a platform format cannot be named ${name}, because a built-in format has that name`,
        { line: 1, column: 1 },
      );
    }
  }
  const isHtmlFormat = format === BUILTIN_FORMATS.html;
  const security = resolveSecurity(options.security);
  const disabled = new Set<string>(options.disable ?? []);
  const outputPosition: Position = format.base === "data" ? "data" : "text";
  const allowedElements =
    format.base === "tree" && format.elements !== undefined ? new Set(format.elements) : undefined;
  const voidElements = new Set(format.base === "tree" ? format.voidElements : []);
  // Skip template checking for malformed or overly nested schemas to avoid exceptions or stack overflows.
  const rootSchema = options.schema;
  let rootProps: Readonly<Record<string, JsonSchema>> = {};
  if (rootSchema !== undefined) {
    const structureError = schemaStructureError(rootSchema);
    if (structureError !== undefined) return { diagnostics: [structureError] };
    const linkedSchema = linkSchema(rootSchema);
    // Validate schema bounds first because later checks rely on them (e.g. maxItems).
    diagnostics.push(
      ...validateSchema(linkedSchema, {
        descriptions: !disabled.has("schema/description"),
        maxItems: !disabled.has("schema/max-items"),
      }),
    );
    rootProps = linkedSchema.properties ?? {};
  }
  /**
   * Resolves a name in scope. Without a schema, names not defined in the template resolve to
   * unknown data fields, including inside component bodies.
   */
  const lookup = (scope: Scope, name: string): Binding | undefined =>
    scope.get(name) ?? (rootSchema === undefined ? { id: name, schema: {} } : undefined);
  const rootScope = new Map<string, Binding>();
  for (const [name, schema] of Object.entries(rootProps)) rootScope.set(name, { id: name, schema });
  const commonScope = new Map<string, Binding>();
  for (const name of options.common ?? []) {
    const schema = ownValue(rootProps, name);
    if (schema !== undefined) commonScope.set(name, { id: name, schema });
  }

  const definedComponents = new Map<string, Extract<Node, { kind: "component" }>>();
  /** Names of the components that output the content they are placed with. */
  const slotComponents = new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "component") continue;
    if (!/^[A-Z][A-Za-z0-9]*$/.test(node.name)) {
      report(
        "syntax/component",
        `component name \`${node.name}\` must be alphanumeric starting with an uppercase letter`,
        node.loc,
      );
    }
    const propNames = new Set<string>();
    for (const prop of node.props) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(prop)) {
        report(
          "syntax/component",
          `prop name \`${prop}\` must be alphanumeric starting with a letter or \`_\`, separated by commas`,
          node.loc,
        );
      } else if (propNames.has(prop)) {
        report("component/duplicate-prop", `duplicate prop \`${prop}\``, node.loc);
      } else if (prop === SLOT) {
        report(
          "component/reserved-prop",
          "`slot` is the content passed to a component, so it cannot be the name of a prop",
          node.loc,
        );
      }
      propNames.add(prop);
    }
    if (usesSlot(node.body)) {
      slotComponents.add(node.name);
      if (node.depth !== undefined) {
        report(
          "component/recursive-slot",
          `${node.name} is recursive, so it cannot output content with \`=slot\`; wrap it in another component that takes the content`,
          node.loc,
        );
      }
    }
    if (
      definedComponents.has(node.name) ||
      ownValue(options.platformComponents, node.name) !== undefined
    ) {
      report("component/duplicate", `duplicate component \`${node.name}\``, node.loc);
    }
    definedComponents.set(node.name, node);
  }
  /**
   * Precomputes the strictest HTML context in which `=slot` appears inside each component body
   * using a single-pass reverse-edge graph and worklist propagation on the 3-level lattice
   * (`normal < foreign < rcdata`), guaranteeing O(V + E) time and zero cross-component recursion.
   */
  const slotHtmlContexts = new Map<string, HtmlContext>();
  if (isHtmlFormat) {
    const reverseDeps = new Map<string, Set<string>>();
    for (const name of definedComponents.keys()) slotHtmlContexts.set(name, "normal");
    const addReverseDep = (callee: string, caller: string): void => {
      let callers = reverseDeps.get(callee);
      if (callers === undefined) {
        callers = new Set();
        reverseDeps.set(callee, callers);
      }
      callers.add(caller);
    };
    const scanSlot = (
      owner: string,
      list: readonly Node[],
      ctx: HtmlContext,
      enclosing: readonly string[],
    ): HtmlContext => {
      let result: HtmlContext = "normal";
      for (const n of list) {
        if (n.kind === "output" && isSlotOutput(n)) {
          result = stricterHtmlContext(result, ctx);
          for (const callee of enclosing) addReverseDep(callee, owner);
        } else if (n.kind === "element") {
          if (isComponentTag(n.tag)) {
            if (n.children.length > 0) {
              const nextEnclosing = definedComponents.has(n.tag)
                ? [...enclosing, n.tag]
                : enclosing;
              result = stricterHtmlContext(result, scanSlot(owner, n.children, ctx, nextEnclosing));
            }
          } else {
            const nextCtx = childHtmlContext(n.tag.toLowerCase(), ctx);
            result = stricterHtmlContext(result, scanSlot(owner, n.children, nextCtx, enclosing));
          }
        } else if (n.kind === "if") {
          result = stricterHtmlContext(result, scanSlot(owner, n.consequent, ctx, enclosing));
          result = stricterHtmlContext(result, scanSlot(owner, n.alternate, ctx, enclosing));
        } else if (n.kind === "each") {
          if (n.item !== SLOT) {
            result = stricterHtmlContext(result, scanSlot(owner, n.body, ctx, enclosing));
          }
          result = stricterHtmlContext(result, scanSlot(owner, n.alternate, ctx, enclosing));
        }
      }
      return result;
    };
    const queue: string[] = [];
    for (const [name, definition] of definedComponents) {
      const direct = scanSlot(name, definition.body, "normal", []);
      if (direct !== "normal") {
        slotHtmlContexts.set(name, direct);
        queue.push(name);
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const callee = queue[i];
      if (callee === undefined) continue;
      const calleeCtx = slotHtmlContexts.get(callee) ?? "normal";
      for (const caller of reverseDeps.get(callee) ?? []) {
        const prev = slotHtmlContexts.get(caller) ?? "normal";
        const next = stricterHtmlContext(prev, calleeCtx);
        if (next !== prev) {
          slotHtmlContexts.set(caller, next);
          queue.push(caller);
        }
      }
    }
  }
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
  const used = new Set<string>();
  let nextId = 0;
  /**
   * Prop-type combinations already checked for each component body. Since checking depends
   * only on prop types, skipping duplicates prevents exponential blowup with nested placements.
   */
  const walkedComponents = new Set<string>();
  let instantiated = 0;
  let instantiationReported = false;
  /**
   * Cost of checking and compiling a component body once: count of body nodes, attributes,
   * expression values/operators/filters, plus the number of props. Content passed to a component
   * inside the body counts once for each place it is output.
   */
  const costOf = (node: Node): number =>
    node.kind === "element"
      ? node.attrs.reduce(
          (n, a) => n + 1 + (a.value.kind === "expr" ? exprSize(a.value.expr) : 0),
          1,
        )
      : node.kind === "if"
        ? 1 + exprSize(node.test)
        : node.kind === "each"
          ? 1 + exprSize(node.list)
          : node.kind === "output"
            ? 1 + exprSize(node.expr)
            : 1;
  const bodyCost = createExpansion(definedComponents, costOf);
  const sizeOf = (definition: Extract<Node, { kind: "component" }>): number =>
    definition.props.length + bodyCost.ofComponent(definition.name);
  // Outside components, slot content expanded at each `=slot` is hidden work not visible at the
  // call site, so it counts toward the same limit as component bodies.
  instantiated = bodyCost.ofList(nodes) - createExpansion(new Map(), costOf).ofList(nodes);
  if (!(instantiated <= limits.ops)) {
    report(
      "limit/ops",
      `expanding component slot content exceeds the limit of ${limits.ops}; pass less content or output it in fewer places`,
      { line: 1, column: 1 },
    );
    instantiationReported = true;
  }
  /** Names of components whose body has been checked. Unplaced components are checked afterward. */
  const placedComponents = new Set<string>();
  const typeKey = createTypeKey();

  /** Formats `text` as a template string literal matching the quoting style of `span`. */
  const formatStringLiteral = (text: string, span: ArgSpan): string | undefined => {
    if (
      span.raw === true &&
      !text.includes(RAW_QUOTE) &&
      !text.startsWith('"') &&
      !text.endsWith('"')
    ) {
      return `${RAW_QUOTE}${text}${RAW_QUOTE}`;
    }
    if (/[\r\n]/.test(text)) return undefined;
    return `"${text.replace(/[\\"{]/g, (c) => `\\${c}`)}"`;
  };

  /** Validates the literal format argument of `date(format)`, regardless of schema availability. */
  const checkDateFilter = (expr: Extract<Expr, { kind: "filter" }>): void => {
    if (expr.args.length !== 1 || typeof expr.args[0] !== "string") return;
    const format = expr.args[0];
    const span = expr.argSpans?.[0];
    const loc = span?.loc ?? expr.loc;
    for (const issue of checkDateFormat(format)) {
      let fix: Fix | undefined;
      if (issue.replacement !== undefined && span !== undefined) {
        const text = formatStringLiteral(issue.replacement, span);
        if (text !== undefined) fix = { start: span.start, end: span.end, text };
      }
      let suggestion: Suggestion | undefined;
      if (issue.suggestion !== undefined && span !== undefined) {
        const prefix = format.slice(0, issue.suggestion.start);
        const safePrefix = span.raw === true ? !/[\r\n]/.test(prefix) : !/["\\{\r\n]/.test(prefix);
        if (safePrefix) {
          const quoteLen = span.raw === true ? RAW_QUOTE.length : 1;
          suggestion = suggest(
            span.loc,
            quoteLen + issue.suggestion.start,
            issue.suggestion.length,
            issue.suggestion.text,
          );
        }
      }
      report("filter/date-format", issue.message, loc, suggestion, fix);
    }
  };

  const filterOf = (name: string) => {
    const builtin = ownValue(BUILTIN_FILTERS, name);
    if (builtin !== undefined) return builtin;
    const platform = ownValue(options.filters, name);
    return platform === undefined ? undefined : toFilterDefinition(platform, () => undefined);
  };

  /** Expression key used for condition narrowing. Only paths and filter calls have keys. */
  const exprKeys = new WeakMap<Scope, Map<Expr, string | undefined>>();
  /** Cache keys so chained filters do not recompute inner expression keys. */
  const exprKey = (expr: Expr, scope: Scope): string | undefined => {
    const cache = exprKeys.get(scope) ?? new Map<Expr, string | undefined>();
    exprKeys.set(scope, cache);
    if (cache.has(expr)) return cache.get(expr);
    const key = exprKeyUncached(expr, scope);
    cache.set(expr, key);
    return key;
  };
  const exprKeyUncached = (expr: Expr, scope: Scope): string | undefined => {
    if (expr.kind === "path") {
      const [first, ...rest] = expr.segments;
      const binding = first === undefined ? undefined : lookup(scope, first);
      return binding === undefined ? undefined : [binding.id, ...rest].join(".");
    }
    if (expr.kind === "filter") {
      const input = expr.named === undefined ? exprKey(expr.input, scope) : undefined;
      return input === undefined ? undefined : filterKey(input, expr.name, expr.args);
    }
    return undefined;
  };

  const boolean = (): Resolved => ({
    kind: "boolean",
    nullable: false,
    schema: BOOLEAN_SCHEMA,
    key: "",
  });

  /** Reports values whose type is invalid for the given output position. */
  const checkPosition = (current: Resolved, position: Position, guards: Guards, loc: Loc): void => {
    // Skip unknown types to avoid cascading errors from an earlier diagnostic.
    if (current.kind === "unknown") return;
    const { key } = current;
    const shown = displayKey(key);
    const label = shown === "" ? "this expression" : `\`${shown}\``;
    if (
      position !== "test" &&
      position !== "prop" &&
      position !== "data" &&
      position !== "attr" &&
      position !== "url" &&
      position !== "url-list" &&
      current.nullable &&
      !guards.has(key)
    ) {
      report(
        "type/nullable",
        shown === ""
          ? "this expression may be null; check it with `if` or provide a fallback with `??`"
          : `${label} may be null; write \`if ${shown} { =${shown} }\` or \`=${shown} ?? "..."\``,
        loc,
      );
    }
    if (isUnreached(current, key, guards)) return;
    switch (position) {
      case "attr":
        if (current.kind === "boolean" || current.kind === "null") break;
        if (current.kind !== "string" && current.kind !== "number") {
          report("type/not-printable", `${label} is ${current.kind} and cannot be printed`, loc);
        } else if (isHtml(current.schema)) {
          report(
            "type/html-in-attribute",
            `${label} is HTML and cannot be printed in an attribute`,
            loc,
          );
        }
        break;
      case "url":
      case "url-list":
        if (current.kind === "null") break;
        if (!(current.kind === "string" && isUri(current.schema))) {
          report(
            "type/url-required",
            `URL attributes only accept fields with \`format: "uri"\` (${label})`,
            loc,
          );
        } else if (position === "url-list" && isFragmentUrl(current.schema)) {
          report(
            "type/url-required",
            `multi-URL attributes cannot accept interpolated \`#...\` strings (${label}); pass a field with \`format: "uri"\``,
            loc,
          );
        }
        break;
      case "text":
      case "plain-text":
      case "platform":
        if (current.kind !== "string" && current.kind !== "number") {
          report("type/not-printable", `${label} is ${current.kind} and cannot be printed`, loc);
        } else if (position === "platform" && isHtml(current.schema)) {
          report(
            "type/html-in-attribute",
            `${label} is HTML and cannot be printed in an attribute`,
            loc,
          );
        } else if (position === "plain-text" && isHtml(current.schema)) {
          report(
            "type/html-context",
            `${label} is HTML and cannot be output inside ${RESTRICTED_HTML_LIST}`,
            loc,
          );
        }
        break;
      case "data":
        if (current.kind === "object" || current.kind === "array") {
          report("type/not-printable", `${label} is ${current.kind} and cannot be printed`, loc);
        }
        break;
      case "list":
        if (current.kind !== "array") report("type/not-list", `${label} is not a list`, loc);
        break;
      case "test":
      case "prop":
        break;
    }
  };

  /** Resolves the type of an expression and reports invalid references for the position. */
  const resolve = (
    expr: Expr,
    scope: Scope,
    guards: Guards,
    position: Position,
  ): Resolved | undefined => {
    switch (expr.kind) {
      case "literal": {
        const schema = literalSchema(expr.value);
        if (expr.value === null) {
          const resolved: Resolved = { kind: "null", nullable: true, schema, key: "" };
          checkPosition(resolved, position, guards, expr.loc);
          return resolved;
        }
        const resolved: Resolved = extendDescribed(describe(schema), { key: "" });
        checkPosition(resolved, position, guards, expr.loc);
        return resolved;
      }
      case "range": {
        if (position !== "list")
          report("type/position", "ranges are only allowed as the list of `each`", expr.loc);
        if (expr.to < expr.from)
          report("type/range", "range end is smaller than range start", expr.loc);
        return {
          kind: "array",
          nullable: false,
          schema: {
            type: "array",
            maxItems: Math.max(0, expr.to - expr.from + 1),
            items: NUMBER_SCHEMA,
          },
          key: "",
        };
      }
      case "cond":
        return resolveConditional(expr, scope, guards, position);
      case "concat":
        return resolveConcat(expr, scope, guards, position);
      case "not":
        resolve(expr.operand, scope, guards, "test");
        if (position !== "test")
          report("type/position", "`not` is only allowed in conditions", expr.loc);
        return boolean();
      case "binary": {
        if (expr.op === "??") return resolveCoalesce(expr, scope, guards, position);
        const left = resolve(expr.left, scope, guards, "test");
        // The right side of `a and b` only runs when the left is truthy, so apply facts from the left.
        const rightGuards =
          expr.op === "and"
            ? new Set([...guards, ...guardsOf(expr.left, (e) => exprKey(e, scope))])
            : guards;
        const right = resolve(expr.right, scope, rightGuards, "test");
        if (COMPARE_OPS.has(expr.op)) {
          for (const side of [left, right]) {
            if (
              side === undefined ||
              side.kind === "unknown" ||
              isUnreached(side, side.key, guards)
            )
              continue;
            const shown = displayKey(side.key);
            if (side.kind !== "number") {
              report("type/not-number", `\`${expr.op}\` can only compare numbers`, expr.loc);
            } else if (side.nullable && !guards.has(side.key)) {
              report(
                "type/nullable",
                `${shown === "" ? "this expression" : `\`${shown}\``} may be null; check it before comparing`,
                expr.loc,
              );
            }
          }
        }
        if (position !== "test")
          report(
            "type/position",
            "comparisons and logical operators are only allowed in conditions",
            expr.loc,
          );
        return boolean();
      }
      case "filter": {
        const input = resolve(expr.input, scope, guards, "prop");
        const filter = filterOf(expr.name);
        if (filter === undefined) {
          const closest = closestName(expr.name, [
            ...Object.keys(BUILTIN_FILTERS),
            ...Object.keys(options.filters ?? {}),
          ]);
          const hint =
            ownValue(FOREIGN_FILTERS, expr.name) ??
            (closest === undefined ? undefined : `did you mean \`${closest}\`?`);
          report(
            "filter/unknown",
            `unknown filter \`${expr.name}\`${hint === undefined ? "" : `; ${hint}`}`,
            expr.loc,
            ownValue(FOREIGN_FILTERS, expr.name) === undefined
              ? suggest(expr.loc, 0, expr.name.length, closest)
              : undefined,
          );
          return undefined;
        }
        if (expr.name === "date") checkDateFilter(expr);
        // Unknown types come from earlier errors or unplaced component props.
        if (input === undefined || input.kind === "unknown") return undefined;
        if (isUnreached(input, input.key, guards)) return undefined;
        // `json` serializes null as `null`.
        if (input.nullable && !guards.has(input.key) && expr.name !== "json") {
          const shown = displayKey(input.key);
          report(
            "type/nullable",
            `${shown === "" ? "this expression" : `\`${shown}\``} may be null; check it before applying a filter`,
            expr.loc,
          );
        }
        if (expr.name === "t") {
          checkMessage(expr, scope, guards);
        } else if (expr.named !== undefined) {
          report(
            "filter/argument",
            `\`${expr.name}\` does not accept named arguments; only \`t\` does, like \`"key" | t(name=value)\``,
            expr.loc,
          );
        }
        const result = filter.check(input, expr.args);
        if (!result.ok) {
          // Without a schema, `json` serializes values dynamically based on their runtime type.
          if (rootSchema === undefined && expr.name === "json" && expr.args.length === 0) {
            return undefined;
          }
          report("filter/type", `\`${expr.name}\`: ${result.message}`, expr.loc);
          return undefined;
        }
        const described = describe(result.schema);
        const resolved: Resolved = extendDescribed(described, {
          nullable: result.nullable || described.nullable,
          key: exprKey(expr, scope) ?? "",
        });
        checkPosition(resolved, position, guards, expr.loc);
        return resolved;
      }
      case "path":
        break;
    }
    const [first, ...rest] = expr.segments;
    if (first === undefined) return undefined;
    const binding = lookup(scope, first);
    if (binding === undefined) {
      observer?.unknown?.(
        expr.loc,
        first,
        new Map([...scope].map(([name, { schema }]) => [name, schema])),
      );
      const closest = closestName(first, [...scope.keys()]);
      const hint =
        scope.get(SLOT)?.slot === true && (first === "children" || first === "content")
          ? "the content passed to a component is written as `=slot`"
          : closest === undefined
            ? undefined
            : `did you mean \`${closest}\`?`;
      report(
        "type/unknown-field",
        `\`${first}\` is not in the schema${hint === undefined ? "" : `; ${hint}`}`,
        expr.loc,
        hint === undefined || !hint.startsWith("did you mean")
          ? undefined
          : suggest(expr.loc, 0, first.length, closest),
      );
      return undefined;
    }
    if (binding.slot === true) {
      report(
        "component/slot-use",
        "`slot` is the content passed to the component; write `=slot` on its own where the content goes",
        expr.loc,
      );
      return undefined;
    }
    if (binding.loop === true && rest.length === 0) {
      report(
        "type/loop",
        "`loop` cannot be used as a value; access a property like `loop.index`",
        expr.loc,
      );
      return undefined;
    }
    let key = binding.id;
    let current = describe(binding.schema);
    const types = [binding.schema];
    /** Code units from the start of the path to the segment being resolved. */
    let written = first.length + 1;
    for (const segment of rest) {
      const shownKey = displayKey(key);
      if (current.nullable && !guards.has(key)) {
        report(
          "type/nullable",
          `\`${shownKey}\` may be null; check it with \`if\` before accessing properties`,
          expr.loc,
        );
      }
      if (current.kind === "unknown" || isUnreached(current, key, guards)) return undefined;
      if (current.kind !== "object") {
        const sized =
          (current.kind === "array" || current.kind === "string") &&
          (segment === "length" || segment === "size" || segment === "count");
        report(
          "type/not-object",
          `\`${shownKey}\` has no properties${sized ? `; write \`${shownKey} | size\` for its length` : ""}`,
          expr.loc,
        );
        return undefined;
      }
      let next: JsonSchema | undefined;
      let candidates: readonly string[];
      const properties = new Map<string, JsonSchema>();
      if (current.variants !== undefined) {
        const narrowed = narrowVariants(current.variants, key, guards);
        const schemas = narrowed.map((v) => ownValue(v.properties, segment));
        const defined = schemas.filter((schema) => schema !== undefined);
        next = defined.length === schemas.length ? defined[0] : undefined;
        candidates = narrowed.flatMap((v) => Object.keys(v.properties ?? {}));
        for (const [name, schema] of narrowed.flatMap((v) => Object.entries(v.properties ?? {}))) {
          if (!properties.has(name)) properties.set(name, schema);
        }
        const first = defined[0];
        if (
          next !== undefined &&
          first !== undefined &&
          !defined.every((s) => sameType(first, s))
        ) {
          report(
            "type/variant",
            `\`${shownKey}.${segment}\` has different types across variants; narrow it with a discriminator check like \`if ${shownKey}.type == "..."\``,
            expr.loc,
          );
          return undefined;
        }
        if (next === undefined && schemas.some((schema) => schema !== undefined)) {
          report(
            "type/variant",
            `\`${shownKey}.${segment}\` is only present on some variants; narrow it with a discriminator check like \`if ${shownKey}.type == "..."\``,
            expr.loc,
          );
          return undefined;
        }
      } else {
        const props = current.schema.properties ?? {};
        next = ownValue(props, segment);
        candidates = Object.keys(props);
        for (const [name, schema] of Object.entries(props)) properties.set(name, schema);
      }
      if (next === undefined) {
        observer?.unknown?.(expr.loc, segment, properties);
        const hint = closestName(segment, candidates);
        report(
          "type/unknown-field",
          `\`${shownKey}.${segment}\` is not in the schema${hint === undefined ? "" : `; did you mean \`${hint}\`?`}`,
          expr.loc,
          suggest(expr.loc, written, segment.length, hint),
        );
        return undefined;
      }
      written += segment.length + 1;
      key = `${key}.${segment}`;
      current = describe(next);
      types.push(next);
    }
    observer?.path?.(expr.loc, expr.segments, types);
    const resolved: Resolved = extendDescribed(current, { key });
    checkPosition(resolved, position, guards, expr.loc);
    return resolved;
  };

  /**
   * Resolves the type of `??`. Chains like `a ?? b ?? c` are checked as a flat list
   * regardless of grouping. Each operand must fit the output position. Outside body text,
   * HTML-ness must match across all operands. Lists and objects are disallowed.
   */
  const resolveCoalesce = (
    expr: Extract<Expr, { kind: "binary" }>,
    scope: Scope,
    guards: Guards,
    position: Position,
  ): Resolved | undefined => {
    const operands = coalesceOperands(expr).map((operand) =>
      resolve(operand, scope, guards, "prop"),
    );
    const resolved = operands.filter((operand) => operand !== undefined);
    // Still validate known branches against the output position (e.g. URL attributes in schemaless mode).
    if (resolved.length !== operands.length || resolved.some((r) => r.kind === "unknown")) {
      for (const r of resolved) {
        if (r.kind !== "unknown" && r.kind !== "null") {
          checkPosition(
            extendDescribed(r, { nullable: false, key: "" }),
            position,
            guards,
            expr.loc,
          );
        }
      }
      return undefined;
    }
    if (resolved.some((r) => r.kind !== "null" && !SCALAR_KINDS.has(r.kind))) {
      report(
        "type/coalesce",
        "`??` only supports strings, numbers, and booleans; use `if value { } else { }` for lists and objects",
        expr.loc,
      );
      return undefined;
    }
    const last = resolved[resolved.length - 1];
    const values = resolved.filter((r) => r.kind !== "null");
    const first = values[0];
    if (last === undefined) return undefined;
    if (first === undefined) {
      checkPosition(last, position, guards, expr.loc);
      return last;
    }
    // The result is nullable only when every operand can be null.
    const nullable = resolved.every((r) => r.kind === "null" || (r.nullable && !guards.has(r.key)));
    values.forEach((value, i) => {
      const isLast = i === values.length - 1;
      checkPosition(
        extendDescribed(value, {
          nullable: isLast && nullable,
          key: isLast && last === value ? value.key : "",
        }),
        position,
        guards,
        expr.loc,
      );
    });
    // Body text emits each operand using its own type, so mixed kinds are allowed there.
    const bodyText = position === "text" || position === "plain-text";
    if (!bodyText && values.some((v) => v.kind !== first.kind)) {
      report(
        "type/coalesce-kind",
        "`??` operands cannot mix different types except in body text",
        expr.loc,
      );
    }
    if (!bodyText && values.some((v) => isHtml(v.schema) !== isHtml(first.schema))) {
      report(
        "type/coalesce-html",
        "`??` operands cannot mix HTML and non-HTML values except in body text",
        expr.loc,
      );
    }
    // Fold all operand schemas together so differing formats (e.g. URI + fragment + plain string)
    // always degrade to a plain string without a format. Attribute positions also check each operand.
    let schema = first.schema;
    for (let i = 1; i < values.length; i++) {
      const next = values[i];
      if (next === undefined || next.kind !== first.kind) continue;
      const merged = mergeSchemas(schema, next.schema);
      if (merged !== undefined) schema = merged;
    }
    return extendDescribed(describe(schema), { nullable, key: "" });
  };

  /** Placeholder names of each message that `t` has looked up. */
  const placeholders = new Map<string, readonly string[]>();

  /**
   * Checks a use of `t`: the key is a known message, every value passed by name is a string or a
   * number that is not null and not HTML, and the values match the placeholders of the message.
   */
  const checkMessage = (
    expr: Extract<Expr, { kind: "filter" }>,
    scope: Scope,
    guards: Guards,
  ): void => {
    const passed = new Set<string>();
    /** Where a value named `count` that is not a number is written. */
    let textCount: Loc | undefined;
    for (const { name, value, loc } of expr.named ?? []) {
      if (passed.has(name)) {
        report("filter/argument", `the value \`${name}\` is passed to \`t\` twice`, loc);
      }
      passed.add(name);
      const resolved = resolve(value, scope, guards, "prop");
      if (resolved === undefined || resolved.kind === "unknown") continue;
      if (name === "count" && resolved.kind === "string") textCount = loc;
      if (isUnreached(resolved, resolved.key, guards)) continue;
      const shown = displayKey(resolved.key);
      const label = shown === "" ? "this value" : `\`${shown}\``;
      if (resolved.kind !== "string" && resolved.kind !== "number") {
        report(
          "filter/type",
          `\`t\`: ${label} is ${resolved.kind}; message placeholders only accept strings and numbers`,
          loc,
        );
      } else if (resolved.nullable && !guards.has(resolved.key)) {
        report(
          "type/nullable",
          `${label} may be null; provide a fallback, like \`${name}=${shown === "" ? "value" : shown} ?? "..."\``,
          loc,
        );
      } else if (isHtml(resolved.schema)) {
        report(
          "filter/type",
          `\`t\`: ${label} is HTML and cannot be used as a message placeholder value`,
          loc,
        );
      }
    }
    if (expr.input.kind !== "literal") {
      report(
        "filter/argument",
        "`t` can only be applied to a string literal message key",
        expr.loc,
      );
      return;
    }
    if (typeof expr.input.value !== "string") return;
    const key = expr.input.value;
    const message = ownValue(options.messages, key);
    if (message === undefined) {
      const listed = options.messageKeys?.includes(key) === true;
      if (listed || (options.messageKeys === undefined && options.messages === undefined)) return;
      const hint = closestName(key, [
        ...(options.messageKeys ?? []),
        ...Object.keys(options.messages ?? {}),
      ]);
      report(
        "filter/unknown-message",
        `unknown message key \`${key}\`${hint === undefined ? "" : `; did you mean \`${hint}\`?`}`,
        expr.loc,
        // Keys appear verbatim after opening quotes in single-line raw strings and unescaped regular strings.
        /[\r\n]/.test(key)
          ? undefined
          : expr.input.raw === true
            ? suggest(expr.input.loc, RAW_QUOTE.length, key.length, hint)
            : /["\\{]/.test(key)
              ? undefined
              : suggest(expr.input.loc, 1, key.length, hint),
      );
      return;
    }
    const plural = typeof message !== "string";
    if (plural && ownValue(message, "other") === undefined) {
      report(
        "filter/message-form",
        `plural message \`${key}\` is missing the required \`other\` fallback form`,
        expr.loc,
      );
    }
    if (plural && textCount !== undefined) {
      report(
        "filter/type",
        `\`t\`: \`count\` selects the plural form of \`${key}\` and must be a number`,
        textCount,
      );
    }
    // Plural messages require `count` even when no form contains a `{count}` placeholder.
    const names = placeholders.get(key) ?? [
      ...new Set([...messagePlaceholders(message), ...(plural ? ["count"] : [])]),
    ];
    placeholders.set(key, names);
    for (const { name, loc } of expr.named ?? []) {
      if (names.includes(name)) continue;
      const hint = closestName(name, names);
      report(
        "filter/unknown-placeholder",
        `message \`${key}\` has no \`{${name}}\` placeholder${hint === undefined ? "" : `; did you mean \`${hint}\`?`}`,
        loc,
        suggest(loc, 0, name.length, hint),
      );
    }
    for (const name of names) {
      if (passed.has(name)) continue;
      report(
        "filter/missing-placeholder",
        plural && name === "count"
          ? `plural message \`${key}\` requires a \`count\` argument; write \`"${key}" | t(count=...)\``
          : `message \`${key}\` requires a value for \`{${name}}\`; write \`"${key}" | t(${name}=...)\``,
        expr.loc,
      );
    }
  };

  /**
   * Resolves the type of a string with embedded values. Embedded values must be non-null strings
   * or numbers (not HTML). Strings starting with `#` receive `format: "uri"` for single-URL
   * attributes, but are rejected for multi-URL attributes (`srcset`, `ping`).
   */
  const resolveConcat = (
    expr: Extract<Expr, { kind: "concat" }>,
    scope: Scope,
    guards: Guards,
    position: Position,
  ): Resolved => {
    for (const part of expr.parts) {
      if (part.kind === "literal") continue;
      const value = resolve(part, scope, guards, "prop");
      if (value === undefined || value.kind === "unknown" || isUnreached(value, value.key, guards))
        continue;
      const shown = displayKey(value.key);
      const label = shown === "" ? "this value" : `\`${shown}\``;
      if (value.kind !== "string" && value.kind !== "number") {
        report(
          "type/embed",
          `${label} is ${value.kind} and cannot be embedded in a string; only strings and numbers are allowed`,
          part.loc,
        );
      } else if (value.nullable && !guards.has(value.key)) {
        report(
          "type/nullable",
          `${label} may be null; provide a fallback inside the braces, like \`{${shown === "" ? "value" : shown} ?? "..."}\``,
          part.loc,
        );
      } else if (isHtml(value.schema)) {
        report(
          "type/embed",
          `${label} is HTML and cannot be embedded in a string; output it directly as \`=${shown === "" ? "value" : shown}\``,
          part.loc,
        );
      }
    }
    const resolved: Resolved = {
      kind: "string",
      nullable: false,
      schema: concatSchema(expr),
      key: "",
    };
    if (position === "url-list") {
      report(
        "type/url-required",
        'multi-URL attributes such as `srcset` and `ping` cannot use embedded values; pass a field with `format: "uri"`',
        expr.loc,
      );
      return resolved;
    }
    if (position === "url" && !isUri(resolved.schema)) {
      report(
        "type/url-required",
        'a URL attribute accepts text with embedded values only when the text starts with `#`; pass any other URL as a field with `format: "uri"`',
        expr.loc,
      );
      return resolved;
    }
    checkPosition(resolved, position, guards, expr.loc);
    return resolved;
  };

  /** Branches of an inline `if` chain, each with the facts known when it is chosen. */
  const branchesOf = (
    expr: Extract<Expr, { kind: "cond" }>,
    scope: Scope,
    guards: Guards,
  ): { readonly value: Expr | undefined; readonly guards: Guards }[] => {
    const branches: { readonly value: Expr | undefined; readonly guards: Guards }[] = [];
    for (let current: Expr | undefined = expr; ;) {
      if (current?.kind !== "cond") {
        branches.push({ value: current, guards });
        return branches;
      }
      resolve(current.test, scope, guards, "test");
      const facts = guardsOf(current.test, (e) => exprKey(e, scope));
      branches.push({ value: current.consequent, guards: new Set([...guards, ...facts]) });
      current = current.alternate;
    }
  };

  /**
   * Resolves the type of an inline `if`. Every branch must fit the position, and the branches that
   * are not null must have the same type. Without `else`, the value can be null.
   */
  const resolveConditional = (
    expr: Extract<Expr, { kind: "cond" }>,
    scope: Scope,
    guards: Guards,
    position: Position,
  ): Resolved | undefined => {
    const branches = branchesOf(expr, scope, guards);
    const resolved: { readonly type: Resolved; readonly guards: Guards }[] = [];
    let nullable = false;
    let hasUnknown = false;
    for (const branch of branches) {
      if (branch.value === undefined) {
        nullable = true;
        continue;
      }
      const type = resolve(branch.value, scope, branch.guards, position);
      if (type === undefined || type.kind === "unknown") {
        hasUnknown = true;
        continue;
      }
      if (type.kind === "null" || (type.nullable && !branch.guards.has(type.key))) nullable = true;
      if (type.kind !== "null") resolved.push({ type, guards: branch.guards });
    }
    if (hasUnknown) return undefined;
    const first = resolved[0]?.type;
    if (first === undefined) {
      return { kind: "null", nullable: true, schema: { type: "null" }, key: "" };
    }
    for (const { type } of resolved) {
      const sameKind =
        type.kind === first.kind && (SCALAR_KINDS.has(type.kind) || type.schema === first.schema);
      if (!sameKind) {
        report(
          "type/conditional-kind",
          "the values of an inline `if` must have the same type; for example, write strings in every branch",
          expr.loc,
        );
        return undefined;
      }
      if (isHtml(type.schema) !== isHtml(first.schema)) {
        report(
          "type/conditional-html",
          "the values of an inline `if` cannot mix HTML and non-HTML values; use an `if` block instead",
          expr.loc,
        );
        return undefined;
      }
    }
    // Fold all branch schemas together so differing formats (e.g. URI + fragment + plain string)
    // always degrade to a plain string without a format.
    let schema = first.schema;
    for (let i = 1; i < resolved.length; i++) {
      const next = resolved[i]?.type.schema;
      if (next === undefined) continue;
      const merged = mergeSchemas(schema, next);
      if (merged !== undefined) schema = merged;
    }
    return extendDescribed(describe(schema), { nullable, key: "" });
  };

  /**
   * Checks a value output. When the whole value is an inline `if`, each branch is checked as its own
   * output, so branches may mix types, and a missing `else` outputs nothing.
   */
  const checkOutput = (
    expr: Expr,
    scope: Scope,
    guards: Guards,
    htmlContext: HtmlContext,
  ): void => {
    if (expr.kind !== "cond") {
      const pos: Position =
        format.base === "tree" && htmlContext !== "normal" ? "plain-text" : outputPosition;
      resolve(expr, scope, guards, pos);
      return;
    }
    for (const branch of branchesOf(expr, scope, guards)) {
      if (branch.value !== undefined) checkOutput(branch.value, scope, branch.guards, htmlContext);
    }
  };

  /** Type of a value passed on as a whole, nullable when it can be null at this point. */
  const valueSchema = (expr: Expr, scope: Scope, guards: Guards): JsonSchema | undefined => {
    const described = resolve(expr, scope, guards, "prop");
    if (described === undefined) return undefined;
    if (described.kind === "unknown") return described.schema;
    const guarded = described.kind !== "null" && (!described.nullable || guards.has(described.key));
    return guarded ? described.schema : withNull(described.schema);
  };

  /** True if `expr` is known to always evaluate to `null`, without emitting diagnostics. */
  const isAlwaysNullExpr = (expr: Expr, scope: Scope, guards: Guards): boolean => {
    if (expr.kind === "path") {
      const [first, ...rest] = expr.segments;
      const binding = first === undefined ? undefined : lookup(scope, first);
      if (binding === undefined || binding.loop === true || binding.slot === true) return false;
      let key = binding.id;
      let current = describe(binding.schema);
      for (const segment of rest) {
        if (current.kind !== "object") return false;
        let next: JsonSchema | undefined;
        if (current.variants !== undefined) {
          const narrowed = narrowVariants(current.variants, key, guards);
          const schemas = narrowed.map((v) => ownValue(v.properties, segment));
          next = schemas.every((s) => s !== undefined) ? schemas[0] : undefined;
        } else {
          next = ownValue(current.schema.properties, segment);
        }
        if (next === undefined) return false;
        key = `${key}.${segment}`;
        current = describe(next);
      }
      return current.kind === "null";
    }
    return false;
  };

  /** True if a condition in `let` can never hold (mirrors `compile.ts`'s `neverHolds`). */
  const letNeverHolds = (test: Expr, scope: Scope, guards: Guards): boolean => {
    if (test.kind === "binary") {
      if (test.op === "and") {
        const rightGuards = new Set([...guards, ...guardsOf(test.left, (e) => exprKey(e, scope))]);
        return (
          letNeverHolds(test.left, scope, guards) || letNeverHolds(test.right, scope, rightGuards)
        );
      }
      if (test.op === "!=") {
        if (test.right.kind === "literal" && test.right.value === null) {
          return isAlwaysNullExpr(test.left, scope, guards);
        }
        if (test.left.kind === "literal" && test.left.value === null) {
          return isAlwaysNullExpr(test.right, scope, guards);
        }
      }
      if (test.op === "==") {
        if (test.right.kind === "literal" && test.right.value !== null) {
          return isAlwaysNullExpr(test.left, scope, guards);
        }
        if (test.left.kind === "literal" && test.left.value !== null) {
          return isAlwaysNullExpr(test.right, scope, guards);
        }
      }
      return false;
    }
    return isAlwaysNullExpr(test, scope, guards);
  };

  type LetContext = { readonly scope: Scope; readonly guards: Guards };
  const letHooks: LetHooks<LetContext> = {
    value: (expr, { scope, guards }) => valueSchema(expr, scope, guards),
    list: (expr, { scope, guards }) => {
      const list = resolve(expr, scope, guards, "list");
      return list?.kind === "array" ? list.schema : undefined;
    },
    test: (expr, { scope, guards }) => {
      resolve(expr, scope, guards, "test");
      return {
        scope,
        guards: new Set([...guards, ...guardsOf(expr, (e) => exprKey(e, scope))]),
      };
    },
    neverHolds: (expr, { scope, guards }) => letNeverHolds(expr, scope, guards),
    item: ({ scope, guards }, name, schema) => {
      const inner = new Map(scope);
      inner.set(name, { id: `${name}#${nextId++}`, schema: schema ?? {} });
      inner.set("loop", { id: `loop#${nextId++}`, schema: LOOP_SCHEMA, loop: true });
      return { scope: inner, guards };
    },
    bind: (node, { scope, guards }) => ({ scope: checkLet(node, scope, guards), guards }),
    report,
  };

  const reportSlotForm = (loc: Loc): void => {
    report(
      "component/slot-form",
      "component content (`=slot`) is only supported in element-tree formats; pass values via props",
      loc,
    );
  };

  /** Checks `let` and returns the scope of the nodes after it. */
  const checkLet = (node: Extract<Node, { kind: "let" }>, scope: Scope, guards: Guards): Scope => {
    if (scope.has(node.name) || node.name === "loop") {
      report(
        "let/duplicate",
        `\`${node.name}\` is already defined here; choose another name for this \`let\``,
        node.loc,
      );
    }
    const schema =
      node.value.kind === "output"
        ? valueSchema(node.value.expr, scope, guards)
        : letSchema(node.value, { scope, guards }, letHooks);
    const inner = new Map(scope);
    inner.set(node.name, {
      id: `${node.name}#${nextId++}`,
      schema: schema ?? {},
    });
    return inner;
  };

  const walk = (
    list: readonly Node[],
    outer: Scope,
    guards: Guards,
    componentStack: readonly StackEntry[],
    htmlContext: HtmlContext,
  ): void => {
    let scope = outer;
    for (const node of list) {
      switch (node.kind) {
        case "text":
          break;
        case "let":
          scope = checkLet(node, scope, guards);
          break;
        case "output":
          if (isSlotOutput(node) && scope.get(SLOT)?.slot === true) {
            if (format.base !== "tree") reportSlotForm(node.loc);
            break;
          }
          checkOutput(node.expr, scope, guards, htmlContext);
          break;
        case "struct":
          walk(node.children, scope, guards, componentStack, htmlContext);
          break;
        case "entry":
          walk([node.value], scope, guards, componentStack, htmlContext);
          break;
        case "if": {
          resolve(node.test, scope, guards, "test");
          const consequentGuards = new Set([
            ...guards,
            ...guardsOf(node.test, (e) => exprKey(e, scope)),
          ]);
          walk(node.consequent, scope, consequentGuards, componentStack, htmlContext);
          walk(node.alternate, scope, guards, componentStack, htmlContext);
          break;
        }
        case "each": {
          const list = resolve(node.list, scope, guards, "list");
          const itemSchema = list?.kind === "array" ? list.schema.items : undefined;
          const inner = new Map(scope);
          inner.set(node.item, {
            id: `${node.item}#${nextId++}`,
            schema: itemSchema ?? {},
          });
          inner.set("loop", { id: `loop#${nextId++}`, schema: LOOP_SCHEMA, loop: true });
          walk(node.body, inner, guards, componentStack, htmlContext);
          walk(node.alternate, scope, guards, componentStack, htmlContext);
          break;
        }
        case "component":
          break;
        case "element":
          checkElement(node, scope, guards, componentStack, htmlContext);
          break;
      }
    }
  };

  /**
   * Checks static URL attribute values. Strips tabs, newlines, and whitespace and treats `\`
   * as `/` like browsers. Checks every URL in multi-URL attributes like `srcset` and `ping`.
   */
  const checkStaticUrl = (tag: string, name: string, attr: Attr): void => {
    if (attr.value.kind !== "static" || !URL_ATTRIBUTES.has(name)) return;
    const urls = urlParts(attr.value.value, URL_LIST_ATTRIBUTES.has(name));
    const local = isResourceAttribute(tag, name) && !security.externalResources;
    if (local && urls.some((url) => EXTERNAL_URL.test(url))) {
      report(
        "security/external-resource",
        `${attr.name} attribute cannot load external resources`,
        attr.loc,
      );
    }
    const { schemes } = security;
    const used = urls.map(schemeOf).filter((scheme) => scheme !== undefined);
    if (schemes !== undefined && used.includes("javascript") && !schemes.has("javascript")) {
      report("security/javascript-url", "`javascript:` URLs are not allowed", attr.loc);
    } else if (local) {
      // Resource attributes only allow relative URLs (`mailto:`, `ftp:`, `data:`, etc. are not allowed).
      // `http:` and `https:` are reported above as external resources.
      if (used.some((scheme) => scheme !== "http" && scheme !== "https")) {
        report("security/unsafe-url", `${attr.name} attribute only allows relative URLs`, attr.loc);
      }
    } else if (schemes !== undefined) {
      const allowsHttp = schemes.has("http") || schemes.has("https");
      const protocolRelative = !allowsHttp && urls.some((url) => url.startsWith("//"));
      if (used.some((scheme) => !schemes.has(scheme)) || protocolRelative) {
        const list = [...schemes].map((scheme) => `${scheme}:`);
        const allowed =
          list.length === 0
            ? "relative URLs"
            : list.length === 1
              ? `${list[0]} or relative URLs`
              : `${list.join(", ")}, or relative URLs`;
        report("security/unsafe-url", `${attr.name} attribute only allows ${allowed}`, attr.loc);
      }
    }
  };

  /**
   * Returns whether the target attribute of SVG `set`/`animate` is not a URL or forbidden attribute.
   * Attributes accepting `url()` are checked via `checkCssUrl` on `values`, `to`, etc.
   */
  const isSafeAnimationTarget = (attr: Attr): boolean => {
    if (attr.value.kind !== "static") return false;
    const target = attr.value.value.trim().toLowerCase();
    const blocksUrl = security.schemes !== undefined || !security.externalResources;
    // Reject targeting `attributeName` itself because the mutated attribute cannot be statically known.
    return (
      !(URL_ATTRIBUTES.has(target) && blocksUrl) &&
      !security.forbidsAttribute(target) &&
      target !== "attributename"
    );
  };

  /**
   * Checks `url()` in static values of CSS-parsed attributes. Rejects `\` because CSS escapes
   * can spell `url`.
   */
  const checkCssUrl = (name: string, attr: Attr): void => {
    if (attr.value.kind !== "static" || !CSS_URL_ATTRIBUTES.has(name)) return;
    if (security.externalResources) return;
    if (!isSafeCssValue(attr.value.value)) {
      report(
        "security/external-resource",
        `\`url()\` in ${attr.name} attribute may only reference \`#id\` in the same document`,
        attr.loc,
      );
    }
  };

  /**
   * Checks the children of `<script>` and `<style>`, where text is output verbatim. Uses a
   * bitmask DFA with per-bit memoization across adjacent text nodes, `if` branches, and `each`
   * loop iterations so split closing tags (`</sty` + `le>`), comment openers (`<!` + `--`), and
   * prefixes completed by JSON output (`<!-` + `-1`, `</scrip` + `true`) are caught in O(N) time.
   */
  const checkRawText = (tag: string, list: readonly Node[]): void => {
    const forbidden = tag === "script" ? [`</${tag}`, "<!--"] : [`</${tag}`];
    const prefixes: string[] = [""];
    for (const token of forbidden) {
      for (let k = 1; k < token.length; k++) {
        const want = token.slice(0, k);
        if (!prefixes.includes(want)) prefixes.push(want);
      }
    }
    const maxTokenLen = Math.max(...forbidden.map((token) => token.length));
    let jsonDangerMask = 0;
    if (tag === "script") {
      for (let i = 0; i < prefixes.length; i++) {
        if (prefixes[i] === "<!-" || prefixes[i] === "</scrip") jsonDangerMask |= 1 << i;
      }
    }
    const reported = new Set<Node>();
    const nodeMemo = new WeakMap<Node, Int32Array>();

    const advance = (mask: number, text: string, node: Node): number => {
      const lower = text.toLowerCase();
      let violated = forbidden.some((token) => lower.includes(token));
      if (!violated && mask > 1) {
        const head = lower.slice(0, maxTokenLen - 1);
        for (let i = 1; i < prefixes.length; i++) {
          if ((mask & (1 << i)) === 0) continue;
          const combined = (prefixes[i] ?? "") + head;
          if (forbidden.some((token) => combined.includes(token))) {
            violated = true;
            break;
          }
        }
      }
      if (violated && !reported.has(node)) {
        reported.add(node);
        report(
          "structure/raw-text",
          tag === "script"
            ? "the text of <script> cannot contain `</script` or `<!--`; in a JavaScript string, write `<\\/script` and `<\\!--`"
            : "the text of <style> cannot contain `</style`",
          node.loc,
        );
      }
      let next = 1;
      const tail = lower.length > maxTokenLen ? lower.slice(-maxTokenLen) : lower;
      for (let k = 1; k < prefixes.length; k++) {
        const want = prefixes[k] ?? "";
        if (lower.length >= want.length) {
          if (tail.endsWith(want)) next |= 1 << k;
        } else {
          for (let i = 0; i < prefixes.length; i++) {
            if ((mask & (1 << i)) === 0) continue;
            if (((prefixes[i] ?? "") + lower).endsWith(want)) {
              next |= 1 << k;
              break;
            }
          }
        }
      }
      return next;
    };

    const evalSingleBit = (node: Node, singleMask: number): number => {
      if (node.kind === "if") {
        return walkRaw(node.consequent, singleMask) | walkRaw(node.alternate, singleMask);
      }
      if (node.kind === "each") {
        const alt = walkRaw(node.alternate, singleMask);
        let reached = walkRaw(node.body, singleMask);
        // Fixed point across repeated iterations catches wrap-around splits like `each i in 1..2 { "le></sty" }`.
        let frontier = reached & ~singleMask;
        while (frontier !== 0) {
          const next = walkRaw(node.body, frontier);
          const added = next & ~(singleMask | reached);
          reached |= next;
          frontier = added;
        }
        return alt | reached;
      }
      if (
        tag === "script" &&
        node.kind === "output" &&
        node.expr.kind === "filter" &&
        node.expr.name === "json"
      ) {
        if ((singleMask & jsonDangerMask) !== 0 && !reported.has(node)) {
          reported.add(node);
          report(
            "structure/raw-text",
            "<script> cannot contain `</scrip` or `<!-` immediately before a JSON value",
            node.loc,
          );
        }
        // Escaped JSON output separates surrounding raw text and cannot end with `<` or `</`.
        return 1;
      }
      if (node.kind !== "text") {
        if (!reported.has(node)) {
          reported.add(node);
          report(
            "structure/raw-text",
            tag === "script"
              ? "<script> only allows literal text (output verbatim) or JSON values like `=item | json`; pass other values via an element attribute like `data-id=id`"
              : `<${tag}> only allows literal text (output verbatim); pass values via an element attribute like \`data-id=id\``,
            node.loc,
          );
        }
        return singleMask;
      }
      return advance(singleMask, node.value, node);
    };

    const stepNode = (node: Node, mask: number): number => {
      let cache = nodeMemo.get(node);
      if (cache === undefined) {
        cache = new Int32Array(prefixes.length).fill(-1);
        nodeMemo.set(node, cache);
      }
      let out = 0;
      for (let b = 0; b < prefixes.length; b++) {
        if ((mask & (1 << b)) === 0) continue;
        let mapped = cache[b] ?? -1;
        if (mapped === -1) {
          mapped = evalSingleBit(node, 1 << b);
          cache[b] = mapped;
        }
        out |= mapped;
      }
      return out;
    };

    const walkRaw = (nodes: readonly Node[], startMask: number): number => {
      let mask = startMask;
      for (const node of nodes) mask = stepNode(node, mask);
      return mask;
    };

    walkRaw(list, 1);
  };

  /** Checks the condition of `name=value if cond` and returns the facts known for the value. */
  const conditionGuards = (attr: Attr, scope: Scope, guards: Guards): Guards => {
    if (attr.when === undefined) return guards;
    resolve(attr.when, scope, guards, "test");
    return new Set([...guards, ...guardsOf(attr.when, (e) => exprKey(e, scope))]);
  };

  const checkElement = (
    node: Extract<Node, { kind: "element" }>,
    scope: Scope,
    guards: Guards,
    componentStack: readonly StackEntry[],
    htmlContext: HtmlContext,
  ): void => {
    if (isComponentTag(node.tag)) {
      checkComponentUse(node, scope, guards, componentStack, htmlContext);
      return;
    }
    if (!isHtmlFormat) {
      checkFormatElement(node, scope, guards, componentStack);
      return;
    }
    if (htmlContext === "rcdata") {
      report(
        "structure/rcdata-element",
        `<${node.tag}> cannot appear inside ${TEXT_ONLY_HTML_LIST}; these elements only hold text`,
        node.loc,
      );
    }
    // HTML tag and attribute names are case-insensitive, so lowercase before checking.
    const tag = node.tag.toLowerCase();
    if (voidElements.has(tag) && node.children.length > 0) {
      report("structure/void-children", `<${node.tag}> cannot have children`, node.loc);
    }
    if (security.forbidsElement(tag)) {
      report(
        "security/forbidden-element",
        `<${node.tag}> is not allowed; ${forbiddenElementHint(tag)}`,
        node.loc,
      );
    } else if (RAW_TEXT_ELEMENTS.has(tag)) {
      if (htmlContext === "foreign") {
        report(
          "structure/raw-text",
          `<${node.tag}> cannot appear inside <svg>, <math>, or <noscript>, where raw text can break out of HTML parsing`,
          node.loc,
        );
      } else {
        checkRawText(tag, node.children);
      }
    } else if (
      !tag.includes("-") &&
      !KNOWN_ELEMENTS.has(tag) &&
      !disabled.has("structure/unknown-element")
    ) {
      // A name with a hyphen is a custom element; any other unknown name is a typo.
      const closest = closestName(tag, [...KNOWN_ELEMENTS]);
      const hint =
        ownValue(FOREIGN_WORDS, tag) ??
        (closest === undefined
          ? "a custom element needs a hyphen in its name, like `my-element`"
          : `did you mean \`${closest}\`?`);
      report(
        "structure/unknown-element",
        `<${node.tag}> is not an HTML element; ${hint}`,
        node.loc,
        ownValue(FOREIGN_WORDS, tag) === undefined
          ? suggest(node.loc, 0, node.tag.length, closest)
          : undefined,
      );
    }
    const seen = new Set<string>();
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      // `class` may be written several times; its values are joined.
      if (seen.has(name) && name !== "class") {
        report("structure/duplicate-attribute", `duplicate attribute \`${attr.name}\``, attr.loc);
      }
      seen.add(name);
      if (name.startsWith(":")) {
        report("syntax/unknown-directive", `unknown directive \`${attr.name}\``, attr.loc);
        continue;
      }
      if (security.forbidsAttribute(name)) {
        const hint = forbiddenAttributeHint(name);
        report(
          "security/forbidden-attribute",
          `${attr.name} attribute is not allowed${hint === undefined ? "" : `; ${hint}`}`,
          attr.loc,
        );
        continue;
      }
      if (name === "attributename" && security.limitsAttributes && !isSafeAnimationTarget(attr)) {
        report(
          "security/forbidden-attribute",
          "SVG animation `attributeName` must be a static attribute name and cannot target forbidden attributes, URL attributes, or `attributeName`",
          attr.loc,
        );
        continue;
      }
      const valueGuards = conditionGuards(attr, scope, guards);
      if (attr.value.kind === "static") {
        checkStaticUrl(tag, name, attr);
        checkCssUrl(name, attr);
        continue;
      }
      const url =
        (URL_ATTRIBUTES.has(name) && security.schemes !== undefined) ||
        (isResourceAttribute(tag, name) && !security.externalResources);
      const position: Position = url
        ? URL_LIST_ATTRIBUTES.has(name)
          ? "url-list"
          : "url"
        : "attr";
      resolve(attr.value.expr, scope, valueGuards, position);
    }
    if (tag === "template" && node.attrs.length > 0) {
      report(
        "structure/template-attribute",
        "<template> renders only its children and cannot have attributes",
        node.loc,
      );
    }
    if (tag === "img" && !seen.has("alt") && !disabled.has("a11y/img-alt")) {
      report("a11y/img-alt", "<img> is missing alt text (alt attribute)", node.loc);
    }
    walk(node.children, scope, guards, componentStack, childHtmlContext(tag, htmlContext));
  };

  /** Checks an element of a tree format other than HTML. Names are case-sensitive. */
  const checkFormatElement = (
    node: Extract<Node, { kind: "element" }>,
    scope: Scope,
    guards: Guards,
    componentStack: readonly StackEntry[],
  ): void => {
    if (allowedElements !== undefined && !allowedElements.has(node.tag)) {
      report(
        "structure/unknown-element",
        `<${node.tag}> is not an element of the ${formatName} format`,
        node.loc,
      );
    }
    if (voidElements.has(node.tag) && node.children.length > 0) {
      report("structure/void-children", `<${node.tag}> cannot have children`, node.loc);
    }
    const seen = new Set<string>();
    for (const attr of node.attrs) {
      if (seen.has(attr.name)) {
        report("structure/duplicate-attribute", `duplicate attribute \`${attr.name}\``, attr.loc);
      }
      seen.add(attr.name);
      const valueGuards = conditionGuards(attr, scope, guards);
      if (attr.value.kind === "expr") resolve(attr.value.expr, scope, valueGuards, "attr");
    }
    walk(node.children, scope, guards, componentStack, "normal");
  };

  const checkComponentUse = (
    node: Extract<Node, { kind: "element" }>,
    scope: Scope,
    guards: Guards,
    componentStack: readonly StackEntry[],
    htmlContext: HtmlContext,
  ): void => {
    // Placements inside unplaced components are not rendered, so do not count them as used.
    if (!componentStack.some((entry) => entry.unplaced === true)) used.add(node.tag);
    const names = new Set<string>();
    for (const attr of node.attrs) {
      if (names.has(attr.name)) {
        report("structure/duplicate-attribute", `duplicate prop \`${attr.name}\``, attr.loc);
      }
      names.add(attr.name);
      if (attr.when !== undefined) {
        report(
          "component/conditional-prop",
          `a prop cannot be conditional, because ${node.tag} needs every prop; write \`${attr.name}=(if cond then a else b)\``,
          attr.loc,
        );
      }
    }
    const platform = ownValue(options.platformComponents, node.tag);
    if (platform !== undefined && format.base !== "tree") {
      report(
        "component/platform-form",
        `platform component \`${node.tag}\` outputs markup and can only be used in element-tree formats`,
        node.loc,
      );
      return;
    }
    if (platform !== undefined) {
      if (isHtmlFormat && htmlContext !== "normal") {
        report(
          "component/html-context",
          `platform component \`${node.tag}\` outputs raw HTML and cannot be placed inside ${RESTRICTED_HTML_LIST}`,
          node.loc,
        );
      }
      for (const attr of node.attrs) {
        if (!platform.props.includes(attr.name)) {
          report("component/unknown-prop", `${node.tag} has no prop \`${attr.name}\``, attr.loc);
        } else if (attr.value.kind === "expr") {
          resolve(attr.value.expr, scope, guards, "platform");
        }
      }
      for (const prop of platform.props) {
        if (!node.attrs.some((a) => a.name === prop)) {
          report("component/missing-prop", `${node.tag} is missing prop \`${prop}\``, node.loc);
        }
      }
      if (node.children.length > 0) {
        report(
          "component/children",
          `${node.tag} is rendered by the platform and cannot take content; pass values via props`,
          node.loc,
        );
      }
      return;
    }
    const definition = definedComponents.get(node.tag);
    if (definition === undefined) {
      const hint = closestName(node.tag, [
        ...definedComponents.keys(),
        ...Object.keys(options.platformComponents ?? {}),
      ]);
      report(
        "component/unknown",
        `component \`${node.tag}\` is not defined${hint === undefined ? "" : `; did you mean \`${hint}\`?`}`,
        node.loc,
        suggest(node.loc, 0, node.tag.length, hint),
      );
      return;
    }
    const current = componentStack[componentStack.length - 1];
    const selfPlacement = current?.name === node.tag;
    if (componentStack.some((entry) => entry.name === node.tag)) {
      if (!selfPlacement) {
        report(
          "component/recursion",
          `component ${node.tag} recurses indirectly through another component`,
          node.loc,
        );
        return;
      }
      if (definition.depth === undefined) {
        report(
          "component/recursion",
          `component ${node.tag} recurses; add a depth limit like \`component ${node.tag}(...) depth 5 { }\``,
          node.loc,
        );
        return;
      }
    }
    if (node.children.length > 0) {
      if (format.base !== "tree") reportSlotForm(node.loc);
      else {
        if (!slotComponents.has(node.tag)) {
          report(
            "component/no-slot",
            `${node.tag} does not output content; write \`=slot\` in its body where the content goes`,
            node.loc,
          );
        }
        // Check slot content under the stricter of the call-site context and the component's `=slot` context.
        const slotCtx = isHtmlFormat
          ? stricterHtmlContext(htmlContext, slotHtmlContexts.get(node.tag) ?? "normal")
          : "normal";
        walk(node.children, scope, guards, componentStack, slotCtx);
      }
    }
    const inner = new Map(commonScope);
    inner.set(SLOT, SLOT_BINDING);
    const innerGuards = new Set<string>();
    const propSchemas = new Map<string, TypedValue>();
    // A prop left out is checked with its default, exactly as if the placement passed it.
    const defaulted = defaultProps(definition, node.attrs, node.loc);
    for (const attr of [...node.attrs, ...defaulted]) {
      if (!definition.props.includes(attr.name)) {
        report("component/unknown-prop", `${node.tag} has no prop \`${attr.name}\``, attr.loc);
        continue;
      }
      const id = `${attr.name}#${nextId++}`;
      if (attr.value.kind === "static") {
        const written = writtenStringSchema(attr.value.value);
        inner.set(attr.name, { id, schema: written });
        propSchemas.set(attr.name, { schema: written, nullable: false });
        continue;
      }
      const described = resolve(attr.value.expr, scope, guards, "prop");
      if (described === undefined) continue;
      // Treat filter results that can be null as nullable even when the schema is not.
      // Pass null values as nullable even inside conditions.
      const guarded =
        described.kind !== "null" && (!described.nullable || guards.has(described.key));
      const schema = guarded ? described.schema : withNull(described.schema);
      inner.set(attr.name, { id, schema });
      propSchemas.set(attr.name, { schema: described.schema, nullable: !guarded });
      if (guarded) innerGuards.add(id);
    }
    for (const prop of definition.props) {
      if (![...node.attrs, ...defaulted].some((a) => a.name === prop)) {
        report("component/missing-prop", `${node.tag} is missing prop \`${prop}\``, node.loc);
      }
    }
    if (selfPlacement && current !== undefined) {
      if (current.unplaced !== true) {
        // Recursive calls must pass prop types assignable to the outer call's prop types.
        for (const [name, value] of propSchemas) {
          const outer = current.props.get(name);
          if (outer === undefined || !assignableTo(outer, value)) {
            report(
              "component/recursive-type",
              `recursive call must pass prop \`${name}\` with the same type as the outer call`,
              node.loc,
            );
          }
        }
      }
      // Re-check the body once if the recursive call entered a stricter HTML context (e.g. inside `<textarea>`).
      if (stricterHtmlContext(current.htmlContext, htmlContext) === current.htmlContext) return;
    }
    const nextUnplaced = current?.unplaced === true && selfPlacement;
    const walkedKey = `${node.tag}@${htmlContext}(${
      nextUnplaced
        ? "*"
        : [...propSchemas]
            .map(([name, value]) => `${name}:${typeKey(value.schema)}:${String(value.nullable)}`)
            .toSorted()
            .join(",")
    })`;
    // Nesting beyond the limit is reported by `checkComponentNesting`; just stop here.
    if (!(componentStack.length < limits.depth)) return;
    if (walkedComponents.has(walkedKey)) return;
    walkedComponents.add(walkedKey);
    // Limit total checked component body work across prop-type combinations to avoid exponential blowup.
    instantiated += Math.max(1, sizeOf(definition));
    if (!(instantiated <= limits.ops)) {
      if (!instantiationReported) {
        report(
          "limit/ops",
          `checking component bodies across prop-type combinations exceeds the limit of ${limits.ops}; reduce the number of prop-type combinations`,
          node.loc,
        );
      }
      instantiationReported = true;
      return;
    }
    if (!componentStack.some((entry) => entry.unplaced === true)) placedComponents.add(node.tag);
    if (nextUnplaced) {
      const unknownInner = new Map(commonScope);
      unknownInner.set(SLOT, SLOT_BINDING);
      for (const prop of definition.props) {
        unknownInner.set(prop, { id: `${prop}#${nextId++}`, schema: {} });
      }
      walk(
        definition.body,
        unknownInner,
        new Set(),
        [...componentStack, { name: node.tag, props: new Map(), htmlContext, unplaced: true }],
        htmlContext,
      );
      return;
    }
    walk(
      definition.body,
      inner,
      innerGuards,
      [...componentStack, { name: node.tag, props: propSchemas, htmlContext }],
      htmlContext,
    );
  };

  checkShape(nodes, limits, report);
  // Slot content is emitted at each `=slot`, so count it once per `=slot` site.
  const expansion = createExpansion(definedComponents, (node) =>
    node.kind === "element" || node.kind === "struct" ? 1 : 0,
  );
  const expanded = [...definedComponents.keys()].reduce(
    (sum, name) => sum + expansion.ofComponent(name),
    expansion.ofList(nodes),
  );
  if (!(expanded <= limits.nodes) && !diagnostics.some((d) => d.code === "limit/nodes")) {
    report(
      "limit/nodes",
      `element and component placement count exceeds the limit of ${limits.nodes} when content passed to components is counted at each \`=slot\`; pass less content or output it in fewer places`,
      { line: 1, column: 1 },
    );
  }
  checkComponentNesting(nodes, definedComponents, limits.depth, report);
  if (format.base !== "tree") checkStructure(nodes, format.base, report);
  if (format.rules !== undefined) diagnostics.push(...format.rules(nodes));
  walk(nodes, rootScope, new Set(), [], "normal");
  // Also check elements, attributes, and static URLs in unplaced components with unknown prop types.
  for (const definition of definedComponents.values()) {
    if (placedComponents.has(definition.name)) continue;
    placedComponents.add(definition.name);
    const inner = new Map(commonScope);
    inner.set(SLOT, SLOT_BINDING);
    for (const prop of definition.props) {
      inner.set(prop, { id: `${prop}#${nextId++}`, schema: {} });
    }
    walk(
      definition.body,
      inner,
      new Set(),
      [{ name: definition.name, props: new Map(), htmlContext: "normal", unplaced: true }],
      "normal",
    );
  }
  for (const name of options.requiredComponents ?? []) {
    if (!used.has(name)) {
      report("component/required-missing", `required component \`${name}\` is missing`, {
        line: 1,
        column: 1,
      });
    }
  }
  // Compute the operation limit from the compiled IR using the same counting rules as the renderer.
  // Skip compilation when there are diagnostics or when callers only observe references (hover/completion).
  if (diagnostics.length > 0 || !compileProgram) return { diagnostics };
  const program = compile(nodes, options);
  // Treat NaN maxOps as exceeding the limit. Where lists may have no `maxItems`, or there is no
  // schema, a template without a bound is accepted: the engine stops its rendering at the
  // operation limit.
  const unbounded =
    (rootSchema === undefined || disabled.has("schema/max-items")) &&
    !Number.isFinite(program.maxOps);
  if (!unbounded && !(program.maxOps <= limits.ops)) {
    report(
      "limit/ops",
      `max render operations (${program.maxOps}) exceeds the limit of ${limits.ops}; apply \`take\` to lists or reduce nested loops`,
      { line: 1, column: 1 },
    );
    return { diagnostics };
  }
  return { diagnostics, program };
};

/**
 * Checks template nesting depth and structural node count (elements and component placements).
 * Nesting counts elements and blocks, starting from 0 inside each component definition.
 */
const checkShape = (
  nodes: readonly Node[],
  limits: { readonly depth: number; readonly nodes: number },
  report: (code: string, message: string, loc: Loc) => void,
): void => {
  let elements = 0;
  let depthReported = false;
  let nodesReported = false;
  const enter = (depth: number, loc: Loc): void => {
    if (depth <= limits.depth || depthReported) return;
    depthReported = true;
    report(
      "limit/depth",
      `element and block nesting exceeds the limit of ${limits.depth}; split into components`,
      loc,
    );
  };
  const countNode = (loc: Loc): void => {
    elements += 1;
    if (!(elements <= limits.nodes) && !nodesReported) {
      nodesReported = true;
      report(
        "limit/nodes",
        `element and component placement count exceeds the limit of ${limits.nodes}; use \`each\` for repeated content`,
        loc,
      );
    }
  };
  const visit = (list: readonly Node[], depth: number): void => {
    for (const node of list) {
      switch (node.kind) {
        case "element":
          countNode(node.loc);
          enter(depth + 1, node.loc);
          visit(node.children, depth + 1);
          break;
        case "if": {
          enter(depth + 1, node.loc);
          visit(node.consequent, depth + 1);
          // Count `else if` at the same nesting level as `if`.
          const [only, ...others] = node.alternate;
          const elseIf = only?.kind === "if" && only.elseIf === true && others.length === 0;
          visit(node.alternate, elseIf ? depth : depth + 1);
          break;
        }
        case "each":
          enter(depth + 1, node.loc);
          visit(node.body, depth + 1);
          visit(node.alternate, depth + 1);
          break;
        case "struct":
          countNode(node.loc);
          enter(depth + 1, node.loc);
          visit(node.children, depth + 1);
          break;
        case "entry":
        case "let":
          visit([node.value], depth);
          break;
        case "component":
          visit(node.body, 0);
          break;
        case "text":
        case "output":
          break;
      }
    }
  };
  visit(nodes, 0);
};

/**
 * Checks component placement nesting depth from definitions, excluding self-recursion.
 * Circular placements are reported separately. Uses an explicit stack to avoid stack overflow.
 */
const checkComponentNesting = (
  nodes: readonly Node[],
  definitions: ReadonlyMap<string, Extract<Node, { kind: "component" }>>,
  limit: number,
  report: (code: string, message: string, loc: Loc) => void,
): void => {
  const children = new Map<string, readonly string[]>();
  for (const [name, definition] of definitions) {
    const placed = placementsIn(definition.body, new Set());
    children.set(
      name,
      [...placed].filter((child) => child !== name && definitions.has(child)),
    );
  }
  const heights = new Map<string, number>();
  const heightOf = (start: string): number => {
    const frames: { name: string; next: readonly string[]; index: number; max: number }[] = [];
    const inProgress = new Set<string>();
    const push = (name: string): void => {
      inProgress.add(name);
      frames.push({ name, next: children.get(name) ?? [], index: 0, max: 0 });
    };
    if (heights.has(start)) return heights.get(start) ?? 0;
    push(start);
    for (let top = frames.at(-1); top !== undefined; top = frames.at(-1)) {
      const child = top.next[top.index];
      top.index += 1;
      if (child === undefined) {
        frames.pop();
        inProgress.delete(top.name);
        const height = top.max + 1;
        heights.set(top.name, height);
        const parent = frames.at(-1);
        if (parent !== undefined) parent.max = Math.max(parent.max, height);
        continue;
      }
      const known = heights.get(child);
      if (known !== undefined) top.max = Math.max(top.max, known);
      else if (!inProgress.has(child)) push(child);
    }
    return heights.get(start) ?? 0;
  };
  const message = `component placement nesting exceeds the limit of ${limit}`;
  const rootPlacements: Extract<Node, { kind: "element" }>[] = [];
  const collect = (list: readonly Node[]): void => {
    for (const node of list) {
      if (node.kind === "element") {
        if (isComponentTag(node.tag)) rootPlacements.push(node);
        collect(node.children);
      } else if (node.kind === "if") {
        collect(node.consequent);
        collect(node.alternate);
      } else if (node.kind === "each") {
        collect(node.body);
        collect(node.alternate);
      } else if (node.kind === "struct") {
        collect(node.children);
      } else if (node.kind === "entry" || node.kind === "let") {
        collect([node.value]);
      }
    }
  };
  collect(nodes);
  const deepPlacement = rootPlacements.find(
    (node) => definitions.has(node.tag) && !(heightOf(node.tag) <= limit),
  );
  if (deepPlacement !== undefined) {
    report("limit/depth", message, deepPlacement.loc);
    return;
  }
  // Check definition nesting as well because unplaced component bodies are also checked.
  const deepDefinition = [...definitions.values()].find((d) => !(heightOf(d.name) <= limit));
  if (deepDefinition !== undefined) report("limit/depth", message, deepDefinition.loc);
};

/** Number of values, operators, and filters in an expression. */
const exprSize = (expr: Expr): number => {
  switch (expr.kind) {
    case "path":
    case "literal":
    case "range":
      return 1;
    case "not":
      return 1 + exprSize(expr.operand);
    case "binary":
      return 1 + exprSize(expr.left) + exprSize(expr.right);
    case "filter":
      return (expr.named ?? []).reduce(
        (sum, { value }) => sum + exprSize(value),
        1 + exprSize(expr.input),
      );
    case "concat":
      return expr.parts.reduce((sum, part) => sum + exprSize(part), 1);
    case "cond":
      return (
        1 +
        exprSize(expr.test) +
        exprSize(expr.consequent) +
        (expr.alternate === undefined ? 0 : exprSize(expr.alternate))
      );
  }
};
