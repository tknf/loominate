# Working Rules for Loominate (`@tknf/loominate`)

This document specifies repository-specific rules in addition to general development conventions. The Loominate specification is defined in `docs/design.md`.

## Write repository artifacts in English

Code, comments, diagnostic messages, test names, documents, and commit messages are written in English.

## Specification Document

- Read the relevant section of `docs/design.md` before changing the implementation. If an implementation needs to differ from the specification, propose a change to `docs/design.md` first.
- Design documents state only current facts, reasons, and invariants. Put history, dates, work status, and issue numbers in commit messages, PRs, and issues.
- Design Loominate as a generic engine. Do not put platform- or service-specific details or background in the repository, commit messages, or issues.
- Do not change the syntax, rendering speed targets, default limit values, or file extension defined in `docs/design.md` without user approval. Do not change them for implementation convenience.

## Engine and Checker Constraints

The engine and checker run on Cloudflare Workers. The CLI and LSP run on Node.js.

- In engine and checker code, do not use `eval`, `new Function`, the `Function` constructor, `WebAssembly.compile`, or any other mechanism that generates code from strings or bytes. Templates are compiled to an intermediate representation (IR) and executed directly by the engine.
- In engine and checker code, do not use `node:` modules, the filesystem, or Node.js-specific globals. Use only APIs available in both ECMAScript and Workers. Use Node.js APIs only in CLI and LSP code. `src/` is type-checked with its own `tsconfig.json` that has no Node.js types; `cli/` (the CLI and language server) runs on Node.js and has its own tsconfig with Node.js types.
- Engine output must always be identical for the same template and data. Do not let output depend on non-deterministic calls such as `Date.now` or `Math.random`.
- Enforce rendering limits by operation count, not elapsed time.

## Adding Dependencies

- Do not add runtime dependencies (`dependencies`) to the engine and checker. If one is necessary, present the reason and alternatives and obtain user approval.
- Add development dependencies (`devDependencies`) only when actually used. Do not introduce unused tools.
- Accept JSON Schema and Standard JSON Schema without creating a custom schema builder in Loominate.

## Verifying External Specifications

Check official documentation, type definitions, or source code for external specifications (such as JSON Schema, `@standard-schema/spec`, Cloudflare Workers, and LiquidJS) before writing code or documentation about them.

## Commands

| Purpose                      | Command                                            |
| ---------------------------- | -------------------------------------------------- |
| Format, lint, and type-check | `vp run check`                                     |
| Test                         | `vp run test`                                      |
| Coverage                     | `vp run coverage`                                  |
| Build                        | `vp run build`                                     |
| Benchmark                    | `vp run bench` (add `--workerd` for local workerd) |
