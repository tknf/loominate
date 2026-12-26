import { addBound, mulBound, RenderLimitError, stringOps } from "./limits.ts";
import { describe, type JsonSchema } from "./schema.ts";

/**
 * Serialization shape for the `json` filter:
 * - `0`: scalar (string, number, boolean, or null)
 * - `{ i }`: array serialized by its item shape
 * - `{ f }`: object serialized by its declared fields in order (undeclared fields are omitted)
 * - `1`: schemaless value serialized dynamically by its runtime type
 */
export type Shape =
  | 0
  | 1
  | { readonly i: Shape }
  | { readonly f: readonly (readonly [string, Shape])[] };

export type ShapeResult =
  | { readonly ok: true; readonly shape: Shape; readonly size: number }
  | { readonly ok: false; readonly message: string };

/** Maximum nesting depth for JSON serialization to prevent stack overflow. */
const MAX_DEPTH = 64;
/** Maximum schema nodes in a serialized `Shape` tree, preventing exponential DAG expansion in IR. */
const MAX_SHAPE_NODES = 4_096;

const BUILD = 'build the value with `let`, like `let item = object { "name": =work.title }`';

type VisitResult =
  | {
      readonly ok: true;
      readonly shape: Shape;
      readonly size: number;
      readonly height: number;
      readonly nodes: number;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Computes the serialization shape and maximum value count for a schema, or returns an error
 * message when the schema is recursive, exceeds `MAX_DEPTH` or `MAX_SHAPE_NODES`, or is a union
 * of object types.
 */
export const shapeOf = (root: JsonSchema): ShapeResult => {
  const open = new Set<JsonSchema>();
  const memo = new Map<JsonSchema, VisitResult>();
  const depthError: VisitResult = {
    ok: false,
    message: `types nested deeper than ${MAX_DEPTH} levels cannot be serialized with \`json\`; ${BUILD}`,
  };
  const nodesError: VisitResult = {
    ok: false,
    message: `types with more than ${MAX_SHAPE_NODES} serialized schema nodes cannot be serialized with \`json\`; ${BUILD}`,
  };
  const visit = (schema: JsonSchema, depth: number): VisitResult => {
    const described = describe(schema);
    if ((described.variants?.length ?? 0) > 1) {
      return {
        ok: false,
        message: `a union of object types cannot be serialized with \`json\`; ${BUILD}`,
      };
    }
    const { kind, schema: plain } = described;
    if (depth > MAX_DEPTH) return depthError;
    if (kind === "string" || kind === "number" || kind === "boolean" || kind === "null") {
      return { ok: true, shape: 0, size: 1, height: 0, nodes: 1 };
    }
    if (kind === "unknown") return { ok: false, message: "the type of the value is not known" };
    if (open.has(plain)) {
      return {
        ok: false,
        message: `recursive types cannot be serialized with \`json\`; ${BUILD}`,
      };
    }
    const cached = memo.get(plain);
    if (cached !== undefined) {
      if (!cached.ok) return cached;
      if (depth + cached.height > MAX_DEPTH) return depthError;
      return cached;
    }
    open.add(plain);
    let result: VisitResult;
    if (kind === "array") {
      const items = plain.items === undefined ? undefined : visit(plain.items, depth + 1);
      const max = plain.maxItems ?? Number.POSITIVE_INFINITY;
      if (items === undefined) {
        result = { ok: false, message: "the type of the items is not known" };
      } else if (!items.ok) {
        result = items;
      } else if (1 + items.nodes > MAX_SHAPE_NODES) {
        result = nodesError;
      } else {
        // A list that is always empty writes only itself (`mulBound` keeps `0 * Infinity === 0`).
        result = {
          ok: true,
          shape: { i: items.shape },
          size: addBound(1, mulBound(max, items.size)),
          height: 1 + items.height,
          nodes: 1 + items.nodes,
        };
      }
    } else {
      const fields: (readonly [string, Shape])[] = [];
      let size = 1;
      let height = 0;
      let nodes = 1;
      result = { ok: true, shape: { f: fields }, size, height, nodes };
      for (const [name, property] of Object.entries(plain.properties ?? {})) {
        const field = visit(property, depth + 1);
        if (!field.ok) {
          result = field;
          break;
        }
        nodes += field.nodes;
        if (nodes > MAX_SHAPE_NODES) {
          result = nodesError;
          break;
        }
        fields.push([name, field.shape]);
        size = addBound(size, field.size);
        height = Math.max(height, 1 + field.height);
        result = { ok: true, shape: { f: fields }, size, height, nodes };
      }
    }
    open.delete(plain);
    // Only memoize results independent of the current depth (do not cache depth-limit failures).
    if (result !== depthError) memo.set(plain, result);
    return result;
  };
  const final = visit(root, 0);
  return final.ok ? { ok: true, shape: final.shape, size: final.size } : final;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Serializes a value to JSON according to `rootShape`. Calls `tick` for each visited value and
 * string chunk, and aborts before exceeding `maxOutput`. Values that do not match the expected
 * shape are serialized as `null`, and undefined fields are omitted.
 */
export const writeJson = (
  root: unknown,
  rootShape: Shape,
  tick: (n: number) => void,
  maxOutput: number,
): string => {
  const parts: string[] = [];
  let length = 0;
  const push = (text: string): void => {
    length += text.length;
    if (!(length <= maxOutput)) throw new RenderLimitError("output", maxOutput);
    parts.push(text);
  };
  const pushString = (value: string): void => {
    // Reject before `JSON.stringify` allocates an escaped string up to 6x the input length.
    if (!(length + value.length + 2 <= maxOutput)) throw new RenderLimitError("output", maxOutput);
    const extra = stringOps(value.length);
    if (extra > 0) tick(extra);
    push(JSON.stringify(value));
  };
  const scalar = (value: unknown): void => {
    if (typeof value === "string") pushString(value);
    else if (typeof value === "boolean") push(String(value));
    else push(typeof value === "number" && Number.isFinite(value) ? String(value) : "null");
  };
  /** Serializes a value in schemaless mode. Values nested deeper than `MAX_DEPTH` become `null`. */
  const writeAny = (value: unknown, depth: number): void => {
    tick(1);
    if (Array.isArray(value)) {
      if (depth >= MAX_DEPTH) return push("null");
      push("[");
      for (let i = 0; i < value.length; i++) {
        if (i > 0) push(",");
        writeAny(value[i], depth + 1);
      }
      push("]");
    } else if (isRecord(value)) {
      if (depth >= MAX_DEPTH) return push("null");
      push("{");
      let written = false;
      for (const name of Object.keys(value)) {
        if (value[name] === undefined) continue;
        if (written) push(",");
        pushString(name);
        push(":");
        written = true;
        writeAny(value[name], depth + 1);
      }
      push("}");
    } else scalar(value);
  };
  const write = (value: unknown, shape: Shape): void => {
    if (shape === 1) return writeAny(value, 0);
    tick(1);
    if (value === null || value === undefined) push("null");
    else if (shape === 0) scalar(value);
    else if ("i" in shape) {
      if (!Array.isArray(value)) return push("null");
      push("[");
      for (let i = 0; i < value.length; i++) {
        if (i > 0) push(",");
        write(value[i], shape.i);
      }
      push("]");
    } else {
      if (!isRecord(value)) return push("null");
      push("{");
      let written = false;
      for (const [name, field] of shape.f) {
        if (!Object.hasOwn(value, name) || value[name] === undefined) continue;
        if (written) push(",");
        pushString(name);
        push(":");
        written = true;
        write(value[name], field);
      }
      push("}");
    }
  };
  write(root, rootShape);
  return parts.join("");
};

/**
 * Escapes JSON for safe embedding inside a `<script>` element: `<`, `>`, `&`, U+2028, and U+2029
 * become `\uXXXX` escapes, which are equivalent inside JSON strings and cannot close the element
 * or open an HTML comment.
 */
export const escapeScript = (json: string): string =>
  json.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
