# Loominate (`@tknf/loominate`)

Loominate is a template language, engine, and static checker for HTML, JSON, CSV, and plain text. It is built for platforms where untrusted authors or AI create templates that are validated at registration time and rendered safely at runtime.

It runs on Cloudflare Workers with zero runtime dependencies and targets three goals:

- **Fast**: compiles templates to an intermediate representation (IR) and executes it directly without `eval` or `new Function`.
- **Safe**: enforces structural HTML parsing, JSON Schema type checking, context-aware escaping, and static complexity bounds.
- **Visualizable**: outputs structured syntax trees and diagnostics with locations, auto-fixes, and suggestions.

Template files use the `.loom` extension. See [`docs/design.md`](./docs/design.md) for the full specification.

## Install

```sh
npm install @tknf/loominate
```

The package is tree-shakeable: a Worker that imports only `render` to execute stored IR bundles to roughly 33 kB minified (about 9.5 kB gzip).

## Quick Start

Without a schema, templates compile and render directly against any data:

```ts
import { compileTemplate, render } from "@tknf/loominate";

const result = compileTemplate("h1 { =title } ul { each item in items { li { =item.name } } }");
if (result.ok) render(result.program, { title: "Hello", items: [{ name: "a" }] });
```

With a JSON Schema, the checker validates field names, types, null handling, and static complexity bounds:

```ts
import { compileTemplate, render } from "@tknf/loominate";

const schema = {
  type: "object",
  description: "page",
  properties: {
    title: { type: "string", description: "title" },
  },
  required: ["title"],
};

const result = compileTemplate("h1 { =title }", {
  schema,
  format: "html",
});

if (!result.ok) {
  console.error(result.diagnostics);
} else {
  const html = render(result.program, { title: "Hello" }); // "<h1>Hello</h1>"
}
```

## Trusted Templates

The default security rules assume untrusted template authors. When your platform trusts template authors, pass `security: false` to render complete pages (an `html` root element automatically emits `<!DOCTYPE html>`):

```ts
import { compileTemplate } from "@tknf/loominate";

const source = `html(lang="en") {
  head {
    meta(charset="utf-8")
    title { =title }
    link(rel="stylesheet" href="/site.css")
    style {
      """
      body { margin: 0 }
      """
    }
  }
  body {
    h1 { =title }
    script(src="/app.js")
  }
}`;

const result = compileTemplate(source, { schema, security: false });
```

You can also relax individual rules starting from `DEFAULT_SECURITY`, and disable optional rules via `disable`:

```ts
import { DEFAULT_SECURITY, compileTemplate } from "@tknf/loominate";

const result = compileTemplate(source, {
  schema,
  security: {
    forbiddenElements: DEFAULT_SECURITY.forbiddenElements.filter((el) => el !== "form"),
    urlSchemes: [...DEFAULT_SECURITY.urlSchemes, "tel"],
    externalResources: true,
  },
  disable: ["a11y/img-alt"],
});
```

## Public API

Exported from `@tknf/loominate`:

- **High-level**: `compileTemplate(source, options?)`, `checkTemplate(source, options?)` → `{ nodes, diagnostics }`, `checkShared(shared, options?)` → `{ nodes, diagnostics }`, `validateData(schema, data, limit?)` → `DataProblem[]`
- **Low-level**: `parse`, `check`, `compile`, `render(program, data, options?)` (`options.platform` is optional; `options.limit` defaults to `DEFAULT_LIMITS.ops`)
- **Editor support**: `completeTemplate(source, offset, options)`, `hoverTemplate(source, offset, options)`, `formatTemplate(source)`, `applyFixes(source, diagnostics, file?)`, `fixTemplate(source, base = "tree")`, `typeLabel`, `scan`
- **Built-in formats**: `HTML_FORMAT`, `JSON_FORMAT`, `CSV_FORMAT`, `TEXT_FORMAT`, `BUILTIN_FORMATS`, `UnknownFormatError`
- **Security defaults**: `DEFAULT_SECURITY`
- **Limits and IR version**: `DEFAULT_LIMITS`, `RenderLimitError`, `IR_VERSION`, `IrVersionError`
- **Key types**: `CheckOptions`, `CheckResult`, `CompileOptions`, `CompileResult`, `RenderOptions`, `Limits`, `OutputFormat`, `TreeFormat`, `DataFormat`, `TableFormat`, `TextFormat`, `FormatRule`, `DataValue`, `JsonSchema`, `ValueKind`, `DataProblem`, `Diagnostic`, `Fix`, `Suggestion`, `Node`, `Expr`, `Attr`, `AttrValue`, `BinaryOp`, `Literal`, `Loc`, `NamedValue`, `StructType`, `BaseForm`, `ParseResult`, `Program`, `Message`, `PluralMessage`, `Messages`, `FilterContext`, `PlatformComponent`, `PlatformFilter`, `PlatformFilterRunner`, `PlatformRenderer`, `Completion`, `Hover`, `Bracket`, `ScanContext`, `ScanState`, `SharedSources`, `CheckObserver`, `SecurityRules`, `OptionalRule`

Key option behaviors:

- **Optional options & schema**: In `checkTemplate`, `compileTemplate`, and `checkShared`, the entire options object (including `schema`) is optional. `common`, `platformComponents`, `requiredComponents`, `shared`, `messages`, `messageKeys`, `security`, and `disable` are also optional.
- **Security & optional rules**: `security` (`SecurityRules | false`) configures HTML rules and table formula protection (`formulas`, default `false`). `disable` accepts `a11y/img-alt`, `structure/unknown-element`, `schema/description`, and `schema/max-items`.
- **Shared components & custom formats**: `shared` maps source names to template source text (`SharedSources`). To register custom output formats, pass `formats: { name: OutputFormat }` to both check/compile and render options.
- **Localized messages**: `messages` maps keys to plain strings or CLDR plural objects (`PluralMessage`: `zero`, `one`, `two`, `few`, `many`, and required `other`) in a single reference language so the checker can verify `t` keys, plural forms, and placeholders. `messageKeys` validates known keys without checking placeholders. At render time, pass `context: { messages, plural }` (for example, `plural: (n) => new Intl.PluralRules("ru").select(n)`). Without `plural`, `0` selects `zero`, `1` selects `one`, and all other counts select `other`.
- **Data validation**: `validateData(schema, data, limit = 20)` returns up to `limit` `{ path, message }` problems for schemas accepted by the checker. `render` does not validate input data on its own.
- **Auto-fixes**: `applyFixes(source, diagnostics, file?)` applies unambiguous `fix` edits belonging to `file` (defaulting to the main template), skipping overlapping or out-of-range edits. `fixTemplate(source, base = "tree")` runs up to 50 passes using the format's `BaseForm` (`"tree"`, `"data"`, `"table"`, or `"text"`). Both ignore `suggestion` (closest-name guesses offered as non-preferred quick fixes in `loominate lsp`).

## Language Features

- **Line comments**: `//` starts a comment running to the end of the line (standalone, after a node or `{`, inside `( )`, or after a condition, list, or `let`). `//` inside strings is literal text; there are no block comments.
- **String interpolation**: `{expr}` embeds a non-null string or number in text nodes, quoted attribute values, expression string literals, and data-form strings (e.g., `li(id="tag-{count}")`, `p { "Total: {count} items" }`), supporting filters, `??`, and inline `if`. Escape literal `{`, `"`, and `\` as `\{`, `\"`, and `\\`. Single-URL attributes accept interpolated strings only when starting with `#`; multi-URL attributes (`srcset`, `imagesrcset`, `ping`, `attributionsrc`) disallow interpolation.
- **Multi-line layout**: attribute lists inside `( )`, component prop lists, filter argument lists, and parenthesized expressions may span multiple lines.
- **Inline conditionals**: `if cond then a else if cond2 then b else c` (with optional `else`) inside expressions.
- **Conditional attributes & repeated `class`**: attributes accept `if cond`, are omitted on `null` (and on `false` for HTML boolean attributes and `hidden`), and `class` may appear multiple times alongside `.name` shorthand.
- **Named values (`let`)**: `let name = value` with expressions, `object { }`, or `array { }` to filter and reshape lists within static complexity bounds.
- **Component slots (`=slot`)**: component placements can pass children in braces (`Card(title=work.title) { p { =work.summary } }`, or `Panel { ... }` without props), rendered at `=slot` in element-tree formats.
- **Default prop values**: component definitions may give props literal defaults (`component Badge(label, tone = "plain", note = null) { ... }`), allowing callers to omit them.
- **Message placeholders & plurals (`t`)**: pass named arguments to localized messages (`="cart.items" | t(count=cart.count, name=user.name)`), checked against `CheckOptions.messages` when provided. With `{ "items": { "zero": "No items", "one": "{count} item", "other": "{count} items" } }`, `p { ="items" | t(count=cart.count) }` renders `<p>No items</p>`, `<p>1 item</p>`, and `<p>2 items</p>` for counts `0`, `1`, and `2`.
- **Date formatting (`date`)**: `value | date(format)` formats ISO 8601 dates and date-times using the tokens `YYYY`, `MM`, `M`, `DD`, `D`, `HH`, `H`, and `mm` (other characters except `%` — such as `-`, `/`, `:`, or `年`/`月`/`日` — are output verbatim; literal ASCII text goes outside the filter). Invalid tokens and `strftime` specifiers are reported as `filter/date-format` with or without a schema, with auto-fixes for fully convertible `strftime` formats and suggestions for case mistakes.
- **1-based list indexing (`nth`)**: `works | nth(2)` returns the item at a 1-based literal positive integer index, or `null` if out of range.
- **Raw strings**: `"""text"""` outputs text verbatim without escapes or interpolation (useful for CSS and JavaScript braces). May span lines as a text node.
- **JSON serialization (`json` filter)**: `value | json` serializes a value to JSON (declared fields only when a schema is provided). Inside `<script>`, `=value | json` is the only allowed dynamic output and escapes `<`, `>`, `&`, U+2028, and U+2029 as `\uXXXX`.

## Output Formats

Built-in formats cover four base shapes: `html` (element tree), `json` (data), `csv` (table), and `text` (text). Platforms can register custom formats built on the same base shapes.

- **JSON**:
  ```text
  object { "title": =title  "tags": array { each tag in tags { =tag } } }
  ```
- **CSV** (RFC 4180, every cell quoted, CRLF line endings, uniform cell count per row, spreadsheet formula triggers prefixed with `'` by default):
  ```text
  row { "name" "price" }  each item in items { row { =item.name =item.price } }
  ```
- **Text** (line breaks in values become spaces):
  ```text
  line { "Title: " =title }
  ```

## CLI and Language Server

```sh
loominate check [--config <file>] [--fix] [--json]
loominate check <file> ... [--schema <schema.json>] [--format <name>] [--common <a,b>]
                [--shared <a.loom,b.loom>] [--messages <messages.json>] [--fix] [--json]
loominate render <file> --data <data.json> [--config <file>]
loominate render <file> --data <data.json> [--schema <schema.json>] [--format <name>]
                 [--common <a,b>] [--shared <a.loom,b.loom>] [--messages <messages.json>]
loominate fmt [--config <file>] [--check] [<file> ...]
loominate view [--config <file>] [--out <file>]
loominate view <file> ... [--schema <schema.json>] [--format <name>] [--common <a,b>]
               [--shared <a.loom,b.loom>] [--messages <messages.json>] [--out <file>]
loominate lsp [--config <file>]
```

- **`loominate check`**: prints `file:line:column code message` (or a JSON array of `{ "file", "nodes", "diagnostics" }` objects with `--json`). Shared files are checked individually; template diagnostics originating in a shared file cite both files. `--fix` applies unambiguous auto-fixes in place before checking, prints `Fixed N file(s)` to stderr, and reports any remaining diagnostics.
- **`loominate render`**: checks a template, validates the JSON data file against the schema with `validateData` when a schema is configured, and writes the rendered output to stdout. Without view flags (`--schema`, `--format`, `--common`, `--shared`, `--messages`), it looks up the template in `loominate.config.json` (or renders schemaless if no config file exists and `--config` is omitted). On data validation failure, errors are printed to stderr as `<data file>: <path> <message>` followed by `Data validation failed against the schema; nothing was rendered.`, nothing is written to stdout, and exit code is `1`. Platform components produce no output and are listed on stderr. A trailing newline is appended only when stdout is a TTY.
- **`loominate fmt`**: formats the given files or every template and shared file in `loominate.config.json`. `--check` makes no changes and exits with `1` if any file needs formatting.
- **`loominate view`**: generates a single standalone HTML file (openable directly in a browser without a server) displaying each template's source, data definition (omitted when schemaless), structure diagram, diagnostics, and operation bound, with in-page template switching. Accepts either `--config <file>` (defaulting to `loominate.config.json`, with the same path confinement as `check`) or explicit template files and view flags. Writes HTML to `--out <file>` or to stdout when `--out` is omitted, and exits with `0` even when templates have diagnostics.

Exit code is `1` when diagnostics (except for `view`), data validation failures, render limit errors, or unformatted files (`fmt --check`) occur, and `2` on usage or configuration errors.

Example `loominate.config.json` (all paths must be relative and remain within the configuration file's directory; `messages` points to a JSON file of strings or plural objects; `messageKeys`, `security`, and `disable` are optional; views may omit `schema`):

```json
{
  "common": ["site"],
  "messages": "messages/en.json",
  "platformComponents": { "Cart": { "props": ["productId"] } },
  "views": [
    {
      "files": ["views/product.loom"],
      "shared": ["components/card.loom"],
      "schema": "schemas/product.json",
      "format": "html",
      "requiredComponents": []
    }
  ]
}
```

The language server (`loominate lsp`) provides diagnostics, completion, hover, formatting, and quick fixes over stdio, resolving views from the nearest `loominate.config.json` (other files are parsed for syntax errors). See [`editors/README.md`](./editors/README.md) for Neovim, Helix, and Zed setup (including `editors/tree-sitter-loom` and `editors/zed`), and [`editors/vscode/README.md`](./editors/vscode/README.md) for the VS Code extension (VS Code 1.82+).

See [`playground/README.md`](./playground/README.md) for the standalone browser playground in `playground/`.

## Specification

For the full language specification, design principles, JSON Schema subset, limits, and runtime constraints, read [`docs/design.md`](./docs/design.md).

## License

MIT
