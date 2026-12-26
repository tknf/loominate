#!/usr/bin/env node
import { access, readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  BUILTIN_FORMATS,
  checkShared,
  checkTemplate,
  compileTemplate,
  fixTemplate,
  formatTemplate,
  render,
  RenderLimitError,
  validateData,
  type BaseForm,
  type CheckOptions,
  type Diagnostic,
  type Node,
} from "../src/index.ts";
import {
  CONFIG_FILE,
  loadConfig,
  readJson,
  readMessages,
  readSchema,
  readShared,
  type ResolvedView,
} from "./config.ts";
import { startLanguageServer } from "./lsp.ts";

const USAGE = `Usage:
  loominate check [--config <file>] [--fix] [--json]
  loominate check <file> [--schema <schema.json>] [--format <name>] [--common <a,b>]
                  [--shared <a.loom,b.loom>] [--messages <messages.json>] [--fix] [--json]
  loominate render <file> --data <data.json> [--config <file>]
  loominate render <file> --data <data.json> [--schema <schema.json>] [--format <name>]
                   [--common <a,b>] [--shared <a.loom,b.loom>] [--messages <messages.json>]
  loominate fmt [--config <file>] [--check] [<file> ...]
  loominate lsp [--config <file>]

The first form checks every template listed in ${CONFIG_FILE}. With --json, the output
includes the syntax tree and the diagnostics of each file. With --fix, problems that have one
certain correction, such as \`&&\` for \`and\`, are corrected in the files before the check.
The second form checks the given files; without --schema, they read any name from the data.

render checks one template and writes its output for the data of a JSON file. Without --schema,
the template takes the view that lists it in ${CONFIG_FILE}, or, when there is no such file and
no --config, it reads any name from the data. Data that does not match the schema is reported
and nothing is rendered. Platform components write nothing.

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

type ViewFlags = {
  readonly schema?: string;
  readonly format?: string;
  readonly common?: string;
  readonly shared?: string;
  readonly messages?: string;
};

/** The view the command line describes for the given files. */
const viewOf = async (files: readonly string[], flags: ViewFlags): Promise<ResolvedView> => {
  const list = (value: string | undefined): string[] =>
    (value ?? "").split(",").filter((item) => item !== "");
  const sharedPaths = list(flags.shared).map((file) => resolve(file));
  return {
    files: files.map((file) => resolve(file)),
    schemaPath: flags.schema === undefined ? undefined : resolve(flags.schema),
    sharedPaths,
    options: {
      schema: flags.schema === undefined ? undefined : await readSchema(resolve(flags.schema)),
      common: list(flags.common),
      format: flags.format,
      shared: await readShared(sharedPaths),
      messages:
        flags.messages === undefined ? undefined : await readMessages(resolve(flags.messages)),
    },
  };
};

/** The base shape of the format of a view. The command knows the built-in formats only. */
const baseOfView = (view: ResolvedView): BaseForm => {
  const name = view.options.format ?? "html";
  return (Object.hasOwn(BUILTIN_FORMATS, name) ? BUILTIN_FORMATS[name]?.base : undefined) ?? "tree";
};

/**
 * Corrects the problems that have one certain correction, in the templates and shared files of
 * the views, and returns the number of files changed.
 */
const fixFiles = async (views: readonly ResolvedView[]): Promise<number> => {
  let changed = 0;
  // A file may be listed by several views; fix it once, for the first view that lists it.
  const bases = new Map<string, BaseForm>();
  for (const view of views) {
    for (const file of [...view.files, ...view.sharedPaths]) {
      if (!bases.has(file)) bases.set(file, baseOfView(view));
    }
  }
  for (const [file, base] of bases) {
    const source = await readFile(file, "utf8");
    const fixed = fixTemplate(source, base);
    if (fixed === source) continue;
    changed++;
    await writeFile(file, fixed);
  }
  return changed;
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
      messages: { type: "string" },
      fix: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (positionals.length === 0 && values.schema !== undefined) {
    throw new Error("--schema takes the files to check");
  }
  const load = async (): Promise<readonly ResolvedView[]> =>
    positionals.length === 0
      ? loadConfig(resolve(values.config ?? CONFIG_FILE))
      : [await viewOf(positionals, values)];
  let views = await load();
  if (values.fix) {
    const fixed = await fixFiles(views);
    process.stderr.write(`Fixed ${fixed} file(s)\n`);
    // The views hold the text of the shared files, so read them again after a fix.
    if (fixed > 0) views = await load();
  }
  const templates = await Promise.all(
    views.flatMap((view) => view.files.map((file) => checkFile(file, view.options))),
  );
  const results = [...views.flatMap(checkSharedFiles), ...templates];
  printResults(results, values.json);
  return results.some((r) => r.diagnostics.length > 0) ? 1 : 0;
};

/**
 * Renders one template with the data of a JSON file and writes the output. The view comes from
 * `--schema`, or from the configuration file that lists the template.
 */
const runRender = async (args: readonly string[]): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      config: { type: "string" },
      data: { type: "string" },
      schema: { type: "string" },
      format: { type: "string" },
      common: { type: "string" },
      shared: { type: "string" },
      messages: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const [name, ...rest] = positionals;
  if (name === undefined || rest.length > 0) throw new Error("render takes one template file");
  if (values.data === undefined) throw new Error("--data is required");
  const file = resolve(name);
  let view: ResolvedView | undefined;
  const configPath = resolve(values.config ?? CONFIG_FILE);
  const configured =
    values.schema === undefined &&
    (values.config !== undefined ||
      (await access(configPath).then(
        () => true,
        () => false,
      )));
  if (configured) {
    view = (await loadConfig(configPath)).find((candidate) => candidate.files.includes(file));
    if (view === undefined) {
      throw new Error(
        `${name} is not listed in ${relative(process.cwd(), configPath)}; pass --schema`,
      );
    }
  } else {
    view = await viewOf([name], values);
  }
  const data = await readJson(resolve(values.data));
  const result = compileTemplate(await readFile(file, "utf8"), view.options);
  if (!result.ok) {
    printResults([{ file, nodes: [], diagnostics: result.diagnostics }], false);
    return 1;
  }
  // Data that does not match the definition would render a page no real request produces.
  const { schema } = view.options;
  const problems = schema === undefined ? [] : validateData(schema, data);
  if (problems.length > 0) {
    const dataFile = relative(process.cwd(), resolve(values.data));
    for (const { path, message } of problems) {
      process.stderr.write(`${dataFile}: ${path} ${message}\n`);
    }
    process.stderr.write("The data does not match the data definition, so nothing is rendered.\n");
    return 1;
  }
  // The command has no renderers of the platform, so their components write nothing.
  const skipped = new Set<string>();
  const platform = Object.fromEntries(
    Object.keys(view.options.platformComponents ?? {}).map((component) => [
      component,
      (): string => {
        skipped.add(component);
        return "";
      },
    ]),
  );
  let output: string;
  try {
    output = render(result.program, data, {
      platform,
      context: { messages: view.options.messages },
    });
  } catch (error) {
    if (!(error instanceof RenderLimitError)) throw error;
    process.stderr.write(`${relative(process.cwd(), file)}: ${error.message}\n`);
    return 1;
  }
  // The output is written as it is; a terminal gets a final newline so the prompt starts a line.
  process.stdout.write(process.stdout.isTTY && !output.endsWith("\n") ? `${output}\n` : output);
  if (skipped.size > 0) {
    process.stderr.write(
      `Platform components write nothing here: ${[...skipped].sort().join(", ")}\n`,
    );
  }
  return 0;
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
    case "render":
      return runRender(args);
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
