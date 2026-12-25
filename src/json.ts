import { RenderLimitError } from "./limits.ts";
import { describe, type JsonSchema } from "./schema.ts";

/**
 * How a value is written as JSON: `0` for a string, number, or boolean, `{ i }` for a list by
 * the shape of its items, and `{ f }` for an object by its declared fields in their order. A
 * field the definition does not declare is never written. `1` is a value without a definition,
 * written by what it holds: every item of a list and every field of an object.
 */
export type Shape =
  | 0
  | 1
  | { readonly i: Shape }
  | { readonly f: readonly (readonly [string, Shape])[] };

export type ShapeResult =
  | { readonly ok: true; readonly shape: Shape; readonly size: number }
  | { readonly ok: false; readonly message: string };

/** A type nested deeper than this is not written as JSON, so writing it does not overflow the stack. */
const MAX_DEPTH = 64;

const BUILD =
  'build the value to write with `let`, like `let item = object { "name": =work.title }`';

/**
 * Returns the shape of a type and the largest number of values it writes, or why the type has
 * no shape: it contains itself, or it is an object of several kinds.
 */
export const shapeOf = (root: JsonSchema): ShapeResult => {
  const open = new Set<JsonSchema>();
  const visit = (schema: JsonSchema, depth: number): ShapeResult => {
    const described = describe(schema);
    if ((described.variants?.length ?? 0) > 1) {
      return {
        ok: false,
        message: `an object of several kinds cannot be written as JSON; ${BUILD}`,
      };
    }
    const { kind, schema: plain } = described;
    if (kind === "string" || kind === "number" || kind === "boolean" || kind === "null") {
      return { ok: true, shape: 0, size: 1 };
    }
    if (kind === "unknown") return { ok: false, message: "the type of the value is not known" };
    if (open.has(plain) || depth > MAX_DEPTH) {
      return {
        ok: false,
        message: `a value that contains values of its own type cannot be written as JSON; ${BUILD}`,
      };
    }
    open.add(plain);
    let result: ShapeResult;
    if (kind === "array") {
      const items = plain.items === undefined ? undefined : visit(plain.items, depth + 1);
      const max = plain.maxItems ?? Number.POSITIVE_INFINITY;
      result =
        items === undefined
          ? { ok: false, message: "the type of the items is not known" }
          : items.ok
            ? // A list that is always empty writes only itself (avoid `0 * Infinity`).
              { ok: true, shape: { i: items.shape }, size: 1 + (max === 0 ? 0 : max * items.size) }
            : items;
    } else {
      const fields: (readonly [string, Shape])[] = [];
      let size = 1;
      result = { ok: true, shape: { f: fields }, size };
      for (const [name, property] of Object.entries(plain.properties ?? {})) {
        const field = visit(property, depth + 1);
        if (!field.ok) {
          result = field;
          break;
        }
        fields.push([name, field.shape]);
        size += field.size;
        result = { ok: true, shape: { f: fields }, size };
      }
    }
    open.delete(plain);
    return result;
  };
  return visit(root, 0);
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Writes a value as JSON by its shape. Calls `tick` once for each value, and aborts before the
 * text is longer than `maxOutput`. A value that does not have its shape is written as `null`,
 * and a field that is not set is left out.
 */
export const writeJson = (
  root: unknown,
  rootShape: Shape,
  tick: () => void,
  maxOutput: number,
): string => {
  const parts: string[] = [];
  let length = 0;
  const push = (text: string): void => {
    length += text.length;
    if (!(length <= maxOutput)) throw new RenderLimitError("output", maxOutput);
    parts.push(text);
  };
  const scalar = (value: unknown): void => {
    if (typeof value === "string") push(JSON.stringify(value));
    else if (typeof value === "boolean") push(String(value));
    else push(typeof value === "number" && Number.isFinite(value) ? String(value) : "null");
  };
  /** Writes a value without a definition. A value nested deeper than `MAX_DEPTH` is `null`. */
  const writeAny = (value: unknown, depth: number): void => {
    tick();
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
        push(`${written ? "," : ""}${JSON.stringify(name)}:`);
        written = true;
        writeAny(value[name], depth + 1);
      }
      push("}");
    } else scalar(value);
  };
  const write = (value: unknown, shape: Shape): void => {
    if (shape === 1) return writeAny(value, 0);
    tick();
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
        push(`${written ? "," : ""}${JSON.stringify(name)}:`);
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
 * Escapes JSON for the text of a `script` element: `<`, `>`, `&`, and the two line separators
 * JavaScript reads as line ends become `\u` escapes, which mean the same inside a JSON string
 * and appear nowhere else in JSON. The text can then not end the element or start a comment.
 */
export const escapeScript = (json: string): string =>
  json.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
