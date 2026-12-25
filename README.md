# Loominate (`@tknf/loominate`)

Loominate is a template language, engine, and checker that renders views such as HTML, JSON, and CSV. It is designed for platforms where untrusted authors or AI create templates, and the platform accepts registrations and renders views. It runs on Cloudflare Workers with no runtime dependencies and targets three goals simultaneously: **fast** rendering via a compiled intermediate representation (IR), **robust** safety via structural parsing, JSON Schema type checking, context-aware escaping, and static complexity bounds, and **visualizable** diagnostics and syntax trees.

Template files use the `.loom` extension. See [`docs/design.md`](./docs/design.md) for the full specification.

## Install

```sh
npm install @tknf/loominate
```

The package is tree-shakeable: a Worker that only renders stored programs and imports only `render` bundles to about 18 kB minified (about 6.5 kB gzip).

## Quick Start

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

## Public API

Exported from `@tknf/loominate`:

- High-level: `compileTemplate(source, options)`, `checkTemplate(source, options)` → `{ nodes, diagnostics }`, `checkShared(shared, options)` → `{ nodes, diagnostics }`
- Low-level: `parse`, `check`, `compile`, `render(program, data, options?)` (`options.platform` is optional; `options.limit` defaults to `DEFAULT_LIMITS.ops`)
- Editor support: `completeTemplate(source, offset, options)`, `hoverTemplate(source, offset, options)`, `formatTemplate(source)`, `typeLabel`, `scan`
- Built-in formats: `HTML_FORMAT`, `JSON_FORMAT`, `CSV_FORMAT`, `TEXT_FORMAT`, `BUILTIN_FORMATS`
- Limits and IR version: `DEFAULT_LIMITS`, `RenderLimitError`, `IR_VERSION`, `IrVersionError`
- Types: `OutputFormat`, `TreeFormat`, `DataFormat`, `TableFormat`, `TextFormat`, `JsonSchema`, `Diagnostic`, `Program`, `Completion`, `Hover`, `ScanContext`, `ScanState`, `SharedSources`, `CheckObserver`

In `checkTemplate` and `compileTemplate` options, `common`, `platformComponents`, `requiredComponents`, and `shared` are optional. `shared` maps source names to source text (`SharedSources`) for shared component definitions. To register custom output formats, pass `formats: { name: OutputFormat }` to check/compile options and to render options.

## Language Features

- **Line comments**: `//` starts a comment running to the end of the line (standalone, after a node or `{`, inside `( )`, or after a condition, list, or `let`). `//` inside a string is text, and there are no block comments.
- **Values embedded in strings**: `{expr}` embeds a non-null string or number in text nodes, quoted attribute values, expression string literals, and data-form strings (e.g. `li(id="tag-{count}")` or `p { "Total: {count} items" }`), including filters, `??`, and inline `if`. Use `\{` for a literal `{`; `\"` and `\\` are also escaped. A URL attribute accepts embedded values only when the string starts with `#`.
- **Multi-line layout**: attribute lists inside `( )` and parenthesized expressions may span multiple lines.
- **Inline conditionals**: `if cond then a else if cond2 then b else c` (with optional `else`) inside expressions.
- **Conditional attributes & repeated `class`**: attributes accept `if cond`, are omitted on `null` (and on `false` for HTML boolean attributes and `hidden`), and `class` may be specified multiple times alongside `.name` shorthand.
- **Named values (`let`)**: `let name = value` with expressions, `object { }`, or `array { }` to filter and reshape lists within static complexity bounds.

## Output Formats

Built-in formats cover four base shapes: `html` (element tree), `json` (data), `csv` (table), and `text` (text). Platforms can register additional formats built on the same base shapes.

- **JSON**:
  ```text
  object { "title": =title  "tags": array { each tag in tags { =tag } } }
  ```
- **CSV** (RFC 4180, every cell quoted, CRLF line endings, every row must have the same number of cells):
  ```text
  row { "name" "price" }  each item in items { row { =item.name =item.price } }
  ```
- **Text** (line breaks in values become spaces):
  ```text
  line { "Title: " =title }
  ```

## CLI and Language Server

```sh
loominate check [--config <file>] [--json]
loominate check <file> --schema <schema.json> [--format <name>] [--common <a,b>] [--shared <a.loom,b.loom>] [--json]
loominate fmt [--config <file>] [--check] [<file> ...]
loominate lsp [--config <file>]
```

Diagnostic lines follow `file:line:column code message`. With `--json`, the CLI prints `{ "file", "nodes", "diagnostics" }` (the syntax tree and the diagnostics) for each file. `loominate check` also checks each shared file on its own; when checking a template, a diagnostic inside a shared file names both that file and the template that places the component. `loominate fmt` formats the given files or every template and shared file in `loominate.config.json`; with `--check` it changes nothing and exits with `1` if a file is not formatted. Run `loominate check --help` to print the usage. Exit code is `1` when problems are found and `2` on usage errors.

Example `loominate.config.json` (paths are relative to the configuration file):

```json
{
  "common": ["site"],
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

The language server (`loominate lsp`) provides diagnostics, completion, hover, and formatting over stdio, checking open templates and open shared files using the view that lists them in the nearest configuration file; other templates are only parsed.

The `editors/vscode` directory contains a VS Code extension with a TextMate grammar (`editors/vscode/syntaxes/loom.tmLanguage.json`) and language configuration for `.loom` files (syntax highlighting, bracket matching, `//` comments). Copy or link it into the VS Code extensions directory to use it.

## Specification

For the full language specification, design principles, JSON Schema subset, limits, and runtime constraints, read [`docs/design.md`](./docs/design.md).

## License

MIT
