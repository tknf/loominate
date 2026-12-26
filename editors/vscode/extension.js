"use strict";

const { existsSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const vscode = require("vscode");
const { LanguageClient, TransportKind } = require("vscode-languageclient/node");
const { serverCommand } = require("./server-command.js");

/** Active LSP client instance; `undefined` when stopped. */
let client;
/** Guard against overlapping `start()` calls. */
let starting = false;

/** Builds server launch options without relying on `shell: true` (avoids space/metacharacter issues on Windows). */
const serverOptions = (command) => {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    // Prefer running the installed CLI entrypoint directly with Node to bypass `cmd.exe` entirely.
    const cliEntry = resolve(dirname(command), "..", "@tknf", "loominate", "dist", "cli.mjs");
    if (existsSync(cliEntry)) {
      return { command: "node", args: [cliEntry, "lsp"], transport: TransportKind.stdio };
    }
    if (/["\r\n%]/.test(command)) {
      throw new Error(`Unsupported characters in server path: ${command}`);
    }
    // `cmd.exe /s /c` strips the outermost pair of quotes, leaving `"<command>" lsp` intact.
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `""${command}" lsp"`],
      transport: TransportKind.stdio,
      options: { windowsVerbatimArguments: true },
    };
  }
  return { command, args: ["lsp"], transport: TransportKind.stdio };
};

/** Starts `loominate lsp` and connects it to open `.loom` documents. */
const start = async () => {
  if (client !== undefined || starting) return;
  starting = true;
  const command = serverCommand({
    configured: vscode.workspace.getConfiguration("loominate").get("server.path", ""),
    folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    platform: process.platform,
    exists: existsSync,
  });
  let started;
  try {
    started = new LanguageClient("loominate", "Loominate", serverOptions(command), {
      documentSelector: [{ scheme: "file", language: "loom" }],
    });
    client = started;
    await started.start();
  } catch {
    if (started !== undefined && client === started) client = undefined;
    await started?.dispose().catch(() => {});
    void vscode.window.showErrorMessage(
      `Loominate: could not start \`${command} lsp\`. Install @tknf/loominate in the workspace, or set loominate.server.path.`,
    );
  } finally {
    starting = false;
  }
};

/** Called by VS Code when a `.loom` file is opened. */
exports.activate = async (context) => {
  // The server may run an executable from the workspace, so only start in trusted workspaces.
  if (vscode.workspace.isTrusted) {
    await start();
    return;
  }
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(start));
};

exports.deactivate = () => {
  const active = client;
  client = undefined;
  return active?.stop();
};
