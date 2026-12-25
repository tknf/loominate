import type { Diagnostic, Node } from "./ast.ts";
import { check, type CheckOptions } from "./check.ts";
import { compile } from "./compile.ts";
import { baseOf, resolveFormat } from "./formats.ts";
import type { Program } from "./ir.ts";
import { parse } from "./parse.ts";

export type { Attr, BaseForm, Diagnostic, Expr, Literal, Loc, Node, StructType } from "./ast.ts";
export { check, type CheckOptions, type PlatformComponent } from "./check.ts";
export { compile, type CompileOptions } from "./compile.ts";
export type { PlatformFilter } from "./filters.ts";
export {
  BUILTIN_FORMATS,
  CSV_FORMAT,
  HTML_FORMAT,
  JSON_FORMAT,
  TEXT_FORMAT,
  UnknownFormatError,
  type DataFormat,
  type DataValue,
  type FormatRule,
  type OutputFormat,
  type TableFormat,
  type TextFormat,
  type TreeFormat,
} from "./formats.ts";
export { IR_VERSION, IrVersionError, type Program } from "./ir.ts";
export { DEFAULT_LIMITS, RenderLimitError, type Limits } from "./limits.ts";
export { parse } from "./parse.ts";
export {
  render,
  type PlatformFilterRunner,
  type PlatformRenderer,
  type RenderOptions,
} from "./render.ts";
export type { JsonSchema } from "./schema.ts";

export type CheckResult = {
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
};

/**
 * Parses and checks a template. The diagnostics include syntax errors. The template can be
 * compiled only when there are no diagnostics.
 */
export const checkTemplate = (source: string, options: CheckOptions): CheckResult => {
  const name = options.format ?? "html";
  const format = resolveFormat(name, options.formats);
  if (format === undefined) {
    const loc = { line: 1, column: 1 };
    return {
      nodes: [],
      diagnostics: [{ code: "format/unknown", message: `unknown output format: ${name}`, loc }],
    };
  }
  const parsed = parse(source, baseOf(format));
  if (parsed.diagnostics.length > 0) return parsed;
  return { nodes: parsed.nodes, diagnostics: check(parsed.nodes, options) };
};

export type CompileResult =
  | { readonly ok: true; readonly program: Program }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** Parses, checks, and compiles a template. Returns the diagnostics if there are any. */
export const compileTemplate = (source: string, options: CheckOptions): CompileResult => {
  const { nodes, diagnostics } = checkTemplate(source, options);
  if (diagnostics.length > 0) return { ok: false, diagnostics };
  return { ok: true, program: compile(nodes, options) };
};
