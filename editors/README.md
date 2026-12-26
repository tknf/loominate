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

Add this to `languages.toml` in the Helix configuration directory (`~/.config/helix/` on Linux and macOS, `%AppData%\helix\` on Windows) or in a `.helix` folder in the project. This configuration follows the Helix documentation and has not been run in Helix. The repository has a Tree-sitter grammar in `editors/tree-sitter-loom`, but its highlight queries are written for Zed and have not been set up for Helix.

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

The repository provides a Tree-sitter grammar in `editors/tree-sitter-loom` and a Zed extension in `editors/zed`.

- `editors/tree-sitter-loom` contains `grammar.js`, the generated parser in `src/` (committed because editors compile it from the repository), and tests in `test/corpus`. One grammar covers every output format. After changing `grammar.js`, run `tree-sitter generate` and `tree-sitter test` in that directory with the Tree-sitter CLI. The grammar's tests pass with Tree-sitter CLI 0.27.
- `editors/zed` gives `.loom` files highlighting, bracket matching, indentation, and an outline of components from the grammar, and starts `loominate lsp` for diagnostics, completion, hover, formatting, and quick fixes.
- To install, run `zed: install dev extension` in Zed and choose the `editors/zed` directory. Rust installed through rustup is required because Zed compiles the extension; Zed downloads what it needs to compile the grammar and fetches the grammar from the GitHub repository at the commit named in `editors/zed/extension.toml`.
- The extension uses the project's `node_modules/.bin/loominate` when the project's `package.json` lists `@tknf/loominate` in `dependencies` or `devDependencies`; otherwise it runs `loominate` on `PATH`.

The published package contains `editors/README.md` and `editors/vscode`, not the grammar or the Zed extension; they are used from the repository.

The extension has not been installed or run in Zed. Its Rust code compiles with `cargo check`, and its query files load against the grammar with the Tree-sitter CLI.
