# Playground

`playground/` builds a single-file HTML page for trying Loominate templates in a browser. The playground is not part of the published package.

## Build

```sh
vp run playground
```

This bundles the engine and writes `playground/dist/index.html`, containing the engine and all examples.

## What it shows

- A template editor
- Diagnostics, with a button that applies unambiguous auto-fixes
- Rendered preview and raw output
- Editable sample data, plus read-only schema and messages tabs
- A diagram linking each field of the schema (or inferred data shape when schemaless) to the template nodes that read it
- Operation bound, program size, and render time

## Adding an example

1. Add a `.loom` file in `playground/examples/`.
2. Add an entry to `playground/examples/examples.json` with `name`, `file`, and `format`. Optional fields:
   - `rules: "off"` checks the example with security rules disabled.
   - `schema: false` checks the example without a schema.
   - `problems: true` marks an example that demonstrates diagnostics.
3. Run `vp run test` — `test/playground.test.ts` verifies that every example without `problems: true` compiles and renders (with output containing `"The Quiet Harbor"`), and that every `problems: true` example reports multiple diagnostics (more than 3) with at least one auto-fix.

The examples share `schema.json`, `data.json`, and `messages.json` in `playground/examples/`.
