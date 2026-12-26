import type { Diagnostic, Expr, Literal } from "./ast.ts";
import { ownValue } from "./own.ts";
import { EXTERNAL_URL, SAFE_URL, normalizeUrl, urlParts } from "./url.ts";

/** Subset of JSON Schema (Draft 2020-12) accepted by Loominate. */
export type JsonSchema = {
  readonly $schema?: string;
  readonly type?: string | readonly string[];
  readonly description?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: JsonSchema;
  readonly maxItems?: number;
  readonly format?: string;
  readonly contentMediaType?: string;
  readonly anyOf?: readonly JsonSchema[];
  /** External schemas may contain `null`; `validateSchema` reports it. */
  readonly const?: string | number | boolean | null;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
  /** Only references of the form `#/$defs/name` are accepted. */
  readonly $ref?: string;
};

export type ValueKind = "object" | "array" | "string" | "number" | "boolean" | "null" | "unknown";

/** Non-null type kind and whether the value can be null. */
export type Described = {
  readonly kind: ValueKind;
  readonly nullable: boolean;
  readonly schema: JsonSchema;
  /** Member schemas when this is a discriminated object (`anyOf`). */
  readonly variants?: readonly JsonSchema[];
};

const ALLOWED_KEYWORDS = new Set([
  "$schema",
  "type",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "maxItems",
  "format",
  "contentMediaType",
  "anyOf",
  "const",
  "$defs",
  "$ref",
]);

const toKind = (type: string | undefined): ValueKind => {
  switch (type) {
    case "object":
    case "array":
    case "string":
    case "boolean":
    case "null":
      return type;
    case "number":
    case "integer":
      return "number";
    default:
      return "unknown";
  }
};

/** Cached description per schema. Input schemas are treated as immutable, so results are reused. */
const describeCache = new WeakMap<JsonSchema, Described>();

/** Unknown types ignore nullability; null types are treated as nullable. */
const normalize = (raw: Described): Described =>
  raw.kind === "unknown"
    ? { ...raw, nullable: false }
    : raw.kind === "null"
      ? { ...raw, nullable: true }
      : raw;

/**
 * Describe a schema's type. An `anyOf` that includes itself is treated as unknown.
 * Results are cached per schema so `$ref`-shared definitions are not traversed repeatedly.
 * Traverses iteratively to avoid stack overflow on deeply nested `anyOf`.
 */
export const describe = (root: JsonSchema): Described => {
  const known = describeCache.get(root);
  if (known !== undefined) return known;
  /** Schemas currently being described and their collected member descriptions. */
  const frames: { readonly schema: JsonSchema; readonly members: Described[] }[] = [];
  const describing = new Set<JsonSchema>();
  /** Begin describing a schema. Leaf schemas return immediately. */
  const enter = (schema: JsonSchema): Described | undefined => {
    const cached = describeCache.get(schema);
    if (cached !== undefined) return cached;
    if (describing.has(schema)) return { kind: "unknown", nullable: false, schema };
    if (schema.anyOf === undefined || schema.anyOf.length === 0) {
      const result = normalize(describeLeaf(schema));
      describeCache.set(schema, result);
      return result;
    }
    describing.add(schema);
    frames.push({ schema, members: [] });
    return undefined;
  };
  let result = enter(root);
  for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
    const member = frame.schema.anyOf?.[frame.members.length];
    if (member !== undefined) {
      const described = enter(member);
      if (described !== undefined) frame.members.push(described);
      continue;
    }
    frames.pop();
    describing.delete(frame.schema);
    const described = normalize(describeAnyOf(frame.schema, frame.members));
    describeCache.set(frame.schema, described);
    const parent = frames.at(-1);
    if (parent === undefined) result = described;
    else parent.members.push(described);
  }
  return result ?? { kind: "unknown", nullable: false, schema: root };
};

/**
 * State for lazily computing `variants` on access. `members` holds the `anyOf` member descriptions
 * and `fields` holds the remaining fields. Cloned descriptions share this state and reuse the cache.
 */
type LazyVariants = {
  readonly members: readonly Described[];
  readonly fields: Readonly<Record<string, unknown>> & Omit<Described, "variants">;
  /** Cached variant list shared across cloned descriptions. */
  readonly cache: { value?: readonly JsonSchema[] };
};

const lazyStates = new WeakMap<Described, LazyVariants>();

/**
 * Flatten nested `anyOf` variants in declaration order and deduplicate definitions shared via `$ref`.
 * Traverses iteratively without recursion.
 */
const collectVariants = (members: readonly Described[]): readonly JsonSchema[] => {
  const result = new Set<JsonSchema>();
  const visited = new Set<readonly Described[]>();
  const pending = [...members].reverse();
  for (let m = pending.pop(); m !== undefined; m = pending.pop()) {
    const state = lazyStates.get(m);
    if (state === undefined || state.cache.value !== undefined) {
      // Reuse already-computed variant lists directly.
      for (const variant of m.variants ?? [m.schema]) result.add(variant);
      continue;
    }
    if (visited.has(state.members)) continue;
    visited.add(state.members);
    for (let i = state.members.length - 1; i >= 0; i--) {
      const child = state.members[i];
      if (child !== undefined) pending.push(child);
    }
  }
  return [...result];
};

/** Create a `Described` object whose `variants` list is computed lazily on first access. */
const lazyVariants = <T extends Omit<Described, "variants">>(
  fields: T,
  state: LazyVariants,
): T & Described => {
  const described = {
    ...fields,
    get variants(): readonly JsonSchema[] {
      state.cache.value ??= collectVariants(state.members);
      return state.cache.value;
    },
  };
  lazyStates.set(described, state);
  return described;
};

/**
 * Return a `Described` with selected fields replaced. Spreading a lazy description would force
 * `variants` to be evaluated, so preserve laziness by sharing its state. `variants` cannot be overridden.
 */
export const extendDescribed = <T extends Readonly<Record<string, unknown>> & { variants?: never }>(
  described: Described,
  fields: T,
): Described & T => {
  const state = lazyStates.get(described);
  if (state === undefined) return { ...described, ...fields };
  const merged = { ...state.fields, ...fields };
  return lazyVariants(merged, { members: state.members, fields: merged, cache: state.cache });
};

/** Memoized non-null copies of nullable schemas (`type: ["T", "null"]` or multi-variant `anyOf`), preserving identity. */
const nonNullSchemas = new WeakMap<JsonSchema, JsonSchema>();

const withoutNullType = (schema: JsonSchema, nonNullType: string): JsonSchema => {
  const cached = nonNullSchemas.get(schema);
  if (cached !== undefined) return cached;
  const stripped: JsonSchema = { ...schema, type: nonNullType };
  nonNullSchemas.set(schema, stripped);
  return stripped;
};

const withoutNullAnyOf = (schema: JsonSchema, nonNull: readonly Described[]): JsonSchema => {
  const cached = nonNullSchemas.get(schema);
  if (cached !== undefined) return cached;
  const stripped: JsonSchema = {
    ...(schema.description === undefined ? {} : { description: schema.description }),
    anyOf: nonNull.map((m) => m.schema),
  };
  nonNullSchemas.set(schema, stripped);
  return stripped;
};

/** Describe an `anyOf` schema from its member descriptions. */
const describeAnyOf = (schema: JsonSchema, members: readonly Described[]): Described => {
  // Treat null inside member `type` arrays and nested `anyOf` schemas as nullable too.
  const nullable = members.some((m) => m.kind === "null" || m.nullable);
  const nonNull = members.filter((m) => m.kind !== "null");
  const first = nonNull[0];
  if (nonNull.length > 1 && nonNull.every((m) => m.kind === "object")) {
    // Compute `variants` lazily to avoid quadratic copying across deeply nested `anyOf`.
    const nonNullSchema = nullable ? withoutNullAnyOf(schema, nonNull) : schema;
    const fields = { kind: "object", nullable, schema: nonNullSchema } as const;
    return lazyVariants(fields, { members: nonNull, fields, cache: {} });
  }
  if (nonNull.length !== 1 || first === undefined) return { kind: "unknown", nullable, schema };
  return extendDescribed(first, { nullable: nullable || first.nullable });
};

/** Describe a schema without `anyOf`. */
const describeLeaf = (schema: JsonSchema): Described => {
  if (schema.anyOf !== undefined) return { kind: "unknown", nullable: false, schema };
  if (schema.const !== undefined) {
    if (schema.const === null) return { kind: "null", nullable: true, schema };
    const kind =
      typeof schema.const === "boolean"
        ? "boolean"
        : typeof schema.const === "number"
          ? "number"
          : "string";
    return { kind, nullable: false, schema };
  }
  if (Array.isArray(schema.type)) {
    const types: readonly string[] = schema.type;
    const nonNull = types.filter((t) => t !== "null");
    const nullable = nonNull.length < types.length;
    const single = nonNull.length === 1 ? nonNull[0] : undefined;
    return {
      kind: single !== undefined ? toKind(single) : "unknown",
      nullable,
      schema: nullable && single !== undefined ? withoutNullType(schema, single) : schema,
    };
  }
  return {
    kind: toKind(typeof schema.type === "string" ? schema.type : undefined),
    nullable: false,
    schema,
  };
};

/** Return a property schema of an object. For discriminated objects, returns the first variant defining it. */
export const propertyOf = (described: Described, name: string): JsonSchema | undefined => {
  if (described.variants === undefined) return ownValue(described.schema.properties, name);
  for (const variant of described.variants) {
    const property = ownValue(variant.properties, name);
    if (property !== undefined) return property;
  }
  return undefined;
};

/**
 * Return true for plain JSON objects. Only objects whose prototype is `Object.prototype` or `null`
 * are accepted so inherited keywords cannot be mistaken for own schema keywords.
 */
const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Return true if `value` is an array of strings (rejects sparse arrays). */
const isStringArray = (value: unknown): boolean => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return false;
  }
  return true;
};

/** Expected value shapes for scalar keywords. Child schemas (`properties`, etc.) are checked by `schemaChildren`. */
const KEYWORD_SHAPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  $schema: (v) => typeof v === "string",
  type: (v) => typeof v === "string" || isStringArray(v),
  description: (v) => typeof v === "string",
  required: isStringArray,
  additionalProperties: (v) => typeof v === "boolean",
  maxItems: (v) => typeof v === "number",
  format: (v) => typeof v === "string",
  contentMediaType: (v) => typeof v === "string",
  // Accept `null` structurally here; `validateSchema` reports it as a value error.
  const: (v) =>
    v === null ||
    typeof v === "string" ||
    typeof v === "boolean" ||
    (typeof v === "number" && Number.isFinite(v)),
  $ref: (v) => typeof v === "string",
};

/** Return child schema entries with their paths, or `undefined` if a container keyword has the wrong shape. */
const schemaChildren = (
  schema: Readonly<Record<string, unknown>>,
  path: string,
): { readonly value: unknown; readonly path: string }[] | undefined => {
  const children: { readonly value: unknown; readonly path: string }[] = [];
  for (const key of ["properties", "$defs"] as const) {
    const record = ownValue(schema, key);
    if (record === undefined) continue;
    if (!isPlainObject(record)) return undefined;
    const prefix = key === "properties" ? path : `${path}.$defs`;
    for (const [name, value] of Object.entries(record)) {
      children.push({ value, path: `${prefix}.${name}` });
    }
  }
  const items = ownValue(schema, "items");
  if (items !== undefined) children.push({ value: items, path: `${path}[]` });
  const anyOf = ownValue(schema, "anyOf");
  if (anyOf !== undefined) {
    if (!Array.isArray(anyOf)) return undefined;
    for (let i = 0; i < anyOf.length; i++) children.push({ value: anyOf[i], path });
  }
  return children;
};

/**
 * Validate the structural shape of a schema before passing it to type-description routines.
 * Returns the first structural or rule diagnostic found.
 */
export const schemaStructureError = (root: unknown): Diagnostic | undefined => {
  const loc = { line: 1, column: 1 };
  if (!isPlainObject(root)) {
    return { code: "schema/type", message: "$: schema must be an object", loc };
  }
  const seen = new Set<unknown>([root]);
  const pending: { readonly schema: Readonly<Record<string, unknown>>; readonly path: string }[] = [
    { schema: root, path: "$" },
  ];
  /** Deferred rule error so structural errors are reported first. */
  let ruleError: Diagnostic | undefined;
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { schema, path } = item;
    for (const [key, shape] of Object.entries(KEYWORD_SHAPES)) {
      const value = ownValue(schema, key);
      if (value !== undefined && !shape(value)) {
        return { code: "schema/type", message: `${path}: invalid value shape for \`${key}\``, loc };
      }
    }
    const children = schemaChildren(schema, path);
    if (children === undefined) {
      return { code: "schema/type", message: `${path}: invalid shape for child schemas`, loc };
    }
    const objects: { readonly schema: Readonly<Record<string, unknown>>; readonly path: string }[] =
      [];
    for (const child of children) {
      if (!isPlainObject(child.value)) {
        return { code: "schema/type", message: `${child.path}: schema must be an object`, loc };
      }
      objects.push({ schema: child.value, path: child.path });
    }
    ruleError ??= schemaRuleError(schema, path, schema === root);
    for (const child of objects) {
      if (seen.has(child.schema)) continue;
      seen.add(child.schema);
      pending.push(child);
    }
  }
  return ruleError;
};

/** Return rule errors for `$ref` and `$defs` placement. */
const schemaRuleError = (
  schema: Readonly<Record<string, unknown>>,
  path: string,
  isRoot: boolean,
): Diagnostic | undefined => {
  const loc = { line: 1, column: 1 };
  // `$ref` replaces the schema with its target, so sibling keywords would be ignored.
  // Disallowing `$ref` at the root ensures root `$defs` remain inspectable.
  if (ownValue(schema, "$ref") !== undefined) {
    if (isRoot) {
      return { code: "schema/ref", message: "$: `$ref` cannot be used in the root schema", loc };
    }
    const extra = Object.keys(schema).find(
      (key) => key !== "$ref" && key !== "description" && ownValue(schema, key) !== undefined,
    );
    if (extra !== undefined) {
      return {
        code: "schema/keyword",
        message: `${path}: \`$ref\` cannot be combined with keywords other than \`description\``,
        loc,
      };
    }
  }
  // Only root `$defs` can be referenced by `$ref`.
  if (!isRoot && ownValue(schema, "$defs") !== undefined) {
    return {
      code: "schema/keyword",
      message: `${path}: \`$defs\` can only be written in the root schema`,
      loc,
    };
  }
  return undefined;
};

/**
 * Return a copy of the schema with `$ref` entries replaced by their targets. Recursive definitions
 * become cyclic graphs. Unresolved `$ref` entries are left intact for `validateSchema` to report.
 * Clones nodes before linking children to avoid stack overflow on deep nesting.
 */
export const linkSchema = (root: JsonSchema): JsonSchema => {
  // Do not rewrite structurally invalid schemas (`validateSchema` will report them).
  if (schemaStructureError(root) !== undefined) return root;
  const defs = root.$defs ?? {};
  /** Leave purely cyclic `$ref` chains unresolved so `validateSchema` can report them. */
  const resolveRef = (schema: JsonSchema): JsonSchema => {
    const seen = new Set<JsonSchema>();
    let current = schema;
    while (current.$ref?.startsWith("#/$defs/") === true) {
      const target = ownValue(defs, current.$ref.slice(8));
      if (target === undefined || seen.has(target)) return schema;
      seen.add(target);
      current = target;
    }
    return current;
  };
  type Mutable = { -readonly [K in keyof JsonSchema]: JsonSchema[K] };
  const copies = new Map<JsonSchema, Mutable>();
  const pending: JsonSchema[] = [];
  const copyOf = (schema: JsonSchema): Mutable => {
    const target = resolveRef(schema);
    const existing = copies.get(target);
    if (existing !== undefined) return existing;
    const copy: Mutable = { ...target };
    copies.set(target, copy);
    pending.push(target);
    return copy;
  };
  const result = copyOf(root);
  for (let schema = pending.pop(); schema !== undefined; schema = pending.pop()) {
    const copy = copyOf(schema);
    if (schema.properties !== undefined) {
      copy.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([name, child]) => [name, copyOf(child)]),
      );
    }
    if (schema.items !== undefined) copy.items = copyOf(schema.items);
    if (schema.anyOf !== undefined) copy.anyOf = schema.anyOf.map(copyOf);
    // Also link unreferenced `$defs` entries because `validateSchema` checks them too.
    if (schema.$defs !== undefined) {
      copy.$defs = Object.fromEntries(
        Object.entries(schema.$defs).map(([name, child]) => [name, copyOf(child)]),
      );
    }
  }
  return result;
};

export const isHtml = (schema: JsonSchema): boolean => schema.contentMediaType === "text/html";
export const isUri = (schema: JsonSchema): boolean => schema.format === "uri";

const SCALAR_KINDS = new Set<ValueKind>(["string", "number", "boolean"]);

/**
 * Return true if two schemas represent compatible types. Arrays and objects match only by identity;
 * strings, numbers, and booleans match when nullability, HTML/URI flags, and `format` match.
 */
export const sameType = (a: JsonSchema, b: JsonSchema): boolean => {
  if (a === b) return true;
  const x = describe(a);
  const y = describe(b);
  return (
    SCALAR_KINDS.has(x.kind) &&
    x.kind === y.kind &&
    x.nullable === y.nullable &&
    x.schema.contentMediaType === y.schema.contentMediaType &&
    x.schema.format === y.schema.format &&
    isFragmentUrl(x.schema) === isFragmentUrl(y.schema)
  );
};

/**
 * Create a function returning a comparison key for a schema. Scalars, null, and arrays derive keys
 * from structure so filter-created schemas match; objects and variants use object identity.
 */
export const createTypeKey = (): ((schema: JsonSchema | undefined) => string) => {
  const ids = new WeakMap<JsonSchema, number>();
  let next = 0;
  const idOf = (schema: JsonSchema): number => {
    const existing = ids.get(schema);
    if (existing !== undefined) return existing;
    const id = next++;
    ids.set(schema, id);
    return id;
  };
  /** Traverse nested arrays iteratively from outside in; cyclic arrays use their definition ID. */
  const keyOf = (root: JsonSchema): string => {
    const visiting = new Set<JsonSchema>();
    let prefix = "";
    let suffix = "";
    for (let schema = root; ;) {
      const d = describe(schema);
      const base = `${d.kind}${d.nullable ? "?" : ""}`;
      if ((SCALAR_KINDS.has(d.kind) || d.kind === "null") && d.variants === undefined) {
        const { format, contentMediaType } = d.schema;
        return `${prefix}${base}:${JSON.stringify([format ?? null, contentMediaType ?? null, d.schema.const ?? null, isFragmentUrl(d.schema)])}${suffix}`;
      }
      const items = d.schema.items;
      if (d.kind !== "array" || items === undefined || visiting.has(d.schema)) {
        return `${prefix}${base}#${idOf(d.schema)}${suffix}`;
      }
      visiting.add(d.schema);
      prefix += `${base}:${String(d.schema.maxItems)}[`;
      suffix = `]${suffix}`;
      schema = items;
    }
  };
  return (schema) => (schema === undefined ? "?" : keyOf(schema));
};

/** Schema for `loop` inside `each`. Shared by checker and compiler. */
export const LOOP_SCHEMA: JsonSchema = {
  type: "object",
  description: "loop state",
  properties: {
    index: { type: "number", description: "1-based index" },
    index0: { type: "number", description: "0-based index" },
    first: { type: "boolean", description: "whether this is the first item" },
    last: { type: "boolean", description: "whether this is the last item" },
    length: { type: "number", description: "number of items" },
  },
};

/** Schema for literal string values passed as quoted component props. */
export const STRING_SCHEMA: JsonSchema = { type: "string", description: "string" };

const RELATIVE_URL_SCHEMA: JsonSchema = {
  type: "string",
  format: "uri",
  description: "relative URL written in the template",
};

const isSafeRelativePart = (part: string): boolean =>
  SAFE_URL.test(part) && !EXTERNAL_URL.test(part) && !/^mailto:/i.test(part);

/**
 * Type of a string literal written in a template (in an expression, `let` value, or quoted prop).
 * Relative URLs receive `format: "uri"` so they can be passed to URL attributes. Every whitespace-
 * or comma-separated part must also be a relative URL so multi-URL strings (`srcset`, `ping`)
 * cannot smuggle external or unsafe URLs. Absolute URLs must come from `format: "uri"` data fields.
 */
export const writtenStringSchema = (value: string): JsonSchema => {
  const whole = normalizeUrl(value);
  if (!isSafeRelativePart(whole)) return STRING_SCHEMA;
  return urlParts(value, true).every(isSafeRelativePart) ? RELATIVE_URL_SCHEMA : STRING_SCHEMA;
};

/** Schema for a literal value. Shared by checker and compiler. */
export const literalSchema = (value: Literal): JsonSchema =>
  value === null
    ? { type: "null" }
    : typeof value === "string"
      ? writtenStringSchema(value)
      : { type: typeof value === "number" ? "number" : "boolean", description: "literal" };

/** Typed value where `nullable` is tracked by expression/control-flow analysis rather than the schema alone. */
export type TypedValue = { readonly schema: JsonSchema; readonly nullable: boolean };

/**
 * Return true if `value` can be assigned to `target`. Non-null values can be assigned to nullable
 * targets, while nullable values require nullable targets.
 */
export const assignableTo = (target: TypedValue, value: TypedValue): boolean => {
  if (value.nullable && !target.nullable) return false;
  const t = describe(target.schema);
  const v = describe(value.schema);
  if (t.schema === v.schema) return true;
  // A null value is assignable to any nullable target.
  if (v.kind === "null") return t.nullable || target.nullable;
  // Fragment URLs from string interpolation cannot be passed where a general `format: "uri"` is expected (e.g. `srcset`).
  if (isFragmentUrl(v.schema) && !isFragmentUrl(t.schema)) return false;
  return (
    SCALAR_KINDS.has(t.kind) &&
    t.kind === v.kind &&
    t.schema.contentMediaType === v.schema.contentMediaType &&
    t.schema.format === v.schema.format
  );
};

/**
 * Returns a schema compatible with both `a` and `b`, or `undefined` if their types conflict.
 * Used for list items and `if` branches in `let` declarations. Scalars must agree on HTML media
 * type, while differing `format` values merge to a plain scalar. Objects must have identical keys,
 * and arrays merge their item types while keeping the larger `maxItems`. Traverses schemas
 * iteratively so deeply nested or cyclic `$defs` schemas never overflow the stack.
 */
export const mergeSchemas = (a: JsonSchema, b: JsonSchema): JsonSchema | undefined => {
  type MutableSchema = { -readonly [K in keyof JsonSchema]: JsonSchema[K] };
  type PendingMerge = {
    readonly left: JsonSchema;
    readonly right: JsonSchema;
    readonly assign: (child: JsonSchema) => void;
  };
  const seen = new Map<JsonSchema, Map<JsonSchema, JsonSchema>>();
  const remember = (left: JsonSchema, right: JsonSchema, merged: JsonSchema): void => {
    let inner = seen.get(left);
    if (inner === undefined) {
      inner = new Map();
      seen.set(left, inner);
    }
    inner.set(right, merged);
  };
  const pending: PendingMerge[] = [];
  const mergeNode = (left: JsonSchema, right: JsonSchema): JsonSchema | undefined => {
    if (left === right) return left;
    const x = describe(left);
    const y = describe(right);
    if (x.kind === "null") return withNull(right);
    if (y.kind === "null") return withNull(left);
    const wrap = (schema: JsonSchema): JsonSchema =>
      x.nullable || y.nullable ? withNull(schema) : schema;
    if (x.kind !== y.kind || x.kind === "unknown") return undefined;
    if (x.schema === y.schema) return wrap(x.schema);
    const cached = seen.get(x.schema)?.get(y.schema);
    if (cached !== undefined) return wrap(cached);
    if (SCALAR_KINDS.has(x.kind)) {
      if (x.schema.contentMediaType !== y.schema.contentMediaType) return undefined;
      // Values with different formats merge into a value without a format, which is always safe.
      const { contentMediaType } = x.schema;
      const format = x.schema.format === y.schema.format ? x.schema.format : undefined;
      if (format === "uri" && (isFragmentUrl(x.schema) || isFragmentUrl(y.schema))) {
        return wrap(FRAGMENT_SCHEMA);
      }
      return wrap({
        type: x.kind,
        description: x.schema.description ?? "value",
        ...(format === undefined ? {} : { format }),
        ...(contentMediaType === undefined ? {} : { contentMediaType }),
      });
    }
    if (x.kind === "array") {
      const merged: MutableSchema = {
        type: "array",
        description: x.schema.description ?? "list",
        // A list without `maxItems` has no bound, and neither does the merged list.
        maxItems: Math.max(
          x.schema.maxItems ?? Number.POSITIVE_INFINITY,
          y.schema.maxItems ?? Number.POSITIVE_INFINITY,
        ),
      };
      remember(x.schema, y.schema, merged);
      const ix = x.schema.items;
      const iy = y.schema.items;
      if (ix !== undefined && iy !== undefined) {
        pending.push({
          left: ix,
          right: iy,
          assign: (child) => {
            merged.items = child;
          },
        });
      } else if (ix !== undefined || iy !== undefined) {
        merged.items = ix ?? iy;
      }
      return wrap(merged);
    }
    if (x.variants !== undefined || y.variants !== undefined) return undefined;
    const px = x.schema.properties ?? {};
    const py = y.schema.properties ?? {};
    const keys = Object.keys(px);
    if (keys.length !== Object.keys(py).length) return undefined;
    const properties: Record<string, JsonSchema> = {};
    const merged: MutableSchema = {
      type: "object",
      description: x.schema.description ?? "object",
      properties,
      required: keys,
    };
    remember(x.schema, y.schema, merged);
    for (const key of keys) {
      const sx = ownValue(px, key);
      const sy = ownValue(py, key);
      if (sx === undefined || sy === undefined) return undefined;
      pending.push({
        left: sx,
        right: sy,
        assign: (child) => {
          Object.defineProperty(properties, key, { value: child, enumerable: true });
        },
      });
    }
    return wrap(merged);
  };
  const root = mergeNode(a, b);
  if (root === undefined) return undefined;
  for (let task = pending.pop(); task !== undefined; task = pending.pop()) {
    const child = mergeNode(task.left, task.right);
    if (child === undefined) return undefined;
    task.assign(child);
  }
  return root;
};

/** Return a nullable version of the schema. */
export const withNull = (schema: JsonSchema): JsonSchema =>
  describe(schema).nullable || describe(schema).kind === "null"
    ? schema
    : { anyOf: [schema, { type: "null" }], description: schema.description ?? "value" };

type ValidateTask = {
  readonly schema: JsonSchema;
  readonly path: string;
  /** True for `anyOf` members; `description` is required on the parent `anyOf` schema, not its members. */
  readonly member: boolean;
};

/**
 * Validate that a schema fits within Loominate's accepted subset.
 * Requires `description` on all schemas and `maxItems` + `items` on all arrays, unless
 * `required` turns one of them off.
 * Traverses iteratively to avoid stack overflow on deeply nested schemas.
 */
export const validateSchema = (
  root: JsonSchema,
  required: SchemaRequirements = {},
): Diagnostic[] => {
  const error = schemaStructureError(root);
  if (error !== undefined) return [error];
  const found: Diagnostic[] = [];
  validateAll(root, found, required.maxItems !== false);
  return required.descriptions === false
    ? found.filter((d) => d.code !== "schema/description")
    : found;
};

/** What a schema must state. Both are required unless set to false. */
export type SchemaRequirements = {
  /** A `description` on every schema. */
  readonly descriptions?: boolean;
  /** A `maxItems` on every array. */
  readonly maxItems?: boolean;
};

const validateAll = (root: JsonSchema, diagnostics: Diagnostic[], maxItems: boolean): void => {
  /** Visited schemas. Definitions shared via `$defs` may appear both as `anyOf` members and standalone. */
  const visited = new Map<JsonSchema, "member" | "full">();
  const tasks: ValidateTask[] = [{ schema: root, path: "$", member: false }];
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    const children = validateOne(task, visited, diagnostics, maxItems);
    // Push in reverse order to validate children in source order.
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child !== undefined) tasks.push(child);
    }
  }
};

/** Validate one schema and return child tasks to validate next. */
const validateOne = (
  { schema, path, member }: ValidateTask,
  visited: Map<JsonSchema, "member" | "full">,
  diagnostics: Diagnostic[],
  maxItems: boolean,
): ValidateTask[] => {
  const seen = visited.get(schema);
  if (seen === "full" || (seen === "member" && member)) return [];
  visited.set(schema, member ? "member" : "full");
  const loc = { line: 1, column: 1 };
  const report = (code: string, message: string): void => {
    diagnostics.push({ code, message: `${path}: ${message}`, loc });
  };
  if (schema.$ref !== undefined) {
    // Do not report an unresolved ref twice if already reported as an `anyOf` member.
    if (seen === "member") return [];
    report("schema/ref", `unresolved reference \`${schema.$ref}\``);
    return [];
  }
  if (!member && (schema.description === undefined || schema.description.trim() === "")) {
    report("schema/description", "missing `description`");
  }
  // If already validated as an `anyOf` member, only `description` remained to check.
  if (seen === "member") return [];
  // Treat keywords with value `undefined` as omitted.
  for (const key of Object.keys(schema)) {
    if (ownValue(schema, key) !== undefined && !ALLOWED_KEYWORDS.has(key))
      report("schema/keyword", `\`${key}\` is not allowed`);
  }
  const described = describe(schema);
  if (described.kind === "unknown") report("schema/type", "cannot determine a single type");
  if (schema.const !== undefined) {
    const constKind = typeof schema.const;
    const types =
      schema.type === undefined
        ? []
        : typeof schema.type === "string"
          ? [schema.type]
          : schema.type;
    if (constKind !== "string" && constKind !== "number" && constKind !== "boolean") {
      report("schema/type", "`const` must be a string, number, or boolean");
    } else if (
      types.length > 0 &&
      !types.some(
        (t) =>
          t === constKind ||
          (t === "integer" && typeof schema.const === "number" && Number.isInteger(schema.const)),
      )
    ) {
      report("schema/type", "`const` value type does not match `type`");
    }
  }
  if (
    schema.anyOf !== undefined &&
    ANYOF_EXCLUSIVE.some((key) => ownValue(schema, key) !== undefined)
  ) {
    report(
      "schema/keyword",
      "`anyOf` cannot be combined with keywords other than `description` and root `$defs`",
    );
  }
  // Also validate unreferenced `$defs`; referenced ones are validated at their reference sites.
  const children: ValidateTask[] = Object.entries(schema.$defs ?? {}).map(([name, child]) => ({
    schema: child,
    path: `${path}.$defs.${name}`,
    member: false,
  }));
  if (schema.anyOf !== undefined) {
    for (const item of schema.anyOf) children.push({ schema: item, path, member: true });
    return children;
  }
  if (described.kind === "array") {
    if (schema.maxItems === undefined) {
      if (maxItems) report("schema/max-items", "array is missing `maxItems`");
    } else if (!Number.isSafeInteger(schema.maxItems) || schema.maxItems < 0) {
      report("schema/max-items", "`maxItems` must be a non-negative integer");
    }
    if (schema.items === undefined) report("schema/items", "array is missing `items`");
    else children.push({ schema: schema.items, path: `${path}[]`, member: false });
  }
  if (described.kind === "object") {
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      children.push({ schema: child, path: `${path}.${name}`, member: false });
    }
  }
  return children;
};

/** Keywords that make a schema ambiguous when combined with `anyOf`. */
const ANYOF_EXCLUSIVE = [
  "$schema",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "maxItems",
  "format",
  "contentMediaType",
  "const",
] as const;

/** Schema for a same-document fragment URL such as `#top`. */
const FRAGMENT_SCHEMA: JsonSchema = { type: "string", format: "uri", description: "fragment URL" };

/** Returns true if `schema` represents an interpolated `#...` fragment URL (valid in single-URL attributes only). */
export const isFragmentUrl = (schema: JsonSchema): boolean =>
  describe(schema).schema === FRAGMENT_SCHEMA;

/**
 * Type of a string with embedded values. A string starting with `#` stays within the same document
 * for single-URL attributes, so it receives `format: "uri"`. (Multi-URL attributes reject `concat`
 * and fragment URLs separately in the checker so embedded values cannot inject additional URL candidates.)
 */
export const concatSchema = (expr: Extract<Expr, { kind: "concat" }>): JsonSchema => {
  const [first] = expr.parts;
  return first?.kind === "literal" && typeof first.value === "string" && first.value.startsWith("#")
    ? FRAGMENT_SCHEMA
    : STRING_SCHEMA;
};

/** Maximum identifier length considered for typo suggestions, keeping edit distance strictly bounded. */
const MAX_SUGGESTION_NAME = 64;

/** Find the closest matching candidate name when an identifier is unknown. */
export const closestName = (name: string, candidates: readonly string[]): string | undefined => {
  if (name.length > MAX_SUGGESTION_NAME) return undefined;
  /** Edit distance where swapping two neighboring characters counts as one edit. */
  const distance = (a: string, b: string): number => {
    let before: number[] = [];
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) {
        let cost = Math.min(
          (previous[j] ?? 0) + 1,
          (row[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
        }
        row.push(cost);
      }
      before = previous;
      previous = row;
    }
    return previous[b.length] ?? 0;
  };
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(name.length / 3));
  for (const candidate of candidates) {
    if (candidate.length > MAX_SUGGESTION_NAME) continue;
    // The distance is at least the difference in length, so such a candidate cannot be chosen.
    // This keeps the work bounded for a name of any length.
    if (Math.abs(name.length - candidate.length) > bestDistance) continue;
    const d = distance(name, candidate);
    if (d <= bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
};
