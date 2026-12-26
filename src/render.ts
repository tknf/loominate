import type { Literal } from "./ast.ts";
import { UnknownFormatError, resolveFormat, type DataValue, type OutputFormat } from "./formats.ts";
import { BUILTIN_FILTERS, type FilterContext, type FilterRunContext, visitsOf } from "./filters.ts";
import {
  Escape,
  IR_VERSION,
  IrVersionError,
  type CExpr,
  type Op,
  type Program,
  type ValueRef,
} from "./ir.ts";
import { DEFAULT_LIMITS, RenderLimitError, stringOps } from "./limits.ts";
import { escapeScript, writeJson } from "./json.ts";
import { defaultPlural, fillMessage, messageText } from "./message.ts";
import { ownValue } from "./own.ts";
import { hasSchemeOf, isSafeCssValue, isSafeUrl } from "./url.ts";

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
  /** Renderers of the platform components. */
  readonly platform?: Readonly<Record<string, PlatformRenderer>>;
  /** Maximum number of operations. Defaults to `DEFAULT_LIMITS.ops`. */
  readonly limit?: number;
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

/**
 * Matches strings that start with a spreadsheet formula trigger (including full-width forms and
 * leading spaces or vertical whitespace before a trigger). A lone single trigger character such as
 * `-` is left unchanged.
 */
const FORMULA_START = /^(?:[=+\-@\t\r\n＝＋－＠][\s\S]|[ \v\f]+[=+\-@\t\r\n＝＋－＠])/;

const toDataValue = (v: unknown): DataValue =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null;

type Container = { readonly t: "object" | "array"; n: number };
type BuildFrame = { readonly c: unknown[] | Record<string, unknown>; key: string | undefined };

const compare = (l: unknown, r: unknown, test: (a: number, b: number) => boolean): boolean =>
  typeof l === "number" && typeof r === "number" && test(l, r);

/**
 * State of one render. The methods live on the prototype, so a render does not create closures;
 * this keeps the fixed cost of rendering small pages low.
 */
class Renderer {
  readonly program: Program;
  readonly data: unknown;
  readonly options: RenderOptions;
  readonly format: OutputFormat;
  readonly limit: number;
  readonly maxOutput: number;
  readonly context: FilterRunContext;
  readonly slots: unknown[];
  readonly loopIndex: number[];
  readonly loopLength: number[];
  readonly depths: number[];
  readonly escapeText: ((value: string) => string) | undefined;
  readonly escapeAttr: ((value: string) => string) | undefined;
  /** The URL schemes the platform set, or `undefined` for the default ones. */
  readonly schemes: ReadonlySet<string> | undefined;
  /** True when a cell that starts a formula is written as it is. */
  readonly formulas: boolean;
  /** Data form: the open containers and the number of members or items each has. */
  readonly containers: Container[] = [];
  /** Table form: cell count in the current row. */
  cellIndex = 0;
  /** Containers of the value a `let` is building. A new `let` starts a new stack. */
  build: BuildFrame[] = [];
  /** The value built so far by the innermost `let`. */
  built: unknown = null;
  count = 0;
  /** Cumulative length of intermediate strings allocated during this render. */
  allocated = 0;
  out = "";

  constructor(program: Program, data: unknown, options: RenderOptions, format: OutputFormat) {
    this.program = program;
    this.data = data;
    this.options = options;
    this.format = format;
    this.limit = options.limit ?? DEFAULT_LIMITS.ops;
    this.maxOutput = options.maxOutput ?? DEFAULT_LIMITS.output;
    this.context = {
      timeZoneOffset: options.context?.timeZoneOffset ?? 0,
      messages: options.context?.messages ?? {},
      plural: options.context?.plural ?? defaultPlural,
      maxOutput: this.maxOutput,
    };
    this.slots = zeros(program.slots);
    this.loopIndex = zeros(program.slots);
    this.loopLength = zeros(program.slots);
    this.depths = zeros(program.components.length);
    this.escapeText = format.base === "tree" ? format.escapeText : undefined;
    this.escapeAttr = format.base === "tree" ? format.escapeAttr : undefined;
    this.schemes = program.schemes === undefined ? undefined : new Set(program.schemes);
    this.formulas = program.formulas === true;
  }

  /** Formats a table cell, prefixing formula-trigger strings with `'` unless `formulas` is enabled. */
  cellText(v: unknown): string {
    const text = toText(v);
    return typeof v === "string" && !this.formulas && FORMULA_START.test(text) ? `'${text}` : text;
  }

  tick(n: number): void {
    this.count += n;
    if (!(this.count <= this.limit)) throw new RenderLimitError("ops", this.limit);
  }

  write(s: string): void {
    if (!(this.out.length + s.length <= this.maxOutput)) {
      throw new RenderLimitError("output", this.maxOutput);
    }
    this.out += s;
  }

  /** Caps cumulative intermediate string allocations to bound heap usage (e.g. `let` arrays holding copies). */
  chargeAlloc(length: number): void {
    if (length <= 0) return;
    this.allocated += length;
    if (!(this.allocated <= this.maxOutput * 4)) {
      throw new RenderLimitError("output", this.maxOutput);
    }
  }

  value(ref: ValueRef): unknown {
    let current: unknown = ref.root === -1 ? this.data : this.slots[ref.root];
    const { keys } = ref;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined || !isRecord(current) || !Object.hasOwn(current, key)) return undefined;
      current = current[key];
    }
    return current;
  }

  evaluate(e: CExpr): unknown {
    switch (e.k) {
      case "v":
        return this.value(e.v);
      case "lit":
        return e.value;
      case "not":
        return !truthy(this.evaluate(e.e));
      case "lp": {
        const index = this.loopIndex[e.slot] ?? 0;
        const length = this.loopLength[e.slot] ?? 0;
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
      case "cond":
        return truthy(this.evaluate(e.t)) ? this.evaluate(e.a) : this.evaluate(e.b);
      case "cat": {
        let joined = "";
        for (const part of e.parts) {
          const v = this.evaluate(part);
          const text = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
          if (text === "") continue;
          // Check output limit before concatenating so intermediate strings cannot exceed maxOutput.
          if (!(joined.length + text.length <= this.maxOutput)) {
            throw new RenderLimitError("output", this.maxOutput);
          }
          joined += text;
        }
        const extra = stringOps(joined.length);
        if (extra > 0) this.tick(extra);
        this.chargeAlloc(joined.length);
        return joined;
      }
      case "range": {
        // Abort before allocating the range array if it would exceed the remaining operation budget.
        const length = Math.max(0, e.to - e.from + 1);
        if (!(this.count + length <= this.limit)) throw new RenderLimitError("ops", this.limit);
        return Array.from({ length }, (_, i) => e.from + i);
      }
      case "f": {
        const input = this.evaluate(e.input);
        const builtin = ownValue(BUILTIN_FILTERS, e.name);
        const stringCost = typeof input === "string" ? stringOps(input.length) : 0;
        if (builtin !== undefined) {
          this.tick(
            1 + stringCost + (Array.isArray(input) ? visitsOf(builtin, input.length, e.args) : 0),
          );
          const result = builtin.run(input, e.args, this.context);
          if (typeof result === "string") {
            if (!(result.length <= this.maxOutput)) {
              throw new RenderLimitError("output", this.maxOutput);
            }
            const outCost = stringOps(result.length);
            if (outCost > stringCost) this.tick(outCost - stringCost);
            if (result !== input) this.chargeAlloc(result.length);
          }
          return result;
        }
        const platform = ownValue(this.options.filters, e.name);
        this.tick(1 + stringCost);
        const result = platform === undefined ? undefined : platform(input, e.args);
        if (typeof result === "string") {
          if (!(result.length <= this.maxOutput)) {
            throw new RenderLimitError("output", this.maxOutput);
          }
          const outCost = stringOps(result.length);
          if (outCost > stringCost) this.tick(outCost - stringCost);
          if (result !== input) this.chargeAlloc(result.length);
        }
        return result;
      }
      case "json": {
        const value = this.evaluate(e.e);
        const json = writeJson(value, e.shape, (n) => this.tick(n), this.maxOutput);
        this.chargeAlloc(json.length);
        return json;
      }
      case "msg": {
        const key = this.evaluate(e.key);
        this.tick(1);
        const values = new Map<string, string>();
        let count: unknown;
        for (const { name, e: value } of e.values) {
          const v = this.evaluate(value);
          if (name === "count") count = v;
          values.set(name, typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
        }
        const { messages, plural } = this.context;
        const message =
          typeof key === "string" ? messageText(ownValue(messages, key), count, plural) : undefined;
        if (message === undefined) return key;
        const filled = fillMessage(message, values, this.maxOutput);
        const extra = stringOps(Math.max(message.length, filled.length));
        if (extra > 0) this.tick(extra);
        this.chargeAlloc(filled.length);
        return filled;
      }
      case "bin":
        switch (e.op) {
          case "and":
            return truthy(this.evaluate(e.l)) && truthy(this.evaluate(e.r));
          case "or":
            return truthy(this.evaluate(e.l)) || truthy(this.evaluate(e.r));
          case "??":
            return this.evaluate(e.l) ?? this.evaluate(e.r);
          case "==": {
            const l = this.evaluate(e.l) ?? null;
            const r = this.evaluate(e.r) ?? null;
            if (typeof l === "string" && typeof r === "string" && l.length === r.length) {
              const extra = stringOps(l.length);
              if (extra > 0) this.tick(extra);
            }
            return l === r;
          }
          case "!=": {
            const l = this.evaluate(e.l) ?? null;
            const r = this.evaluate(e.r) ?? null;
            if (typeof l === "string" && typeof r === "string" && l.length === r.length) {
              const extra = stringOps(l.length);
              if (extra > 0) this.tick(extra);
            }
            return l !== r;
          }
          case "<":
            return compare(this.evaluate(e.l), this.evaluate(e.r), (a, b) => a < b);
          case "<=":
            return compare(this.evaluate(e.l), this.evaluate(e.r), (a, b) => a <= b);
          case ">":
            return compare(this.evaluate(e.l), this.evaluate(e.r), (a, b) => a > b);
          case ">=":
            return compare(this.evaluate(e.l), this.evaluate(e.r), (a, b) => a >= b);
        }
    }
    return undefined;
  }

  /** Writes a value escaped for its output position. Outputs strings and numbers only. */
  emit(v: unknown, esc: Escape): void {
    const { escapeText, escapeAttr } = this;
    if (escapeText === undefined || escapeAttr === undefined) return;
    const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
    if (s === undefined) return;
    if (esc === Escape.text) {
      if (!(this.out.length + s.length <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(escapeText(s));
    } else if (esc === Escape.attr) {
      if (!(this.out.length + s.length <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(escapeAttr(s));
    } else if (esc === Escape.css) {
      // Discarded CSS values do not grow `this.out`, so charge string-scanning ops on them.
      const extra = stringOps(s.length);
      if (extra > 0) this.tick(extra);
      if (!isSafeCssValue(s)) return;
      if (!(this.out.length + s.length <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(escapeAttr(s));
    } else if (esc === Escape.url || esc === Escape.urlList) {
      // Charge string-scanning ops before validating so oversized/repeated URL checks stay bounded.
      const extra = stringOps(s.length);
      if (extra > 0) this.tick(extra);
      const list = esc === Escape.urlList;
      const onBatch = list ? () => this.tick(1) : undefined;
      const { schemes } = this;
      const safe =
        schemes === undefined
          ? isSafeUrl(s, list, onBatch)
          : hasSchemeOf(s, list, schemes, onBatch);
      const out = safe ? s : UNSAFE_URL_REPLACEMENT;
      if (!(this.out.length + out.length <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(escapeAttr(out));
    } else if (esc === Escape.script) {
      if (!(this.out.length + s.length <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(escapeScript(s));
    } else this.write(s);
  }

  /** Data form: outputs the item separator when the innermost container is an array. */
  beginItem(): void {
    const { format, containers } = this;
    const top = containers[containers.length - 1];
    if (format.base !== "data" || top === undefined || top.t !== "array") return;
    this.write(format.item(containers.length, top.n));
    top.n++;
  }

  /** Adds a value to the innermost container being built. */
  put(v: unknown): void {
    const top = this.build[this.build.length - 1];
    if (top === undefined) this.built = v;
    else if (Array.isArray(top.c)) top.c.push(v);
    else if (top.key !== undefined) {
      // `defineProperty` keeps keys such as `__proto__` as own data properties.
      Object.defineProperty(top.c, top.key, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      top.key = undefined;
    }
  }

  /** Runs an instruction that builds a `let` value. Kept out of `run` to keep its loop small. */
  buildOp(op: Extract<Op, { k: "lb" | "bo" | "bc" | "bk" | "bv" }>): void {
    switch (op.k) {
      case "lb": {
        const outer = this.build;
        const outerBuilt = this.built;
        this.build = [];
        this.built = null;
        this.run(op.body);
        this.slots[op.slot] = this.built;
        this.build = outer;
        this.built = outerBuilt;
        break;
      }
      case "bo": {
        const c = op.t === "object" ? {} : [];
        this.put(c);
        this.build.push({ c, key: undefined });
        break;
      }
      case "bc":
        this.build.pop();
        break;
      case "bk": {
        const top = this.build[this.build.length - 1];
        if (top !== undefined) top.key = op.name;
        break;
      }
      case "bv":
        this.put(this.evaluate(op.e) ?? null);
        break;
    }
  }

  /** Writes an attribute whose value may be null or a boolean. */
  attribute(op: Extract<Op, { k: "at" }>): void {
    const v = this.evaluate(op.e);
    if (v === undefined || v === null) return;
    if (typeof v === "boolean") {
      if (!op.bool) this.write(` ${op.name}="${String(v)}"`);
      else if (v) this.write(` ${op.name}`);
      return;
    }
    if (typeof v !== "string" && typeof v !== "number") return;
    this.write(` ${op.name}="`);
    this.emit(v, op.esc);
    this.write('"');
  }

  /** Writes a `class` attribute joined from parts, skipping null, false, and empty parts. */
  classes(op: Extract<Op, { k: "cl" }>): void {
    let joined = "";
    for (const part of op.parts) {
      const v = this.evaluate(part);
      const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
      if (s === "") continue;
      const nextLength = joined === "" ? s.length : joined.length + 1 + s.length;
      if (!(nextLength <= this.maxOutput)) throw new RenderLimitError("output", this.maxOutput);
      joined = joined === "" ? s : `${joined} ${s}`;
    }
    if (joined !== "" && this.escapeAttr !== undefined) {
      const extra = stringOps(joined.length);
      if (extra > 0) this.tick(extra);
      this.chargeAlloc(joined.length);
      if (!(this.out.length + joined.length + 9 <= this.maxOutput)) {
        throw new RenderLimitError("output", this.maxOutput);
      }
      this.write(` class="${this.escapeAttr(joined)}"`);
    }
  }

  each(op: Extract<Op, { k: "each" }>): void {
    const { slots, loopIndex, loopLength } = this;
    if (op.list.k === "range") {
      const length = Math.max(0, op.list.to - op.list.from + 1);
      if (length === 0) {
        this.run(op.alternate);
        return;
      }
      const savedIndex = loopIndex[op.slot] ?? 0;
      const savedLength = loopLength[op.slot] ?? 0;
      loopLength[op.slot] = length;
      if (op.body.length === 0) this.tick(length);
      for (let i = 0; i < length; i++) {
        slots[op.slot] = op.list.from + i;
        loopIndex[op.slot] = i;
        this.run(op.body);
      }
      loopIndex[op.slot] = savedIndex;
      loopLength[op.slot] = savedLength;
      return;
    }
    const list = this.evaluate(op.list);
    if (!Array.isArray(list) || list.length === 0) {
      this.run(op.alternate);
      return;
    }
    const savedIndex = loopIndex[op.slot] ?? 0;
    const savedLength = loopLength[op.slot] ?? 0;
    loopLength[op.slot] = list.length;
    // Count each iteration as one operation even when the body is empty.
    if (op.body.length === 0) this.tick(list.length);
    for (let i = 0; i < list.length; i++) {
      slots[op.slot] = list[i];
      loopIndex[op.slot] = i;
      this.run(op.body);
    }
    loopIndex[op.slot] = savedIndex;
    loopLength[op.slot] = savedLength;
  }

  call(op: Extract<Op, { k: "call" }>): void {
    const component = this.program.components[op.c];
    const { slots, loopIndex, loopLength, depths } = this;
    const depth = depths[op.c] ?? 0;
    if (component === undefined || !(depth < component.depth)) return;
    // Saving and restoring slots is only needed when recursing into the component's own body.
    const reentrant = depth > 0;
    const { params, slotStart, slotEnd } = component;
    let saved: unknown[] = [];
    let savedIndex: number[] = [];
    let savedLength: number[] = [];
    if (reentrant) {
      // The arguments may refer to the slots of the outer call, so evaluate them first.
      const args = op.args.map((arg) => this.evaluate(arg));
      saved = slots.slice(slotStart, slotEnd);
      savedIndex = loopIndex.slice(slotStart, slotEnd);
      savedLength = loopLength.slice(slotStart, slotEnd);
      for (let a = 0; a < params.length; a++) slots[params[a] ?? 0] = args[a];
    } else {
      // Outside recursion, the arguments refer only to the caller's slots.
      for (let a = 0; a < params.length; a++) {
        const arg = op.args[a];
        slots[params[a] ?? 0] = arg === undefined ? undefined : this.evaluate(arg);
      }
    }
    depths[op.c] = depth + 1;
    this.run(component.body);
    depths[op.c] = depth;
    if (reentrant) {
      for (let i = slotStart; i < slotEnd; i++) {
        slots[i] = saved[i - slotStart];
        loopIndex[i] = savedIndex[i - slotStart] ?? 0;
        loopLength[i] = savedLength[i - slotStart] ?? 0;
      }
    }
  }

  run(ops: readonly Op[]): void {
    const { format, limit } = this;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === undefined) continue;
      if (!(++this.count <= limit)) throw new RenderLimitError("ops", limit);
      if (typeof op === "string") {
        this.write(op);
        continue;
      }
      switch (op.k) {
        case "out":
          // Most outputs are a plain reference, so skip the dispatch of `evaluate` for them.
          this.emit(op.e.k === "v" ? this.value(op.e.v) : this.evaluate(op.e), op.esc);
          break;
        case "co":
          for (const part of op.parts) {
            const v = this.evaluate(part.e);
            if (v === undefined || v === null) continue;
            this.emit(v, part.esc);
            break;
          }
          break;
        case "if":
          this.run(
            truthy(op.t.k === "v" ? this.value(op.t.v) : this.evaluate(op.t))
              ? op.consequent
              : op.alternate,
          );
          break;
        case "each":
          this.each(op);
          break;
        case "db":
          if (format.base !== "data") break;
          this.beginItem();
          this.write(format.begin(op.t, this.containers.length));
          this.containers.push({ t: op.t, n: 0 });
          break;
        case "de": {
          const top = this.containers.pop();
          if (format.base === "data" && top !== undefined) {
            this.write(format.end(top.t, this.containers.length, top.n));
          }
          break;
        }
        case "dk": {
          const top = this.containers[this.containers.length - 1];
          if (format.base !== "data" || top === undefined) break;
          this.write(format.key(op.name, this.containers.length, top.n));
          top.n++;
          break;
        }
        case "dv": {
          if (format.base !== "data") break;
          this.beginItem();
          const v = toDataValue(this.evaluate(op.e));
          if (typeof v === "string" && !(this.out.length + v.length <= this.maxOutput)) {
            throw new RenderLimitError("output", this.maxOutput);
          }
          this.write(format.value(v, this.containers.length));
          break;
        }
        case "cell": {
          if (format.base !== "table") break;
          const text = this.cellText(this.evaluate(op.e));
          if (!(this.out.length + text.length <= this.maxOutput)) {
            throw new RenderLimitError("output", this.maxOutput);
          }
          this.write(format.cell(text, this.cellIndex));
          this.cellIndex++;
          break;
        }
        case "re":
          if (format.base !== "table") break;
          this.write(format.rowEnd);
          this.cellIndex = 0;
          break;
        case "tv": {
          if (format.base !== "text") break;
          const text = toText(this.evaluate(op.e));
          if (!(this.out.length + text.length <= this.maxOutput)) {
            throw new RenderLimitError("output", this.maxOutput);
          }
          this.write(format.value(text));
          break;
        }
        case "call":
          this.call(op);
          break;
        case "at":
          this.attribute(op);
          break;
        case "cl":
          this.classes(op);
          break;
        case "lv":
          this.slots[op.slot] = this.evaluate(op.e);
          break;
        case "lb":
        case "bo":
        case "bc":
        case "bk":
        case "bv":
          this.buildOp(op);
          break;
        case "pc": {
          const renderer = ownValue(this.options.platform, op.name);
          if (renderer === undefined) break;
          // `Object.fromEntries` defines own properties, so a prop named `__proto__` stays a prop.
          this.write(
            renderer(Object.fromEntries(op.props.map(([name, e]) => [name, this.evaluate(e)]))),
          );
          break;
        }
      }
    }
  }
}

/**
 * Executes the IR and returns the rendered output. Aborts if the operation count exceeds `limit`
 * or the output length exceeds `maxOutput`, and rejects a program of another IR version.
 * Filter calls count as one operation, and list filters also add the item count.
 */
export const render = (program: Program, data: unknown, options: RenderOptions = {}): string => {
  // A stored program may come from another engine version, so its version is checked at runtime.
  const version: unknown = program.version;
  if (version !== IR_VERSION) throw new IrVersionError(version);
  const format = resolveFormat(program.format, options.formats);
  if (format === undefined) throw new UnknownFormatError(program.format);
  const renderer = new Renderer(program, data, options, format);
  renderer.run(program.ops);
  return renderer.out;
};
