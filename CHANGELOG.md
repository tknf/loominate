# Changelog

## Unreleased

- Language: string escapes (`\"`, `\\`), multi-line attribute lists and parenthesized expressions, inline conditional expressions (`if ... then ... else ...`), conditional attributes (`attr if cond`), `null` and boolean attribute handling (including HTML boolean attributes, `hidden`, and repeated `class` merging), and `let` declarations with expressions, `object { }`, and `array { }`.
- Engine and checker: `.loom` parser, JSON Schema (Draft 2020-12) type checker, static complexity bound calculation, IR compiler, and deterministic renderer with operation-count and output-length limits.
- Output formats: built-in `html`, `json`, `csv`, and `text` formats, plus support for platform-registered custom formats built on the four base shapes.
- CLI: `loominate check` to validate templates via `loominate.config.json` or explicit flags, with human-readable and `--json` output.
- Language server: `loominate lsp` speaking LSP over stdio to publish diagnostics for open templates.
