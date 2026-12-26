# Loominate (`@tknf/loominate`)

Loominate is a template language, engine, and checker that renders views such as HTML, JSON, and CSV. It is designed for platforms where untrusted authors or AI create templates, and the platform accepts registrations and renders views. It runs on Cloudflare Workers with no runtime dependencies and targets three goals simultaneously: **fast** rendering via a compiled intermediate representation (IR), **robust** safety via structural parsing, JSON Schema type checking, context-aware escaping, and static complexity bounds, and **visualizable** diagnostics and syntax trees.

Template files use the `.loom` extension. See [`docs/design.md`](./docs/design.md) for the full specification.

## Install

```sh
npm install @tknf/loominate
```

The package is tree-shakeable: a Worker that only renders stored programs and imports only `render` bundles to about 18 kB minified (about 6.5 kB gzip).

## Quick Start

Without a schema, templates can be compiled and rendered directly against any data:

```ts
import { compileTemplate, render } from "@tknf/loominate";

const result = compileTemplate("h1 { =title } ul { each item in items { li { =item.name } } }");
if (result.ok) render(result.program, { title: "Hello", items: [{ name: "a" }] });
```

With a JSON Schema data definition, the checker verifies field names, types, null handling, and static complexity bounds:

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

The default HTML rules are for templates whose authors the platform does not trust. When the platform trusts its templates, pass `security: false` to render a whole page (an `html` element is output with `<!DOCTYPE html>`):

```ts
import { compileTemplate } from "@tknf/loominate";

const source = `html(lang="en") {
  head {
    meta(charset="utf-8")
    title { =title }
    link(rel="stylesheet" href="/site.css")
    style { "body \\{ margin: 0 }" }
  }
  body {
    h1 { =title }
    script(src="/app.js")
  }
}`;

const result = compileTemplate(source, { schema, security: false });
```

You can also relax individual rules using `DEFAULT_SECURITY`, and turn off optional rules with `disable`:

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

- High-level: `compileTemplate(source, options?)`, `checkTemplate(source, options?)` → `{ nodes, diagnostics }`, `checkShared(shared, options?)` → `{ nodes, diagnostics }`, `validateData(schema, data, limit?)` → `DataProblem[]`
- Low-level: `parse`, `check`, `compile`, `render(program, data, options?)` (`options.platform` is optional; `options.limit` defaults to `DEFAULT_LIMITS.ops`)
- Editor support: `completeTemplate(source, offset, options)`, `hoverTemplate(source, offset, options)`, `formatTemplate(source)`, `applyFixes(source, diagnostics)`, `fixTemplate(source, base = "tree")`, `typeLabel`, `scan`
- Built-in formats: `HTML_FORMAT`, `JSON_FORMAT`, `CSV_FORMAT`, `TEXT_FORMAT`, `BUILTIN_FORMATS`
- Security defaults: `DEFAULT_SECURITY`
- Limits and IR version: `DEFAULT_LIMITS`, `RenderLimitError`, `IR_VERSION`, `IrVersionError`
- Types: `OutputFormat`, `TreeFormat`, `DataFormat`, `TableFormat`, `TextFormat`, `JsonSchema`, `DataProblem`, `Diagnostic`, `Fix`, `Suggestion`, `Program`, `Message`, `PluralMessage`, `Messages`, `Completion`, `Hover`, `ScanContext`, `ScanState`, `SharedSources`, `CheckObserver`, `SecurityRules`, `OptionalRule`

In `checkTemplate`, `compileTemplate`, and `checkShared`, the entire options object (and `schema` within it) is optional; `common`, `platformComponents`, `requiredComponents`, `shared`, `messages`, `messageKeys`, `security`, and `disable` are also optional. `security` (`SecurityRules | false`) configures HTML rules and `SecurityRules.formulas` (boolean, default `false`) for table formats. `disable` accepts `a11y/img-alt`, `structure/unknown-element`, `schema/description`, and `schema/max-items`. `shared` maps source names to source text (`SharedSources`) for shared component definitions. `messages` maps message keys to message strings or form objects (`PluralMessage`, with form names `zero`, `one`, `two`, `few`, `many`, and required `other`) in any one language so the checker can verify `t` keys, forms, and placeholders; `messageKeys` lists known keys alone without placeholder checks. At render time, pass messages (and an optional `plural` function) with `render(program, data, { context: { messages, plural: (count) => new Intl.PluralRules("ru").select(count) } })`. Without `plural`, `0` is `zero`, `1` is `one`, and every other count is `other`. `validateData(schema, data, limit = 20)` returns where data does not match a schema accepted by the checker (`{ path, message }`); `render` does not validate data itself. `applyFixes(source, diagnostics)` applies the `fix` field of each diagnostic, skipping fixes that overlap one already applied or have invalid offsets; `fixTemplate(source, base = "tree")` repeatedly applies parser diagnostic fixes (up to 50 passes), reading the template in the base shape of its format (`BaseForm`: `"tree"`, `"data"`, `"table"`, or `"text"`). Both ignore `suggestion`, which is a closest-name guess (offered as a non-preferred quick fix in `loominate lsp`). To register custom output formats, pass `formats: { name: OutputFormat }` to check/compile options and to render options.

## Language Features

- **Line comments**: `//` starts a comment running to the end of the line (standalone, after a node or `{`, inside `( )`, or after a condition, list, or `let`). `//` inside a string is text, and there are no block comments.
- **Values embedded in strings**: `{expr}` embeds a non-null string or number in text nodes, quoted attribute values, expression string literals, and data-form strings (e.g. `li(id="tag-{count}")` or `p { "Total: {count} items" }`), including filters, `??`, and inline `if`. Use `\{` for a literal `{`; `\"` and `\\` are also escaped. A URL attribute accepts embedded values only when the string starts with `#`.
- **Multi-line layout**: attribute lists inside `( )`, component prop lists, filter argument lists, and parenthesized expressions may span multiple lines.
- **Inline conditionals**: `if cond then a else if cond2 then b else c` (with optional `else`) inside expressions.
- **Conditional attributes & repeated `class`**: attributes accept `if cond`, are omitted on `null` (and on `false` for HTML boolean attributes and `hidden`), and `class` may be specified multiple times alongside `.name` shorthand.
- **Named values (`let`)**: `let name = value` with expressions, `object { }`, or `array { }` to filter and reshape lists within static complexity bounds.
- **Component content (`=slot`)**: placements can pass content in braces (`Card(title=work.title) { p { =work.summary } }`, or `Panel { ... }` without props), output with `=slot` in the component body in element tree formats (such as HTML).
- **Default prop values**: component definitions may give props literal defaults (`component Badge(label, tone = "plain", note = null) { ... }`), allowing placements to omit them.
- **Message placeholders (`t`)**: pass named values to localized messages (`="cart.items" | t(count=cart.count, name=user.name)`), checked against `CheckOptions.messages` when provided. Messages may also be objects of forms for a count: `{ "items": { "zero": "No items", "one": "{count} item", "other": "{count} items" } }` with `p { ="items" | t(count=cart.count) }` renders `<p>No items</p>`, `<p>1 item</p>`, and `<p>2 items</p>` for counts `0`, `1`, and `2`.
- **List item by position (`nth`)**: `works | nth(2)` returns the item at a 1-based position (a literal whole number from 1), or `null` if out of range.
- **Raw strings**: `"""text"""` writes text as is without escapes or embedded values (useful for CSS and JavaScript braces). May span lines as a text node.
- **JSON output (`json` filter)**: `value | json` writes a value as JSON text (only declared fields when a schema is provided). Inside `script`, `=value | json` is the only allowed value output and escapes `<`, `>`, `&`, U+2028, and U+2029 as `\u` sequences.

## Output Formats

Built-in formats cover four base shapes: `html` (element tree), `json` (data), `csv` (table), and `text` (text). Platforms can register additional formats built on the same base shapes.

- **JSON**:
  ```text
  object { "title": =title  "tags": array { each tag in tags { =tag } } }
  ```
- **CSV** (RFC 4180, every cell quoted, CRLF line endings, every row must have the same number of cells, spreadsheet formula characters prefixed with `'` by default):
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
loominate check <file> [--schema <schema.json>] [--format <name>] [--common <a,b>]
                [--shared <a.loom,b.loom>] [--messages <messages.json>] [--fix] [--json]
loominate render <file> --data <data.json> [--config <file>]
loominate render <file> --data <data.json> [--schema <schema.json>] [--format <name>]
                 [--common <a,b>] [--shared <a.loom,b.loom>] [--messages <messages.json>]
loominate fmt [--config <file>] [--check] [<file> ...]
loominate lsp [--config <file>]
```

Diagnostic lines follow `file:line:column code message`. With `--json`, the CLI prints `{ "file", "nodes", "diagnostics" }` (the syntax tree and the diagnostics) for each file. `loominate check` also checks each shared file on its own; when checking a template, a diagnostic inside a shared file names both that file and the template that places the component. With `--fix`, `loominate check` corrects templates and shared files in place before the check, prints `Fixed N file(s)` on standard error, and then reports any remaining problems with the usual exit code.

`loominate render` checks one template and writes its rendered output for a JSON data file to standard output. Without `--schema`, it uses the view that lists the template in `loominate.config.json`; when there is no configuration file and no `--config`, it renders without a schema; when a configuration file exists and does not list the template, it is an error asking for `--schema`. If the template has problems, they are printed in the same format as `check` and the exit code is `1`. After the template compiles, if a schema was given, the data file is validated against the schema with `validateData`; if there are problems, each is printed as `<data file>: <path> <message>` to standard error followed by `"The data does not match the data definition, so nothing is rendered."`, nothing is written to standard output, and the exit code is `1`. A render that exceeds a limit also exits with `1`. Platform components write nothing because the command has no platform renderers; the names of any that are rendered are listed on standard error. The output is written as is; when standard output is a terminal, a trailing newline is added if absent. The messages `t` returns come from `messages` in the configuration or from `--messages`.

`loominate fmt` formats the given files or every template and shared file in `loominate.config.json`; with `--check` it changes nothing and exits with `1` if a file is not formatted. Run `loominate check --help` to print the usage. Exit code is `1` when problems are found and `2` on usage errors.

Example `loominate.config.json` (paths are relative to the configuration file; `messages` names a JSON file mapping keys to message strings or form objects, used by `check`, `render`, and the language server as the `messages` option; `messageKeys` is also supported; optional top-level `security` accepts `false` or an object with `forbiddenElements`, `forbiddenAttributes`, `formulas`, `urlSchemes`, and `externalResources`, and `disable` accepts an array containing any of `a11y/img-alt`, `structure/unknown-element`, `schema/description`, and `schema/max-items`; a view may omit `schema`):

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

The language server (`loominate lsp`) provides diagnostics, completion, hover, formatting, and quick fixes over stdio, checking open templates and open shared files using the view that lists them in the nearest configuration file; other templates are only parsed. Any editor with an LSP client can start `loominate lsp` over standard input and output directly; see [`editors/README.md`](./editors/README.md) for Neovim, Helix, and Zed configurations (including the Tree-sitter grammar in `editors/tree-sitter-loom` and Zed extension in `editors/zed`).

The `editors/vscode` directory contains a VS Code extension (requires VS Code 1.82 or later) that provides syntax highlighting (TextMate grammar `editors/vscode/syntaxes/loom.tmLanguage.json` and language configuration) and starts `loominate lsp` for `.loom` files in trusted workspaces. It chooses the server command in order: `loominate.server.path` if set, `node_modules/.bin/loominate` in a workspace folder, or `loominate` on `PATH`. See [`editors/vscode/README.md`](./editors/vscode/README.md) for details and packaging instructions.

See [`playground/README.md`](./playground/README.md) for the browser playground in `playground/`.

## Specification

For the full language specification, design principles, JSON Schema subset, limits, and runtime constraints, read [`docs/design.md`](./docs/design.md).

## License

MIT
