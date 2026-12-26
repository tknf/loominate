/**
 * Tree-sitter grammar for Loominate templates (`.loom`).
 *
 * The grammar accepts every output format in one tree: a format decides which nodes a template
 * may write, and the checker reports the ones it may not. The grammar only names the parts of a
 * template for an editor.
 *
 * The Tree-sitter CLI defines `grammar`, `seq`, `choice`, and the other functions used here
 * when it reads this file; `tree-sitter generate` writes the parser to `src`.
 */

const PREC = {
  conditional: 1,
  or: 2,
  and: 3,
  not: 4,
  compare: 5,
  coalesce: 6,
  pipe: 7,
};

/** One or more `rule`, with commas between them. */
const commaSep1 = (rule) => seq(rule, repeat(seq(",", rule)));

export default grammar({
  name: "loom",

  word: ($) => $.identifier,

  extras: ($) => [/\s/, $.comment],

  rules: {
    template: ($) => repeat($._item),

    _item: ($) =>
      choice(
        $.component_definition,
        $.let,
        $.if,
        $.each,
        $.structure,
        $.pair,
        $.output,
        $.string,
        $.raw_string,
        $.element,
      ),

    block: ($) => seq("{", repeat($._item), "}"),

    comment: () => token(seq("//", /[^\n]*/)),

    // `component Name(prop, other = "default") depth 3 { }`
    component_definition: ($) =>
      seq(
        "component",
        field("name", alias($.identifier, $.component_name)),
        optional(field("parameters", $.parameters)),
        optional(seq("depth", field("depth", $.number))),
        field("body", $.block),
      ),

    parameters: ($) => seq("(", optional(seq(commaSep1($.parameter), optional(","))), ")"),

    parameter: ($) =>
      seq(field("name", $.identifier), optional(seq("=", field("default", $._expression)))),

    // `let name = value`, where the value is an expression, `object { }`, or `array { }`.
    let: ($) =>
      seq(
        "let",
        field("name", $.identifier),
        "=",
        field("value", choice($.structure, $._expression)),
      ),

    if: ($) =>
      seq(
        "if",
        field("condition", $._expression),
        field("consequence", $.block),
        optional(field("alternative", $.else)),
      ),

    else: ($) => seq("else", choice($.if, $.block)),

    each: ($) =>
      seq(
        "each",
        field("item", $.identifier),
        "in",
        field("list", choice($.range, $._expression)),
        field("body", $.block),
        optional(field("alternative", $.else)),
      ),

    range: ($) => seq($.number, "..", $.number),

    // `object { }` and `array { }` of the data form and of a `let` value.
    structure: ($) =>
      prec(1, seq(field("type", choice("object", "array")), field("body", $.block))),

    // `"key": value` of an object.
    pair: ($) =>
      seq(
        field("key", choice($.string, $.raw_string)),
        ":",
        field("value", choice($.output, $.string, $.raw_string, $.structure)),
      ),

    // `=expr` writes a value.
    output: ($) => seq("=", $._expression),

    // `tag.class(attr=value) { }`, `.class { }`, and the placement of a component.
    element: ($) =>
      prec.right(
        seq(
          choice(
            seq(field("name", $.tag_name), repeat($._next_class)),
            seq(".", $.class_name, repeat($._next_class)),
          ),
          optional(field("attributes", $.attributes)),
          optional(field("body", $.block)),
        ),
      ),

    tag_name: ($) => choice($.identifier, $._hyphenated_name),

    _next_class: ($) => seq(token.immediate(prec(1, ".")), $.class_name),

    class_name: () => token.immediate(/[A-Za-z_][A-Za-z0-9_-]*/),

    attributes: ($) => seq(token.immediate(prec(1, "(")), repeat(choice($.attribute, ",")), ")"),

    // `name`, `name=value`, and either one with `if condition` after it.
    attribute: ($) =>
      prec.right(
        seq(
          field("name", $.attribute_name),
          optional(seq("=", field("value", $._expression))),
          optional(seq("if", field("condition", $._expression))),
        ),
      ),

    attribute_name: ($) => choice($.identifier, $._hyphenated_name),

    _hyphenated_name: () => /[A-Za-z_][A-Za-z0-9_]*-[A-Za-z0-9_-]*/,

    _expression: ($) =>
      choice(
        $.conditional,
        $.binary,
        $.not,
        $.filter,
        $.parenthesized,
        $.path,
        $.string,
        $.raw_string,
        $.number,
        $.boolean,
        $.null,
      ),

    // `if condition then value else value`
    conditional: ($) =>
      prec.right(
        PREC.conditional,
        seq(
          "if",
          field("condition", $._expression),
          "then",
          field("consequence", $._expression),
          optional(seq("else", field("alternative", $._expression))),
        ),
      ),

    binary: ($) =>
      choice(
        prec.left(PREC.or, seq($._expression, field("operator", "or"), $._expression)),
        prec.left(PREC.and, seq($._expression, field("operator", "and"), $._expression)),
        prec.left(
          PREC.compare,
          seq(
            $._expression,
            field("operator", choice("==", "!=", "<=", ">=", "<", ">")),
            $._expression,
          ),
        ),
        prec.left(PREC.coalesce, seq($._expression, field("operator", "??"), $._expression)),
      ),

    not: ($) => prec(PREC.not, seq("not", $._expression)),

    // `value | name` and `value | name(argument, name=value)`
    filter: ($) =>
      prec.left(
        PREC.pipe,
        seq(
          field("input", $._expression),
          "|",
          field("name", alias($.identifier, $.filter_name)),
          optional(field("arguments", $.arguments)),
        ),
      ),

    arguments: ($) =>
      seq(
        token.immediate(prec(1, "(")),
        optional(commaSep1(choice($.named_argument, $._expression))),
        ")",
      ),

    named_argument: ($) => seq(field("name", $.identifier), "=", field("value", $._expression)),

    parenthesized: ($) => seq("(", $._expression, ")"),

    // `work.cover.src`
    path: ($) => seq($.identifier, repeat(seq(token.immediate(prec(1, ".")), $.property))),

    property: () => token.immediate(/[A-Za-z_][A-Za-z0-9_]*/),

    identifier: () => /[A-Za-z_][A-Za-z0-9_]*/,

    number: () => /-?[0-9]+(\.[0-9]+)?/,

    boolean: () => choice("true", "false"),

    null: () => "null",

    // `"text {value} text"`: `\"`, `\\`, and `\{` are escapes, and `{ }` embeds a value.
    string: ($) =>
      seq('"', repeat(choice($.string_content, $.escape_sequence, $.embedded_value)), '"'),

    string_content: () => choice(token.immediate(prec(1, /[^"\\{]+/)), token.immediate("\\")),

    escape_sequence: () => token.immediate(prec(2, /\\["\\{]/)),

    embedded_value: ($) => seq(token.immediate("{"), $._expression, "}"),

    // `"""text"""`: the text is taken as written.
    raw_string: () => token(seq('"""', repeat(choice(/[^"]/, /"[^"]/, /""[^"]/)), '"""')),
  },
});
