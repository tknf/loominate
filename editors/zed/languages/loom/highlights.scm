; Each pattern matches nodes no other pattern matches, so the result does not depend on whether
; an editor gives precedence to the first or the last matching pattern.

(comment) @comment

(string) @string
(raw_string) @string
(escape_sequence) @string.escape
(embedded_value
  "{" @punctuation.special
  "}" @punctuation.special)

(number) @number
(boolean) @boolean
(null) @constant.builtin

[
  "component"
  "depth"
  "let"
  "if"
  "then"
  "else"
  "each"
  "in"
  "and"
  "or"
  "not"
  "object"
  "array"
] @keyword

[
  "=="
  "!="
  "<"
  "<="
  ">"
  ">="
  "??"
  "|"
  "="
  ".."
] @operator

(block
  [
    "{"
    "}"
  ] @punctuation.bracket)

[
  "("
  ")"
] @punctuation.bracket

[
  ","
  ":"
  "."
] @punctuation.delimiter

; Elements, the rows and lines of the other formats, and placements of components.
((tag_name) @tag
  (#not-match? @tag "^[A-Z]")
  (#not-any-of? @tag "row" "line"))

((tag_name) @keyword
  (#any-of? @keyword "row" "line"))

((tag_name) @type
  (#match? @type "^[A-Z]"))

(component_name) @type

(class_name) @attribute

(attribute_name) @attribute

(parameter
  name: (identifier) @variable.parameter)

(named_argument
  name: (identifier) @variable.parameter)

(let
  name: (identifier) @variable)

(each
  item: (identifier) @variable)

(path
  (identifier) @variable)

(property) @property

(filter_name) @function
