import { shapeOf } from "./json.ts";
import { addBound, mulBound } from "./limits.ts";
import { resolveSecurity, type SecurityRules } from "./security.ts";
import type { Attr, Expr, Node } from "./ast.ts";
import {
  BUILTIN_FILTERS,
  filterKey,
  toFilterDefinition,
  visitsOf,
  type PlatformFilter,
} from "./filters.ts";
import { coalesceOperands } from "./expr.ts";
import { guardsOf, narrowVariants } from "./guards.ts";
import {
  BUILTIN_FORMATS,
  HTML_FORMAT,
  UnknownFormatError,
  resolveFormat,
  type OutputFormat,
} from "./formats.ts";
import { BOOLEAN_ATTRIBUTES, isComponentTag, RAW_TEXT_ELEMENTS } from "./html.ts";
import { letSchema, type LetHooks } from "./let-schema.ts";
import { defaultProps } from "./props.ts";
import { isSlotOutput, SLOT } from "./slot.ts";
import {
  Escape,
  IR_VERSION,
  type CExpr,
  type ComponentProgram,
  type LoopProperty,
  type Op,
  type Program,
} from "./ir.ts";
import { ownValue } from "./own.ts";
import { CSS_URL_ATTRIBUTES, URL_ATTRIBUTES, URL_LIST_ATTRIBUTES } from "./url.ts";
import {
  LOOP_SCHEMA,
  concatSchema,
  createTypeKey,
  literalSchema,
  STRING_SCHEMA,
  writtenStringSchema,
  describe,
  isHtml,
  linkSchema,
  propertyOf,
  withNull,
  type JsonSchema,
} from "./schema.ts";

/** Value bound to a name. `schema` determines output escaping and item count limits. */
type Binding = {
  /** Unique key name for facts learned from conditions. */
  readonly id: string;
  readonly e: CExpr;
  readonly schema: JsonSchema | undefined;
  /** Loop slot index when this binding represents `loop`. */
  readonly loopSlot?: number;
  /** True for `slot` inside a component: the content the component is placed with. */
  readonly slot?: boolean;
};
type Env = ReadonlyMap<string, Binding>;
/** Set of facts learned from conditions. Narrows discriminated variants using the same rules as the checker. */
type Facts = ReadonlySet<string>;

/** Compiled expression and its upper bound on evaluation cost. */
type Compiled = {
  readonly e: CExpr;
  readonly schema: JsonSchema | undefined;
  readonly cost: number;
};

const LOOP_PROPERTIES = new Set<string>(["index", "index0", "first", "last", "length"]);
const isLoopProperty = (value: string): value is LoopProperty => LOOP_PROPERTIES.has(value);

/**
 * Walks the schema along the property keys after a binding. Discriminated variants are
 * narrowed using the active facts; the checker guarantees matching types across remaining variants.
 */
const schemaAt = (
  binding: Binding,
  keys: readonly string[],
  facts: Facts,
): JsonSchema | undefined => {
  let current = binding.schema;
  let key = binding.id;
  for (const segment of keys) {
    if (current === undefined) return undefined;
    const described = describe(current);
    current =
      described.variants === undefined
        ? propertyOf(described, segment)
        : propertyOf(
            { ...described, variants: narrowVariants(described.variants, key, facts) },
            segment,
          );
    key = `${key}.${segment}`;
  }
  return current;
};

const escapeOf = (schema: JsonSchema | undefined): Escape =>
  schema !== undefined && isHtml(describe(schema).schema) ? Escape.html : Escape.text;

const maxItemsOf = (schema: JsonSchema | undefined): number =>
  schema === undefined
    ? Number.POSITIVE_INFINITY
    : (describe(schema).schema.maxItems ?? Number.POSITIVE_INFINITY);

/** Type of `??`. Returns `undefined` when either operand has an unknown schema; null literals fall through to the right. */
const coalesceSchema = (
  l: JsonSchema | undefined,
  r: JsonSchema | undefined,
): JsonSchema | undefined =>
  l === undefined || r === undefined ? undefined : describe(l).kind !== "null" ? l : r;

export type CompileOptions = {
  /** The data schema the template was checked with, if it was checked with one. */
  readonly schema?: JsonSchema;
  readonly common?: readonly string[];
  readonly platformComponents?: Readonly<Record<string, unknown>>;
  readonly filters?: Readonly<Record<string, PlatformFilter>>;
  /** The name of the output format. Defaults to `"html"`. */
  readonly format?: string;
  /** Formats the platform registers, in addition to the built-in ones. */
  readonly formats?: Readonly<Record<string, OutputFormat>>;
  /** Security rules for HTML output and table formats (such as CSV formula protection). `false` disables all rules. */
  readonly security?: SecurityRules | false;
};

/**
 * Compiles a checked AST into IR. Each component body is compiled once per combination
 * of prop types, and placements become call instructions to avoid exponential IR growth
 * with nested components. Adjacent static text is concatenated into a single string.
 */
export const compile = (nodes: readonly Node[], options: CompileOptions): Program => {
  const formatName = options.format ?? HTML_FORMAT.name;
  const format = resolveFormat(formatName, options.formats);
  if (format === undefined) throw new UnknownFormatError(formatName);
  const isHtml = format === BUILTIN_FORMATS.html;
  const security = resolveSecurity(options.security);
  /** Greater than 0 inside an element whose text is output as written. */
  let rawText = 0;
  const voidElements = new Set(format.base === "tree" ? format.voidElements : []);
  const escapeStatic = (value: string, attr: boolean): string =>
    format.base !== "tree" ? value : attr ? format.escapeAttr(value) : format.escapeText(value);
  const definitions = new Map<string, Extract<Node, { kind: "component" }>>();
  for (const node of nodes) if (node.kind === "component") definitions.set(node.name, node);
  const rootSchema = options.schema;
  const rootEnv = new Map<string, Binding>();
  for (const [name, schema] of Object.entries(
    rootSchema === undefined ? {} : (linkSchema(rootSchema).properties ?? {}),
  )) {
    rootEnv.set(name, { id: name, e: { k: "v", v: { root: -1, keys: [name] } }, schema });
  }
  /** The binding of a name, by the same rule as the checker's `lookup`. */
  const lookup = (env: Env, name: string): Binding | undefined =>
    env.get(name) ??
    (rootSchema === undefined
      ? { id: name, e: { k: "v", v: { root: -1, keys: [name] } }, schema: undefined }
      : undefined);
  let slots = 0;
  let nextId = 0;
  const NO_FACTS: Facts = new Set();
  /** Upper bound on operations executed when evaluating an instruction's expression. */
  const exprCost = new WeakMap<object, number>();
  const components: ComponentProgram[] = [];
  /** Compiled component index per prop-type combination. Keyed by `Name(typeKey,...)`. */
  const componentIndex = new Map<string, number>();
  const typeKey = createTypeKey();
  /** Components currently being compiled; self-placements inside their body call this index. */
  const compiling = new Map<string, number>();

  /** Returns an expression key using the same rules as the checker's `exprKey`. */
  const keyOf = (expr: Expr, env: Env): string | undefined => {
    if (expr.kind === "path") {
      const [first, ...rest] = expr.segments;
      const binding = first === undefined ? undefined : lookup(env, first);
      return binding === undefined ? undefined : [binding.id, ...rest].join(".");
    }
    if (expr.kind === "filter") {
      const input = expr.named === undefined ? keyOf(expr.input, env) : undefined;
      return input === undefined ? undefined : filterKey(input, expr.name, expr.args);
    }
    return undefined;
  };

  const filterOf = (name: string) => {
    const builtin = ownValue(BUILTIN_FILTERS, name);
    if (builtin !== undefined) return builtin;
    const platform = ownValue(options.filters, name);
    return platform === undefined ? undefined : toFilterDefinition(platform, () => undefined);
  };

  const compileExpr = (expr: Expr, env: Env, facts: Facts): Compiled => {
    switch (expr.kind) {
      case "cond": {
        if (neverHolds(expr.test, env, facts)) {
          return expr.alternate === undefined
            ? { e: { k: "lit", value: null }, schema: { type: "null" }, cost: 0 }
            : compileExpr(expr.alternate, env, facts);
        }
        const t = compileExpr(expr.test, env, facts);
        const consequentFacts = withFacts(facts, expr.test, env);
        const a = compileExpr(expr.consequent, env, consequentFacts);
        const b =
          expr.alternate === undefined
            ? {
                e: { k: "lit", value: null } as const,
                schema: { type: "null" } as JsonSchema,
                cost: 0,
              }
            : compileExpr(expr.alternate, env, facts);
        const merged =
          a.schema === undefined || b.schema === undefined
            ? undefined
            : coalesceSchema(a.schema, b.schema);
        const aKey = keyOf(expr.consequent, env);
        const bKey = expr.alternate === undefined ? undefined : keyOf(expr.alternate, env);
        const aNull =
          a.schema !== undefined &&
          (describe(a.schema).kind === "null" ||
            (describe(a.schema).nullable && (aKey === undefined || !consequentFacts.has(aKey))));
        const bNull =
          expr.alternate === undefined ||
          (b.schema !== undefined &&
            (describe(b.schema).kind === "null" ||
              (describe(b.schema).nullable && (bKey === undefined || !facts.has(bKey)))));
        return {
          e: { k: "cond", t: t.e, a: a.e, b: b.e },
          schema: merged !== undefined && (aNull || bNull) ? withNull(merged) : merged,
          cost: addBound(t.cost, addBound(a.cost, b.cost)),
        };
      }
      case "concat": {
        const parts = expr.parts.map((part) => compileExpr(part, env, facts));
        return {
          e: { k: "cat", parts: parts.map((part) => part.e) },
          schema: concatSchema(expr),
          cost: parts.reduce((sum, part) => addBound(sum, part.cost), 0),
        };
      }
      case "literal":
        return { e: { k: "lit", value: expr.value }, schema: literalSchema(expr.value), cost: 0 };
      case "range":
        return {
          e: { k: "range", from: expr.from, to: expr.to },
          schema: {
            type: "array",
            maxItems: Math.max(0, expr.to - expr.from + 1),
            items: { type: "number", description: "range number" },
          },
          cost: 0,
        };
      case "not": {
        const operand = compileExpr(expr.operand, env, facts);
        return { e: { k: "not", e: operand.e }, schema: undefined, cost: operand.cost };
      }
      case "binary": {
        const l = compileExpr(expr.left, env, facts);
        // The right side of `a and b` only runs when the left is truthy, so apply facts from the left.
        const rightFacts =
          expr.op === "and"
            ? new Set([...facts, ...guardsOf(expr.left, (e) => keyOf(e, env))])
            : facts;
        const r = compileExpr(expr.right, env, rightFacts);
        return {
          e: { k: "bin", op: expr.op, l: l.e, r: r.e },
          // Outside body text, the checker requires matching HTML-ness across `??` operands.
          // Use the type of the first non-null literal operand, matching the checker.
          schema: expr.op === "??" ? coalesceSchema(l.schema, r.schema) : undefined,
          cost: addBound(l.cost, r.cost),
        };
      }
      case "filter": {
        const input = compileExpr(expr.input, env, facts);
        const filter = filterOf(expr.name);
        const result =
          filter !== undefined && input.schema !== undefined
            ? filter.check(describe(input.schema), expr.args)
            : undefined;
        const schema =
          result?.ok === true
            ? result.nullable
              ? withNull(result.schema)
              : result.schema
            : undefined;
        if (expr.name === "t" && expr.named !== undefined) {
          const values = expr.named.map(({ name, value }) => ({
            name,
            ...compileExpr(value, env, facts),
          }));
          return {
            e: { k: "msg", key: input.e, values: values.map(({ name, e }) => ({ name, e })) },
            schema,
            cost: values.reduce((sum, value) => addBound(sum, value.cost), addBound(input.cost, 1)),
          };
        }
        if (expr.name === "json") {
          const shape = input.schema === undefined ? undefined : shapeOf(input.schema);
          if (shape?.ok === true) {
            return {
              e: { k: "json", e: input.e, shape: shape.shape },
              schema,
              cost: addBound(input.cost, shape.size),
            };
          }
          // Without a schema, `json` serializes values dynamically based on their runtime type.
          if (rootSchema === undefined) {
            return {
              e: { k: "json", e: input.e, shape: 1 },
              schema,
              cost: Number.POSITIVE_INFINITY,
            };
          }
        }
        return {
          e: { k: "f", name: expr.name, input: input.e, args: expr.args },
          schema,
          cost: addBound(
            addBound(input.cost, 1),
            visitsOf(filter, maxItemsOf(input.schema), expr.args),
          ),
        };
      }
      case "path": {
        const [first, ...rest] = expr.segments;
        const binding = first === undefined ? undefined : lookup(env, first);
        if (binding === undefined)
          return { e: { k: "lit", value: null }, schema: undefined, cost: 0 };
        if (binding.loopSlot !== undefined) {
          const [p] = rest;
          return {
            e:
              p !== undefined && isLoopProperty(p)
                ? { k: "lp", slot: binding.loopSlot, p }
                : { k: "lit", value: null },
            schema: p === undefined ? undefined : propertyOf(describe(LOOP_SCHEMA), p),
            cost: 0,
          };
        }
        const schema = schemaAt(binding, rest, facts);
        if (binding.e.k === "v") {
          return {
            e: { k: "v", v: { root: binding.e.v.root, keys: [...binding.e.v.keys, ...rest] } },
            schema,
            cost: 0,
          };
        }
        return { e: rest.length === 0 ? binding.e : { k: "lit", value: null }, schema, cost: 0 };
      }
    }
  };

  /** Facts known when `test` is true. */
  const withFacts = (facts: Facts, test: Expr, env: Env): Facts =>
    new Set([...facts, ...guardsOf(test, (e) => keyOf(e, env))]);

  /** Number of enclosing `let` values. Inside one, structures build values instead of output. */
  let letDepth = 0;
  /** Slot content passed to a component, captured with the call site's environment and facts. */
  type Content = {
    readonly nodes: readonly Node[];
    readonly env: Env;
    readonly facts: Facts;
    /** The content of the component the nodes were written in. `=slot` inside them outputs it. */
    readonly outer: Content | undefined;
    /** Components currently being inlined at the slot content's call site. */
    readonly inlining: ReadonlySet<string>;
  };
  /** The content of the component whose body is being compiled. */
  let content: Content | undefined;
  /**
   * Components currently being inlined for placements with slot content. A checked template
   * never places such a component inside its own body; this keeps unchecked input from looping.
   */
  let inlining: ReadonlySet<string> = new Set();
  /** The base form for the current node: `let` values always use the data form. */
  const baseNow = (): OutputFormat["base"] => (letDepth > 0 ? "data" : format.base);

  type LetContext = { readonly env: Env; readonly facts: Facts };
  const letHooks: LetHooks<LetContext> = {
    value: (expr, { env, facts }) => compileExpr(expr, env, facts).schema,
    list: (expr, { env, facts }) => compileExpr(expr, env, facts).schema,
    test: (expr, { env, facts }) => ({ env, facts: withFacts(facts, expr, env) }),
    neverHolds: (expr, { env, facts }) => neverHolds(expr, env, facts),
    item: ({ env, facts }, name, schema) => {
      const inner = new Map(env);
      inner.set(name, { id: `${name}#${nextId++}`, e: { k: "lit", value: null }, schema });
      inner.set("loop", {
        id: `loop#${nextId++}`,
        e: { k: "lit", value: null },
        schema: LOOP_SCHEMA,
        loopSlot: 0,
      });
      return { env: inner, facts };
    },
    bind: (node, { env, facts }) => {
      const inner = new Map(env);
      inner.set(node.name, {
        id: `${node.name}#${nextId++}`,
        e: { k: "lit", value: null },
        schema: letValueSchema(node, env, facts),
      });
      return { env: inner, facts };
    },
    report: () => undefined,
  };

  const letValueSchema = (
    node: Extract<Node, { kind: "let" }>,
    env: Env,
    facts: Facts,
  ): JsonSchema | undefined =>
    node.value.kind === "output"
      ? compileExpr(node.value.expr, env, facts).schema
      : letSchema(node.value, { env, facts }, letHooks);

  /** Compiles `let` and returns the environment of the nodes after it. */
  const compileLet = (
    node: Extract<Node, { kind: "let" }>,
    env: Env,
    facts: Facts,
    out: Op[],
  ): Env => {
    const slot = slots++;
    if (node.value.kind === "output") {
      const value = compileExpr(node.value.expr, env, facts);
      pushOp(out, { k: "lv", slot, e: value.e }, value.cost);
    } else {
      const body: Op[] = [];
      letDepth++;
      compileNode(node.value, env, facts, body);
      letDepth--;
      pushOp(out, { k: "lb", slot, body }, 0);
    }
    const inner = new Map(env);
    inner.set(node.name, {
      id: `${node.name}#${nextId++}`,
      e: { k: "v", v: { root: slot, keys: [] } },
      schema: letValueSchema(node, env, facts),
    });
    return inner;
  };

  const compileList = (list: readonly Node[], env: Env, facts: Facts, out: Op[]): void => {
    let current = env;
    for (const node of list) {
      if (node.kind === "let") current = compileLet(node, current, facts, out);
      else compileNode(node, current, facts, out);
    }
  };

  const pushText = (out: Op[], text: string): void => {
    const last = out[out.length - 1];
    if (typeof last === "string") out[out.length - 1] = last + text;
    else out.push(text);
  };

  const pushOp = (out: Op[], op: Exclude<Op, string>, cost: number): void => {
    exprCost.set(op, cost);
    out.push(op);
  };

  /** URL and CSS checks apply to HTML attributes only, and only where the rules ask for them. */
  const escapeFor = (name: string): Escape =>
    !isHtml
      ? Escape.attr
      : security.schemes !== undefined && URL_LIST_ATTRIBUTES.has(name)
        ? Escape.urlList
        : security.schemes !== undefined && URL_ATTRIBUTES.has(name)
          ? Escape.url
          : !security.externalResources && CSS_URL_ATTRIBUTES.has(name)
            ? Escape.css
            : Escape.attr;

  /** Static markup of an attribute written with a quoted value or without a value. */
  const staticAttr = (attr: Attr, value: Extract<Attr["value"], { kind: "static" }>): string =>
    // Other tree formats, such as XML, need a value for every attribute.
    value.bare === true && isHtml
      ? ` ${attr.name}`
      : ` ${attr.name}="${escapeStatic(value.value, true)}"`;

  /** An attribute value that is always a string or a number can be output without checks. */
  const isPlain = (expr: Expr, schema: JsonSchema | undefined): boolean => {
    if (expr.kind === "cond" || schema === undefined) return false;
    const described = describe(schema);
    return !described.nullable && (described.kind === "string" || described.kind === "number");
  };

  /** A part of a joined `class` attribute, null when its condition is false. */
  const classPart = (attr: Attr, env: Env, facts: Facts): Compiled => {
    if (attr.when !== undefined && neverHolds(attr.when, env, facts)) {
      return { e: { k: "lit", value: null }, schema: { type: "null" }, cost: 0 };
    }
    const valueFacts = attr.when === undefined ? facts : withFacts(facts, attr.when, env);
    const value: Compiled =
      attr.value.kind === "static"
        ? { e: { k: "lit", value: attr.value.value }, schema: STRING_SCHEMA, cost: 0 }
        : compileExpr(attr.value.expr, env, valueFacts);
    if (attr.when === undefined) return value;
    const test = compileExpr(attr.when, env, facts);
    return {
      e: { k: "cond", t: test.e, a: value.e, b: { k: "lit", value: null } },
      schema: value.schema,
      cost: addBound(test.cost, value.cost),
    };
  };

  const compileAttrs = (attrs: readonly Attr[], env: Env, facts: Facts, out: Op[]): void => {
    const classes = isHtml ? attrs.filter((a) => a.name.toLowerCase() === "class") : [];
    const joinClasses = classes.length > 1 || classes.some((a) => a.when !== undefined);
    let classesWritten = false;
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (joinClasses && name === "class") {
        if (classesWritten) continue;
        classesWritten = true;
        const parts = classes.map((a) => classPart(a, env, facts));
        pushOp(
          out,
          { k: "cl", parts: parts.map((p) => p.e) },
          parts.reduce((sum, p) => addBound(sum, p.cost), 0),
        );
        continue;
      }
      const { when } = attr;
      if (when !== undefined && neverHolds(when, env, facts)) continue;
      const valueFacts = when === undefined ? facts : withFacts(facts, when, env);
      const ops: Op[] = [];
      if (attr.value.kind === "static") {
        pushText(ops, staticAttr(attr, attr.value));
      } else {
        const value = compileExpr(attr.value.expr, env, valueFacts);
        const esc = escapeFor(name);
        if (attr.value.expr.kind === "concat" && esc === Escape.attr) {
          // The text between the values is static, so it joins the markup around it.
          pushText(ops, ` ${attr.name}="`);
          compileParts(attr.value.expr, env, valueFacts, ops, Escape.attr);
          pushText(ops, '"');
        } else if (isPlain(attr.value.expr, value.schema)) {
          pushText(ops, ` ${attr.name}="`);
          pushOp(ops, { k: "out", e: value.e, esc }, value.cost);
          pushText(ops, '"');
        } else {
          const bool = isHtml && BOOLEAN_ATTRIBUTES.has(name);
          pushOp(ops, { k: "at", name: attr.name, e: value.e, esc, bool }, value.cost);
        }
      }
      if (when === undefined) {
        for (const op of ops) {
          if (typeof op === "string") pushText(out, op);
          else out.push(op);
        }
        continue;
      }
      const test = compileExpr(when, env, facts);
      pushOp(out, { k: "if", t: test.e, consequent: ops, alternate: [] }, test.cost);
    }
  };

  /** Outputs the parts of a string with embedded values one by one, with the text as static markup. */
  const compileParts = (
    expr: Extract<Expr, { kind: "concat" }>,
    env: Env,
    facts: Facts,
    out: Op[],
    esc: Escape,
  ): void => {
    for (const part of expr.parts) {
      if (part.kind === "literal" && typeof part.value === "string") {
        pushText(out, escapeStatic(part.value, esc === Escape.attr));
        continue;
      }
      const { e, cost } = compileExpr(part, env, facts);
      pushOp(out, { k: "out", e, esc }, cost);
    }
  };

  /** For `??` in body text, emits each operand with the escape mode matching its own type, evaluating each once. */
  const compileCoalesceOutput = (expr: Expr, env: Env, facts: Facts, out: Op[]): void => {
    const operands = coalesceOperands(expr).map((operand) => compileExpr(operand, env, facts));
    pushOp(
      out,
      {
        k: "co",
        parts: operands.map((o) => ({ e: o.e, esc: isHtml ? escapeOf(o.schema) : Escape.text })),
      },
      operands.reduce((sum, o) => addBound(sum, o.cost), 0),
    );
  };

  /**
   * True for a condition that can never hold because a checked value is always `null` (such as a
   * prop left at a `null` default). Mirrors `guardsOf`/`isUnreached` in the checker.
   */
  const isAlwaysNull = (expr: Expr, env: Env, facts: Facts): boolean => {
    if (expr.kind !== "path" && expr.kind !== "filter") return false;
    const { schema } = compileExpr(expr, env, facts);
    return schema !== undefined && describe(schema).kind === "null";
  };

  const neverHolds = (test: Expr, env: Env, facts: Facts): boolean => {
    if (test.kind === "binary") {
      if (test.op === "and") {
        return (
          neverHolds(test.left, env, facts) ||
          neverHolds(test.right, env, withFacts(facts, test.left, env))
        );
      }
      if (test.op === "!=") {
        if (test.right.kind === "literal" && test.right.value === null) {
          return isAlwaysNull(test.left, env, facts);
        }
        if (test.left.kind === "literal" && test.left.value === null) {
          return isAlwaysNull(test.right, env, facts);
        }
      }
      if (test.op === "==") {
        if (test.right.kind === "literal" && test.right.value !== null) {
          return isAlwaysNull(test.left, env, facts);
        }
        if (test.left.kind === "literal" && test.left.value !== null) {
          return isAlwaysNull(test.right, env, facts);
        }
      }
      return false;
    }
    return isAlwaysNull(test, env, facts);
  };

  const compileNode = (node: Node, env: Env, facts: Facts, out: Op[]): void => {
    switch (node.kind) {
      case "text":
        if (letDepth > 0) pushOp(out, { k: "bv", e: { k: "lit", value: node.value } }, 0);
        else if (format.base === "data")
          pushOp(out, { k: "dv", e: { k: "lit", value: node.value } }, 0);
        else if (format.base === "table") {
          pushOp(out, { k: "cell", e: { k: "lit", value: node.value } }, 0);
        } else if (format.base === "text") pushText(out, format.value(node.value));
        else pushText(out, rawText > 0 ? node.value : escapeStatic(node.value, false));
        return;
      case "struct":
        if ((node.type === "object" || node.type === "array") && letDepth > 0) {
          pushOp(out, { k: "bo", t: node.type }, 0);
          compileList(node.children, env, facts, out);
          pushOp(out, { k: "bc" }, 0);
        } else if (node.type === "object" || node.type === "array") {
          pushOp(out, { k: "db", t: node.type }, 0);
          compileList(node.children, env, facts, out);
          pushOp(out, { k: "de" }, 0);
        } else {
          compileList(node.children, env, facts, out);
          if (node.type === "row") pushOp(out, { k: "re" }, 0);
          else if (format.base === "text") pushText(out, format.lineEnd);
        }
        return;
      case "entry":
        pushOp(out, letDepth > 0 ? { k: "bk", name: node.key } : { k: "dk", name: node.key }, 0);
        compileNode(node.value, env, facts, out);
        return;
      case "let":
        compileLet(node, env, facts, out);
        return;
      case "output": {
        if (isSlotOutput(node) && env.get(SLOT)?.slot === true) {
          // Compile slot content in the call site's environment and facts.
          const passed = content;
          if (passed === undefined) return;
          const around = inlining;
          content = passed.outer;
          inlining = passed.inlining;
          compileList(passed.nodes, passed.env, passed.facts, out);
          content = passed;
          inlining = around;
          return;
        }
        const base = baseNow();
        if (node.expr.kind === "cond") {
          // Each branch is output as its own value, like an `if` block.
          const { expr } = node;
          if (neverHolds(expr.test, env, facts)) {
            if (expr.alternate !== undefined) {
              compileNode({ ...node, expr: expr.alternate }, env, facts, out);
            } else if (letDepth > 0) {
              pushOp(out, { k: "bv", e: { k: "lit", value: null } }, 0);
            } else if (base === "data") {
              pushOp(out, { k: "dv", e: { k: "lit", value: null } }, 0);
            } else if (base === "table") {
              pushOp(out, { k: "cell", e: { k: "lit", value: null } }, 0);
            }
            return;
          }
          const consequent: Op[] = [];
          const alternate: Op[] = [];
          const consequentFacts = withFacts(facts, expr.test, env);
          compileNode({ ...node, expr: expr.consequent }, env, consequentFacts, consequent);
          if (expr.alternate !== undefined) {
            compileNode({ ...node, expr: expr.alternate }, env, facts, alternate);
          } else if (letDepth > 0) {
            pushOp(alternate, { k: "bv", e: { k: "lit", value: null } }, 0);
          } else if (base === "data") {
            pushOp(alternate, { k: "dv", e: { k: "lit", value: null } }, 0);
          } else if (base === "table") {
            pushOp(alternate, { k: "cell", e: { k: "lit", value: null } }, 0);
          }
          const test = compileExpr(expr.test, env, facts);
          pushOp(out, { k: "if", t: test.e, consequent, alternate }, test.cost);
          return;
        }
        if (base !== "tree") {
          const { e, cost } = compileExpr(node.expr, env, facts);
          const k = letDepth > 0 ? "bv" : base === "data" ? "dv" : base === "table" ? "cell" : "tv";
          pushOp(out, { k, e }, cost);
          return;
        }
        if (node.expr.kind === "binary" && node.expr.op === "??") {
          compileCoalesceOutput(node.expr, env, facts, out);
          return;
        }
        if (node.expr.kind === "concat") {
          compileParts(node.expr, env, facts, out, Escape.text);
          return;
        }
        const { e, schema, cost } = compileExpr(node.expr, env, facts);
        // The only value the text of a `script` element takes is JSON.
        const esc = rawText > 0 ? Escape.script : isHtml ? escapeOf(schema) : Escape.text;
        pushOp(out, { k: "out", e, esc }, cost);
        return;
      }
      case "if": {
        if (neverHolds(node.test, env, facts)) {
          // The first branch is never reached, so only the other one is compiled. The checker
          // does not check the uses of the value there, and they may have no bound.
          compileList(node.alternate, env, facts, out);
          return;
        }
        const consequent: Op[] = [];
        const alternate: Op[] = [];
        const consequentFacts = new Set([...facts, ...guardsOf(node.test, (e) => keyOf(e, env))]);
        compileList(node.consequent, env, consequentFacts, consequent);
        compileList(node.alternate, env, facts, alternate);
        const test = compileExpr(node.test, env, facts);
        pushOp(out, { k: "if", t: test.e, consequent, alternate }, test.cost);
        return;
      }
      case "each": {
        const list = compileExpr(node.list, env, facts);
        const slot = slots++;
        const itemSchema =
          list.schema === undefined ? undefined : describe(list.schema).schema.items;
        const inner = new Map(env);
        inner.set(node.item, {
          id: `${node.item}#${nextId++}`,
          e: { k: "v", v: { root: slot, keys: [] } },
          schema: itemSchema,
        });
        inner.set("loop", {
          id: `loop#${nextId++}`,
          e: { k: "lit", value: null },
          schema: undefined,
          loopSlot: slot,
        });
        const body: Op[] = [];
        compileList(node.body, inner, facts, body);
        const alternate: Op[] = [];
        compileList(node.alternate, env, facts, alternate);
        pushOp(
          out,
          { k: "each", list: list.e, slot, body, alternate, max: maxItemsOf(list.schema) },
          list.cost,
        );
        return;
      }
      case "component":
        return;
      case "element":
        if (isComponentTag(node.tag)) {
          compileComponent(node, env, facts, out);
          return;
        }
        // HTML tag names are case-insensitive, so lowercase them as the checker does.
        const tag = isHtml ? node.tag.toLowerCase() : node.tag;
        if (isHtml && tag === "template") {
          compileList(node.children, env, facts, out);
          return;
        }
        // An `html` element is a whole document, which starts with the doctype.
        pushText(out, isHtml && tag === "html" ? "<!DOCTYPE html><html" : `<${tag}`);
        compileAttrs(node.attrs, env, facts, out);
        pushText(out, ">");
        if (voidElements.has(tag)) return;
        const raw = isHtml && RAW_TEXT_ELEMENTS.has(tag);
        if (raw) rawText++;
        compileList(node.children, env, facts, out);
        if (raw) rawText--;
        pushText(out, `</${tag}>`);
    }
  };

  const commonEnv = (): Map<string, Binding> => {
    const env = new Map<string, Binding>();
    for (const name of options.common ?? []) {
      const binding = rootEnv.get(name);
      if (binding !== undefined) env.set(name, binding);
    }
    // `slot` is always reserved inside components, matching the checker.
    env.set(SLOT, { id: SLOT, e: { k: "lit", value: null }, schema: undefined, slot: true });
    return env;
  };

  const propValue = (attr: Attr | undefined, env: Env, facts: Facts): Compiled =>
    attr === undefined
      ? { e: { k: "lit", value: null }, schema: undefined, cost: 0 }
      : attr.value.kind === "static"
        ? {
            e: { k: "lit", value: attr.value.value },
            schema: writtenStringSchema(attr.value.value),
            cost: 0,
          }
        : compileExpr(attr.value.expr, env, facts);

  const compileComponent = (
    node: Extract<Node, { kind: "element" }>,
    env: Env,
    facts: Facts,
    out: Op[],
  ): void => {
    if (ownValue(options.platformComponents, node.tag) !== undefined) {
      const props = node.attrs.map((a) => [a.name, propValue(a, env, facts)] as const);
      pushOp(
        out,
        { k: "pc", name: node.tag, props: props.map(([name, value]) => [name, value.e]) },
        props.reduce((sum, [, value]) => addBound(sum, value.cost), 0),
      );
      return;
    }
    const definition = definitions.get(node.tag);
    if (definition === undefined) return;
    const attrs = [...node.attrs, ...defaultProps(definition, node.attrs, node.loc)];
    const args = definition.props.map((prop) =>
      propValue(
        attrs.find((a) => a.name === prop),
        env,
        facts,
      ),
    );
    const schemas = args.map((a) => a.schema);
    if (node.children.length > 0 && !inlining.has(definition.name)) {
      // Inline the component body at placements with slot content so `=slot` compiles in the
      // call site's scope. Each placement gets its own slots for the props.
      const inner = commonEnv();
      definition.props.forEach((prop, i) => {
        const slot = slots++;
        const arg = args[i];
        if (arg !== undefined) pushOp(out, { k: "lv", slot, e: arg.e }, arg.cost);
        inner.set(prop, {
          id: `${prop}#${nextId++}`,
          e: { k: "v", v: { root: slot, keys: [] } },
          schema: schemas[i],
        });
      });
      const outer = content;
      const around = inlining;
      content = { nodes: node.children, env, facts, outer, inlining: around };
      inlining = new Set([...around, definition.name]);
      compileList(definition.body, inner, NO_FACTS, out);
      inlining = around;
      content = outer;
      return;
    }
    // Self-placements inside the body are restricted by the checker to the same prop types.
    // Non-recursive components use a depth limit of 1.
    const indexKey = `${definition.name}(${schemas.map(typeKey).join(",")})`;
    let index = compiling.get(definition.name) ?? componentIndex.get(indexKey);
    if (index === undefined) {
      index = components.length;
      componentIndex.set(indexKey, index);
      compiling.set(definition.name, index);
      const slotStart = slots;
      const params = definition.props.map(() => slots++);
      const inner = commonEnv();
      definition.props.forEach((prop, i) => {
        const slot = params[i] ?? 0;
        inner.set(prop, {
          id: `${prop}#${nextId++}`,
          e: { k: "v", v: { root: slot, keys: [] } },
          schema: schemas[i],
        });
      });
      const placeholder: ComponentProgram = {
        params,
        slotStart,
        slotEnd: slotStart,
        body: [],
        depth:
          definition.depth === undefined
            ? 1
            : !(definition.depth > 0)
              ? 0
              : Math.min(32, Math.floor(definition.depth)),
      };
      components.push(placeholder);
      const body: Op[] = [];
      // This body is shared by every placement without content, so `=slot` outputs nothing.
      const outer = content;
      content = undefined;
      compileList(definition.body, inner, NO_FACTS, body);
      content = outer;
      compiling.delete(definition.name);
      components[index] = { ...placeholder, slotEnd: slots, body };
    }
    pushOp(
      out,
      { k: "call", c: index, args: args.map((a) => a.e) },
      args.reduce((sum, a) => addBound(sum, a.cost), 0),
    );
  };

  const ops: Op[] = [];
  compileList(nodes, rootEnv, NO_FACTS, ops);

  /** Upper bound on operations when calling component `c` with `remaining` recursion depth. */
  type CostResult = { readonly cost: number; readonly cyclic: boolean };
  const callMemo = new Map<string, number>();
  const callCost = (c: number, remaining: number, active: ReadonlySet<number>): CostResult => {
    if (!(remaining > 0)) return { cost: 0, cyclic: false };
    const key = `${c}:${remaining}`;
    const memo = callMemo.get(key);
    if (memo !== undefined) return { cost: memo, cyclic: false };
    const component = components[c];
    if (component === undefined) return { cost: 0, cyclic: false };
    const nextActive = active.has(c) ? active : new Set([...active, c]);
    const result = countMax(component.body, c, remaining, nextActive);
    // Cache all non-cyclic costs (including legitimate `Infinity` from unbounded lists) to avoid
    // exponential blowup on diamond/recursive call graphs, while skipping cycle-induced `Infinity`.
    if (!result.cyclic) callMemo.set(key, result.cost);
    return result;
  };

  const countMax = (
    list: readonly Op[],
    current: number | undefined,
    remaining: number,
    active: ReadonlySet<number>,
  ): CostResult => {
    let total = 0;
    let cyclic = false;
    for (const op of list) {
      total = addBound(total, 1);
      if (typeof op === "string") continue;
      total = addBound(total, exprCost.get(op) ?? 0);
      if (op.k === "if") {
        const c = countMax(op.consequent, current, remaining, active);
        cyclic ||= c.cyclic;
        if (!Number.isFinite(c.cost)) return { cost: Number.POSITIVE_INFINITY, cyclic };
        const a = countMax(op.alternate, current, remaining, active);
        cyclic ||= a.cyclic;
        total = addBound(total, Math.max(c.cost, a.cost));
      }
      if (op.k === "each") {
        // A list with maxItems 0 never runs its body (skip walking it so cycles inside dead bodies do not poison `cyclic`).
        let loopCost = 0;
        if (op.max !== 0) {
          const b =
            op.body.length === 0
              ? { cost: 1, cyclic: false }
              : countMax(op.body, current, remaining, active);
          cyclic ||= b.cyclic;
          loopCost = mulBound(op.max, b.cost);
          if (!Number.isFinite(loopCost)) return { cost: Number.POSITIVE_INFINITY, cyclic };
        }
        const a = countMax(op.alternate, current, remaining, active);
        cyclic ||= a.cyclic;
        total = addBound(total, Math.max(loopCost, a.cost));
      }
      if (op.k === "lb") {
        const b = countMax(op.body, current, remaining, active);
        cyclic ||= b.cyclic;
        total = addBound(total, b.cost);
      }
      if (op.k === "call") {
        if (op.c === current) {
          const r = callCost(op.c, remaining - 1, active);
          cyclic ||= r.cyclic;
          total = addBound(total, r.cost);
        } else if (active.has(op.c)) {
          return { cost: Number.POSITIVE_INFINITY, cyclic: true };
        } else {
          const r = callCost(op.c, components[op.c]?.depth ?? 0, active);
          cyclic ||= r.cyclic;
          total = addBound(total, r.cost);
        }
      }
      if (!Number.isFinite(total)) return { cost: Number.POSITIVE_INFINITY, cyclic };
    }
    return { cost: total, cyclic };
  };

  return {
    version: IR_VERSION,
    format: formatName,
    ops,
    components,
    slots,
    maxOps: countMax(ops, undefined, 0, new Set()).cost,
    ...(isHtml && security.customSchemes !== undefined ? { schemes: security.customSchemes } : {}),
    ...(format.base === "table" && security.formulas ? { formulas: true as const } : {}),
  };
};
