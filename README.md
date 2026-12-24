# Loominate (`@tknf/loominate`)

Loominate is a template language, engine, and checker that renders views such as HTML, JSON, and CSV. It is designed for platforms where untrusted authors or AI create templates, and the platform accepts registrations and renders views. It runs on Cloudflare Workers with no runtime dependencies and targets three goals simultaneously: **fast** rendering via a compiled intermediate representation (IR), **robust** safety via structural parsing, JSON Schema type checking, context-aware escaping, and static complexity bounds, and **visualizable** diagnostics and syntax trees.

Template files use the `.loom` extension. See [`docs/design.md`](./docs/design.md) for the full specification.

## Install

```sh
npm install @tknf/loominate
```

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
  common: [],
  platformComponents: {},
  requiredComponents: [],
  format: "html",
});

if (!result.ok) {
  console.error(result.diagnostics);
} else {
  const html = render(
    result.program,
    { title: "Hello" },
    {
      platform: {},
      limit: 100_000,
    },
  ); // "<h1>Hello</h1>"
}
```

## Public API

Exported from `@tknf/loominate`:

- High-level: `compileTemplate(source, options)`, `checkTemplate(source, options)` → `{ nodes, diagnostics }`
- Low-level: `parse`, `check`, `compile`, `render`
- Built-in formats: `HTML_FORMAT`, `JSON_FORMAT`, `CSV_FORMAT`, `TEXT_FORMAT`, `BUILTIN_FORMATS`
- Limits: `DEFAULT_LIMITS`, `RenderLimitError`
- Types: `OutputFormat`, `TreeFormat`, `DataFormat`, `TableFormat`, `TextFormat`, `JsonSchema`, `Diagnostic`, `Program`

To register custom output formats, pass `formats: { name: OutputFormat }` to check/compile options and to render options.

## Language Features

- **String escapes**: `\"` and `\\` are unescaped in text nodes, quoted attribute values, expression string literals, and data-form keys and strings.
- **Multi-line layout**: attribute lists inside `( )` and parenthesized expressions may span multiple lines.
- **Inline conditionals**: `if cond then a else if cond2 then b else c` (with optional `else`) inside expressions.
- **Conditional attributes & repeated `class`**: attributes accept `if cond`, omit on `null` or `false` (for HTML boolean attributes and `hidden`), and `class` may be specified multiple times alongside `.name` shorthand.
- **Named values (`let`)**: `let name = value` with expressions, `object { }`, or `array { }` to filter and reshape lists within static complexity bounds.

## Output Formats

Built-in formats cover four base shapes: `html` (element tree), `json` (data), `csv` (table), and `text` (line). Platforms can register additional formats built on the same base shapes.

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
loominate check [--config <file>] [--json]          # checks every view in loominate.config.json
loominate check <file> --schema <schema.json> [--format <name>] [--common <a,b>] [--json]
loominate lsp [--config <file>]                      # Language Server Protocol over stdio, publishes diagnostics
```

Diagnostic lines follow `file:line:column code message`. With `--json`, the CLI prints `{ "file", "nodes", "diagnostics" }` (the syntax tree and the diagnostics) for each file. Run `loominate check --help` to print the usage. Exit code is `1` when problems are found and `2` on usage errors.

Example `loominate.config.json` (paths are relative to the configuration file):

```json
{
  "common": ["site"],
  "platformComponents": { "Cart": { "props": ["productId"] } },
  "views": [
    {
      "files": ["views/product.loom"],
      "schema": "schemas/product.json",
      "format": "html",
      "requiredComponents": []
    }
  ]
}
```

The language server checks an open template using the view that lists it in the nearest configuration file; other templates are only parsed.

## Specification

For the full language specification, design principles, JSON Schema subset, limits, and runtime constraints, read [`docs/design.md`](./docs/design.md).

## License

MIT
