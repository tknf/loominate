import type { Literal } from "./ast.ts";
import { RenderLimitError } from "./limits.ts";
import { shapeOf } from "./json.ts";
import { messageText, type Messages } from "./message.ts";
import { ownValue } from "./own.ts";
import {
  describe,
  propertyOf,
  sameType,
  type Described,
  type JsonSchema,
  type ValueKind,
} from "./schema.ts";

/** Type-check result of applying a filter. */
export type FilterResult =
  | { readonly ok: true; readonly schema: JsonSchema; readonly nullable: boolean }
  | { readonly ok: false; readonly message: string };

/** Platform values referenced by filters at render time. */
export type FilterContext = {
  /** Time zone offset from UTC in minutes for formatting dates. */
  readonly timeZoneOffset: number;
  /** Localized messages looked up by key. */
  readonly messages: Messages;
  /**
   * Names the form of a message for a count: `zero`, `one`, `two`, `few`, `many`, or `other`.
   * It must give the same form for the same count. Without it, 0 is `zero` and 1 is `one`.
   */
  readonly plural: (count: number) => string;
};

/** Context passed to built-in filters at render time. */
export type FilterRunContext = FilterContext & {
  /** Output length limit. Abort before building a result string that exceeds this length. */
  readonly maxOutput: number;
};

export type FilterDefinition = {
  /** Check input and argument types and return the result type. */
  readonly check: (input: Described, args: readonly Literal[]) => FilterResult;
  /** Compute the value at render time. */
  readonly run: (input: unknown, args: readonly Literal[], context: FilterRunContext) => unknown;
  /** `true` if work scales with list length; adds list length to the operation count. */
  readonly perItem: boolean;
  /**
   * The number of items a `perItem` filter goes through for a list of `length` items. Without
   * it, the filter goes through every item.
   */
  readonly visits?: (length: number, args: readonly Literal[]) => number;
};

/** Definition of a platform-registered filter. Its runtime function must be pure. */
export type PlatformFilter = {
  readonly input: readonly ValueKind[];
  readonly args: readonly ("string" | "number" | "boolean")[];
  readonly output: JsonSchema;
};

const STRING: JsonSchema = { type: "string", description: "filter result" };
const NUMBER: JsonSchema = { type: "number", description: "filter result" };

const ok = (schema: JsonSchema, nullable = false): FilterResult => ({ ok: true, schema, nullable });
const fail = (message: string): FilterResult => ({ ok: false, message });

/** Argument kind. `value` accepts any non-null literal. */
type ArgKind = "string" | "number" | "boolean" | "value";

const argsAre = (args: readonly Literal[], kinds: readonly ArgKind[]): boolean =>
  args.length === kinds.length &&
  args.every((a, i) => (kinds[i] === "value" ? a !== null : typeof a === kinds[i]));

/**
 * The key of a filter result for null checks, written as in a template (`works | nth(2)`), so a
 * message can show it. The checker and the compiler build the same key.
 */
export const filterKey = (input: string, name: string, args: readonly Literal[]): string =>
  `${input} | ${name}${args.length === 0 ? "" : `(${args.map((arg) => JSON.stringify(arg)).join(", ")})`}`;

const isNonNegativeInteger = (value: Literal | undefined): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const stringFilter = (fn: (value: string) => string): FilterDefinition => ({
  check: (input, args) =>
    input.kind !== "string"
      ? fail("can only be applied to a string")
      : args.length > 0
        ? fail("takes no arguments")
        : ok(STRING),
  run: (input) => (typeof input === "string" ? fn(input) : input),
  perItem: false,
});

/** The count an argument gives. A template checked without a schema may pass any literal. */
const countOf = (arg: Literal | undefined): number =>
  typeof arg === "number" && arg > 0 ? Math.floor(arg) : 0;

/** Filter that takes a list and returns a list of the same item type with `maxItems` computed by `limit`. */
const listFilter = (
  argKinds: readonly ArgKind[],
  limit: (maxItems: number, args: readonly Literal[]) => number,
  fn: (list: readonly unknown[], args: readonly Literal[]) => unknown[],
  validate: (input: Described, args: readonly Literal[]) => string | undefined = () => undefined,
  visits?: (length: number, args: readonly Literal[]) => number,
): FilterDefinition => ({
  check: (input, args) => {
    if (input.kind !== "array") return fail("can only be applied to a list");
    if (!argsAre(args, argKinds)) {
      const names = argKinds.map((kind) => (kind === "value" ? "value" : kind));
      return fail(
        names.length === 0 ? "takes no arguments" : `arguments must be: ${names.join(", ")}`,
      );
    }
    const error = validate(input, args);
    if (error !== undefined) return fail(error);
    const maxItems = input.schema.maxItems ?? Number.POSITIVE_INFINITY;
    // The checker already handles nullability of the input, so return a non-null array schema.
    return ok({ ...input.schema, type: "array", maxItems: limit(maxItems, args) });
  },
  run: (input, args) => (Array.isArray(input) ? fn(input, args) : input),
  perItem: true,
  ...(visits === undefined ? {} : { visits }),
});

const pad = (value: number, width: number): string => String(value).padStart(width, "0");

/** The dates and date-times the `date` filter reads. Any other text is output as it is. */
export const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Format an ISO 8601 date (`2026-12-01`) or date-time (`2026-12-01T10:00:00+09:00`) using the format string.
 * Date-times are converted to `timeZoneOffset`. Supported tokens: `YYYY`, `MM`, `M`, `DD`, `D`, `HH`, `H`, `mm`.
 */
const formatDate = (value: string, format: string, timeZoneOffset: number): string => {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return value;
  const [, y, mo, d, h, mi, sec, zone] = match;
  let year = Number(y);
  let month = Number(mo);
  let day = Number(d);
  let hour = Number(h ?? "0");
  let minute = Number(mi ?? "0");
  if (zone !== undefined) {
    const zoneOffset =
      zone === "Z"
        ? 0
        : (zone.startsWith("-") ? -1 : 1) *
          (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
    const utc = Date.UTC(year, month - 1, day, hour, minute, Number(sec ?? "0"));
    const local = new Date(utc + (timeZoneOffset - zoneOffset) * 60_000);
    year = local.getUTCFullYear();
    month = local.getUTCMonth() + 1;
    day = local.getUTCDate();
    hour = local.getUTCHours();
    minute = local.getUTCMinutes();
  }
  const tokens: Readonly<Record<string, string>> = {
    YYYY: String(year),
    MM: pad(month, 2),
    M: String(month),
    DD: pad(day, 2),
    D: String(day),
    HH: pad(hour, 2),
    H: String(hour),
    mm: pad(minute, 2),
  };
  return format.replace(/YYYY|MM|M|DD|D|HH|H|mm/g, (token) => tokens[token] ?? token);
};

/** Group the integer part in threes with `,`. */
const formatNumber = (value: number): string => {
  const [integer = "", fraction] = String(Math.abs(value)).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 ? "-" : ""}${grouped}${fraction === undefined ? "" : `.${fraction}`}`;
};

const isDateSchema = (schema: JsonSchema): boolean =>
  schema.format === "date" || schema.format === "date-time";

/** Built-in filters. */
export const BUILTIN_FILTERS: Readonly<Record<string, FilterDefinition>> = {
  upcase: stringFilter((v) => v.toUpperCase()),
  downcase: stringFilter((v) => v.toLowerCase()),
  strip: stringFilter((v) => v.trim()),
  truncate: {
    check: (input, args) =>
      input.kind !== "string"
        ? fail("can only be applied to a string")
        : !(args.length === 1 && isNonNegativeInteger(args[0]))
          ? fail("argument must be a single non-negative integer")
          : ok(STRING),
    run: (input, args) => {
      const n = args[0];
      if (typeof input !== "string" || typeof n !== "number") return input;
      const chars = Array.from(input);
      return chars.length <= n ? input : `${chars.slice(0, n).join("")}…`;
    },
    perItem: false,
  },
  size: {
    check: (input, args) =>
      input.kind !== "array" && input.kind !== "string"
        ? fail("can only be applied to a list or string")
        : args.length > 0
          ? fail("takes no arguments")
          : ok(NUMBER),
    run: (input) =>
      Array.isArray(input)
        ? input.length
        : typeof input === "string"
          ? Array.from(input).length
          : 0,
    perItem: false,
  },
  first: {
    check: (input, args) =>
      input.kind !== "array" || input.schema.items === undefined
        ? fail("can only be applied to a list")
        : args.length > 0
          ? fail("takes no arguments")
          : ok(input.schema.items, true),
    run: (input) => (Array.isArray(input) ? (input[0] ?? null) : null),
    perItem: false,
  },
  last: {
    check: (input, args) =>
      input.kind !== "array" || input.schema.items === undefined
        ? fail("can only be applied to a list")
        : args.length > 0
          ? fail("takes no arguments")
          : ok(input.schema.items, true),
    run: (input) => (Array.isArray(input) ? (input[input.length - 1] ?? null) : null),
    perItem: false,
  },
  nth: {
    check: (input, args) => {
      if (input.kind !== "array" || input.schema.items === undefined) {
        return fail("can only be applied to a list");
      }
      const [position] = args;
      return args.length === 1 && isNonNegativeInteger(position) && position >= 1
        ? ok(input.schema.items, true)
        : fail("takes the position of the item as a whole number from 1, like `nth(3)`");
    },
    run: (input, args) => {
      const [position] = args;
      return Array.isArray(input) && typeof position === "number"
        ? (input[position - 1] ?? null)
        : null;
    },
    perItem: false,
  },
  take: listFilter(
    ["number"],
    (max, args) => Math.min(max, countOf(args[0])),
    (list, args) => list.slice(0, countOf(args[0])),
    (_, args) =>
      isNonNegativeInteger(args[0]) ? undefined : "argument must be a non-negative integer",
    // `take` copies only the items it keeps, so a long list costs no more than a short one.
    (length, args) => Math.min(length, countOf(args[0])),
  ),
  skip: listFilter(
    ["number"],
    (max) => max,
    (list, args) => list.slice(countOf(args[0])),
    (_, args) =>
      isNonNegativeInteger(args[0]) ? undefined : "argument must be a non-negative integer",
  ),
  reverse: listFilter(
    [],
    (max) => max,
    (list) => [...list].reverse(),
  ),
  where: listFilter(
    ["string", "value"],
    (max) => max,
    (list, args) =>
      list.filter(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          typeof args[0] === "string" &&
          Object.hasOwn(item, args[0]) &&
          Object.getOwnPropertyDescriptor(item, args[0])?.value === args[1],
      ),
    (input, args) => {
      const items = input.schema.items === undefined ? undefined : describe(input.schema.items);
      if (items?.kind !== "object") return "can only be applied to a list of objects";
      const field = args[0];
      if (typeof field !== "string") return "field name must be a string";
      const property = propertyOf(items, field);
      if (property === undefined) return `property \`${field}\` does not exist`;
      if (items.variants !== undefined) {
        const properties = items.variants.map((variant) => ownValue(variant.properties, field));
        if (properties.some((p) => p === undefined || !sameType(property, p))) {
          return `property \`${field}\` must have the same type in every variant`;
        }
      }
      const kind = describe(property).kind;
      if (kind !== "string" && kind !== "number" && kind !== "boolean") {
        return `property \`${String(field)}\` has type ${kind} and cannot be compared; specify a string, number, or boolean property`;
      }
      return typeof args[1] === kind
        ? undefined
        : `property \`${String(field)}\` has type ${kind}; compare it with a ${kind} value`;
    },
  ),
  join: {
    check: (input, args) => {
      if (input.kind !== "array" || input.schema.items === undefined) {
        return fail("can only be applied to a list");
      }
      const items = describe(input.schema.items);
      if (items.kind !== "string" && items.kind !== "number")
        return fail("can only be applied to a list of strings or numbers");
      if (items.nullable) return fail("cannot be applied to a list of nullable items");
      return argsAre(args, ["string"])
        ? ok(STRING)
        : fail("argument must be a single separator string");
    },
    run: (input, args, context) => {
      if (!Array.isArray(input)) return input;
      // An item that is not a string or a number is written as nothing, as in an output.
      const items = input.map((item) =>
        typeof item === "string" || typeof item === "number" ? String(item) : "",
      );
      const separator = String(args[0] ?? "");
      // Compute length before building the string and abort if it exceeds the output limit.
      const length =
        items.reduce((sum, item) => sum + item.length, 0) +
        separator.length * Math.max(0, items.length - 1);
      if (!(length <= context.maxOutput)) throw new RenderLimitError("output", context.maxOutput);
      return items.join(separator);
    },
    perItem: true,
  },
  date: {
    check: (input, args) =>
      input.kind !== "string" || !isDateSchema(input.schema)
        ? fail('can only be applied to a field with `format: "date"` or `format: "date-time"`')
        : argsAre(args, ["string"])
          ? ok(STRING)
          : fail("argument must be a single format string"),
    run: (input, args, context) =>
      typeof input === "string" && typeof args[0] === "string"
        ? formatDate(input, args[0], context.timeZoneOffset)
        : input,
    perItem: false,
  },
  number: {
    check: (input, args) =>
      input.kind !== "number"
        ? fail("can only be applied to a number")
        : args.length > 0
          ? fail("takes no arguments")
          : ok(STRING),
    run: (input) => (typeof input === "number" ? formatNumber(input) : input),
    perItem: false,
  },
  json: {
    // The compiler writes the value by the shape of its type; this filter only checks the type.
    check: (input, args) => {
      if (args.length > 0) return fail("takes no arguments");
      const shape = shapeOf(input.schema);
      return shape.ok ? ok(STRING) : fail(shape.message);
    },
    run: () => "",
    perItem: false,
  },
  t: {
    check: (input, args) =>
      input.kind !== "string"
        ? fail("can only be applied to a message key string")
        : args.length > 0
          ? fail("takes values by name only, like `t(count=cart.count)`")
          : ok(STRING),
    // Without a count, a message that depends on one gives its `other` form.
    run: (input, _, context) =>
      typeof input === "string"
        ? (messageText(ownValue(context.messages, input), undefined, context.plural) ?? input)
        : input,
    perItem: false,
  },
};

/** The number of items a filter goes through for a list of `length` items. */
export const visitsOf = (
  filter: FilterDefinition | undefined,
  length: number,
  args: readonly Literal[],
): number => (filter?.perItem === true ? (filter.visits?.(length, args) ?? length) : 0);

/** Wrap a platform filter definition into the same shape as built-in filters. */
export const toFilterDefinition = (
  filter: PlatformFilter,
  run: (input: unknown, args: readonly Literal[]) => unknown,
): FilterDefinition => ({
  check: (input, args) =>
    !filter.input.includes(input.kind)
      ? fail(`can only be applied to ${filter.input.join(" or ")}`)
      : !argsAre(args, filter.args)
        ? fail(
            filter.args.length === 0
              ? "takes no arguments"
              : `arguments must be: ${filter.args.join(", ")}`,
          )
        : ok(filter.output),
  run: (input, args) => run(input, args),
  perItem: false,
});
