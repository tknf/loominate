use zed_extension_api::{self as zed, serde_json, LanguageServerId, Result};

/// The npm package that provides the `loominate` command.
const PACKAGE: &str = "@tknf/loominate";

struct LoominateExtension;

/// Whether the `package.json` text lists the package as a dependency of the project.
fn depends_on_package(package_json: &str) -> bool {
    let Ok(manifest) = serde_json::from_str::<serde_json::Value>(package_json) else {
        return false;
    };
    ["dependencies", "devDependencies"]
        .iter()
        .any(|section| manifest.get(section).and_then(|deps| deps.get(PACKAGE)).is_some())
}

impl zed::Extension for LoominateExtension {
    fn new() -> Self {
        Self
    }

    /// Starts `loominate lsp`: the command installed in the project, or the one on the `PATH`.
    fn language_server_command(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let (os, _) = zed::current_platform();
        let bin = if os == zed::Os::Windows { "loominate.cmd" } else { "loominate" };
        let installed = worktree
            .read_text_file("package.json")
            .is_ok_and(|text| depends_on_package(&text));
        let command = if installed {
            format!("{}/node_modules/.bin/{bin}", worktree.root_path())
        } else {
            worktree.which("loominate").ok_or_else(|| {
                format!(
                    "the `loominate` command was not found; add {PACKAGE} to the project or install it with `npm install -g {PACKAGE}`"
                )
            })?
        };
        Ok(zed::Command {
            command,
            args: vec!["lsp".to_string()],
            env: Vec::new(),
        })
    }
}

zed::register_extension!(LoominateExtension);
