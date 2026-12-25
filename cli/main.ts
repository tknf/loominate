#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkShared,
  checkTemplate,
  formatTemplate,
  type CheckOptions,
  type Diagnostic,
  type Node,
} from "../src/index.ts";
import { CONFIG_FILE, loadConfig, readSchema, readShared, type ResolvedView } from "./config.ts";
import { startLanguageServer } from "./lsp.ts";

const USAGE = `Usage:
  loominate check [--config <file>] [--json]
  loominate check <file> --schema <schema.json> [--format <name>] [--common <a,b>]
                  [--shared <a.loom,b.loom>] [--json]
  loominate fmt [--config <file>] [--check] [<file> ...]
  loominate lsp [--config <file>]

The first form checks every template listed in ${CONFIG_FILE}. With --json, the output
includes the syntax tree and the diagnostics of each file.

fmt formats the given files, or every template and shared file listed in ${CONFIG_FILE}.
With --check, it changes nothing and exits with 1 if a file is not formatted.`;

type FileResult = {
  readonly file: string;
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
};

const checkFile = async (file: string, options: CheckOptions): Promise<FileResult> => {
  const source = await readFile(file, "utf8");
  return { file, ...checkTemplate(source, options) };
};

/** Checks the shared files of a view on their own and returns one result per file. */
const checkSharedFiles = (view: ResolvedView): FileResult[] => {
  const { shared } = view.options;
  if (shared === undefined) return [];
  const { nodes, diagnostics } = checkShared(shared, view.options);
  return view.sharedPaths.map((file) => ({
    file,
    nodes: nodes.filter((node) => node.loc.file === file),
    diagnostics: diagnostics.filter((d) => d.loc.file === file),
  }));
};

/** One line per diagnostic. A diagnostic inside a shared file names that file and the template. */
const linesOf = ({ file, diagnostics }: FileResult): string[] => {
  const name = relative(process.cwd(), file);
  return diagnostics.map((d) => {
    const inShared = d.loc.file !== undefined && d.loc.file !== file;
    const where = inShared ? relative(process.cwd(), d.loc.file ?? file) : name;
    const suffix = inShared ? ` (placed in ${name})` : "";
    return `${where}:${d.loc.line}:${d.loc.column} ${d.code} ${d.message}${suffix}`;
  });
};

const printResults = (results: readonly FileResult[], json: boolean): void => {
  if (json) {
    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    return;
  }
  for (const result of results) {
    for (const line of linesOf(result)) process.stdout.write(`${line}\n`);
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
      shared: { type: "string" },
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
    const list = (value: string | undefined): string[] =>
      (value ?? "").split(",").filter((item) => item !== "");
    const sharedPaths = list(values.shared).map((file) => resolve(file));
    views = [
      {
        files: positionals.map((file) => resolve(file)),
        schemaPath: resolve(values.schema),
        sharedPaths,
        options: {
          schema: await readSchema(resolve(values.schema)),
          common: list(values.common),
          format: values.format,
          shared: await readShared(sharedPaths),
        },
      },
    ];
  } else {
    views = await loadConfig(resolve(values.config ?? CONFIG_FILE));
  }
  const templates = await Promise.all(
    views.flatMap((view) => view.files.map((file) => checkFile(file, view.options))),
  );
  const results = [...views.flatMap(checkSharedFiles), ...templates];
  printResults(results, values.json);
  return results.some((r) => r.diagnostics.length > 0) ? 1 : 0;
};

const runFormat = async (args: readonly string[]): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      config: { type: "string" },
      check: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const files =
    positionals.length > 0
      ? positionals.map((file) => resolve(file))
      : (await loadConfig(resolve(values.config ?? CONFIG_FILE))).flatMap((view) => [
          ...view.files,
          ...view.sharedPaths,
        ]);
  let changed = 0;
  // A file may be listed by several views; format it once.
  for (const file of new Set(files)) {
    const source = await readFile(file, "utf8");
    const formatted = formatTemplate(source);
    if (formatted === source) continue;
    changed++;
    process.stdout.write(`${relative(process.cwd(), file)}\n`);
    if (!values.check) await writeFile(file, formatted);
  }
  const count = new Set(files).size;
  process.stderr.write(
    values.check
      ? `Checked ${count} file(s): ${changed} not formatted\n`
      : `Formatted ${changed} of ${count} file(s)\n`,
  );
  return values.check && changed > 0 ? 1 : 0;
};

const main = async (): Promise<number> => {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "check":
      return runCheck(args);
    case "fmt":
      return runFormat(args);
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
