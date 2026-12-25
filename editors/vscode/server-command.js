"use strict";

const { join } = require("node:path");

/**
 * The command that starts the language server: the configured path, the CLI installed in a
 * workspace folder, or `loominate` on the PATH.
 *
 * @param {object} input
 * @param {string} input.configured The `loominate.server.path` setting; empty when not set.
 * @param {readonly string[]} input.folders The paths of the workspace folders.
 * @param {string} input.platform `process.platform`.
 * @param {(path: string) => boolean} input.exists Whether a file exists.
 * @returns {string}
 */
const serverCommand = ({ configured, folders, platform, exists }) => {
  if (configured !== "") return configured;
  const bin = platform === "win32" ? "loominate.cmd" : "loominate";
  for (const folder of folders) {
    const local = join(folder, "node_modules", ".bin", bin);
    if (exists(local)) return local;
  }
  return bin;
};

module.exports = { serverCommand };
