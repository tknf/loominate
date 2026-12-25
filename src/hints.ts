/**
 * Ways to write here what authors know from other template languages, PHP, and JavaScript. The
 * parser and the checker add these to their messages so an error names the fix.
 */

const LOOP = "loops are written as `each item in list { }`";
const ELSE_IF = "write `else if cond { }`";
const END = "blocks end with `}`; there is no `end` keyword";
const INCLUDE = "files cannot be included; place a component like `Name(prop=value)`";
const LET = "define a value with `let name = value`";
const OUTPUT = "output a value with `=value`";
const COMPONENT = "define a reusable part with `component Name(props) { }`";
const CASE = 'write `if value == "a" { } else if value == "b" { }`';

/** Foreign words with one certain replacement, word for word. */
export const FOREIGN_REPLACEMENTS: Readonly<Record<string, string>> = {
  elsif: "else if",
  elif: "else if",
  elseif: "else if",
};

/** Words that start a statement in other languages, with the way to write the same here. */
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

/** Filters of other template languages, with the way to get the same result here. */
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
  json: REGISTER,
  url_encode: REGISTER,
  money: REGISTER,
  currency: REGISTER,
  slugify: REGISTER,
};

/** Message for arithmetic, which templates do not have. */
export const ARITHMETIC = `arithmetic is not available in templates; ${PLATFORM_VALUE}`;

/** Message for `+`, which joins strings in other languages. */
export const PLUS = `\`+\` is not available; to join text, ${EMBED}, and for a sum, ${PLATFORM_VALUE}`;
