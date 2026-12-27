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

Platform developers can author data definitions with any library supporting Standard JSON Schema (`StandardJSONSchemaV1` from `@standard-schema/spec`). Calling `~standard.jsonSchema.output({ target: "draft-2020-12" })` produces a JSON Schema describing the library's output values, ready to pass to Loominate.

`schema` is optional in the check and compile options: `checkTemplate(source)`, `compileTemplate(source)`, and `checkShared(shared)` may be called without options. This lets a template be rendered with arbitrary data like an ordinary template engine; a platform that accepts templates from untrusted authors supplies a schema so that types and complexity bounds can be checked. Without a schema:

- A name not defined by the template (`let`, `each`, `loop`, or a prop) is read from the data, including inside a component body. (With a schema, a component sees only its props and common values.) A missing field produces no text output (and `null` in data formats).
- Types are known only at render time, and the renderer decides behavior from each runtime value: text and attributes are escaped for their position; URL attributes are checked against the allowed schemes at render time and unsafe URLs are replaced with `about:invalid#loominate`; nothing is output as raw HTML (raw HTML output requires a schema declaring `contentMediaType: "text/html"`); objects, arrays, booleans, and `null` produce no text output; a filter applied to an incompatible type returns the input unchanged, except `size` (which returns `0`) and `first`, `last`, and `nth` (which return `null`).
- The checker still reports syntax errors, unknown filters, unknown components, format structural rules, and security rules (`security`). It cannot report unknown fields, or nullability and type errors (including filter argument types) on values from the data.
- `take`, `skip`, and `truncate` treat non-positive numbers as `0` (and floor fractional numbers), and `join` serializes only strings and numbers, so unchecked arguments or values cannot lower the operation count or output an object.
- Iterating over a list from the data (or applying `json` or a per-item list filter other than `take` to it) has no static bound; as when `schema/max-items` is disabled, `limit/ops` is not reported and the engine stops at the operation limit.
- Platform components receive the runtime values directly from the data.

### 3. Output Restrictions

The only values that can be output as unescaped HTML are values with the platform-sanitized HTML type (`contentMediaType: "text/html"`). The language does not include filters like `| raw` that disable escaping. Strings returned by platform components are also output unescaped, so the platform must escape values inside its components.

The rules that limit what a template can write (the HTML format rules, and `formulas` for table formats) are configured with `CheckOptions.security` (and `CompileOptions.security` when compiling directly; type `SecurityRules | false`). Each rule defaults to a setting that is safe for templates whose authors the platform does not trust; a platform that trusts its templates (for example, to write whole pages) relaxes individual rules or sets `security: false` to turn every rule off. Omitted rules keep their defaults, exported as `DEFAULT_SECURITY`.

- `forbiddenElements`: names of the elements a template cannot write (reported as `security/forbidden-element`). Default: `script`, `style`, `iframe`, `frame`, `object`, `embed`, `base`, `form`, `link`, `meta`, `frameset`, `applet`, `portal`, `fencedframe`, `plaintext`, `xmp`, `noembed`, `noframes`, and `noscript`. An empty list forbids no elements. A platform can also add names of its own.
- `forbiddenAttributes`: names of the attributes a template cannot write (reported as `security/forbidden-attribute`). A name ending in `*` forbids every attribute starting with the prefix before it. Default: `style`, `on*`, and `srcdoc`. An empty list forbids no attributes by name.
- `formulas`: boolean, default `false`. Applies to table formats (the built-in `csv` and any custom table format). When `false`, any string cell starting with `=`, `+`, `-`, `@`, a tab, a carriage return, a line feed, or full-width `＝`, `＋`, `－`, `＠` followed by at least one more character—or starting with spaces or vertical whitespace (` `, `\v`, `\f`) before any of those characters—is prefixed with `'` so spreadsheets treat it as text rather than a formula. Numbers remain unprefixed (so negative numbers stay numeric), and lone single characters (such as `-` for a missing value) are left unchanged. This rule covers template literals as well as data values because template authors are untrusted by default. When `true` (or when `security: false`), cells are output unchanged. The compiled program records this setting, so rendering requires no extra option. The leading `'` becomes part of the cell text for downstream parsers, and no prefixing rule protects every spreadsheet application.
- `urlSchemes`: URL schemes accepted by URL attributes, without the colon (a trailing colon is tolerated). Default: `http`, `https`, and `mailto`. Relative URLs are always accepted, except protocol-relative URLs (`//...`), which are rejected when neither `http` nor `https` is in `urlSchemes`. Schemes outside the list report `security/unsafe-url`; `javascript:` reports `security/javascript-url` unless `javascript` is listed. `false` disables scheme checks on non-resource URL attributes (static external or non-relative URLs and dynamic non-`format: "uri"` values in resource attributes remain governed by `externalResources`): link attributes then accept any string without requiring `format: "uri"` and use standard attribute escaping only. Non-default schemes are stored in `Program.schemes` so runtime URL checks match check-time rules.
- `externalResources`: default `false`. When `true`, templates can load resources from external servers (for example `img(src="https://example.com/a.png")` or `link(imagesrcset="...")`) and reference external URLs in CSS `url()`; resource attributes then follow `urlSchemes` like links.

While any attribute rule, URL scheme rule, or `externalResources: false` is active, an `attributeName` attribute on SVG animation elements such as `set` or `animate` must be a static attribute name and cannot target `attributeName`, any URL attribute (when URL schemes or external resources are restricted), or any forbidden attribute; otherwise it is reported as `security/forbidden-attribute`.

Raw HTML (`contentMediaType: "text/html"`) and platform components are disallowed inside HTML5 RCDATA/RAWTEXT/PLAINTEXT elements (`<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, `<plaintext>`, `<noscript>`) and foreign-content subtrees (`<svg>`, `<math>`), reported as `type/html-context` and `component/html-context` respectively, because HTML-sanitized content can break out of RCDATA/RAWTEXT or mutate across namespaces (mXSS). Child elements inside `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, and `<plaintext>` (which never parse child elements in HTML5) are also rejected (`structure/rcdata-element`); `<noscript>` allows normal child elements with escaped text and attributes while still blocking raw HTML and platform components. These restrictions apply regardless of `security` and propagate into component `=slot` content whenever the component places `=slot` inside those elements, as well as across self-recursive component calls that enter those elements.

Text inside `script` and `style` (when allowed by `security`) is output verbatim without HTML escaping, because browsers parse it as JavaScript or CSS. For the same reason, `<script>` and `<style>` cannot appear inside `<svg>`, `<math>`, or `<noscript>` (where HTML5 switches out of standard RAWTEXT parsing, reported as `structure/raw-text`). `script` allows only literal text, `=value | json`, `if`, and `each`; `style` allows only literal text, `if`, and `each` (no value outputs). Any other construct (`=value`, interpolated strings, `let`, elements, or components) is reported as `structure/raw-text`, and the diagnostic suggests passing dynamic values via element attributes such as `data-id=id`. Inside `script`, `=value | json` is emitted without HTML escaping while escaping `<`, `>`, `&`, U+2028, and U+2029 as `\uXXXX` so it cannot close the element or start an HTML comment (enabling JSON-LD: `script(type="application/ld+json") { =listing | json }`). The checker tracks reachable partial prefixes across adjacent text nodes, `if` branches, and `each` iterations (including loop wrap-around), reporting `structure/raw-text` whenever any reachable output could contain `</script` (case-insensitive) or `<!--` in `script`, `</style` (case-insensitive) in `style`, or `</scrip` / `<!-` immediately before `=value | json` in `script` (where `true` or a negative number would complete `</script` or `<!--`). Inside `"..."` strings, `{` is escaped as `\{`; raw strings (`"""..."""`) need no escaping.

Escaping, type checking, null checks, and complexity limits apply regardless of `security`. `security: false` does not enable unescaped HTML output; that always requires a field with `contentMediaType: "text/html"`.

`CheckOptions.disable` accepts a list of diagnostic codes to disable, restricted to `a11y/img-alt`, `structure/unknown-element`, `schema/description`, and `schema/max-items` (type `OptionalRule`). Other rules cannot be disabled because type safety, escaping, or complexity bounds depend on them.

When `schema/max-items` is disabled, arrays in the schema may omit `maxItems`. A template that iterates over such a list has no static bound: its `maxOps` is `Infinity` (serialized as `null` in JSON), `limit/ops` is not reported, and the engine aborts at the render-time operation limit (`RenderLimitError`). Passing such a list through `take(n)` restores the bound `n` for both static analysis and rendering. Without `schema/max-items`, oversized views are caught at render time rather than registration time.

### 4. Static Complexity Bounds

With a data definition and the default rules, all loop counts and recursion depths have statically known upper bounds at registration time (when `schema/max-items` is disabled or no data definition is passed, lists without `maxItems` have no static bound and rely on the render-time operation limit; see Principles 2 and 3).

- An `each` block may only iterate over lists (data fields, list props, arrays built with `let`, or filtered lists derived from them, whose maximum length comes from `maxItems` under the default rules) or ranges with literal integer bounds such as `1..5`. Ranges with data-dependent bounds (such as Liquid's `(1..n)`) are excluded.
- Only direct self-recursion of a component is allowed. A recursive component must declare a maximum depth in its definition, at most 32. When that depth is reached, the engine stops emitting deeper invocations. Mutual recursion across components or templates is excluded.

When the platform accepts a template registration, the checker computes an upper bound on rendering operations from the number of structural nodes, list `maxItems` bounds, range lengths, and component recursion depth limits. For lists passed through shrinking filters (such as `take`), the filter's output length bound is used. The platform rejects templates whose computed bound exceeds the allowed limit. The engine also counts operations during rendering and aborts if the limit is exceeded. Because the operation count does not depend on server load, it is identical for the same template and data every time.

Output size cannot be computed at registration time because string fields have no length bound. The engine checks output length before allocating escaped or concatenated strings and aborts if the UTF-16 code unit limit is exceeded, and caps cumulative intermediate string allocations (from concatenation, filters, `json`, messages, and class joining) at 4x `maxOutput` to bound heap usage. To prevent CPU exhaustion from repeatedly scanning large intermediate strings inside loops (for example, building a 2 MB string with `let` and passing it through a filter thousands of times), operations that scan or transform strings without directly growing output—string concatenation (`cat`), string filters, `where` string comparisons, JSON string serialization, message interpolation, string equality comparisons, class joining, CSS `url()` validation, and URL validation—also add 1 operation per 1,024 UTF-16 code units (0 additional operations for strings under 1,024 code units; multi-URL attributes also add 1 operation per 8 URL parts beyond the first 32).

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

- `fix`: `{ start, end, text }`, replacing UTF-16 code units `[start, end)` in the diagnostic's source with `text`. Present only when the problem has a single unambiguous fix.
- `suggestion`: `{ loc, length, text }`, replacing `length` UTF-16 code units starting at `loc` with `text`. It is a best-guess replacement (such as the closest known name for unknown filters, fields, message keys, placeholders, elements, or components). Tools present it for user selection and never auto-apply it; a keyword or filter name from another language (such as `length`) gets an explanatory message without a suggestion.

The same information is also emitted as JSON. The platform editor, CLI, MCP server, LSP, GUI app (see "Checker Tools"), and platform registration handler all use the same checker.

### 7. Deterministic Output

The engine always produces the same output from the same template and data. The language provides no way to access the current time or random numbers inside a template. If a view needs the current time, the platform passes it as data. The engine does not read a runtime locale either: for pluralized messages, the platform may pass `context.plural` (a deterministic function mapping a count to a CLDR plural category name) alongside `context.messages`. Because output is deterministic, changes can be verified by rendering before and after with fixed data and comparing the diff.

### 8. Minimal Syntax

The language keeps the number of syntax constructs small and provides one way to write each operation. Having a single canonical form keeps AI-generated templates consistent and reduces the surface area the checker must analyze.

### 9. Suggesting Alternatives

Anything a template author needs to render should be expressible directly in the language or via a supported alternative. When a template uses a construct excluded by Principles 2–8, the checker returns an alternative alongside the error. For example, for arithmetic, sorting, summing, or grouping, it suggests passing a precomputed value; for bracket indexing (`list[0]`), it suggests `list | nth(1)`; for a conditional component prop, it suggests `prop=(if cond then a else b)`. Error messages for language constructs show the corrected syntax. For constructs forbidden by Principle 3 (`<script>`, event handler attributes, etc.), the diagnostic points to a platform component or separate CSS/JavaScript files, and for default-forbidden elements and attributes (`style`, `on*`) notes that the platform can allow them via `security`. For an element forbidden only by the platform's custom `security.forbiddenElements` list, the diagnostic states that it is disallowed by that configuration.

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
| `h1 "Hello"` / `p.x =name` | wrap content in braces (`h1 { "Hello" }`) |

In expressions, `&&`, `||`, and `!` suggest `and`, `or`, and `not`; `===` and `!==` suggest `==` and `!=`; `a ? b : c` suggests `if a then b else c`; `+` suggests embedding values in a string (or passing a precomputed value for a sum); and other arithmetic suggests passing a precomputed value from the platform. Unknown filters from other languages name their equivalent (`default` → `??`, `escape`/`e`/`h` → values are escaped automatically, `length`/`count` → `size`, `upper` → `upcase`, `lower` → `downcase`, `trim` → `strip`, `limit` → `take(count)`, `offset` → `skip(count)`, `filter` → `where(field, value)`, `append`/`prepend`/`concat` → embed values in a string). Accessing `.length` on a list or string names the `size` filter.

Problems that have a single unambiguous fix carry a `fix` field: `&&` and `||` (`and`, `or`), `!value` (`not value`), `===` and `!==` (`==`, `!=`), a single `=` in an `if` condition (`==`), `$name` (`name`), a quoted attribute value that is only one embedded value such as `title="{title}"` (`title=title`; an inline `if` is wrapped in parentheses), `elsif` / `elif` / `elseif` (`else if`), a one-line `<!-- ... -->` or `/* ... */` comment with nothing after it on the line (`// ...`), `{{ name }}` holding only a name (`=name`), `list[0]` when the index is a literal non-negative integer not followed by `.` or `[` (`list | nth(1)`), a single-line single-quoted string `'text'` when the text contains no `"`, `\`, or `{` (`"text"`), inline content (`"..."`, `"""..."""`, or `=expr`) written on the same line after a non-void HTML element without braces (`p.x =name` → `p.x { =name }`, omitted when `{` or `}` follows on the same line), and a data-form entry whose value starts with `{` (`syntax/entry`, inserting `object `). Problems with more than one possible reading have no `fix`; examples include `unless`, `{{ a | date: "%Y" }}`, `a ? b : c`, `list[0].field` (which suggests `let item = list | nth(1)`), and arithmetic. A `{ }` block without a name before it is reported once as `syntax/item`, stating that a block needs a name like `div { }`, a value is output with `=value`, and text with `"text"`. A "did you mean" suggestion for an unknown name is a guess, so it is carried in `suggestion`, not `fix`. The `loc` of an unknown filter diagnostic points at the filter's name.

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

`"""text"""` is a raw string. Its text is taken as written: there are no escapes and no embedded values, so `{`, `\`, and `"` are ordinary text, and it ends at the next `"""`. Because CSS and JavaScript use braces, a raw string lets you write them without `\{`. As a text node it may span lines, and the lines are kept as written; in an expression it cannot span lines, like other strings there. It is a string everywhere a string is allowed and is escaped for its position like any other text. In `style` and `script`, text that would end the element or start a comment (`</script`, `</style`, `<!--`) is still reported as `structure/raw-text`. An unclosed raw string is reported, and the formatter leaves the lines inside a raw string as written.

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
- A placement may omit a prop that has a default; the prop then receives the default value. A prop without a default is required (`component/missing-prop`). A prop with a default may come before a prop without one.
- The body is checked with the type of the default when the prop is omitted.
- A `null` default makes a prop optional: inside the body, `if note { ... }` guards its use, and when the prop is omitted that branch is never taken.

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
- Content is available only in element-tree formats (such as HTML). In the other base shapes, values are passed via props and `let` (`component/slot-form`).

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

Reasons for choosing this notation (measured evidence in [`bench/notation/RESULTS.md`](../bench/notation/RESULTS.md) under [`bench/notation/PROTOCOL.md`](../bench/notation/PROTOCOL.md)):

- **Fewer template tokens and lower total generation I/O**: Equivalent benchmark templates (`bench/templates/{list,detail,top}.loom` vs. `bench/liquid.ts` including partials) use 699 vs. 971 tokens (72.0%) with `o200k_base` (`gpt-tokenizer`) and 1,072 vs. 1,583 tokens (67.7%) with Anthropic's `count_tokens` API (`claude-sonnet-5-6`). Across 20 tasks × 5 trials × 3 models (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`; 300 paired trials per notation via the Anthropic Messages API), final AI-authored Loominate templates use 29,412 vs. 68,910 tokens (42.7%) in `o200k_base` and 45,964 vs. 107,767 tokens (42.7%) in Anthropic `count_tokens` (`claude-sonnet-5-6`). Including all repair rounds (309 vs. 300 API calls), pooled total input + output tokens are lower for Loominate: 417,191 vs. 452,070 (92.3%) in `o200k_base` (`claude-opus-5-6`: 132,229 vs. 151,233, 87.4%; `claude-sonnet-5-6`: 134,421 vs. 150,982, 89.0%; `claude-haiku-5-5`: 150,541 vs. 149,855, 100.5%) and 678,155 vs. 791,117 (85.7%) in Anthropic Messages API `usage` (`claude-opus-5-6`: 200,420 vs. 241,315, 83.1%; `claude-sonnet-5-6`: 206,840 vs. 244,508, 84.6%; `claude-haiku-5-5`: 270,895 vs. 305,294, 88.7%), with total API cost of $1.66 vs. $2.60 (63.7%). Anthropic `usage.output_tokens` includes thinking tokens from default adaptive thinking (`effort: medium`), whereas `o200k_base` counts cover only the response text, so the two totals measure different things.
- **First-shot vs. post-repair accuracy**: On first-shot (`Round 1`) across the 300 paired trials, Loominate has a statistically significantly lower pass rate than LiquidJS: 287/300 (95.7%, 95% CI 92.7%–97.5%) vs. 299/300 (99.7%, 95% CI 98.1%–99.9%), exact two-sided McNemar `p = 0.0018`, with 9 trials stopped by static checker diagnostics (8 on `claude-haiku-5-5`, 1 on `claude-sonnet-5-6`) vs. 0 parse or sample-render errors in LiquidJS. By model on Round 1, LiquidJS is higher on `claude-haiku-5-5` (88/100, 88.0%, 95% CI 80.2%–93.0% vs. 99/100, 99.0%, 95% CI 94.6%–99.8%; `p = 0.0034`), while no statistically significant difference is observed on `claude-opus-5-6` (100/100, 95% CI 96.3%–100.0% vs. 100/100, 95% CI 96.3%–100.0%; `p = 1.0000`) or `claude-sonnet-5-6` (99/100, 99.0%, 95% CI 94.6%–99.8% vs. 100/100, 95% CI 96.3%–100.0%; `p = 1.0000`). After feeding diagnostics back for up to 3 repair rounds, all 9 static errors pass in 1 repair round, and no statistically significant difference is observed between Loominate and LiquidJS on final pass rate (296/300, 98.7%, 95% CI 96.6%–99.5% vs. 299/300, 99.7%, 95% CI 98.1%–99.9%; `p = 0.3750`; `claude-opus-5-6`: 100/100 vs. 100/100, `p = 1.0000`; `claude-sonnet-5-6`: 100/100 vs. 100/100, `p = 1.0000`; `claude-haiku-5-5`: 96/100, 95% CI 90.2%–98.4% vs. 99/100, 95% CI 94.6%–99.8%, `p = 0.3750`), wrong + unsafe output rate (4/300, 1.3%, 95% CI 0.5%–3.4% vs. 1/300, 0.3%, 95% CI 0.1%–1.9%; `p = 0.3750`), or unsafe output rate (0/300, 0.0%, 95% CI 0.0%–1.3% vs. 0/300, 0.0%, 95% CI 0.0%–1.3%; `p = 1.0000`).
- **Explicit brace structure**: Explicit `{ }` delimiters represent element and block nesting directly in the grammar so the parser and checker detect mismatched delimiters without rendering.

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
- In single-URL attributes, an interpolated string is accepted only when it starts with `#` (such as `href="#tag-{count}"`), because a leading `#` cannot change the scheme or destination document. Multi-URL attributes (`srcset`, `imagesrcset`, `ping`, `attributionsrc`) reject interpolated `#...` strings altogether (`type/url-required`)—both directly and when passed through `let`, `??`, inline `if`, arrays, or component props—because embedded values containing commas or spaces could inject external resource URLs. Any other dynamic URL must come from a data field with `format: "uri"`. A `let` string starting with `#` and embedding values receives a fragment URL type valid for single-URL attributes only.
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

- A string literal written in an expression, a `let` value (including inside `object { }` and `array { }`), a quoted component prop, or a prop default receives `format: "uri"` only when both the whole string and every whitespace- or comma-separated part are relative URLs (no scheme and not starting with `//`). Absolute URLs and multi-URL strings containing external URLs must come from data fields with `format: "uri"`.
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

Filter behavior:

- **`nth(position)`**: returns the item at a 1-based literal positive integer index, or `null` if out of range.
- **`date(format)`**: formats valid ISO 8601 dates and date-times in the platform-specified time zone offset (preserving 4-digit zero-padded years including `0000`–`0099`). Supported format tokens are `YYYY` (4-digit year), `MM` (2-digit month), `M` (month), `DD` (2-digit day), `D` (day), `HH` (2-digit 24-hour), `H` (24-hour), and `mm` (2-digit minute). Both the checker and renderer tokenize `format` into contiguous runs of ASCII letters, `%`, and other characters: every ASCII letter run must exactly match one of the supported tokens, and `%` is rejected (`filter/date-format`). Other characters (digits, punctuation, whitespace, and non-ASCII text such as `年`, `月`, `日`) are output verbatim; literal text containing ASCII letters must be written outside `date`. Because the format argument is a literal, this check runs with or without a schema. `strftime` formats whose specifiers are all convertible (`%Y` → `YYYY`, `%m` → `MM`, `%-m` → `M`, `%d` → `DD`, `%-d` → `D`, `%H` → `HH`, `%-H` → `H`, `%M` → `mm`) and that leave no invalid ASCII letter runs attach an unambiguous `fix`, while unsupported specifiers (such as `%S` or `%a`) or remaining invalid letter runs report an error without a `fix`; case mistakes (such as `yyyy`, `dd`, or `hh`) attach a `suggestion` for the closest token.
- **`where(field, value)`**: keeps objects whose own property `field` equals the literal `value` (string, number, or boolean).
- **`join(separator)`**: accepts lists of non-nullable strings or numbers. Computes total output length before allocating and aborts if it exceeds the output limit.
- **`t` and `t(name=expr, ...)`**: resolves a string-literal message key from `context.messages`. A `Message` is either a plain string or a plural forms object (`PluralMessage`) with CLDR category keys (`zero`, `one`, `two`, `few`, `many`, and required `other`).
  - For plural messages, the `count` argument selects the category via `context.plural` (default: `0` → `zero`, `1` → `one`, all others → `other`), falling back to `other` if the selected category is absent or `count` is not a number. `context.plural` must be deterministic (Principle 7). Because category selection happens at render time, compiled IR is identical across languages and message sets.
  - Message placeholders use `{name}` (letters, digits, and `_`, not starting with a digit). Arguments must be named (`="cart.items" | t(count=cart.count, name=user.name)`) and must be non-null strings or numbers (not HTML). `t` is the only filter accepting named arguments; duplicate names, positional arguments, or non-literal keys report `filter/argument`.
  - At render time, matching `{name}` placeholders are substituted once without re-scanning replacement values, unused arguments are ignored, unmatched placeholders remain verbatim, missing keys render as the key itself, and total length is checked before building the string. The resulting string is escaped for its output context.
  - When `CheckOptions.messages` is provided, the checker validates message keys (`filter/unknown-message` with closest-name suggestion), required `other` form (`filter/message-form`), numeric `count` for plural messages (`filter/type`), unknown placeholders (`filter/unknown-placeholder`), and missing placeholders including `count` for plural messages (`filter/missing-placeholder`). `messageKeys` checks only key existence.
- **`json`**: serializes a value to JSON with no arguments (`null` serializes as `null`).
  - With a schema, only declared object properties are serialized in declaration order (preventing undeclared data from leaking); undefined properties are omitted, and values whose runtime shape disagrees with the schema serialize as `null`. Object unions, recursive types, types nested deeper than 64 levels, and shapes exceeding 4,096 serialized schema nodes are rejected (`filter/type`), suggesting constructing the payload with `let`.
  - Without a schema, `json` serializes dynamically by runtime type (arrays, own enumerable object properties, strings, finite numbers, booleans; anything else or nesting deeper than 64 levels serializes as `null`).
  - Inside `<script>`, `=value | json` omits HTML escaping and escapes `<`, `>`, `&`, U+2028, and U+2029 as `\uXXXX` (Principle 3). Each visited value counts as 1 operation (plus 1 per 1,024 UTF-16 code units for strings), and output length is checked before allocating.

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
- **CSV**: The checker verifies that every row has the same number of cells across all `if` branches. To keep cell counts constant, `each` is not allowed inside `row { }`, and recursive components cannot output cells (`structure/cell-count`). Every cell is quoted according to RFC 4180. By default (`security.formulas: false`), string cells starting with spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab, CR, LF, `＝`, `＋`, `－`, `＠`) followed by more characters—or leading spaces/vertical whitespace before those triggers—are prefixed with `'`; numbers and lone single characters are left unchanged (see Principle 3).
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

The template source is the source of truth. The IR is derived data rebuilt from the source for each engine version. Compiled programs carry `version`, matching the exported `IR_VERSION`. `render` throws `IrVersionError` when a program's version differs from the engine's so the platform can recompile from source. Templates also record the version of the data definition they target.

## Checker Tools

The checker takes a template (and optionally a data definition) and outputs the template syntax tree and diagnostics as JSON. The platform editor, CLI, MCP server, LSP, and GUI app all use the same checker.

- **CLI & LSP**: This package ships `loominate check` (with `--fix` to apply unambiguous fixes in place), `loominate render` (checks a template, validates its JSON data file with `validateData` when a schema is provided, and writes rendered output to stdout), `loominate fmt`, `loominate view` (generates a single standalone HTML file displaying each template's source, data definition when configured, syntax tree, diagnostics, and operation bound without running a server; writes to stdout when `--out` is omitted, and enforces the same `loominate.config.json` path confinement as `check`), and `loominate lsp`, along with a VS Code extension in `editors/vscode` (TextMate grammar + LSP in trusted workspaces).
- **Configuration (`loominate.config.json`)**: Accepts top-level `$schema`, `security` (`false` or a `SecurityRules` object), `disable` (optional rule codes), `messages` (path to a JSON file of strings or plural objects with valid CLDR forms and required `other`), `messageKeys`, `common`, `platformComponents`, and `views` (where `schema` is optional). Unknown keys are rejected, and all paths (`files`, `shared`, `schema`, `messages`) must be relative and remain within the configuration file's directory (including after resolving symlinks on the target or its nearest existing ancestor).
- **Data validation (`validateData`)**: `validateData(schema, data, limit = 20)` returns up to `limit` `DataProblem` entries (`{ path, message }`) for schemas accepted by the checker (returning an empty array for structurally invalid schemas). Paths start at `$` (such as `$.works[2].title`, or `$["odd key"]` for non-identifier keys). It checks `type` (including `integer` and type arrays with `null`), `required`, `maxItems`, `const`, valid ISO 8601 calendar dates/times for `format: "date"` and `"date-time"`, `additionalProperties: false`, `anyOf` (preferring variants matching type and `const` discriminators, or combining refused types), and `$ref` to `$defs`. Validation is bounded to 200 levels of nesting, 50 levels of nested `anyOf`, and 1,000,000 visited values. `render` does not validate data itself; `loominate render` runs `validateData` after compilation and aborts with exit code `1` if validation fails.
- **Editor helpers**: `completeTemplate` and `hoverTemplate` query the same checker that reports diagnostics (filtering element completions by `security`). `loominate lsp` exposes each `fix` as a preferred `quickfix` code action and each `suggestion` as a non-preferred `quickfix` titled `` Change to `x` ``. `applyFixes`, `fixTemplate`, and `loominate check --fix` apply only unambiguous `fix` edits and ignore `suggestion`. `fixTemplate(source, base = "tree")` parses using the format's base shape (`loominate check --fix` uses the base shape of the first view listing each file).
- **Formatting (`formatTemplate`)**: Indents each line by two spaces per open `{` or `(` (capped at 100 levels), strips trailing spaces, and collapses consecutive blank lines to at most one. It never joins or splits lines and preserves string contents verbatim so formatting cannot alter rendered output.

The diagram viewer (shipped in `diagram/` and shared by `loominate view` and `playground/`) displays a view's data definition (omitted when schemaless) alongside the template syntax tree on a zoomable, scrollable canvas, highlighting nodes with errors so authors can locate problems visually (see "Goals" — Visualizable). Platforms can also build their own diagram UI on the checker's JSON output.

The MCP server is provided by the platform, not by Loominate. It exposes the platform's data definitions and runs the checker so AI can inspect schemas and check templates without installing the checker or CLI locally.
