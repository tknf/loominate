import { DATE_PATTERN } from "./filters.ts";
import { ownValue } from "./own.ts";
import { linkSchema, schemaStructureError, type JsonSchema } from "./schema.ts";

/** A place where data does not match its definition. `path` starts at `$`, like `$.works[2].title`. */
export type DataProblem = { readonly path: string; readonly message: string };

/** Data nested deeper than this is not checked further, so the check does not overflow the stack. */
const MAX_DEPTH = 200;
/** An `anyOf` nested deeper than this in other `anyOf`s, as one that includes itself is, is not followed. */
const MAX_CHOICES = 50;
/** The number of values one check visits. Data larger than this is reported and not checked further. */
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
  if (++state.visits > MAX_VISITS) return [{ path, message: "the data is too large to check" }];
  if (schema.anyOf !== undefined && schema.anyOf.length > 0) {
    let best: Found[] | undefined;
    let bestScore = Number.POSITIVE_INFINITY;
    /** The types of the members, while every member refuses the value by its type. */
    let types: string[] | undefined = [];
    for (const member of schema.anyOf) {
      const found = check(member, value, path, depth, state, choices + 1);
      if (found.length === 0) return [];
      const [first] = found;
      const refused = first?.path === path && first.types !== undefined ? first.types : undefined;
      types = types === undefined || refused === undefined ? undefined : [...types, ...refused];
      // A member of the type of the value whose fixed values match is the kind the data means.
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
    if ((format === "date" || format === "date-time") && !DATE_PATTERN.test(value)) {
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
    if (!Object.hasOwn(value, name))
      found.push({ path: memberPath(path, name), message: "is missing" });
  }
  if (schema.additionalProperties === false) {
    for (const name of Object.keys(value)) {
      if (ownValue(properties, name) === undefined) {
        found.push({ path: memberPath(path, name), message: "is not in the definition" });
      }
    }
  }
  return [...found, ...inner];
};

/**
 * Returns where data does not match its definition, at most `limit` places. The definition is a
 * schema the checker accepts; a schema it rejects gives no problems here, because the checker
 * reports it.
 */
export const validateData = (schema: JsonSchema, data: unknown, limit = 20): DataProblem[] => {
  if (schemaStructureError(schema) !== undefined) return [];
  const state: State = { visits: 0, limit };
  return check(linkSchema(schema), data, "$", 0, state)
    .slice(0, limit)
    .map(({ path, message }) => ({ path, message }));
};
