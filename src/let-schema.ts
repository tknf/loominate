import type { Expr, Loc, Node } from "./ast.ts";
import { describe, mergeSchemas, withNull, STRING_SCHEMA, type JsonSchema } from "./schema.ts";
import { EXTERNAL_URL, SAFE_URL, normalizeUrl } from "./url.ts";

const RELATIVE_URL_SCHEMA: JsonSchema = {
  type: "string",
  format: "uri",
  description: "relative URL written in the template",
};

/**
 * Type of a string written in a `let` value. A relative URL can be used in URL attributes, like a
 * quoted URL attribute value. Absolute URLs must come from data fields with `format: "uri"`.
 */
const stringSchema = (value: string): JsonSchema => {
  const url = normalizeUrl(value);
  return SAFE_URL.test(url) && !EXTERNAL_URL.test(url) && !/^mailto:/i.test(url)
    ? RELATIVE_URL_SCHEMA
    : STRING_SCHEMA;
};

/**
 * Type of a `let` value that is a string literal alone, such as `let base = "/books"`, or
 * `undefined` for any other expression. The string has the same type as one written inside
 * `object { }` or `array { }`.
 */
export const letStringSchema = (expr: Expr): JsonSchema | undefined =>
  expr.kind === "literal" && typeof expr.value === "string" ? stringSchema(expr.value) : undefined;

type Struct = Extract<Node, { kind: "struct" }>;
type Let = Extract<Node, { kind: "let" }>;

/**
 * Hooks that connect the inference of `let` values to the checker or the compiler. `C` is the
 * context of names and facts at a node.
 */
export type LetHooks<C> = {
  /** Type of a value written as `=expr`, nullable when the value can be null. */
  readonly value: (expr: Expr, context: C) => JsonSchema | undefined;
  /** Type of the list of `each`. */
  readonly list: (expr: Expr, context: C) => JsonSchema | undefined;
  /** Checks the condition of `if` and returns the context of its first branch. */
  readonly test: (expr: Expr, context: C) => C;
  /** Returns the context of the body of `each`, where `name` holds an item. */
  readonly item: (context: C, name: string, schema: JsonSchema | undefined) => C;
  /** Handles a `let` inside the value and returns the context of the nodes after it. */
  readonly bind: (node: Let, context: C) => C;
  readonly report: (code: string, message: string, loc: Loc) => void;
};

/** Items of an array: the merged type of every item and the maximum number of items. */
type Items = { readonly schema: JsonSchema | undefined; readonly max: number };

const NO_ITEMS: Items = { schema: undefined, max: 0 };

/**
 * Infers the type of an `object { }` or `array { }` written as the value of `let`. The checker and
 * the compiler share this function, so both compute the same types and item bounds.
 */
export const letSchema = <C>(
  node: Struct,
  context: C,
  hooks: LetHooks<C>,
): JsonSchema | undefined => {
  /** Merges two item types, reporting different types. */
  const merge = (
    a: JsonSchema | undefined,
    b: JsonSchema | undefined,
    loc: Loc,
  ): JsonSchema | undefined => {
    if (a === undefined || b === undefined) return a ?? b;
    const merged = mergeSchemas(a, b);
    if (merged === undefined) {
      hooks.report(
        "let/item-type",
        "every item of a list must have the same type; write items with the same members and value types",
        loc,
      );
    }
    return merged;
  };

  const notAllowed = (child: Node, where: string): void => {
    if (child.kind === "element") {
      hooks.report(
        "let/context",
        `a \`let\` value cannot contain ${child.tag}; place components outside the \`let\``,
        child.loc,
      );
      return;
    }
    hooks.report(
      "structure/context",
      child.kind === "entry"
        ? `a member cannot be written in ${where}; write \`"${child.key}": value\` inside \`object { }\``
        : `this cannot be written in ${where}; write members as \`"key": value\` inside \`object { }\``,
      child.loc,
    );
  };

  const items = (list: readonly Node[], start: C): Items => {
    let current = start;
    let schema: JsonSchema | undefined;
    let max = 0;
    const add = (next: Items, loc: Loc): void => {
      schema = merge(schema, next.schema, loc);
      max += next.max;
    };
    for (const child of list) {
      switch (child.kind) {
        case "text":
          add({ schema: stringSchema(child.value), max: 1 }, child.loc);
          break;
        case "output":
          add({ schema: hooks.value(child.expr, current), max: 1 }, child.loc);
          break;
        case "struct":
          add({ schema: structSchema(child, current), max: 1 }, child.loc);
          break;
        case "if": {
          const consequent = items(child.consequent, hooks.test(child.test, current));
          const alternate = items(child.alternate, current);
          add(
            {
              schema: merge(consequent.schema, alternate.schema, child.loc),
              max: Math.max(consequent.max, alternate.max),
            },
            child.loc,
          );
          break;
        }
        case "each": {
          const listSchema = hooks.list(child.list, current);
          const described = listSchema === undefined ? undefined : describe(listSchema).schema;
          const body = items(child.body, hooks.item(current, child.item, described?.items));
          const alternate = items(child.alternate, current);
          const length = described?.maxItems ?? Number.POSITIVE_INFINITY;
          add(
            {
              schema: merge(body.schema, alternate.schema, child.loc),
              max: Math.max(length === 0 ? 0 : length * body.max, alternate.max),
            },
            child.loc,
          );
          break;
        }
        case "let":
          current = hooks.bind(child, current);
          break;
        case "component":
          break;
        case "entry":
        case "element":
          notAllowed(child, "an array");
          break;
      }
    }
    return schema === undefined && max === 0 ? NO_ITEMS : { schema, max };
  };

  /** Members of an object. A member written in only one branch of an `if` is nullable. */
  const members = (list: readonly Node[], start: C, seen: Map<string, JsonSchema>): void => {
    let current = start;
    for (const child of list) {
      switch (child.kind) {
        case "entry": {
          if (seen.has(child.key)) {
            hooks.report(
              "structure/duplicate-key",
              `the key "${child.key}" is duplicated`,
              child.loc,
            );
          }
          const value = child.value;
          const schema =
            value.kind === "text"
              ? stringSchema(value.value)
              : value.kind === "output"
                ? hooks.value(value.expr, current)
                : value.kind === "struct"
                  ? structSchema(value, current)
                  : undefined;
          seen.set(child.key, schema ?? { description: "unknown" });
          break;
        }
        case "if": {
          const consequent = new Map<string, JsonSchema>();
          const alternate = new Map<string, JsonSchema>();
          members(child.consequent, hooks.test(child.test, current), consequent);
          members(child.alternate, current, alternate);
          for (const key of new Set([...consequent.keys(), ...alternate.keys()])) {
            if (seen.has(key)) {
              hooks.report("structure/duplicate-key", `the key "${key}" is duplicated`, child.loc);
            }
            const a = consequent.get(key);
            const b = alternate.get(key);
            const merged =
              a === undefined || b === undefined ? withNull(a ?? b ?? {}) : merge(a, b, child.loc);
            seen.set(key, merged ?? { description: "unknown" });
          }
          break;
        }
        case "let":
          current = hooks.bind(child, current);
          break;
        case "component":
          break;
        default:
          notAllowed(child, "an object");
      }
    }
  };

  const structSchema = (struct: Struct, start: C): JsonSchema | undefined => {
    if (struct.type === "object") {
      const seen = new Map<string, JsonSchema>();
      members(struct.children, start, seen);
      const properties: Record<string, JsonSchema> = {};
      for (const [key, schema] of seen) {
        Object.defineProperty(properties, key, { value: schema, enumerable: true });
      }
      return {
        type: "object",
        description: "object defined by let",
        properties,
        required: [...seen.keys()],
      };
    }
    if (struct.type !== "array") return undefined;
    const result = items(struct.children, start);
    return {
      type: "array",
      description: "list defined by let",
      maxItems: result.max,
      ...(result.schema === undefined ? {} : { items: result.schema }),
    };
  };

  return structSchema(node, context);
};
