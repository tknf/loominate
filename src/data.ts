import { isDateValue } from "./filters.ts";
import { ownValue } from "./own.ts";
import { linkSchema, schemaStructureError, type JsonSchema } from "./schema.ts";

/** A validation problem in input data. `path` starts at `$`, such as `$.works[2].title`. */
export type DataProblem = { readonly path: string; readonly message: string };

/** Maximum data nesting depth to prevent stack overflow. */
const MAX_DEPTH = 200;
/** Maximum nested `anyOf` branching depth (prevents cycles in self-referential `anyOf` schemas). */
const MAX_CHOICES = 50;
/** Maximum values visited in a single validation call. */
const MAX_VISITS = 1_000_000;

type Found = DataProblem & {
  /** True when a value differs from the `const` of its definition. */
  readonly fixed?: boolean;
  /** The types the definition accepts, when the value has another type. */
  readonly types?: readonly string[];
};

const wrongType = (path: string, types: readonly string[], value: unknown): Found => ({
  path,
  message: `must be ${types.join(" or ")}, but is ${nameOf(value)}`,
  types,
});

type State = { visits: number; readonly limit: number };

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const matchesType = (type: string, value: unknown): boolean => {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
    case "boolean":
      return typeof value === type;
    default:
      return true;
  }
};

const nameOf = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

const memberPath = (path: string, key: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

const check = (
  schema: JsonSchema,
  value: unknown,
  path: string,
  depth: number,
  state: State,
  choices = 0,
): Found[] => {
  if (depth > MAX_DEPTH || choices > MAX_CHOICES) {
    return [{ path, message: "is nested too deeply to check" }];
  }
  if (++state.visits > MAX_VISITS) return [{ path, message: "is too large to check" }];
  if (schema.anyOf !== undefined && schema.anyOf.length > 0) {
    let best: Found[] | undefined;
    let bestScore = Number.POSITIVE_INFINITY;
    /** Accepted types across all variants while every variant rejects the value by type. */
    let types: string[] | undefined = [];
    for (const member of schema.anyOf) {
      const found = check(member, value, path, depth, state, choices + 1);
      if (found.length === 0) return [];
      const [first] = found;
      const refused = first?.path === path && first.types !== undefined ? first.types : undefined;
      types = types === undefined || refused === undefined ? undefined : [...types, ...refused];
      // A variant matching the value's type and const discriminators identifies the intended variant.
      const other = refused !== undefined || found.some((problem) => problem.fixed === true);
      const score = found.length + (other ? 1000 : 0);
      if (score < bestScore) {
        best = found;
        bestScore = score;
      }
    }
    return types === undefined ? (best ?? []) : [wrongType(path, [...new Set(types)], value)];
  }
  const types = typeof schema.type === "string" ? [schema.type] : schema.type;
  if (types !== undefined && !types.some((type) => matchesType(type, value))) {
    return [wrongType(path, types, value)];
  }
  if (schema.const !== undefined && value !== schema.const) {
    return [{ path, message: `must be ${JSON.stringify(schema.const)}`, fixed: true }];
  }
  if (typeof value === "string") {
    const { format } = schema;
    if ((format === "date" || format === "date-time") && !isDateValue(value, format)) {
      return [
        {
          path,
          message: `must be a ${format} like ${format === "date" ? "2026-12-01" : "2026-12-01T10:00:00Z"}`,
        },
      ];
    }
    return [];
  }
  const found: Found[] = [];
  if (Array.isArray(value)) {
    const { items, maxItems } = schema;
    if (maxItems !== undefined && value.length > maxItems) {
      found.push({
        path,
        message: `has ${value.length} items, but the definition allows at most ${maxItems}`,
      });
    }
    if (items === undefined) return found;
    for (let i = 0; i < value.length && found.length < state.limit; i++) {
      found.push(...check(items, value[i], `${path}[${i}]`, depth + 1, state));
    }
    return found;
  }
  if (!isObject(value)) return found;
  const properties = schema.properties ?? {};
  const inner: Found[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (!Object.hasOwn(value, name)) continue;
    const problems = check(property, value[name], memberPath(path, name), depth + 1, state);
    // A fixed value that differs means another kind of object: the other fields do not matter.
    const fixed = problems.find(
      (problem) => problem.fixed === true && property.const !== undefined,
    );
    if (fixed !== undefined) return [{ ...fixed, fixed: true }];
    // A problem deeper in the value is not about the kind of this object.
    inner.push(...problems.map(({ path: at, message }) => ({ path: at, message })));
    if (inner.length >= state.limit) break;
  }
  for (const name of schema.required ?? []) {
    if (found.length >= state.limit) break;
    if (!Object.hasOwn(value, name))
      found.push({ path: memberPath(path, name), message: "is missing" });
  }
  if (schema.additionalProperties === false) {
    for (const name of Object.keys(value)) {
      if (found.length >= state.limit) break;
      if (++state.visits > MAX_VISITS) {
        found.push({ path, message: "is too large to check" });
        break;
      }
      if (ownValue(properties, name) === undefined) {
        found.push({ path: memberPath(path, name), message: "is not in the definition" });
      }
    }
  }
  return [...found, ...inner];
};

/**
 * Validates data against a schema and returns up to `limit` problems.
 * Returns an empty array for structurally invalid schemas.
 */
export const validateData = (schema: JsonSchema, data: unknown, limit = 20): DataProblem[] => {
  const max = Math.max(0, Math.floor(limit));
  if (max === 0 || schemaStructureError(schema) !== undefined) return [];
  const state: State = { visits: 0, limit: max };
  return check(linkSchema(schema), data, "$", 0, state)
    .slice(0, max)
    .map(({ path, message }) => ({ path, message }));
};
