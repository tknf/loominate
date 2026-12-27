import type { Literal } from "./ast.ts";
import { mulBound, RenderLimitError, stringOps } from "./limits.ts";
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
   * Returns the CLDR plural category for a count (`zero`, `one`, `two`, `few`, `many`, or `other`).
   * Must be deterministic. Defaults to `zero` for 0, `one` for 1, and `other` otherwise.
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
   * Number of items a `perItem` filter iterates over for a list of `length` items.
   * Defaults to `length`.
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

/** Extracts a non-negative integer count from a filter argument (schemaless templates may pass any literal). */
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

/** ISO 8601 date and date-time pattern accepted by the `date` filter. */
export const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

const isValidCalendarDate = (year: number, month: number, day: number): boolean =>
  month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);

const isValidTimeAndZone = (
  hour: number,
  minute: number,
  second: number,
  zone: string,
): boolean => {
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (zone === "Z") return true;
  const offH = Number(zone.slice(1, 3));
  const offM = Number(zone.slice(4, 6));
  return offH <= 23 && offM <= 59;
};

/** Returns true if `value` is a valid ISO 8601 `date` or `date-time` string for `format`. */
export const isDateValue = (value: string, format: "date" | "date-time"): boolean => {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const [, y, mo, d, h, mi, sec, zone] = match;
  if (format === "date" && zone !== undefined) return false;
  if (format === "date-time" && zone === undefined) return false;
  if (!isValidCalendarDate(Number(y), Number(mo), Number(d))) return false;
  return zone === undefined || isValidTimeAndZone(Number(h), Number(mi), Number(sec ?? "0"), zone);
};

/** Counts Unicode code points without allocating an intermediate array. */
const codePointLength = (input: string): number => {
  let count = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
};

/** Truncates `input` to at most `n` Unicode code points, scanning linearly without allocating an array. */
const truncateCodePoints = (input: string, n: number): string => {
  let count = 0;
  for (let i = 0; i < input.length;) {
    if (count === n) return `${input.slice(0, i)}…`;
    const code = input.charCodeAt(i);
    const step =
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < input.length &&
      input.charCodeAt(i + 1) >= 0xdc00 &&
      input.charCodeAt(i + 1) <= 0xdfff
        ? 2
        : 1;
    i += step;
    count++;
  }
  return input;
};

/** Supported tokens in the `date(format)` filter. */
export const DATE_TOKENS = ["YYYY", "MM", "M", "DD", "D", "HH", "H", "mm"] as const;
export type DateToken = (typeof DATE_TOKENS)[number];

const DATE_TOKEN_MAP: Readonly<Record<string, DateToken>> = {
  YYYY: "YYYY",
  MM: "MM",
  M: "M",
  DD: "DD",
  D: "D",
  HH: "HH",
  H: "H",
  mm: "mm",
};

const DATE_TOKEN_LIST = DATE_TOKENS.map((t) => `\`${t}\``).join(", ");

const STRFTIME_MAP: Readonly<Record<string, DateToken>> = {
  "%Y": "YYYY",
  "%m": "MM",
  "%-m": "M",
  "%d": "DD",
  "%-d": "D",
  "%H": "HH",
  "%-H": "H",
  "%M": "mm",
};

const isAsciiLetter = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/** A slice of a `date` format string produced by `tokenizeDateFormat`. */
export type DateFormatPart =
  | {
      readonly kind: "token";
      readonly value: DateToken;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: "invalid";
      readonly value: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: "percent"; readonly start: number; readonly end: number }
  | { readonly kind: "text"; readonly value: string; readonly start: number; readonly end: number };

/**
 * Splits a `date` format string into contiguous ASCII letter runs, `%` characters, and literal
 * non-letter text. Shared between the checker and the renderer so both interpret tokens identically.
 */
export const tokenizeDateFormat = (format: string): DateFormatPart[] => {
  const parts: DateFormatPart[] = [];
  let i = 0;
  while (i < format.length) {
    const code = format.charCodeAt(i);
    if (isAsciiLetter(code)) {
      const start = i;
      while (i < format.length && isAsciiLetter(format.charCodeAt(i))) i++;
      const value = format.slice(start, i);
      const token = ownValue(DATE_TOKEN_MAP, value);
      parts.push(
        token !== undefined
          ? { kind: "token", value: token, start, end: i }
          : { kind: "invalid", value, start, end: i },
      );
      continue;
    }
    if (code === 37) {
      parts.push({ kind: "percent", start: i, end: i + 1 });
      i++;
      continue;
    }
    const start = i;
    while (i < format.length) {
      const c = format.charCodeAt(i);
      if (isAsciiLetter(c) || c === 37) break;
      i++;
    }
    parts.push({ kind: "text", value: format.slice(start, i), start, end: i });
  }
  return parts;
};

const DATE_TOKEN_UNITS: readonly (readonly [DateToken, string])[] = [
  ["YYYY", "year"],
  ["MM", "month"],
  ["DD", "day"],
  ["HH", "hour"],
  ["mm", "minute"],
  ["M", "month"],
  ["D", "day"],
  ["H", "hour"],
];

/**
 * Returns true when an invalid ASCII letter run is a concatenation of at least two distinct
 * known date units, optionally separated by `T` (such as `DDTHH`, `MMDD`, or `YYYYMMDD`).
 */
const isCombinedDateTokens = (run: string): boolean => {
  const units = new Set<string>();
  let i = 0;
  while (i < run.length) {
    let matched = false;
    for (const [token, unit] of DATE_TOKEN_UNITS) {
      if (run.startsWith(token, i)) {
        units.add(unit);
        i += token.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    if (run[i] === "T") {
      i++;
      continue;
    }
    return false;
  }
  return units.size >= 2;
};

const closestDateToken = (run: string): DateToken | undefined => {
  switch (run.toLowerCase()) {
    case "yyyy":
      return "YYYY";
    case "dd":
      return "DD";
    case "d":
      return "D";
    case "hh":
      return "HH";
    case "h":
      return "H";
    case "m":
      return "M";
    case "mm":
      return run[0] === "M" ? "MM" : "mm";
    default:
      return undefined;
  }
};

/** A validation problem found in a `date(format)` format string. */
export type DateFormatIssue = {
  readonly message: string;
  /** Unambiguous rewritten format string (for convertible strftime formats). */
  readonly replacement?: string;
  /** Closest valid token for a case mistake, with its UTF-16 range inside the format string. */
  readonly suggestion?: {
    readonly start: number;
    readonly length: number;
    readonly text: DateToken;
  };
};

/**
 * Checks a `date(format)` format string. Every contiguous ASCII letter run must match a supported
 * token, and `%` is rejected. Convertible strftime formats carry an unambiguous `replacement`,
 * case mistakes carry a `suggestion`, and literal ASCII text is guided outside the filter.
 */
export const checkDateFormat = (format: string): DateFormatIssue[] => {
  const parts = tokenizeDateFormat(format);
  if (parts.some((p) => p.kind === "percent")) {
    let rewritten = "";
    const unsupported: string[] = [];
    const seen = new Set<string>();
    let i = 0;
    while (i < format.length) {
      if (format.charCodeAt(i) === 37) {
        const match = /^%[-_0^#]?[A-Za-z%]/.exec(format.slice(i));
        if (match !== null) {
          const spec = match[0];
          const mapped = ownValue(STRFTIME_MAP, spec);
          if (mapped !== undefined) {
            rewritten += mapped;
          } else if (!seen.has(spec)) {
            seen.add(spec);
            unsupported.push(spec);
          }
          i += spec.length;
          continue;
        }
        if (!seen.has("%")) {
          seen.add("%");
          unsupported.push("%");
        }
        i++;
        continue;
      }
      rewritten += format[i] ?? "";
      i++;
    }
    if (unsupported.length === 0) {
      const validRewrite = tokenizeDateFormat(rewritten).every(
        (p) => p.kind === "token" || p.kind === "text",
      );
      if (validRewrite) {
        return [
          {
            message: `\`date\` does not use strftime syntax; write \`"${rewritten}"\` instead (supported tokens: ${DATE_TOKEN_LIST})`,
            replacement: rewritten,
          },
        ];
      }
      return [
        {
          message: `\`date\` does not use strftime syntax; supported tokens are ${DATE_TOKEN_LIST}, separated by non-letter characters, and literal text containing ASCII letters must be written outside \`date\` (for example, \`p { "Due: " =d | date("YYYY/MM/DD") }\`)`,
        },
      ];
    }
    const onlyBarePercent = unsupported.length === 1 && unsupported[0] === "%";
    if (onlyBarePercent) {
      return [
        {
          message: `\`%\` is not allowed in a \`date\` format; supported tokens are ${DATE_TOKEN_LIST}`,
        },
      ];
    }
    const listed = unsupported.map((s) => `\`${s}\``).join(", ");
    return [
      {
        message: `\`date\` does not use strftime syntax and has no equivalent for ${listed}; supported tokens are ${DATE_TOKEN_LIST}`,
      },
    ];
  }

  const issues: DateFormatIssue[] = [];
  for (const part of parts) {
    if (part.kind !== "invalid") continue;
    const closest = closestDateToken(part.value);
    if (closest !== undefined) {
      issues.push({
        message: `unknown \`date\` format token \`${part.value}\`; did you mean \`${closest}\`? Supported tokens are ${DATE_TOKEN_LIST}`,
        suggestion: { start: part.start, length: part.end - part.start, text: closest },
      });
    } else if (isCombinedDateTokens(part.value)) {
      issues.push({
        message: `\`${part.value}\` combines multiple \`date\` tokens; separate tokens with non-letter characters (supported tokens: ${DATE_TOKEN_LIST}). To output a literal \`T\`, split into two filters, such as \`"{d | date("YYYY-MM-DD")}T{d | date("HH:mm")}"\``,
      });
    } else {
      issues.push({
        message: `unknown \`date\` format token \`${part.value}\`; supported tokens are ${DATE_TOKEN_LIST}. Write literal text containing ASCII letters outside \`date\`, such as \`p { "Due: " =d | date("YYYY/MM/DD") }\``,
      });
    }
  }
  return issues;
};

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
  const second = Number(sec ?? "0");
  if (!isValidCalendarDate(year, month, day)) return value;
  if (zone !== undefined) {
    if (!isValidTimeAndZone(hour, minute, second, zone)) return value;
    const zoneOffset =
      zone === "Z"
        ? 0
        : (zone.startsWith("-") ? -1 : 1) *
          (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
    // Use `setUTCFullYear` so years 0000..0099 are not mapped to 1900..1999 by `Date.UTC`.
    const base = new Date(0);
    base.setUTCFullYear(year, month - 1, day);
    base.setUTCHours(hour, minute, second, 0);
    const local = new Date(base.getTime() + (timeZoneOffset - zoneOffset) * 60_000);
    year = local.getUTCFullYear();
    month = local.getUTCMonth() + 1;
    day = local.getUTCDate();
    hour = local.getUTCHours();
    minute = local.getUTCMinutes();
  }
  const yearText = year < 0 ? `-${pad(-year, 4)}` : pad(year, 4);
  const tokens: Readonly<Record<DateToken, string>> = {
    YYYY: yearText,
    MM: pad(month, 2),
    M: String(month),
    DD: pad(day, 2),
    D: String(day),
    HH: pad(hour, 2),
    H: String(hour),
    mm: pad(minute, 2),
  };
  let out = "";
  for (const part of tokenizeDateFormat(format)) {
    out += part.kind === "token" ? tokens[part.value] : part.kind === "percent" ? "%" : part.value;
  }
  return out;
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
      const arg = args[0];
      if (typeof input !== "string" || typeof arg !== "number") return input;
      return truncateCodePoints(input, countOf(arg));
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
      Array.isArray(input) ? input.length : typeof input === "string" ? codePointLength(input) : 0,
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
        : fail("argument must be a 1-based positive integer, like `nth(3)`");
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
    (length, args) =>
      mulBound(length, 1 + (typeof args[1] === "string" ? stringOps(args[1].length) : 0)),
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
      // Non-string/non-number items produce an empty string, matching text output.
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
          ? fail("accepts only named arguments, like `t(count=cart.count)`")
          : ok(STRING),
    // Without a count, a plural message falls back to its `other` form.
    run: (input, _, context) =>
      typeof input === "string"
        ? (messageText(ownValue(context.messages, input), undefined, context.plural) ?? input)
        : input,
    perItem: false,
  },
};

/** Number of items a filter iterates over for a list of `length` items. */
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
