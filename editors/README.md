# Editors

`loominate lsp` is a language server that speaks LSP over stdio; any editor with an LSP client can start it for `.loom` files. It gives diagnostics, completion, hover, formatting, and quick fixes, and reads `loominate.config.json`. The `loominate` command must be on `PATH` (for example from `npm install -g @tknf/loominate`), or the editor's command must be the path to the project's `node_modules/.bin/loominate`.

## VS Code

See [`vscode/README.md`](./vscode/README.md) for the VS Code extension in `editors/vscode`.

## Neovim

Requires Neovim 0.11 or later, which has `vim.lsp.config()` and `vim.lsp.enable()`. This configuration was run on Neovim 0.12.

Add this to `init.lua`:

```lua
vim.filetype.add({ extension = { loom = 'loom' } })

vim.lsp.config['loominate'] = {
  cmd = { 'loominate', 'lsp' },
  filetypes = { 'loom' },
  root_markers = { 'loominate.config.json', '.git' },
}
vim.lsp.enable('loominate')
```

## Helix

Add this to `languages.toml` in the Helix configuration directory (`~/.config/helix/` on Linux and macOS, `%AppData%\helix\` on Windows) or in a `.helix` folder in the project. This configuration follows the Helix documentation and has not been run in Helix. Without a Tree-sitter grammar, Helix does not highlight the syntax.

```toml
[language-server.loominate]
command = "loominate"
args = ["lsp"]

[[language]]
name = "loom"
scope = "source.loom"
file-types = ["loom"]
roots = ["loominate.config.json"]
comment-tokens = "//"
indent = { tab-width = 2, unit = "  " }
language-servers = ["loominate"]
```

## Zed

Zed registers a language and its language server through an extension. An extension needs a Tree-sitter grammar for the language and Rust code that returns the command of the language server. This repository has no Tree-sitter grammar for `.loom`, so it does not provide a Zed extension.
