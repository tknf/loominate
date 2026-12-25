"use strict";

const { existsSync } = require("node:fs");
const vscode = require("vscode");
const { LanguageClient, TransportKind } = require("vscode-languageclient/node");
const { serverCommand } = require("./server-command.js");

/** The client of the running server; `undefined` until the server has started. */
let client;

/** Starts `loominate lsp` and connects it to the open `.loom` documents. */
const start = async () => {
  const command = serverCommand({
    configured: vscode.workspace.getConfiguration("loominate").get("server.path", ""),
    folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    platform: process.platform,
    exists: existsSync,
  });
  const started = new LanguageClient(
    "loominate",
    "Loominate",
    {
      command,
      args: ["lsp"],
      transport: TransportKind.stdio,
      // A `.cmd` file runs only through a shell.
      options: { shell: process.platform === "win32" },
    },
    { documentSelector: [{ scheme: "file", language: "loom" }] },
  );
  try {
    await started.start();
    client = started;
  } catch {
    void vscode.window.showErrorMessage(
      `Loominate: could not start \`${command} lsp\`. Install @tknf/loominate in the workspace, or set loominate.server.path.`,
    );
  }
};

/** Called by the editor when a `.loom` file is opened. `context` is its `ExtensionContext`. */
exports.activate = async (context) => {
  // The server is a program of the workspace, so it starts only in a trusted workspace.
  if (vscode.workspace.isTrusted) {
    await start();
    return;
  }
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(start));
};

exports.deactivate = () => client?.stop();
