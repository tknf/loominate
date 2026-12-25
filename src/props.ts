import type { Attr, Loc, Node } from "./ast.ts";

type Component = Extract<Node, { kind: "component" }>;

/**
 * The props a placement leaves out that have a default, written as if the placement passed them.
 * The checker and the compiler both use this, so a default behaves exactly like a passed value.
 */
export const defaultProps = (definition: Component, passed: readonly Attr[], loc: Loc): Attr[] =>
  (definition.defaults ?? [])
    .filter(({ name }) => !passed.some((attr) => attr.name === name))
    .map(({ name, value }) => ({
      name,
      loc,
      value:
        typeof value === "string"
          ? { kind: "static", value }
          : { kind: "expr", expr: { kind: "literal", value, loc } },
    }));
