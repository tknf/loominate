# Playground

`playground/` builds a single-file HTML page for trying Loominate templates in a browser. The playground is not part of the published package.

## Build

```sh
vp run playground
```

This bundles the engine and writes `playground/dist/index.html`, which contains the engine and all examples.

## What it shows

- A template editor
- Diagnostics, with a button that applies the certain fixes
- The rendered preview and raw output
- Editable data, the data definition, and messages
- A diagram linking each field of the data definition (or the data, when there is no definition) to the parts of the template that read it
- The operation bound, program size, and render time

## Adding an example

1. Add a `.loom` file in `playground/examples/`.
2. Add an entry to `playground/examples/examples.json` with `name`, `file`, and `format`. Optional fields:
   - `rules: "off"` checks the example with the HTML rules disabled.
   - `schema: false` checks the example without a data definition.
   - `problems: true` marks an example that demonstrates diagnostics.
3. Run `vp run test` — `test/playground.test.ts` checks that every example without `problems: true` compiles and renders (with output containing `"The Quiet Harbor"`), and that every `problems: true` example reports diagnostics with at least one fix.

The examples share `schema.json`, `data.json`, and `messages.json` in `playground/examples/`.
