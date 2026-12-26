/**
 * Hints mapping syntax from other template languages, PHP, and JavaScript to Loominate
 * equivalents so diagnostics include the fix immediately.
 */

import { FORBIDDEN_ELEMENTS } from "./html.ts";
import { ownValue } from "./own.ts";

const LOOP = "loops are written as `each item in list { }`";
const ELSE_IF = "write `else if cond { }`";
const END = "blocks end with `}`; there is no `end` keyword";
const INCLUDE = "files cannot be included; place a component like `Name(prop=value)`";
const LET = "define a value with `let name = value`";
const OUTPUT = "output a value with `=value`";
const COMPONENT = "define a reusable part with `component Name(props) { }`";
const CASE = 'write `if value == "a" { } else if value == "b" { }`';

/** Foreign keywords with a single unambiguous replacement. */
export const FOREIGN_REPLACEMENTS: Readonly<Record<string, string>> = {
  elsif: "else if",
  elif: "else if",
  elseif: "else if",
};

/** Statement keywords from other languages mapped to their Loominate equivalents. */
export const FOREIGN_WORDS: Readonly<Record<string, string>> = {
  for: LOOP,
  foreach: LOOP,
  while: LOOP,
  elsif: ELSE_IF,
  elif: ELSE_IF,
  elseif: ELSE_IF,
  unless: "write `if not cond { }`",
  end: END,
  endif: END,
  endfor: END,
  endeach: END,
  endforeach: END,
  endunless: END,
  endwhile: END,
  endcase: END,
  include: INCLUDE,
  render: INCLUDE,
  import: INCLUDE,
  require: INCLUDE,
  extends: INCLUDE,
  assign: LET,
  capture: LET,
  const: LET,
  echo: OUTPUT,
  print: OUTPUT,
  function: COMPONENT,
  macro: COMPONENT,
  case: CASE,
  when: CASE,
};

const PLATFORM_VALUE = "have the platform pass a precomputed value";
const ESCAPED = "values are escaped automatically, so no filter is needed";
const HTML_TYPE = "a value is output as HTML only when the platform gives it the HTML type";
const EMBED = 'embed values in a string, like `"{a}{b}"`';
const COLLECT = `sorting, summing, and grouping are done by the platform; ${PLATFORM_VALUE}`;
const CALCULATE = `calculations are done by the platform; ${PLATFORM_VALUE}`;
const REGISTER = `the platform can register a filter for this, or ${PLATFORM_VALUE}`;

const STYLE = "put the CSS in a separate file and give the element a class";
const SCRIPT =
  "put the JavaScript in a separate file and mark the element with a class or a `data-` attribute";
const BY_PLATFORM = "the platform emits it (or provides a platform component for it)";

const RAW_PARSER = "it disables normal HTML parsing";

/** Default-forbidden elements and where the same functionality belongs instead. */
const FORBIDDEN_ELEMENT_HINTS: Readonly<Record<string, string>> = {
  style: STYLE,
  script: SCRIPT,
  link: `to load a stylesheet or another resource, ${BY_PLATFORM}`,
  meta: BY_PLATFORM,
  base: BY_PLATFORM,
  form: `a form sends data to the platform, so ${BY_PLATFORM}`,
  plaintext: `${RAW_PARSER}; ${BY_PLATFORM}`,
  xmp: `${RAW_PARSER}; ${BY_PLATFORM}`,
  noembed: `${RAW_PARSER}; ${BY_PLATFORM}`,
  noframes: `${RAW_PARSER}; ${BY_PLATFORM}`,
  noscript: `${RAW_PARSER}; ${BY_PLATFORM}`,
};

const ALLOW = "or have the platform allow it with the `security` option";

/** Explains why a forbidden element is rejected and where to handle it instead. */
export const forbiddenElementHint = (tag: string): string => {
  const known = ownValue(FORBIDDEN_ELEMENT_HINTS, tag);
  if (known !== undefined) return `${known}, ${ALLOW}`;
  if (FORBIDDEN_ELEMENTS.has(tag)) {
    return `it loads another document or program; ${BY_PLATFORM}, ${ALLOW}`;
  }
  return "disallowed by the platform's `security.forbiddenElements` configuration";
};

/** Explains where to move the behavior of a forbidden attribute (`style` or an `on*` event handler). */
export const forbiddenAttributeHint = (name: string): string | undefined => {
  const hint = name === "style" ? STYLE : name.startsWith("on") ? SCRIPT : undefined;
  return hint === undefined ? undefined : `${hint}, ${ALLOW}`;
};

/** Filter names from other template languages mapped to their Loominate equivalents. */
export const FOREIGN_FILTERS: Readonly<Record<string, string>> = {
  default: "write `value ?? fallback`",
  escape: ESCAPED,
  escape_once: ESCAPED,
  e: ESCAPED,
  h: ESCAPED,
  htmlspecialchars: ESCAPED,
  raw: HTML_TYPE,
  safe: HTML_TYPE,
  append: EMBED,
  prepend: EMBED,
  concat: EMBED,
  length: "use `size`",
  count: "use `size`",
  upper: "use `upcase`",
  uppercase: "use `upcase`",
  strtoupper: "use `upcase`",
  lower: "use `downcase`",
  lowercase: "use `downcase`",
  strtolower: "use `downcase`",
  trim: "use `strip`",
  limit: "use `take(count)`",
  offset: "use `skip(count)`",
  filter: "use `where(field, value)`",
  select: "use `where(field, value)`",
  format_date: "use `date(format)`",
  strftime: "use `date(format)`",
  translate: "use `t`",
  sort: COLLECT,
  sort_by: COLLECT,
  sum: COLLECT,
  map: COLLECT,
  group_by: COLLECT,
  uniq: COLLECT,
  unique: COLLECT,
  plus: CALCULATE,
  minus: CALCULATE,
  times: CALCULATE,
  divided_by: CALCULATE,
  modulo: CALCULATE,
  round: CALCULATE,
  ceil: CALCULATE,
  floor: CALCULATE,
  abs: CALCULATE,
  replace: REGISTER,
  split: REGISTER,
  remove: REGISTER,
  capitalize: REGISTER,
  strip_html: REGISTER,
  newline_to_br: REGISTER,
  nl2br: REGISTER,
  url_encode: REGISTER,
  money: REGISTER,
  currency: REGISTER,
  slugify: REGISTER,
};

/** Message for arithmetic, which templates do not have. */
export const ARITHMETIC = `arithmetic is not available in templates; ${PLATFORM_VALUE}`;

/** Message for `+`, which joins strings in other languages. */
export const PLUS = `\`+\` is not available; to join text, ${EMBED}, and for a sum, ${PLATFORM_VALUE}`;
