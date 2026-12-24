import type { Attr, Expr, Node } from "./ast.ts";
import { BUILTIN_FILTERS, toFilterDefinition, type PlatformFilter } from "./filters.ts";
import { coalesceOperands } from "./expr.ts";
import { guardsOf, narrowVariants } from "./guards.ts";
import {
  BUILTIN_FORMATS,
  HTML_FORMAT,
  UnknownFormatError,
  resolveFormat,
  type OutputFormat,
} from "./formats.ts";
import { isComponentTag } from "./html.ts";
import {
  Escape,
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
  createTypeKey,
  literalSchema,
  STRING_SCHEMA,
  describe,
  isHtml,
  linkSchema,
  propertyOf,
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

/** Type of `??`. Null literals do not determine the resulting type. */
const coalesceSchema = (
  l: JsonSchema | undefined,
  r: JsonSchema | undefined,
): JsonSchema | undefined => (l !== undefined && describe(l).kind !== "null" ? l : (r ?? l));

export type CompileOptions = {
  readonly schema: JsonSchema;
  readonly common: readonly string[];
  readonly platformComponents: Readonly<Record<string, unknown>>;
  readonly filters?: Readonly<Record<string, PlatformFilter>>;
  /** The name of the output format. Defaults to `"html"`. */
  readonly format?: string;
  /** Formats the platform registers, in addition to the built-in ones. */
  readonly formats?: Readonly<Record<string, OutputFormat>>;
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
  const voidElements = new Set(format.base === "tree" ? format.voidElements : []);
  const escapeStatic = (value: string, attr: boolean): string =>
    format.base !== "tree" ? value : attr ? format.escapeAttr(value) : format.escapeText(value);
  const definitions = new Map<string, Extract<Node, { kind: "component" }>>();
  for (const node of nodes) if (node.kind === "component") definitions.set(node.name, node);
  const rootEnv = new Map<string, Binding>();
  for (const [name, schema] of Object.entries(linkSchema(options.schema).properties ?? {})) {
    rootEnv.set(name, { id: name, e: { k: "v", v: { root: -1, keys: [name] } }, schema });
  }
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
      const binding = first === undefined ? undefined : env.get(first);
      return binding === undefined ? undefined : [binding.id, ...rest].join(".");
    }
    if (expr.kind === "filter") {
      const input = keyOf(expr.input, env);
      return input === undefined
        ? undefined
        : `${input}|${expr.name}(${JSON.stringify(expr.args)})`;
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
          cost: l.cost + r.cost,
        };
      }
      case "filter": {
        const input = compileExpr(expr.input, env, facts);
        const filter = filterOf(expr.name);
        const result =
          filter !== undefined && input.schema !== undefined
            ? filter.check(describe(input.schema), expr.args)
            : undefined;
        return {
          e: { k: "f", name: expr.name, input: input.e, args: expr.args },
          schema: result?.ok === true ? result.schema : undefined,
          cost: input.cost + 1 + (filter?.perItem === true ? maxItemsOf(input.schema) : 0),
        };
      }
      case "path": {
        const [first, ...rest] = expr.segments;
        const binding = first === undefined ? undefined : env.get(first);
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

  const compileList = (list: readonly Node[], env: Env, facts: Facts, out: Op[]): void => {
    for (const node of list) compileNode(node, env, facts, out);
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

  const compileAttrs = (attrs: readonly Attr[], env: Env, facts: Facts, out: Op[]): void => {
    for (const attr of attrs) {
      if (attr.value.kind === "static") {
        pushText(
          out,
          // Other tree formats, such as XML, need a value for every attribute.
          attr.value.bare === true && isHtml
            ? ` ${attr.name}`
            : ` ${attr.name}="${escapeStatic(attr.value.value, true)}"`,
        );
        continue;
      }
      pushText(out, ` ${attr.name}="`);
      const name = attr.name.toLowerCase();
      // URL and CSS checks apply to HTML attributes only.
      const esc = !isHtml
        ? Escape.attr
        : URL_LIST_ATTRIBUTES.has(name)
          ? Escape.urlList
          : URL_ATTRIBUTES.has(name)
            ? Escape.url
            : CSS_URL_ATTRIBUTES.has(name)
              ? Escape.css
              : Escape.attr;
      const value = compileExpr(attr.value.expr, env, facts);
      pushOp(out, { k: "out", e: value.e, esc }, value.cost);
      pushText(out, '"');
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
      operands.reduce((sum, o) => sum + o.cost, 0),
    );
  };

  const compileNode = (node: Node, env: Env, facts: Facts, out: Op[]): void => {
    switch (node.kind) {
      case "text":
        if (format.base === "data") pushOp(out, { k: "dv", e: { k: "lit", value: node.value } }, 0);
        else if (format.base === "table") {
          pushOp(out, { k: "cell", e: { k: "lit", value: node.value } }, 0);
        } else if (format.base === "text") pushText(out, format.value(node.value));
        else pushText(out, escapeStatic(node.value, false));
        return;
      case "struct":
        if (node.type === "object" || node.type === "array") {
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
        pushOp(out, { k: "dk", name: node.key }, 0);
        compileNode(node.value, env, facts, out);
        return;
      case "output": {
        if (format.base !== "tree") {
          const { e, cost } = compileExpr(node.expr, env, facts);
          const k = format.base === "data" ? "dv" : format.base === "table" ? "cell" : "tv";
          pushOp(out, { k, e }, cost);
          return;
        }
        if (node.expr.kind === "binary" && node.expr.op === "??") {
          compileCoalesceOutput(node.expr, env, facts, out);
          return;
        }
        const { e, schema, cost } = compileExpr(node.expr, env, facts);
        pushOp(out, { k: "out", e, esc: isHtml ? escapeOf(schema) : Escape.text }, cost);
        return;
      }
      case "if": {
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
        pushText(out, `<${tag}`);
        compileAttrs(node.attrs, env, facts, out);
        pushText(out, ">");
        if (voidElements.has(tag)) return;
        compileList(node.children, env, facts, out);
        pushText(out, `</${tag}>`);
    }
  };

  const commonEnv = (): Map<string, Binding> => {
    const env = new Map<string, Binding>();
    for (const name of options.common) {
      const binding = rootEnv.get(name);
      if (binding !== undefined) env.set(name, binding);
    }
    return env;
  };

  const propValue = (attr: Attr | undefined, env: Env, facts: Facts): Compiled =>
    attr === undefined
      ? { e: { k: "lit", value: null }, schema: undefined, cost: 0 }
      : attr.value.kind === "static"
        ? { e: { k: "lit", value: attr.value.value }, schema: STRING_SCHEMA, cost: 0 }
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
        props.reduce((sum, [, value]) => sum + value.cost, 0),
      );
      return;
    }
    const definition = definitions.get(node.tag);
    if (definition === undefined) return;
    const args = definition.props.map((prop) =>
      propValue(
        node.attrs.find((a) => a.name === prop),
        env,
        facts,
      ),
    );
    // Self-placements inside the body are restricted by the checker to the same prop types.
    // Non-recursive components use a depth limit of 1.
    const schemas = args.map((a) => a.schema);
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
        depth: definition.depth ?? 1,
      };
      components.push(placeholder);
      const body: Op[] = [];
      compileList(definition.body, inner, NO_FACTS, body);
      compiling.delete(definition.name);
      components[index] = { ...placeholder, slotEnd: slots, body };
    }
    pushOp(
      out,
      { k: "call", c: index, args: args.map((a) => a.e) },
      args.reduce((sum, a) => sum + a.cost, 0),
    );
  };

  const ops: Op[] = [];
  compileList(nodes, rootEnv, NO_FACTS, ops);

  /** Upper bound on operations when calling component `c` with `remaining` recursion depth. */
  const callMemo = new Map<string, number>();
  const callCost = (c: number, remaining: number): number => {
    if (remaining <= 0) return 0;
    const key = `${c}:${remaining}`;
    const memo = callMemo.get(key);
    if (memo !== undefined) return memo;
    const component = components[c];
    const cost =
      component === undefined ? 0 : countMax(component.body, new Map([[c, remaining - 1]]));
    callMemo.set(key, cost);
    return cost;
  };

  const countMax = (list: readonly Op[], budgets: ReadonlyMap<number, number>): number => {
    let total = 0;
    for (const op of list) {
      total += 1;
      if (typeof op === "string") continue;
      total += exprCost.get(op) ?? 0;
      if (op.k === "if") {
        total += Math.max(countMax(op.consequent, budgets), countMax(op.alternate, budgets));
      }
      if (op.k === "each") {
        // Count each iteration as one operation even when the body is empty.
        const body = op.body.length === 0 ? 1 : countMax(op.body, budgets);
        // A list with maxItems 0 never runs its body (avoid `0 * Infinity` producing NaN).
        total += Math.max(op.max === 0 ? 0 : op.max * body, countMax(op.alternate, budgets));
      }
      if (op.k === "call") {
        total += callCost(op.c, budgets.get(op.c) ?? components[op.c]?.depth ?? 0);
      }
    }
    return total;
  };

  return { format: formatName, ops, components, slots, maxOps: countMax(ops, new Map()) };
};
