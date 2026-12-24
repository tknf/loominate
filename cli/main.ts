#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkTemplate, type CheckOptions, type Diagnostic, type Node } from "../src/index.ts";
import { CONFIG_FILE, loadConfig, readSchema, type ResolvedView } from "./config.ts";
import { startLanguageServer } from "./lsp.ts";

const USAGE = `Usage:
  loominate check [--config <file>] [--json]
  loominate check <file> --schema <schema.json> [--format <name>] [--common <a,b>] [--json]
  loominate lsp [--config <file>]

The first form checks every template listed in ${CONFIG_FILE}. With --json, the output
includes the syntax tree and the diagnostics of each file.`;

type FileResult = {
  readonly file: string;
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
};

const checkFile = async (file: string, options: CheckOptions): Promise<FileResult> => {
  const source = await readFile(file, "utf8");
  return { file, ...checkTemplate(source, options) };
};

const printResults = (results: readonly FileResult[], json: boolean): void => {
  if (json) {
    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    return;
  }
  for (const { file, diagnostics } of results) {
    const name = relative(process.cwd(), file);
    for (const d of diagnostics) {
      process.stdout.write(`${name}:${d.loc.line}:${d.loc.column} ${d.code} ${d.message}\n`);
    }
  }
  const count = results.reduce((sum, r) => sum + r.diagnostics.length, 0);
  process.stderr.write(
    count === 0
      ? `Checked ${results.length} file(s): no problems\n`
      : `Checked ${results.length} file(s): ${count} problem(s)\n`,
  );
};

const runCheck = async (args: readonly string[]): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      config: { type: "string" },
      schema: { type: "string" },
      format: { type: "string" },
      common: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  let views: readonly ResolvedView[];
  if (positionals.length > 0) {
    if (values.schema === undefined) throw new Error("--schema is required when files are given");
    views = [
      {
        files: positionals.map((file) => resolve(file)),
        schemaPath: resolve(values.schema),
        options: {
          schema: await readSchema(resolve(values.schema)),
          common: (values.common ?? "").split(",").filter((name) => name !== ""),
          platformComponents: {},
          requiredComponents: [],
          format: values.format,
        },
      },
    ];
  } else {
    views = await loadConfig(resolve(values.config ?? CONFIG_FILE));
  }
  const results = await Promise.all(
    views.flatMap((view) => view.files.map((file) => checkFile(file, view.options))),
  );
  printResults(results, values.json);
  return results.some((r) => r.diagnostics.length > 0) ? 1 : 0;
};

const main = async (): Promise<number> => {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "check":
      return runCheck(args);
    case "lsp": {
      const { values } = parseArgs({
        args,
        options: {
          config: { type: "string" },
          stdio: { type: "boolean" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
      if (values.help) {
        process.stdout.write(`${USAGE}\n`);
        return 0;
      }
      startLanguageServer(values.config === undefined ? undefined : resolve(values.config));
      return -1;
    }
    case "--help":
    case "-h":
    case "help":
      process.stdout.write(`${USAGE}\n`);
      return 0;
    default:
      process.stderr.write(`${USAGE}\n`);
      return 2;
  }
};

main().then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`loominate: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  },
);
