# Changelog

## Unreleased

- Language: line comments (`//`), values embedded in strings (`{expr}`) with `\{` escape (alongside `\"` and `\\`), multi-line attribute lists and parenthesized expressions, inline conditional expressions (`if ... then ... else ...`), conditional attributes (`attr if cond`), `null` and boolean attribute handling (including HTML boolean attributes, `hidden`, and repeated `class` merging), and `let` declarations with expressions, `object { }`, and `array { }`.
- Engine and checker: `.loom` parser, JSON Schema (Draft 2020-12) type checker, unknown element name checks (`structure/unknown-element`), hints for syntax of other languages (`syntax/foreign`, expressions, and unknown filters), shared components (`shared`, `checkShared`), IR version checks (`IR_VERSION`, `IrVersionError`), optional render and check options, editor helpers (`completeTemplate`, `hoverTemplate`, `formatTemplate`, `typeLabel`, `scan`), static complexity bound calculation, IR compiler, and deterministic renderer with operation-count and output-length limits.
- Output formats: built-in `html`, `json`, `csv`, and `text` formats, plus support for platform-registered custom formats built on the four base shapes.
- CLI: `loominate check` to validate templates and shared files via `loominate.config.json` (`views[].shared`) or explicit flags (`--shared`), with human-readable and `--json` output, and `loominate fmt` (with `--check`) to format templates and shared files.
- Language server: `loominate lsp` speaking LSP over stdio to provide diagnostics, completion, hover, and formatting for open templates and shared files.
- Editors: VS Code extension in `editors/vscode` with a TextMate grammar and language configuration for `.loom` files.
