import type { Expr } from "./ast.ts";
import type { JsonSchema } from "./schema.ts";

/** Return the key of an expression. Only path and filter expressions have keys. */
export type KeyOf = (expr: Expr) => string | undefined;

/**
 * Collect facts known when a condition is true: keys of non-null values and equality facts
 * in `key=value` form. Shared by the checker and compiler so both narrow variants identically.
 */
export const guardsOf = (expr: Expr, keyOf: KeyOf): string[] => {
  if (expr.kind === "binary" && expr.op === "and") {
    return [...guardsOf(expr.left, keyOf), ...guardsOf(expr.right, keyOf)];
  }
  if (expr.kind === "binary" && expr.right.kind === "literal") {
    const key = keyOf(expr.left);
    if (key === undefined) return [];
    if (expr.op === "!=" && expr.right.value === null) return [key];
    if (expr.op === "==" && expr.right.value !== null) {
      return [key, `${key}=${JSON.stringify(expr.right.value)}`];
    }
    return [];
  }
  const key = keyOf(expr);
  return key === undefined ? [] : [key];
};

/** Narrow discriminated object variants using equality facts such as `type` values. */
export const narrowVariants = (
  variants: readonly JsonSchema[],
  key: string,
  guards: ReadonlySet<string>,
): JsonSchema[] =>
  variants.filter((variant) =>
    Object.entries(variant.properties ?? {}).every(([name, property]) => {
      if (property.const === undefined) return true;
      const prefix = `${key}.${name}=`;
      const facts = [...guards].filter((g) => g.startsWith(prefix));
      return facts.every((fact) => fact === `${prefix}${JSON.stringify(property.const)}`);
    }),
  );
