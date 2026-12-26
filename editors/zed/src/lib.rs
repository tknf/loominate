use zed_extension_api::{self as zed, settings::LspSettings, LanguageServerId, Result};

/// The npm package providing the `loominate` command.
const PACKAGE: &str = "@tknf/loominate";

struct LoominateExtension;

impl zed::Extension for LoominateExtension {
    fn new() -> Self {
        Self
    }

    /// Starts `loominate lsp`: respects `lsp.loominate.binary` settings, then a locally installed
    /// package in `node_modules`, and finally `loominate` on `PATH`.
    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let binary = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.binary);

        let args = binary
            .as_ref()
            .and_then(|b| b.arguments.clone())
            .unwrap_or_else(|| vec!["lsp".to_string()]);

        let mut env = worktree.shell_env();
        if let Some(custom_env) = binary.as_ref().and_then(|b| b.env.as_ref()) {
            for (key, value) in custom_env {
                if let Some(existing) = env.iter_mut().find(|(k, _)| k == key) {
                    existing.1 = value.clone();
                } else {
                    env.push((key.clone(), value.clone()));
                }
            }
        }

        if let Some(path) = binary.and_then(|b| b.path) {
            return Ok(zed::Command { command: path, args, env });
        }

        let (os, _) = zed::current_platform();
        let bin = if os == zed::Os::Windows { "loominate.cmd" } else { "loominate" };
        // Verify the package is actually installed in this worktree's `node_modules` (not hoisted elsewhere).
        let local_installed = worktree
            .read_text_file("node_modules/@tknf/loominate/package.json")
            .is_ok();
        let command = if local_installed {
            format!("{}/node_modules/.bin/{bin}", worktree.root_path())
        } else {
            worktree.which("loominate").ok_or_else(|| {
                format!(
                    "the `loominate` command was not found; install {PACKAGE} in the project or globally with `npm install -g {PACKAGE}`"
                )
            })?
        };
        Ok(zed::Command { command, args, env })
    }
}

zed::register_extension!(LoominateExtension);
