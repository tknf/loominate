# Loominate for VS Code

Syntax highlighting and language server support for `.loom` template files.

## What it provides

- Syntax highlighting using the TextMate grammar (`syntaxes/loom.tmLanguage.json`) and language configuration (bracket matching, `//` comments).
- Language server integration (`loominate lsp`) for `.loom` files, providing diagnostics, completion, hover, formatting, and quick fixes.

The server finds `loominate.config.json` in the directory of each open file or its ancestors.

## Requirements

- VS Code 1.82 or later.
- `@tknf/loominate` installed in the workspace or `loominate` available on `PATH` (for language server features).

The extension depends on `vscode-languageclient` (a dependency of the extension only, not of the Loominate engine).

## Server command resolution

The extension chooses the server command in this order:

1. The `loominate.server.path` setting, if set.
2. `node_modules/.bin/loominate` (`loominate.cmd` on Windows) inside a workspace folder.
3. `loominate` (`loominate.cmd` on Windows) on `PATH`.

A project that has `@tknf/loominate` installed needs no setting. If the server fails to start, the extension shows an error message suggesting installing `@tknf/loominate` in the workspace or setting `loominate.server.path`.

## Workspace Trust

Because the server can run an executable from the workspace, the extension starts it only in a trusted workspace (VS Code Workspace Trust). In an untrusted workspace, only syntax highlighting is active, and workspace-level `loominate.server.path` settings are ignored.

## Build and install

In `editors/vscode`, run:

```sh
npm install
npx @vscode/vsce package
```

This writes `loominate-0.1.0.vsix`. Install it with VS Code's "Install from VSIX" command.

Use `npm` here because `@vscode/vsce` resolves dependencies through `npm`.

## Other editors

Any editor with an LSP client can start `loominate lsp` over standard input and output directly.
