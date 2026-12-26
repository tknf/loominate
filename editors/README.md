# Editors

`loominate lsp` is a language server speaking LSP over stdio; any editor with an LSP client can run it for `.loom` files. It provides diagnostics, completion, hover, formatting, and quick fixes, and reads `loominate.config.json`. Either install `loominate` on `PATH` (for example via `npm install -g @tknf/loominate`) or point the editor at the project's `node_modules/.bin/loominate`.

## VS Code

See [`vscode/README.md`](./vscode/README.md) for the VS Code extension in `editors/vscode`.

## Neovim

Requires Neovim 0.11 or later (`vim.lsp.config()` and `vim.lsp.enable()`).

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

Add this to `languages.toml` in the Helix configuration directory (`~/.config/helix/` on Linux and macOS, `%AppData%\helix\` on Windows) or in a `.helix` folder in the project. The repository includes a Tree-sitter grammar in `editors/tree-sitter-loom`, though its highlight queries target Zed rather than Helix.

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

- `editors/tree-sitter-loom` contains `grammar.js`, the generated parser in `src/` (committed so editors can compile it directly from the repository), and corpus tests in `test/corpus`. One grammar covers all output formats. After editing `grammar.js`, run `tree-sitter generate` and `tree-sitter test` in that directory.
- `editors/zed` provides syntax highlighting, bracket matching, indentation, and component outlines for `.loom` files, and starts `loominate lsp` for diagnostics, completion, hover, formatting, and quick fixes.
- To install locally, run `zed: install dev extension` in Zed and select the `editors/zed` directory. Rust installed via `rustup` is required so Zed can compile the extension; Zed fetches the Tree-sitter grammar from GitHub at the commit specified in `editors/zed/extension.toml`.
- Server command resolution: respects `lsp.loominate.binary` in Zed `settings.json`, otherwise uses `node_modules/.bin/loominate` when `@tknf/loominate` is installed in the worktree's `node_modules`, and otherwise falls back to `loominate` on `PATH` using the worktree's shell environment.

The published npm package includes `editors/README.md` and `editors/vscode`; the Tree-sitter grammar and Zed extension are installed from the repository.
