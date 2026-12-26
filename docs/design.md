# Loominate Design

Loominate is a template language, engine, and checker that renders views such as HTML, JSON, and CSV. It is designed for platforms where untrusted authors or AI create templates, and the platform accepts registrations and renders views.

This document defines the Loominate specification and the requirements for platforms that embed Loominate.

## Terms

| Term | Meaning |
| --- | --- |
| Platform | An application that embeds Loominate. It accepts template registrations and passes templates and data to the engine to render views. |
| View | An output rendered by the platform from a template, such as a web page, an API JSON response, or a downloadable CSV file. |
| Template author | A person or AI that creates a template, including authors whom the platform developer does not trust (such as end users of the platform). |
| Engine | A library that compiles a template into an intermediate representation (IR) and renders a string in the output format from the IR and data. |
| Output format | The definition of node syntax, escaping, and structural rules for the language a template outputs (such as HTML or JSON). |
| Checker | A library that accepts a template (and optionally a data definition) and detects errors without rendering. It uses the same parser as the engine. |
| Intermediate representation (IR) | A data structure listing rendering steps, produced by the engine from a template. |
| Data definition | A JSON Schema defining the fields and types that the platform passes to a template for each view kind. The platform assigns a version number to it. |
| Block | A brace-delimited region such as `if condition { }` or `each name in list { }`, used for conditionals and loops. |
| Expression | Syntax written where a value is output or in a block condition. |
| Platform component | A component provided by the platform that outputs a fragment when placed in a template, such as a purchase form. |
| Component | A component defined by the template author in a template or a shared source that can be placed in multiple locations. It receives values as props. |
| Common value | A value that the platform passes to all templates regardless of view kind, such as the site name or user-selected settings. |
| GUI app | An application used outside the platform editor to display checker results as a diagram. |

## Goals

The template language, engine, and checker aim to satisfy all three goals simultaneously:

- **Fast**: Minimize the time required to render a view.
- **Robust**: Erroneous or malicious templates cannot affect view safety or platform operation.
- **Visualizable**: Template authors can inspect the data definition, template structure, and error locations as a diagram.

## Problems with Existing Engines

### Uniform Escaping

Liquid, Jinja, Handlebars, and ERB treat the HTML portion of a template as raw text without parsing its structure. As a result, they do not distinguish whether a value is output in element text, a normal attribute value, or a URL attribute such as `href`. For example, outputting a value starting with `javascript:` into an `href` attribute causes XSS even with HTML escaping. Go's `html/template` and Google's Closure Templates switch escaping strategies based on the output context.

### Insufficient Author Restrictions

Liquid was designed assuming end users edit templates, yet it does not escape values unless the author explicitly writes the `escape` filter. ERB and Handlebars were designed assuming application developers write templates; if end users are allowed to write templates, the developer must separately restrict allowed syntax and accessible values. Handlebars has repeatedly suffered from vulnerabilities allowing attackers to execute arbitrary code on the server when compiling untrusted templates (e.g., CVE-2019-19919, CVE-2021-23369).

### Unbounded Complexity

Liquid and Jinja allow loops whose iteration count is controlled by a variable (Liquid's `(1..n)`, Jinja's `range(n)`). ERB executes arbitrary Ruby code. Therefore, the iteration count is unknown until rendering, and the platform cannot compute an upper bound before registration. To limit complexity, these engines measure elapsed time, operation count, or output size during rendering and abort when a limit is exceeded. For example, LiquidJS's `renderLimit` aborts based on elapsed time, so whether the same template is aborted depends on server load.

### Untyped Data

In Liquid, Jinja, and Handlebars, referencing a missing field produces an empty string. Although all three have an option to treat missing fields as errors, it is disabled by default. Without enabling it, template errors may only be discovered after a view is published. Furthermore, these engines have no mechanism to define the fields and types of data passed to a template, so renaming or changing a field type does not notify template authors and silently breaks the output.

### Business Logic in Templates

Template authors can write computation and branching logic inside templates using Liquid's `assign`/`capture` or Jinja macros. If the platform does not pass precomputed values, each template ends up implementing price formatting or availability checks differently. Reviewers then have to verify not only the layout, but also the correctness of the logic inside each template.

### Manual Review

When humans review templates, the number of reviewers must scale proportionally with the number of submissions. For example, the Shopify Theme Store relies on staff to manually review themes.

## AI-First Approach

### Reducing Verification Effort

Loominate assumes templates are primarily created by AI. AI produces templates quickly, but can introduce errors that look correct at first glance. As a result, verifying AI-generated templates takes significant effort. To reduce this effort, the template language is designed so the checker can detect as many kinds of errors as possible without rendering. The checker returns error locations and suggested fixes; AI reads the output and corrects the template.

### Automating Review

The checker verifies the following four items without rendering. Items 1 and 4 apply under the default HTML rules (see Principle 3):

1. No hardcoded URLs that load resources from external servers appear in elements or attributes.
2. All required platform components are placed.
3. Values passed by the platform are not transformed by anything other than filters.
4. All images have alternative text.

The checker also checks the bodies of unplaced components defined in the template, treating their props as unknown types. URLs passed as data are treated as platform-created values, and the checker does not inspect their destinations. Under the default HTML rules, hardcoded values in URL attributes are restricted to `http:`, `https:`, `mailto:`, and relative URLs. Attributes that load referenced resources (such as `src`) and `href` on non-link elements may only contain relative URLs that do not start with `//`. In SVG attributes such as `fill`, `url()` may only reference a same-document `#id`. When outputting a data value into these attributes, the engine also refuses to output values containing `url()` that references anything outside the same document. Before checking, the checker strips all characters with code units `<= 0x20` (spaces, tabs, newlines, etc.) and treats `\` as `/`. Item 3 is guaranteed because the language has no value-computation syntax (Principle 5). These four items do not require manual review. How items that cannot be checked statically (such as visual design quality) are reviewed is outside the scope of this document. If a platform chooses not to review those items, authors can register templates without waiting for staff approval.

### Using AI for Development

Building a language specification, conformance tests, fuzzing, LSP, and CLI all together requires substantial effort. Loominate assumes that AI-assisted development enables a small team to deliver all of them, so high-effort features like context-aware escaping and type checking are not omitted for effort reasons.

### Token-Efficient Responses

Data definitions and error responses, which AI reads repeatedly, are returned in compact, token-efficient formats. The template syntax uses a concise brace-delimited notation for nesting nodes and blocks (see "Syntax"). Storage and rendering use the intermediate representation (see Principle 10).

## Design Principles

### 1. HTML Structural Parsing

This principle and the HTML rules of Principle 3 apply when the output format is HTML. Structural rules for other output formats are defined in "Output Formats".

The engine parses a template into an HTML syntax tree (a data structure representing nested elements). Both elements and blocks are syntax tree nodes nested with braces. Therefore, constructs where element and block boundaries cross (such as conditionally outputting only an opening tag) are syntactically impossible. Templates with mismatched braces or invalid nesting are rejected by the checker and refused at registration. The engine automatically chooses the escaping strategy according to the output context (element text, normal attribute value, or URL attribute value).

In the HTML format, an element name without a hyphen must be an element of HTML, SVG, or MathML. Any other name is reported as `structure/unknown-element`, with the closest known name when one is near (``<dvi> is not an HTML element; did you mean `div`?``), or with the rule that a custom element needs a hyphen; the platform can turn this check off with `disable`. Names with a hyphen (custom elements, such as `my-card`) are accepted unless listed in `security.forbiddenElements`. Element names of other tree formats are not checked against HTML. Without this check, a misspelled element name renders as an unknown element with no error.

### 2. Data Definitions and Type Checking

The platform maintains a data definition for each view kind (product page, home page, product list JSON, etc.). When the platform accepts a template registration, the checker verifies that referenced fields exist in the data definition and that their types are valid at each usage site. When the platform changes data fields, it adds a new version of the data definition. Registered templates continue to receive data formatted for the version their author targeted, so adding a new data definition does not break existing templates.

Data definitions use JSON Schema (Draft 2020-12). Loominate does not define its own schema language or schema builder; it only specifies the supported subset of JSON Schema and how value kinds are represented. The checker rejects data definitions containing constructs outside this subset.

- Every array field must include `maxItems` to specify its upper bound (Principle 4), unless `schema/max-items` is disabled via `CheckOptions.disable`.
- Every field must include `description` for AI and template authors to read (unless `schema/description` is disabled via `CheckOptions.disable`).
- URLs use `format: "uri"`, and HTML uses `contentMediaType: "text/html"`. Only platform-sanitized HTML may be passed to HTML fields.
- Dates use `format: "date"`, and datetimes use `format: "date-time"`. The `date` filter can only be applied to these two kinds of fields.
- Nullable fields are represented with a `type` array containing `null`, or `anyOf` with `null`.
- Recursive structures of the same shape (such as category trees) are defined in `$defs` and referenced with `$ref`. References are restricted to `#/$defs/name` within the same schema. `$defs` may only appear at the top level. A schema containing `$ref` may not contain any keyword other than `description`; the `description` next to `$ref` is ignored during checking and compilation. The referenced definition must also include `description`.
- The top-level schema must not contain `$ref`. The checker validates keyword value shapes before traversing the schema and rejects malformed definitions. Schemas must be passed as plain JSON objects (prototype is `Object.prototype` or `null`). Numbers in `const` must be finite. Schema nesting depth is not limited; the checker and engine traverse schemas iteratively without recursion.
- Arrays whose elements have different fields depending on kind (such as page sections) are represented with `anyOf` of objects, where each object has a `const` field identifying its kind.
- A schema containing `anyOf` may not contain any keyword other than `description` (and `$defs` at the top level). An `anyOf` that includes itself as a member is treated as having an indeterminate type. `null` inside a member's `type` array or nested `anyOf` also makes the field nullable.

Platform developers can author data definitions with any library supporting Standard JSON Schema (`StandardJSONSchemaV1` from `@standard-schema/spec`). Calling `~standard.jsonSchema.output({ target: "draft-2020-12" })` produces a JSON Schema of the values the schema outputs, ready to pass to Loominate.

`schema` is optional in the check and compile options: `checkTemplate(source)`, `compileTemplate(source)`, and `checkShared(shared)` may be called without options. This lets a template be rendered with arbitrary data like an ordinary template engine; a platform that accepts templates from untrusted authors supplies a schema so that types and complexity bounds can be checked. Without a schema:

- A name not defined by the template (`let`, `each`, `loop`, or a prop) is read from the data, including inside a component body. (With a schema, a component sees only its props and common values.) A name missing from the data writes nothing as text (and `null` in data formats).
- Types are known only at render time, and the renderer decides behavior from the value it holds: text and attributes are escaped for their position; a URL attribute is checked against the allowed schemes at render and an unsafe URL is replaced by `about:invalid#loominate`; nothing is output as HTML (HTML output requires a schema declaring `contentMediaType: "text/html"`); an object, list, boolean, or `null` writes nothing as text; a filter given a value of another type than it works on returns the value unchanged, except `size` (which returns `0`) and `first`, `last`, and `nth` (which return `null`).
- The checker still reports syntax errors, unknown filters, unknown components, structural rules of the format, and HTML rules (`security`). It cannot report unknown fields, or nullable values and type errors (including filter argument types) on values from the data.
- `take` and `skip` treat an argument that is not a positive number as `0` (and floor fractional numbers), and `join` writes only strings and numbers, so an unchecked argument or value cannot lower the operation count or output an object.
- Repeating over a list from the data (or applying `json` or a per-item list filter other than `take` to it) has no computed bound; as when `schema/max-items` is disabled, `limit/ops` is not reported for it and the engine stops at the operation limit.
- A platform component receives the values as they are in the data.

### 3. Output Restrictions

The only values that can be output as unescaped HTML are values with the platform-sanitized HTML type (`contentMediaType: "text/html"`). The language does not include filters like `| raw` that disable escaping. Strings returned by platform components are also output unescaped, so the platform must escape values inside its components.

The rules that limit what a template can write (the HTML format rules, and `formulas` for table formats) are configured with `CheckOptions.security` (and `CompileOptions.security` when compiling directly; type `SecurityRules | false`). Each rule defaults to a setting that is safe for templates whose authors the platform does not trust; a platform that trusts its templates (for example, to write whole pages) relaxes individual rules or sets `security: false` to turn every rule off. Omitted rules keep their defaults, exported as `DEFAULT_SECURITY`.

- `forbiddenElements`: names of the elements a template cannot write (reported as `security/forbidden-element`). Default: `script`, `style`, `iframe`, `frame`, `object`, `embed`, `base`, `form`, `link`, `meta`, `frameset`, `applet`, `portal`, `fencedframe`, `plaintext`, `xmp`, `noembed`, `noframes`, and `noscript`. An empty list forbids no elements. A platform can also add names of its own.
- `forbiddenAttributes`: names of the attributes a template cannot write (reported as `security/forbidden-attribute`). A name ending in `*` forbids every attribute starting with the prefix before it. Default: `style`, `on*`, and `srcdoc`. An empty list forbids no attributes by name.
- `formulas`: boolean, default `false`. Applies to table formats (the built-in `csv` and any table format a platform registers). When `false`, a cell whose text starts with `=`, `+`, `-`, `@`, a tab, a carriage return, a line feed, or the full-width forms `＝`, `＋`, `－`, `＠` and continues after it is written after a `'`, so a spreadsheet reads it as text instead of a formula. A number is written as it is, so a negative amount stays a number, and a single character on its own (such as `-` for a missing value) is written as it is. The rule also covers text written by the template itself, because the template author is not trusted by default. When `true` (or when `security: false`), every cell is written as it is. The compiled program carries this choice, so rendering takes no option for it. The `'` becomes part of the cell for a program that reads the file, and no rule of this kind is safe for every spreadsheet application.
- `urlSchemes`: URL schemes a URL attribute accepts, without the colon (a trailing colon is tolerated). Default: `http`, `https`, and `mailto`. A URL without a scheme is always accepted. A scheme outside the list is `security/unsafe-url`; `javascript:` is `security/javascript-url` unless the list includes `javascript`. `false` disables scheme checks (static external URLs in resource attributes are still governed by `externalResources`): a URL attribute then takes any string without requiring `format: "uri"` (no `type/url-required`), and its value is output with attribute escaping only. Custom schemes that differ from the default are stored in the compiled program (`Program.schemes`) so the engine checks field values against the same schemes at render time.
- `externalResources`: default `false`. When `true`, a template can load a resource from another server (for example `img(src="https://example.com/a.png")`) and write a CSS `url()` that refers outside the document; resource attributes then follow `urlSchemes` like links.

While any attribute rule or URL scheme rule is active, an `attributeName` attribute on SVG elements such as `set` or `animate` must be a static attribute name and cannot target `attributeName`, a URL attribute (when URL schemes are limited), or a forbidden attribute; otherwise it is reported as `security/forbidden-attribute`.

Text inside `script` and `style` (when the rules allow those elements) is output as written, without HTML escaping, because the browser reads it as JavaScript or CSS rather than HTML. In `script`, only text, `=value | json`, `if`, and `each` may appear inside; `style` takes no value. Anything else (another value such as `=value` or `"{value}"`, `let`, an element, or a component) is reported as `structure/raw-text`, and the message says to pass the value through an attribute such as `data-id=id`. Inside `script`, `=value | json` is written without HTML escaping, and `<`, `>`, `&`, U+2028, and U+2029 are written as `\u` escapes, which mean the same inside a JSON string, so the text cannot end the element or start a comment. This is how a template writes JSON-LD: `script(type="application/ld+json") { =listing | json }`. Text containing `</script` (any case) or `<!--` in `script`, or `</style` (any case) in `style`, is also reported as `structure/raw-text`. In a `"..."` string, `{` is written `\{` (a raw string `"""..."""` needs no escape).

Escaping, type checking, null checks, and the complexity limits apply regardless of `security`. `security: false` does not add a way to output a string as unescaped HTML; that still requires a field with `contentMediaType: "text/html"`.

`CheckOptions.disable` accepts a list of diagnostic codes to turn off, restricted to `a11y/img-alt`, `structure/unknown-element`, `schema/description`, and `schema/max-items` (type `OptionalRule`). Other rules cannot be turned off, because type checking, escaping, or the complexity bound depends on them.

When `schema/max-items` is disabled, a list in the data definition may omit `maxItems`. A template that goes through such a list has no bound the checker can compute: its `maxOps` is `Infinity` (written as `null` in JSON), `limit/ops` is not reported for it, and the engine stops rendering at the operation limit (`RenderLimitError`). Passing such a list through `take(n)` restores the bound `n`: `take` counts only the items it keeps, both in the bound and at render. Without `schema/max-items`, an over-long view is found when it renders rather than when the template is registered.

### 4. Static Complexity Bounds

With a data definition and the default rules, all loop counts and recursion depths have statically known upper bounds at registration time (when `schema/max-items` is disabled or no data definition is passed, lists without `maxItems` have no static bound and rely on the render-time operation limit; see Principles 2 and 3).

- An `each` block may only iterate over lists (data fields, list props, arrays built with `let`, or filtered lists derived from them, whose maximum length comes from `maxItems` under the default rules) or ranges with literal integer bounds such as `1..5`. Ranges with data-dependent bounds (such as Liquid's `(1..n)`) are excluded.
- Only direct self-recursion of a component is allowed. A recursive component must declare a maximum depth in its definition, at most 32. When that depth is reached, the engine stops emitting deeper invocations. Mutual recursion across components or templates is excluded.

When the platform accepts a template registration, the checker computes an upper bound on rendering operations from the number of structural nodes, list `maxItems` bounds, range lengths, and component recursion depth limits. For lists passed through shrinking filters (such as `take`), the filter's output length bound is used. The platform rejects templates whose computed bound exceeds the allowed limit. The engine also counts operations during rendering and aborts if the limit is exceeded. Because the operation count does not depend on server load, it is identical for the same template and data every time.

Output size cannot be computed at registration time because string fields have no length bound. The engine counts emitted UTF-16 code units during rendering and aborts if the output length limit is exceeded.

Loominate provides the following default limits, which the platform can override. Defaults are chosen with ample headroom for typical views. Structural nodes are output-format structural nodes (such as HTML elements or JSON `object` nodes) and component invocations. Building values in a `let` declaration counts toward the operation limit; nesting inside a `let` value counts toward the nesting depth limit, and its `object` and `array` nodes count toward the structural node limit. Nesting depth and node count are measured on the template's written structure, excluding expansion from recursion. An `else if` branch is counted at the same nesting level as its `if`; `else { if ... }` counts as one level deeper. Component bodies are counted inside their definitions. Nesting of component invocations also counts toward the nesting depth limit. The checker counts structural nodes and the operation bound as if content passed to a component were expanded at every `=slot`, without expanding the syntax tree, so content that doubles at each level of nested components is refused by `limit/nodes` or `limit/ops` at check time. The checker and engine inspect and compile each component body per distinct combination of prop types. Because the number of combinations can grow exponentially with nested invocations, the total count of body nodes, attributes, expression values/operators/filters, and props across all type combinations is also bounded by the operation limit. Recursive output is bounded by the operation limit.

The parser, checker, and engine traverse syntax trees recursively. To bound stack consumption, the parser accepts at most 256 levels of nesting and `else if` chains (counting each `else if` branch as one additional level) and at most 256 values, `not` operators, and filters in a single expression. This limit is well above the configurable limits and cannot be changed by the platform.

| Limit | Default | When checked |
| --- | --- | --- |
| Operations | 100,000 | Registration (checker bound) and render |
| Structural node and block nesting depth | 32 | Registration |
| Structural node count in template | 2,000 | Registration |
| Output length (UTF-16 code units) | 2,000,000 | Render |

### 5. Separating Computation from Presentation

Business values (such as prices), URLs, and legally required disclosures are computed or created by the platform and passed to the template as data. Outputs tied to platform behavior, such as forms with action targets or hidden fields, are emitted by platform components. Template authors only specify where and how those values and platform components are placed.

### 6. Error Format

For each error, the checker returns a code identifying the error kind, a location in the template, and a suggested fix. A diagnostic also has two optional fields:

- `fix`: `{ start, end, text }`, where the text of the source from offset `start` to offset `end` (counting UTF-16 code units in the source the diagnostic is in) becomes `text`. It is present only when the problem has exactly one certain correction.
- `suggestion`: `{ loc, length, text }`, where `length` UTF-16 code units starting at `loc` may become `text`. It is a guess at what the author meant (such as the closest known name for unknown filters, names, fields, message keys, placeholders, elements, and components). Tools offer it for the author to choose and never apply it on their own; a word of another language (such as `length`) gets a message but no suggestion.

The same information is also emitted as JSON. The platform editor, CLI, MCP server, LSP, GUI app (see "Checker Tools"), and platform registration handler all use the same checker.

### 7. Deterministic Output

The engine always produces the same output from the same template and data. The language provides no way to access the current time or random numbers inside a template. If a view needs the current time, the platform passes it as data. The engine does not read a locale either: for messages with a form for each count, the platform may pass `context.plural` (a function from a count to a form name, which must return the same form for the same count) next to `context.messages`, so output does not depend on the runtime's locale data. Because output is deterministic, changes can be verified by rendering before and after with fixed data (and taking screenshots for HTML) and comparing the diff.

### 8. Minimal Syntax

The language keeps the number of syntax constructs small and provides one way to write each operation. Having a single canonical form keeps AI-generated templates consistent and reduces the surface area the checker must analyze.

### 9. Suggesting Alternatives

Anything a template author needs to render should be expressible directly in the language or via a supported alternative. When a template uses a construct excluded by Principles 2–8, the checker returns an alternative that achieves the same result alongside the error. For example, for a range with a data-dependent bound, it suggests having the platform pass a list; for arithmetic, sorting, summing, or grouping, it suggests passing a precomputed value or using a built-in filter; for a conditional component prop, it suggests `prop=(if cond then a else b)`. Error messages for language constructs include the corrected way to write the code. For constructs forbidden by Principle 3 (`<script>` elements, event handler attributes, etc.), it does not suggest an in-template workaround and instead points to a platform component or separate CSS/JavaScript files; for `security/forbidden-element` and `security/forbidden-attribute` (for `style` and `on*`), the message also notes that the platform can allow it with the `security` option. An element forbidden only by the platform's own list says that the platform does not allow it.

Styling and interactivity are handled by CSS and JavaScript and are out of scope for the language. For HTML output, templates emit structure and values, using classes and attributes to connect to CSS and JavaScript supplied by the platform or template author.

When a template uses syntax of another template language, PHP, or JavaScript, the parser and checker report it with the Loominate equivalent so authors and AI get the fix in the first error. Statement-level cases report `syntax/foreign` (a standalone closing keyword such as `end` or `endif` in HTML reports `structure/unknown-element` with the same hint):

| Written | Hint |
| --- | --- |
| `for` / `foreach` / `while` | `each item in list { }` |
| `elsif` / `elif` / `elseif` | `else if cond { }` |
| `unless` | `if not cond { }` |
| `end` / `endif` / ... | blocks end with `}` |
| `include` / `render` / `import` | place a component |
| `assign` / `capture` / `const` | `let name = value` |
| `echo` / `print` / `{{ value }}` | `=value` |
| `{% if %}` | `if cond { }` |
| `<div>` | write the element without angle brackets |
| `<!-- -->` / `/* */` | `// ...` |
| `$name` | write the name without `$` |

In expressions, `&&`, `||`, and `!` suggest `and`, `or`, and `not`; `===` and `!==` suggest `==` and `!=`; `a ? b : c` suggests `if a then b else c`; `+` suggests embedding values in a string (or passing a precomputed value for a sum); and other arithmetic suggests passing a precomputed value from the platform. Unknown filters from other languages name their equivalent (`default` → `??`, `escape`/`e`/`h` → values are escaped automatically, `length`/`count` → `size`, `upper` → `upcase`, `lower` → `downcase`, `trim` → `strip`, `limit` → `take(count)`, `offset` → `skip(count)`, `filter` → `where(field, value)`, `append`/`prepend`/`concat` → embed values in a string). Accessing `.length` on a list or string names the `size` filter.

Problems that have a single certain correction carry a `fix` field: `&&` and `||` (`and`, `or`), `!value` (`not value`), `===` and `!==` (`==`, `!=`), a single `=` in an `if` condition (`==`), `$name` (`name`), a quoted attribute value that is only one embedded value such as `title="{title}"` (`title=title`; an inline `if` is wrapped in parentheses), `elsif` / `elif` / `elseif` (`else if`), a one-line `<!-- ... -->` or `/* ... */` comment with nothing after it on the line (`// ...`), `{{ name }}` holding only a name (`=name`), `list[0]` when the index is a literal non-negative integer not followed by `.` or `[` (`list | nth(1)`), a single-line single-quoted string `'text'` when the text contains no `"`, `\`, or `{` (`"text"`), and a data-form entry whose value starts with `{` (`syntax/entry`, inserting `object `). Problems with more than one possible reading have no `fix`; examples include `unless`, `{{ a | date: "%Y" }}`, `a ? b : c`, `list[0].field` (which names `let item = list | nth(1)`), and arithmetic. A `{ }` block without a name before it is reported once as `syntax/item`, stating that a block needs a name like `div { }`, a value is output with `=value`, and text with `"text"`. A "did you mean" suggestion for an unknown name is a guess, so it is carried in `suggestion`, not `fix`. The `loc` of an unknown filter diagnostic points at the filter's name.

### 10. Fast Rendering

When the platform accepts a template registration, the engine compiles the template into an intermediate representation (IR) and stores it. During compilation, consecutive static outputs containing no values, blocks, or components are concatenated into single strings, and each value's escaping strategy is resolved from its output context. During rendering, the template is not re-parsed; the engine executes the IR directly, checking operation counts while evaluating expressions, controlling branches and loops, and concatenating prebuilt strings with emitted values.

The rendering speed targets are:

- On the three benchmark pages, render at least 5x faster than LiquidJS on both Node.js and local workerd.
- On local workerd, render a 50-item list page within 50 microseconds.

The benchmark is in `bench/`; run `vp run bench`.

Cloudflare Workers does not allow generating code from strings via `eval` or `new Function`. Therefore, compiling a template to JavaScript source code at registration time would not be executable in Workers. The engine executes the IR directly. Platforms may cache loaded IR in isolate memory with an item or byte limit so repeated renders on the same isolate avoid reloading it.

## Language Specification

### Syntax

Templates represent nesting by wrapping the children of structural nodes and blocks in `{` and `}`. Node syntax varies by output format; this section describes HTML (see "Output Formats" for others). An element is written as `element.class(attr=expr attr="value")`; omitting the element name defaults to `div`. Attribute lists inside `( )` may span multiple lines, and expressions inside parentheses may also span multiple lines. Strings are wrapped in `"`, and value output is written as `=expr`. A quoted attribute value or quoted component prop followed by a filter is an expression (for example `a(title="nav.home" | t) { ... }` and `Note(text="greeting" | t(name=user.name))`); a plain quoted value without a filter or embedded values stays static text. In every `"..."` string (text nodes, quoted attribute values, string literals in expressions, and data-form keys and strings), `\"` stands for `"`, `\\` stands for `\`, and `\{` stands for `{`; any other backslash is kept as written. Conditionals use `if cond { } else if cond { } else { }`, and loops use `each name in list { } else { }`. The `else` branch of `each` runs when the list is empty. Replacing the list with a literal integer range such as `1..5` iterates over each integer in the range. Components are defined at the top level as `component Name(props, ...) { }` and placed as `Name(prop=expr)`. The props of a definition may span lines. A self-recursive component declares its depth limit as `component Name(props, ...) depth maxDepth { }` (Principle 4).

`"""text"""` is a raw string. Its text is taken as written: there are no escapes and no embedded values, so `{`, `\`, and `"` are ordinary text, and it ends at the next `"""`. Because CSS and JavaScript use braces, a raw string writes them without `\{`. As a text node it may span lines, and the lines are kept as written; in an expression it cannot span lines, like other strings there. It is a string everywhere a string is allowed and is escaped for its position like any other text. In `style` and `script`, text that would end the element or start a comment (`</script`, `</style`, `<!--`) is still reported as `structure/raw-text`. An unclosed raw string is reported, and the formatter leaves the lines inside a raw string as written.

```text
style {
  """
  body { margin: 0 }
  """
}
```

A prop may have a default value:

```text
component Badge(label, tone = "plain", count = 0, open = false, note = null) {
  span(class=tone) { =label }
}
```

- A default is a literal: a string without embedded values, a number, `true`, `false`, or `null`. Anything else is reported as `syntax/default`.
- A placement may leave out a prop that has a default; the prop then has the default value. A prop without a default is required (`component/missing-prop`). A prop with a default may come before a prop without one.
- The body is checked with the type of the default when the prop is left out.
- A `null` default makes a prop optional: inside the body, `if note { ... }` guards its use, and when the prop is left out that branch is never taken.

A placement may pass content in braces: `Card(title=work.title) { p { =work.summary } }`. A component without props takes content without parentheses: `Panel { p { "text" } }`. The component body writes `=slot` where the content goes. HTML has a `slot` element, so the content is written as a value output rather than as an element name.

```text
component Card(title) {
  section.card {
    h2 { =title }
    =slot
  }
}
```

- `=slot` may be written more than once (the content is output each time) and inside `if` and `each`. A placement without content outputs nothing at `=slot`.
- Content may place components, which may take content of their own, and a component may pass its content on to another component by writing `=slot` inside that placement.
- There is one content per placement; there are no named slots. Other values are passed as props.
- `slot` is only the content: it cannot be used as a value in an expression (`component/slot-use`), and it cannot be the name of a prop (`component/reserved-prop`). Outside a component body, `slot` is an ordinary name.
- Passing content to a component whose body has no `=slot` is reported as `component/no-slot`. A platform component cannot take content (`component/children`).
- A recursive component (one with a `depth` limit) cannot write `=slot` (`component/recursive-slot`); the message suggests wrapping it in another component that takes the content.
- Content is available only in formats of the element tree base shape (such as HTML). In the other base shapes, values are passed via props and `let` (`component/slot-form`).

```text
ul.works {
  each work in works {
    li {
      a(href=work.url) {
        if work.cover {
          img(src=work.cover.src alt=work.cover.alt)
        }
        h2 { =work.title }
      }
      PurchaseForm(work=work.id)
    }
  }
}
```

Reasons for choosing this notation:

- Without closing tags, it uses fewer tokens than HTML-like syntax (roughly 80% of the tokens for AI output).
- Explicit closing braces let the checker detect mismatched nesting. With indentation-based syntax, a single wrong indent silently produces a valid but unintended tree that the checker cannot catch.
- In HTML-like syntax, AI frequently wraps attribute expressions in quotes and accidentally outputs them as literal strings. This notation avoids that mistake.

Template files use the `.loom` extension.

`//` starts a line comment that runs to the end of the line. Comments are not output. A comment may stand on its own line, after a node or an opening brace, between attributes inside `( )`, inside a parenthesized expression, or after a condition, a list, or a `let`. `//` inside a string is text, a single `/` does not start a comment, and there are no block comments.

```text
// heading
h1 { =title } // the title
```

In every `"..."` string (text nodes, quoted attribute values, string literals in expressions, and data-form strings), `{expr}` embeds the value of an expression. The embedded expression may use filters, `??`, and an inline `if` (for example `"{title | upcase}: {note ?? "none"}"` or `class="box {if open then "is-open" else "is-closed"}"`), and spaces inside the braces are allowed. A `}` outside an embedded value is text. Each embedded value is escaped for its position like a value output.

```text
li(id="tag-{count}" data-label="{title} ({count})")
p { "Total: {count} items in {title}" }
div(x-data="\{ open: false }")
```

- Only non-null strings and numbers can be embedded. Other types are reported as `type/embed` (an HTML-typed value must be output with `=value`); a nullable value is reported as `type/nullable` and needs a guard or `{value ?? "..."}`.
- A quoted attribute value that is only one embedded value, such as `title="{title}"`, is reported as `syntax/quoted-expression` with the fix `title=title` (Principle 8).
- A malformed embedded value (such as `"{ open: false }"`, `"{}"`, or an unclosed `{`) is reported as `syntax/embed`, and the message names `\{`.
- A string inside an embedded value cannot embed another value. Data-form keys and filter arguments cannot embed values (keys report `syntax/embed`; a literal brace in a key is written `\{`).
- In URL attributes, a string with embedded values is accepted only when it starts with `#` (such as `href="#tag-{count}"`), because a leading `#` cannot change the scheme or destination document. Any other string with embedded values in a URL attribute is reported as `type/url-required`; such URLs come from data fields with `format: "uri"`. A `let` string that starts with `#` and embeds values has the URL type. For URL list attributes (such as `srcset`), the joined value is checked when rendering, and an invalid value is replaced by `about:invalid#loominate`.
- The length of the joined string counts toward the output length limit, and rendering stops when it is exceeded.

Any attribute of an element may be followed by `if cond`; the attribute is written only when the condition is true. The condition narrows nothing outside the attribute. Component props cannot be conditional, because a component needs every prop; the checker reports `component/conditional-prop` and suggests `prop=(if cond then a else b)`.

```text
a(href=item.url class="is-active" if item.current aria-current="page" if item.current)
button(disabled if work.soldOut)
```

`class` may be written several times on one element, including together with the `.name` shorthand. Values are joined with single spaces in written order; omitted parts (false conditions, `null` values, and empty strings) are skipped, and if no part remains the attribute is not written. Writing any other attribute twice is still an error.

```text
li.item(class=(if item.current then "is-active" else "is-inactive"))
```

`let name = value` defines a named value in any output format. The value is an expression, `object { }`, or `array { }`. Inside `object { }` and `array { }`, the syntax is the same as the data form (members `"key": value`, values `=expr` and strings, nested `object { }` and `array { }`, `if`, `each`, and `let`), except that `=expr` may have any type, including objects and lists, so existing lists can be filtered and reshaped without new concepts.

```text
let featured = array { each w in works { if w.featured { =w } } }
let links = array { each w in works { object { "title": =w.title "url": =w.url } } }
let titles = array { each w in works { =w.title } }
let menu = array {
  object { "label": "Home" "url": "/" }
  object { "label": "Books" "url": "/books" }
}
```

- Elements (`syntax/item`) and component placements (`let/context`) cannot be written inside a `let` value.
- A `let` name is visible to the nodes after the `let` in the same block and to their descendants. A top-level `let` is visible to the rest of the template, but not inside component bodies (see "Component Scope").
- A `let` name cannot repeat a name already visible (data fields, props, common values, `each` items, `loop`, or other `let` names); the checker reports `let/duplicate`.
- A `let` cannot refer to itself or to later names, because they are not in scope yet. There is no recursion, so evaluation always ends. The value is computed once when the `let` is reached and cannot be reassigned, keeping output deterministic.
- Types are inferred from the value. In an object, a member written in only some `if` branches is nullable. All items of an array must have the same type (`let/item-type`). When items or branches have strings with different formats, the merged type has no format.
- The maximum item count of a built array is computed from its structure: each written item counts 1, an `if` counts the larger branch, and an `each` counts the list's maximum length times its body. Therefore `each` over a built list has a known bound (Principle 4).
- Sorting, summing, and grouping remain the platform's job (Principle 5); the checker's messages point to passing precomputed values.

### Expressions

Expressions may only contain value references (data fields, props, common values, and engine-provided values), literals, comparisons, logical operators, and filters provided by the language. Each filter has fixed input and output types. The language has no syntax for defining functions or calling arbitrary functions (Principles 4, 5, and 8), and no arithmetic operators. Business calculations are performed by the platform (Principle 5).

- A string literal written in an expression, a `let` value (including inside `object { }` and `array { }`), a quoted component prop, or a prop default that is a relative URL (no scheme and not starting with `//`) has the type of a URL, so it can be used in URL attributes. Absolute URLs in these positions must come from data fields with `format: "uri"`.
- Comparisons are `==`, `!=`, `<`, `<=`, `>`, `>=`; logical operators are `and`, `or`, `not`. Ordering comparisons are only allowed between numbers.
- `value ?? fallback` returns `fallback` when `value` is `null`. If `fallback` is non-nullable, the result is non-nullable. `??` is only allowed on strings, numbers, and booleans; use `if` to branch on lists and objects. Chaining `a ?? b ?? c` returns the first non-null value from left to right. Each operand must match the output context type. In text bodies, each operand is escaped according to its own type and evaluated only once. Outside text bodies, all operands must share the same type and HTML flag; when operands have the same kind but different formats (for example a URL and an ordinary string), the result is a string without a format, and using it in a URL attribute is reported as `type/url-required`.
- Filters are written as `value | name` or `value | name(literal, ...)` and apply left to right when chained. A filter's argument list may span lines. Filter arguments must be literals, except for `t`, which takes named expressions (see below).
- An inline conditional expression is written as `if cond then a else if cond2 then b else c`, with any number of `else if` branches. The `else` branch is optional; when every condition is false and there is no `else`, the value is `null`. The value after `then` cannot itself be an unparenthesized inline `if` (write `then (if ...)`). Facts learned from a condition apply to its `then` value exactly as in `if` blocks (so `if work.price then work.price else "Free"` is valid for a nullable `work.price`). `if`, `then`, and `else` are keywords inside expressions. When the whole `=expr` of a value output is an inline conditional, each branch is checked and output as its own value output, so branches may mix strings, numbers, and HTML values; a missing `else` outputs nothing (in the data form it outputs `null`, and in the table form an empty cell). Everywhere else (attributes, props, `let`, filter inputs, and `??` operands), all non-null branches must have the same type and the same HTML flag; otherwise the checker reports `type/conditional-kind` or `type/conditional-html`. When the branches have the same kind but different formats (for example a URL and an ordinary string), the result is a string without a format; it is not an error by itself, and using that result in a URL attribute is reported as `type/url-required`.

```text
span.stock { =if work.stock == 0 then "Sold out" else if work.stock < 5 then "Few left" else "In stock" }
p(class=(
  if work.stock == 0 then "is-sold-out"
  else if work.stock < 5 then "is-few"
  else "is-available"
)) { ... }
```

Built-in filters:

| Input type | Filters |
| --- | --- |
| String | `upcase`, `downcase`, `strip`, `truncate(length)`, `size` |
| List | `size`, `first`, `last`, `nth(position)`, `take(count)`, `skip(count)`, `reverse`, `where(field, value)`, `join(separator)` |
| Date / datetime | `date(format)` |
| Number | `number` |
| Message key string literal | `t`, `t(name=expr, ...)` |
| Any (except unions of objects and recursive types) | `json` |

`nth(position)` takes the item of a list at a 1-based position (a literal whole number from 1); a position outside the list gives `null`. `date` formats ISO 8601 dates and datetimes in the platform-specified time zone. `where` keeps elements whose specified field equals the given literal (string, number, or boolean). `join` only accepts lists of non-nullable strings or numbers. The engine computes the resulting string length before allocating and aborts rendering if it exceeds the output length limit. `t` replaces a message key string literal with the localized string supplied by the platform. A message (`Message`) is a text string, or an object of forms (`PluralMessage`) for a message that depends on a count, with form names `zero`, `one`, `two`, `few`, `many`, and `other`. `other` is required: it is the text of every count without a form of its own. The value named `count` chooses the form. Without a rule from the platform, `0` is `zero`, `1` is `one`, and every other count is `other`; a form the message does not have falls back to `other`. A platform passes `context.plural` (a function from a count to a form name) in the render options, next to `context.messages`, to name the form by the rules of its language; the function must give the same form for the same count, because the engine does not read a locale (Principle 7). The form is chosen at render time, so the compiled program is the same for a text message and a message with forms, and the messages passed when rendering may have other forms than the ones checked. A message may contain placeholders written as a name in braces (for example `"{count} items for {name}"`), where a name is letters, digits, and `_`, not starting with a digit. Values are passed by name (`="cart.items" | t(count=cart.count, name=user.name)`), and `t` without values is written without parentheses (`="nav.home" | t`). Each value is any expression whose type is a non-nullable string or number (not HTML); a nullable value needs a fallback (`name=user.name ?? "guest"`) or an enclosing null check (`type/nullable`), and a wrong type is `filter/type`. `t` is the only filter that takes values by name (passing a named value to another filter is reported as `filter/argument`, as is passing the same name to `t` twice or applying `t` to a non-literal key); passing a value to `t` without a name is an error whose message shows the named form. The result is a string and is escaped as a whole where it is output, so a message and its values cannot inject markup. At render time, each `{name}` that has a value is replaced by it; unused values are ignored (allowing another language to leave out a placeholder), a placeholder without a value stays as written (allowing another language to add one), a value is never scanned for placeholders, `"key" | t` without values (or without a numeric `count`) on a message with forms outputs the `other` form, a message with forms that has neither the chosen form nor `other` renders as its key, and a key with no message is output as the key. The engine computes the length of the filled message before building it and stops rendering if it exceeds the output length limit. When `CheckOptions.messages` is given (an object of messages by key in any one language, type `Messages`), its keys are known to `t` (an unknown key is `filter/unknown-message` with the closest key), a message with forms needs `count` even when no form shows `{count}` (`filter/missing-placeholder`), its `count` must be a number (`filter/type`), a message with forms but without `other` is `filter/message-form`, a value (other than `count` for a message with forms) that no form shows is `filter/unknown-placeholder` (with the closest name), and a placeholder of any form without a value is `filter/missing-placeholder` (showing how to pass it). A key known only through `messageKeys` has no placeholder check; with neither option, keys and placeholders are not checked, though value types are. `value | json` writes a value as JSON text and takes no arguments. A nullable input is allowed, and `null` is written as `null`. With a data definition, the value is written according to its declared shape: only the declared fields of an object are written, in declaration order; an unset field is omitted; a `null` field is `null`; and a value whose shape does not match its definition (a non-list for a list, a non-object for an object, or a non-scalar or non-finite number for a scalar) is `null`. Because undeclared fields are never written, data the platform did not declare cannot leak into a page. Types that `json` cannot write—an object of several kinds (a union of objects), a type that contains values of its own type, or a type nested deeper than 64 levels—are reported as `filter/type`, with a message suggesting building the value with `let` (such as `let item = object { "name": =work.title }`). The result is a string and is escaped for its position (as text in a body, as an attribute value in an attribute), except inside `script` where `=value | json` uses `\u` escapes for `<`, `>`, `&`, U+2028, and U+2029 (see Principle 3). Each value written counts as one operation; the bound comes from the type (for a list, 1 plus `maxItems` times the size of an item), and the resulting text counts toward the output length limit. Without a data definition, `json` writes the value by what it holds: every item of a list and every field of an object in data order; strings, finite numbers, and booleans as they are; anything else as `null`; undefined fields omitted; and objects and lists nested deeper than 64 levels written as `null`.

Platforms may register custom filters with explicit input, argument, and output types. Custom filters must be pure and deterministic (Principle 7).

Values needed for display inside loops are provided by the engine via `loop`, which has `index` (1-based), `index0` (0-based), `first`, `last`, and `length`. `loop` refers to the innermost `each` block. It can only be used for field access and cannot be passed directly as a condition or prop value.

### Null Handling

A nullable field may only be referenced inside an `if` block or inline conditional branch that checks it is non-null. Outside such a guard, it may only be used with `??` supplying a fallback, or directly as an attribute value. Any other reference is reported as an error by the checker (Principle 2). The same rule applies to results of filters that may return `null`, such as `first`. In a value position of the data form (for example, a JSON member value or array item), a nullable field may be output without a guard; a `null` value is output as the format's null (`null` in JSON), because the data form has a null value and does not produce broken output, whereas in HTML body text, CSV cells, and text lines a `null` would silently produce an empty string. Objects and arrays still cannot be output as a single value.

When an attribute value is `null` at render time, the attribute is not written. Therefore, a nullable value is allowed directly as an attribute value (including URL attributes) without a guard, because an absent attribute is valid HTML. Accessing a property of a nullable object still requires a guard. In body text, a nullable value is still an error. Props of platform components still accept only non-null strings and numbers, because the platform renders them.

Booleans are allowed as attribute values (not in URL attributes). In HTML, for the boolean attributes defined by the HTML Standard (`allowfullscreen`, `alpha`, `async`, `autofocus`, `autoplay`, `checked`, `controls`, `customelementregistry`, `default`, `defer`, `disabled`, `formnovalidate`, `headingreset`, `inert`, `ismap`, `itemscope`, `loop`, `multiple`, `muted`, `nomodule`, `novalidate`, `open`, `playsinline`, `readonly`, `required`, `reversed`, `selected`, `shadowrootclonable`, `shadowrootcustomelementregistry`, `shadowrootdelegatesfocus`, `shadowrootserializable`, `switch`) and for `hidden`, `true` writes the attribute without a value and `false` omits it. `hidden` is included because `hidden="false"` would still hide the element. For every other attribute (such as `aria-expanded` or `data-*`), a boolean is written as `"true"` or `"false"`. In tree formats other than HTML, booleans are always written as `"true"` or `"false"`.

### Discriminated Union Field Access

When a field is an `anyOf` of objects, only fields present in every member with the same type may be accessed directly. Fields belonging to only some members may only be accessed inside a guard checking the `const` discriminator field, such as `if b.type == "hero" { }`. Accessing them outside such a guard is reported as an error by the checker (Principle 2). The engine narrows the type using the same rule and derives escaping strategies and complexity bounds from the narrowed type.

### Component Scope

A component is defined in the template that places it or in a shared source. The check and compile options take `shared`, an object mapping source names to source text (`SharedSources`). A shared source can only define components at its top level; anything else is reported as `shared/top-level`. A component name can be defined only once across the template and all shared sources (`component/duplicate`). Only the shared components a template reaches (placed directly or through another component) are checked with the types of the props they are placed with, compiled into the template's program, and counted toward the template's limits; unreached shared components are neither checked for that template nor counted. A diagnostic inside a shared source carries the name of the source in `loc.file`, while the syntax tree in the check result is that of the template alone. `checkShared(shared, options)` checks shared sources on their own (their syntax and every component with unknown prop types); required components of a view are not required of the shared sources. Because the compiled program contains the shared components, rendering needs no shared sources; when a shared source changes, the platform recompiles the templates that use it.

With a data definition, a component can only access its own props and common values; a top-level `let` is not visible inside component bodies. (Without a data definition, a name not defined in the component is read from the data; see Principle 2.) Content passed to a component belongs to the place where it is written: it sees the names visible there (data fields, `let` names, `each` items, `loop`, and any enclosing component's props) and checks made around the placement (such as null checks) hold inside it, while it does not see the props of the component it is passed to. Therefore, a component produces output that depends only on its props, common values, and the content it is given (Principle 7). When a recursive component is invoked with different prop types in multiple locations, the engine compiles a separate IR for each prop type combination.

## Output Formats

Expressions, blocks, components, and operation limits are shared across all output formats. An output format defines three things:

- **Structural nodes**: how nesting is written for that format
- **Context escaping**: the value output positions, escaping strategy, and allowed value types for each position
- **Structural rules**: rules and prohibitions verified by the checker at registration time

### Base Shapes

Every output format is built from one of four base shapes. Because the base shape defines the structural nodes, the checker and complexity bound calculation are shared across all formats. Loominate includes a built-in format for each base shape.

| Base shape | Structural nodes | Built-in format |
| --- | --- | --- |
| Element tree | `element(attr=expr) { }` | HTML |
| Data | `object { }`, `array { }`, `"key": value` (where `value` is `=expr`, `"string"`, `object { }`, or `array { }`) | JSON |
| Table | `row { }` (each value inside a row is a cell) | CSV |
| Text | `line { }` (each node is one line) | Text |

```text
object {
  "title": =page.title
  "works": array { each w in works { object { "id": =w.id "title": =w.title } } }
}
```

- **HTML**: An `html` element is output with `<!DOCTYPE html>` before it. A template without an `html` element outputs a fragment with no doctype.
- **JSON**: The engine emits `,` separators and quotes, so the output is always valid JSON. Values are serialized according to their schema type (string, number, boolean, null).
- **CSV**: The checker verifies that every row has the same number of cells across all `if` branches. To keep cell counts constant, `each` is not allowed inside `row { }`. A component that places itself (recursion) cannot output cells, because its number of cells would depend on the data; the checker reports `structure/cell-count`. Every cell is quoted according to RFC 4180. By default (`security.formulas: false`), a cell whose text starts with a spreadsheet formula character (`=`, `+`, `-`, `@`, tab, CR, LF, `＝`, `＋`, `－`, `＠`) and continues after it is prefixed with `'`; numbers and single characters stand as written (see Principle 3).
- **Text**: Lines are represented by `line { }`, so there is no whitespace or newline control syntax. Values are not escaped, but any line break (`CR`, `LF`, or `CRLF`) inside a value is replaced with a single space to keep each node on one line.

### Registering Formats

Platforms may register custom output formats in addition to the built-in ones. Registration specifies a name, base shape, context escaping functions, allowed names (such as element names), and additional rules. Platforms cannot add new structural node kinds. A platform format cannot use the name of a built-in format (`html`, `json`, `csv`, `text`); the built-in format takes precedence and the checker reports `format/builtin-name`. (The HTML format rules are configured with `CheckOptions.security`, not by replacing the format.) In tree formats other than HTML (such as XML), every attribute is output with a value: an attribute written without a value, such as `lang`, is output as `lang=""`, because XML requires attribute values; in HTML, such an attribute is output without a value. Escaping functions must be pure and deterministic (Principle 7). Because functions cannot be serialized into IR, the IR stores only the format name and output context; at render time, the engine looks up the registered function by name. For example, an XML sitemap can be built from Element tree, YAML from Data, TSV from Table, and Markdown from Text.

### Specifying a Format

The platform specifies the output format alongside the data definition for each view kind. Templates do not declare their output format. Template files always use the `.loom` extension regardless of format.

## Runtime Environment

The engine and checker are JavaScript libraries targeting Cloudflare Workers. They do not depend on `eval`, `new Function`, persistent filesystems, or Node.js-specific APIs. The CLI and LSP run on Node.js and call the same engine and checker.

## Template Storage and Rendering Flow

```mermaid
flowchart LR
  subgraph build[Platform build]
    A[Author data definitions with a Standard JSON Schema library] --> B[Data definition JSON Schema]
  end
  C[Platform editor] -->|save| E
  subgraph save[Save in production Worker]
    E[Checker] -->|no errors| F[Compile to IR with engine]
    F --> G[Store template source and IR]
  end
  E -->|errors| C
  B --> E
  subgraph view[Render in production Worker]
    H[Load stored IR] --> I[Render view]
  end
  G -.-> H
```

Only platform developers author data definitions. Template authors only read them.

When a template author saves a template in the editor, the platform runs the checker inside a Worker. If there are errors, the platform rejects the registration and displays the errors in the editor. If there are no errors, the engine compiles the template into IR, and the platform stores both the source and the IR. When rendering a view, the platform loads the stored IR and renders it.

The template source is the source of truth. The IR is derived data that can be rebuilt from the source for each engine version. A compiled program carries `version`, the IR version it was compiled for, and the engine exports `IR_VERSION`. `render` throws `IrVersionError` when the program's version differs from the engine's, and the platform compiles the template again from the source. When upgrading the engine, the platform recompiles stored templates with the new engine. Templates also record the version of the data definition they target.

## Checker Tools

The checker takes a template (and optionally a data definition) and outputs the template syntax tree and diagnostics as JSON. The platform editor, CLI, MCP server, LSP, and GUI app all use the same checker.

This package ships the `loominate check` (with `--fix` to apply unambiguous diagnostic fixes in place before checking), `loominate render` (to check one template, validate its JSON data file against the data definition with `validateData` when a data definition is provided, and write its rendered output to stdout), and `loominate fmt` CLI commands and the `loominate lsp` language server, as well as a VS Code extension in `editors/vscode` that provides syntax highlighting (TextMate grammar `editors/vscode/syntaxes/loom.tmLanguage.json` and language configuration) and starts `loominate lsp` for `.loom` files in trusted workspaces. `loominate.config.json` accepts top-level `security` (`false` or an object with `forbiddenElements`, `forbiddenAttributes`, `formulas`, `urlSchemes`, and `externalResources`), `disable` (an array of optional rule codes), and `messages` (a JSON file mapping keys to strings or form objects; any other value, a form name outside `zero`, `one`, `two`, `few`, `many`, and `other`, a non-string form, or a missing `other` is an error when the file is read); a view may omit `schema`. The library also provides `completeTemplate`, `hoverTemplate`, `formatTemplate`, `applyFixes`, `fixTemplate`, and `validateData`. `validateData(schema, data, limit = 20)` returns up to `limit` `DataProblem` entries (`{ path, message }`) where data does not match a schema the checker accepts (a structurally invalid schema gives no problems). `path` starts at `$`, such as `$.works[2].title`; a key that is not a plain name is written `$["odd key"]`. It checks `type` (including `integer` and type arrays with `null`), `required` (`"is missing"`), `maxItems`, `const`, `format: "date"` and `"date-time"` (the forms the `date` filter reads), `additionalProperties: false` (`"is not in the definition"`), `anyOf`, and `$ref` to `$defs` (recursive definitions). A field outside `properties` is accepted unless `additionalProperties` is `false`, and `format: "uri"` and `contentMediaType` are checked as strings only. For `anyOf`, it prefers a member of the value's type whose `const` fields match (otherwise the member with the fewest problems); when every member refuses the value by type, it reports all the types together (`must be null or object, but is string`). The check is bounded to 200 levels of nested fields and items, 50 levels of `anyOf` nested directly in `anyOf`, and 1,000,000 visited values. The engine's `render` does not validate data; a platform that wants the check calls `validateData` itself. In `loominate render`, when a data definition is provided, data validation runs after the template compiles: if there are problems, each is printed as `<data file>: <path> <message>` to stderr, followed by `"The data does not match the data definition, so nothing is rendered."`, nothing is written to stdout, and the command exits with `1` (because data that does not match the definition would render a page no real request produces). Completion and hover ask the same checker that reports diagnostics (completion offers only the elements allowed by `security`), and `loominate lsp` offers each diagnostic `fix` as a quick fix (`quickfix` code action) and each `suggestion` as a non-preferred quick fix titled `` Change to `x` ``, so every tool gives the same answers. `applyFixes`, `fixTemplate`, and `loominate check --fix` ignore `suggestion`. `fixTemplate(source, base = "tree")` reads the template in the base shape of its format, because the problems of a template depend on the shape; `loominate check --fix` passes the base shape of the format of the first view that lists the file. `formatTemplate` indents each line by two spaces per open `{` or `(` (up to 100 levels, so the size of the output stays proportional to the input), removes trailing spaces, and keeps at most one blank line in a row; it neither joins nor splits lines and leaves the inside of strings as written, so formatting does not change template output. The diagram UI component and GUI app described below are not part of this package; they are built on the checker's JSON output (syntax tree and diagnostics).

The diagram UI component loads the syntax tree and data definition and displays the selected view's data definition alongside the template syntax tree on a zoomable, scrollable canvas. Elements with errors are highlighted in the diagram. This UI component is embedded in the platform editor and GUI app so authors can locate errors visually (see "Goals" — Visualizable).

The MCP server is provided by the platform, not by Loominate. It exposes the platform's data definitions and runs the checker so AI can inspect schemas and check templates without installing the checker or CLI locally.
