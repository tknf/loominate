import type { Literal } from "./ast.ts";
import { UnknownFormatError, resolveFormat, type DataValue, type OutputFormat } from "./formats.ts";
import {
  BUILTIN_FILTERS,
  type FilterContext,
  type FilterDefinition,
  type FilterRunContext,
} from "./filters.ts";
import { Escape, type CExpr, type Op, type Program, type ValueRef } from "./ir.ts";
import { DEFAULT_LIMITS, RenderLimitError } from "./limits.ts";
import { ownValue } from "./own.ts";
import { isSafeCssValue, isSafeUrl } from "./url.ts";

export { RenderLimitError };

/** Renderer for a platform component. Returned HTML is not escaped. */
export type PlatformRenderer = (props: Readonly<Record<string, unknown>>) => string;

/** Runner for a platform filter. Must be a pure function without side effects. */
export type PlatformFilterRunner = (input: unknown, args: readonly Literal[]) => unknown;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const UNSAFE_URL_REPLACEMENT = "about:invalid#loominate";

/** Treats null, false, empty string, and empty array as falsy. */
const truthy = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0);

export type RenderOptions = {
  readonly platform: Readonly<Record<string, PlatformRenderer>>;
  /** Maximum number of operations. */
  readonly limit: number;
  /** Maximum output length in UTF-16 code units. */
  readonly maxOutput?: number;
  readonly filters?: Readonly<Record<string, PlatformFilterRunner>>;
  readonly context?: Partial<FilterContext>;
  /** Formats the platform registers. Must include the program's format if it is not built in. */
  readonly formats?: Readonly<Record<string, OutputFormat>>;
};

/** Returns an array of `n` zeros. Faster than `Array.from` with a mapping function. */
const zeros = (n: number): number[] => {
  const array: number[] = [];
  for (let i = 0; i < n; i++) array.push(0);
  return array;
};

/** Converts a value to the text of a cell or line. Outputs strings and numbers only. */
const toText = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" ? String(v) : "";

const toDataValue = (v: unknown): DataValue =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null;

/**
 * Executes the IR and returns the rendered HTML. Aborts if the operation count exceeds `limit`
 * or the output length exceeds `maxOutput`.
 * Filter calls count as one operation, and list filters also add the item count.
 */
export const render = (program: Program, data: unknown, options: RenderOptions): string => {
  const format = resolveFormat(program.format, options.formats);
  if (format === undefined) throw new UnknownFormatError(program.format);
  /** Data form: the open containers and the number of members or items each has. */
  const containers: { readonly t: "object" | "array"; n: number }[] = [];
  /** Table form: the number of cells of the current row. */
  let cellIndex = 0;
  const slots: unknown[] = zeros(program.slots);
  const loopIndex = zeros(program.slots);
  const loopLength = zeros(program.slots);
  const depths = zeros(program.components.length);
  const maxOutput = options.maxOutput ?? DEFAULT_LIMITS.output;
  const context: FilterRunContext = {
    timeZoneOffset: options.context?.timeZoneOffset ?? 0,
    messages: options.context?.messages ?? {},
    maxOutput,
  };
  const { limit } = options;
  let count = 0;
  let out = "";

  const tick = (n: number): void => {
    count += n;
    if (!(count <= options.limit)) throw new RenderLimitError("ops", options.limit);
  };

  const write = (s: string): void => {
    out += s;
    if (!(out.length <= maxOutput)) throw new RenderLimitError("output", maxOutput);
  };

  const filterOf = (name: string): FilterDefinition | undefined => {
    const builtin = ownValue(BUILTIN_FILTERS, name);
    if (builtin !== undefined) return builtin;
    const run = ownValue(options.filters, name);
    return run === undefined
      ? undefined
      : { check: () => ({ ok: false, message: "" }), run, perItem: false };
  };

  const value = (ref: ValueRef): unknown => {
    let current: unknown = ref.root === -1 ? data : slots[ref.root];
    const { keys } = ref;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined || !isRecord(current) || !Object.hasOwn(current, key)) return undefined;
      current = current[key];
    }
    return current;
  };

  const compare = (l: unknown, r: unknown, test: (a: number, b: number) => boolean): boolean =>
    typeof l === "number" && typeof r === "number" && test(l, r);

  const evaluate = (e: CExpr): unknown => {
    switch (e.k) {
      case "v":
        return value(e.v);
      case "lit":
        return e.value;
      case "not":
        return !truthy(evaluate(e.e));
      case "lp": {
        const index = loopIndex[e.slot] ?? 0;
        const length = loopLength[e.slot] ?? 0;
        switch (e.p) {
          case "index":
            return index + 1;
          case "index0":
            return index;
          case "first":
            return index === 0;
          case "last":
            return index === length - 1;
          case "length":
            return length;
        }
        break;
      }
      case "range": {
        // Abort before allocating the range array if its length alone exceeds the limit.
        const length = Math.max(0, e.to - e.from + 1);
        if (!(length <= options.limit)) throw new RenderLimitError("ops", options.limit);
        return Array.from({ length }, (_, i) => e.from + i);
      }
      case "f": {
        const input = evaluate(e.input);
        const filter = filterOf(e.name);
        tick(1 + (filter?.perItem === true && Array.isArray(input) ? input.length : 0));
        const result = filter === undefined ? undefined : filter.run(input, e.args, context);
        // Reject strings exceeding the output limit even when not emitted (e.g. input to `size`).
        if (typeof result === "string" && !(result.length <= maxOutput)) {
          throw new RenderLimitError("output", maxOutput);
        }
        return result;
      }
      case "bin":
        switch (e.op) {
          case "and":
            return truthy(evaluate(e.l)) && truthy(evaluate(e.r));
          case "or":
            return truthy(evaluate(e.l)) || truthy(evaluate(e.r));
          case "??":
            return evaluate(e.l) ?? evaluate(e.r);
          case "==":
            return (evaluate(e.l) ?? null) === (evaluate(e.r) ?? null);
          case "!=":
            return (evaluate(e.l) ?? null) !== (evaluate(e.r) ?? null);
          case "<":
            return compare(evaluate(e.l), evaluate(e.r), (a, b) => a < b);
          case "<=":
            return compare(evaluate(e.l), evaluate(e.r), (a, b) => a <= b);
          case ">":
            return compare(evaluate(e.l), evaluate(e.r), (a, b) => a > b);
          case ">=":
            return compare(evaluate(e.l), evaluate(e.r), (a, b) => a >= b);
        }
    }
    return undefined;
  };

  /** Writes a value escaped for its output position. Outputs strings and numbers only. */
  const escapeText = format.base === "tree" ? format.escapeText : undefined;
  const escapeAttr = format.base === "tree" ? format.escapeAttr : undefined;
  const emit = (v: unknown, esc: Escape): void => {
    if (escapeText === undefined || escapeAttr === undefined) return;
    const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
    if (s === undefined) return;
    if (esc === Escape.text) write(escapeText(s));
    else if (esc === Escape.attr) write(escapeAttr(s));
    // A value with a `url()` that refers outside the document is not output.
    else if (esc === Escape.css) write(isSafeCssValue(s) ? escapeAttr(s) : "");
    else if (esc === Escape.url || esc === Escape.urlList)
      write(escapeAttr(isSafeUrl(s, esc === Escape.urlList) ? s : UNSAFE_URL_REPLACEMENT));
    else write(s);
  };

  /** Data form: outputs the item separator when the innermost container is an array. */
  const beginItem = (): void => {
    const top = containers[containers.length - 1];
    if (format.base !== "data" || top === undefined || top.t !== "array") return;
    write(format.item(containers.length, top.n));
    top.n++;
  };

  const run = (ops: readonly Op[]): void => {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === undefined) continue;
      if (!(++count <= limit)) throw new RenderLimitError("ops", limit);
      if (typeof op === "string") {
        write(op);
        continue;
      }
      switch (op.k) {
        case "out":
          // Most outputs are a plain reference, so skip the dispatch of `evaluate` for them.
          emit(op.e.k === "v" ? value(op.e.v) : evaluate(op.e), op.esc);
          break;
        case "co":
          for (const part of op.parts) {
            const v = evaluate(part.e);
            if (v === undefined || v === null) continue;
            emit(v, part.esc);
            break;
          }
          break;
        case "if":
          run(
            truthy(op.t.k === "v" ? value(op.t.v) : evaluate(op.t)) ? op.consequent : op.alternate,
          );
          break;
        case "each": {
          const list = evaluate(op.list);
          if (!Array.isArray(list) || list.length === 0) {
            run(op.alternate);
            break;
          }
          const savedIndex = loopIndex[op.slot] ?? 0;
          const savedLength = loopLength[op.slot] ?? 0;
          loopLength[op.slot] = list.length;
          // Count each iteration as one operation even when the body is empty.
          if (op.body.length === 0) tick(list.length);
          for (let i = 0; i < list.length; i++) {
            slots[op.slot] = list[i];
            loopIndex[op.slot] = i;
            run(op.body);
          }
          loopIndex[op.slot] = savedIndex;
          loopLength[op.slot] = savedLength;
          break;
        }
        case "db":
          if (format.base !== "data") break;
          beginItem();
          write(format.begin(op.t, containers.length));
          containers.push({ t: op.t, n: 0 });
          break;
        case "de": {
          const top = containers.pop();
          if (format.base === "data" && top !== undefined) {
            write(format.end(top.t, containers.length, top.n));
          }
          break;
        }
        case "dk": {
          const top = containers[containers.length - 1];
          if (format.base !== "data" || top === undefined) break;
          write(format.key(op.name, containers.length, top.n));
          top.n++;
          break;
        }
        case "dv":
          if (format.base !== "data") break;
          beginItem();
          write(format.value(toDataValue(evaluate(op.e)), containers.length));
          break;
        case "cell":
          if (format.base !== "table") break;
          write(format.cell(toText(evaluate(op.e)), cellIndex));
          cellIndex++;
          break;
        case "re":
          if (format.base !== "table") break;
          write(format.rowEnd);
          cellIndex = 0;
          break;
        case "tv":
          if (format.base === "text") write(format.value(toText(evaluate(op.e))));
          break;
        case "pc": {
          const renderer = ownValue(options.platform, op.name);
          if (renderer === undefined) break;
          // `Object.fromEntries` defines own properties, so a prop named `__proto__` stays a prop.
          write(renderer(Object.fromEntries(op.props.map(([name, e]) => [name, evaluate(e)]))));
          break;
        }
        case "call": {
          const component = program.components[op.c];
          const depth = depths[op.c] ?? 0;
          if (component === undefined || depth >= component.depth) break;
          // Saving and restoring slots is only needed when recursing into the component's own body.
          const reentrant = depth > 0;
          const { params, slotStart, slotEnd } = component;
          let saved: unknown[] = [];
          let savedIndex: number[] = [];
          let savedLength: number[] = [];
          if (reentrant) {
            // The arguments may refer to the slots of the outer call, so evaluate them first.
            const args = op.args.map(evaluate);
            saved = slots.slice(slotStart, slotEnd);
            savedIndex = loopIndex.slice(slotStart, slotEnd);
            savedLength = loopLength.slice(slotStart, slotEnd);
            for (let a = 0; a < params.length; a++) slots[params[a] ?? 0] = args[a];
          } else {
            // Outside recursion, the arguments refer only to the caller's slots.
            for (let a = 0; a < params.length; a++) {
              const arg = op.args[a];
              slots[params[a] ?? 0] = arg === undefined ? undefined : evaluate(arg);
            }
          }
          depths[op.c] = depth + 1;
          run(component.body);
          depths[op.c] = depth;
          if (reentrant) {
            for (let i = slotStart; i < slotEnd; i++) {
              slots[i] = saved[i - slotStart];
              loopIndex[i] = savedIndex[i - slotStart] ?? 0;
              loopLength[i] = savedLength[i - slotStart] ?? 0;
            }
          }
          break;
        }
      }
    }
  };

  run(program.ops);
  return out;
};
