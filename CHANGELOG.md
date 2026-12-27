# Changelog

## Unreleased

### Engine and Checker

- Reported inline content (`"..."`, `"""..."""`, or `=expr`) written on the same line after a non-void HTML element without braces as `syntax/foreign`, showing the author's element head and content alongside an unambiguous `fix` wrapping through end-of-line in `{ ... }` (falling back to a concise message without a `fix` when `{` or `}` follows on the same line).
- Improved `filter/date-format` diagnostics for runs combining known `date` tokens (such as `DDTHH` or `MMDD`) to advise separating tokens with non-letter characters and splitting literal `T` across two `date` filters, instead of showing the unrelated `"Due: "` example.

## 0.1.2

### Engine and Checker

- Validated `date(format)` format strings (`filter/date-format`) with or without a schema using a tokenizer shared with the renderer: every contiguous ASCII letter run must match `YYYY`, `MM`, `M`, `DD`, `D`, `HH`, `H`, or `mm`, and `%` is rejected. Fully convertible `strftime` formats attach an unambiguous `fix`, case mistakes attach a `suggestion`, and unknown letter runs direct authors to write literal ASCII text outside the filter.

### CLI

- Added `loominate view` to generate a single standalone HTML file showing each template's data definition (omitted when schemaless), structure diagram, diagnostics, and operation bound, sharing its diagram module (`diagram/`) with `playground/`.

## 0.1.1

### Tooling and CI

- Added GitHub Actions workflows for CI (Node 22 and 24) and OIDC Trusted Publishing (`release.yml`) with provenance.
- Relaxed wall-clock timing thresholds in tests for shared CI runners.

## 0.1.0

### Language

- Brace-delimited `.loom` template syntax with `//` line comments, `"..."` strings with `{expr}` interpolation (`\"`, `\\`, `\{` escapes), and verbatim `"""..."""` raw strings.
- Multi-line layout for attribute lists, component prop lists, filter arguments, and parenthesized expressions.
- Inline conditionals (`if ... then ... else ...`), conditional attributes (`attr if cond`), null/boolean attribute handling (`hidden` and HTML boolean attributes), repeated `class` merging, and quoted attributes and props followed by filters.
- `let` bindings (expressions, `object { }`, `array { }`), component slots (`=slot` in element-tree formats), literal default values for component props, and relative URL string literals.
- Built-in filters: `upcase`, `downcase`, `strip`, `truncate`, `size`, `first`, `last`, `nth`, `take`, `skip`, `reverse`, `where`, `join`, `date`, `number`, `t` (named placeholders and CLDR plural forms), and `json` (declared fields only with a schema; safe `\uXXXX` escaping inside `<script>`).
- Raw text handling inside `<script>` and `<style>` (with split-tag/loop breakout detection) and automatic `<!DOCTYPE html>` before `<html>`.

### Engine and Checker

- `.loom` parser, JSON Schema (Draft 2020-12) type checker with optional `schema`, and `validateData` (`DataProblem`, bounded depth and visit count).
- Configurable security rules (`CheckOptions.security`, `DEFAULT_SECURITY`, `SecurityRules` including table `formulas`, `security: false`, `Program.schemes`, `Program.formulas`, `IR_VERSION` 4) and `CheckOptions.disable` (`OptionalRule`).
- Context-aware HTML escaping, URL scheme and external resource checks (including `srcset` / `imagesrcset` / `ping` / `attributionsrc`), and RCDATA/RAWTEXT/PLAINTEXT and foreign-content mXSS protection (`<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, `<plaintext>`, `<noscript>`, `<svg>`, `<math>`).
- Unknown HTML element checks (`structure/unknown-element`), foreign-language syntax hints, unambiguous auto-fixes (`fix`, `applyFixes`, `fixTemplate`), and closest-name guesses (`suggestion`).
- Shared components (`shared`, `checkShared`), static complexity bounds (including `=slot` expansion and `take(n)`), IR compiler, and deterministic renderer with operation-count (including string-length work) and output-length limits.
- Editor helpers: `completeTemplate`, `hoverTemplate`, `formatTemplate`, `typeLabel`, and `scan`.

### Output Formats

- Built-in `html`, `json`, `csv` (with default formula-injection protection), and `text` formats, plus platform-registered custom formats built on the four base shapes.

### CLI and Language Server

- `loominate check` (with `--fix` and `--json`), `loominate render` (validates data with `validateData`), and `loominate fmt` (with `--check`), configured via `loominate.config.json` (with directory-confined paths) or explicit flags.
- `loominate lsp` over stdio providing diagnostics, completion, hover, formatting, and quick fixes.

### Editors and Playground

- VS Code extension (`editors/vscode`), Tree-sitter grammar (`editors/tree-sitter-loom`), Zed extension (`editors/zed`), and Neovim/Helix setup (`editors/README.md`).
- Standalone single-file browser playground (`vp run playground`).
