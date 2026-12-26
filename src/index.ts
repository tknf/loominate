import type { Diagnostic, Node } from "./ast.ts";
import { check, checkAndCompile, type CheckOptions } from "./check.ts";
import { baseOf, resolveFormat } from "./formats.ts";
import type { Program } from "./ir.ts";
import { parse } from "./parse.ts";
import { linkShared, parseSharedSources, type SharedSources } from "./shared.ts";

export type {
  Attr,
  AttrValue,
  BaseForm,
  BinaryOp,
  Diagnostic,
  Expr,
  Fix,
  Literal,
  Loc,
  NamedValue,
  Node,
  ParseResult,
  StructType,
  Suggestion,
} from "./ast.ts";
export { check, type CheckObserver, type CheckOptions, type PlatformComponent } from "./check.ts";
export { compile, type CompileOptions } from "./compile.ts";
export { validateData, type DataProblem } from "./data.ts";
export {
  completeTemplate,
  hoverTemplate,
  typeLabel,
  type Completion,
  type Hover,
} from "./editor.ts";
export { applyFixes, fixTemplate } from "./fix.ts";
export { formatTemplate } from "./format.ts";
export type { FilterContext, PlatformFilter } from "./filters.ts";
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
export type { Message, Messages, PluralMessage } from "./message.ts";
export { parse } from "./parse.ts";
export {
  render,
  type PlatformFilterRunner,
  type PlatformRenderer,
  type RenderOptions,
} from "./render.ts";
export { scan, type Bracket, type ScanContext, type ScanState } from "./scan.ts";
export { DEFAULT_SECURITY, type OptionalRule, type SecurityRules } from "./security.ts";
export type { JsonSchema, ValueKind } from "./schema.ts";
export type { SharedSources } from "./shared.ts";

export type CheckResult = {
  /** The syntax tree of the template, without the shared components. */
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
};

/** A template parsed, joined with the shared components it reaches, and checked. */
type Prepared = CheckResult & {
  /** The program, compiled while checking, when the template has no errors. */
  readonly program?: Program;
};

const prepare = (source: string, options: CheckOptions): Prepared => {
  const name = options.format ?? "html";
  const format = resolveFormat(name, options.formats);
  if (format === undefined) {
    const loc = { line: 1, column: 1 };
    return {
      nodes: [],
      diagnostics: [{ code: "format/unknown", message: `unknown output format: ${name}`, loc }],
    };
  }
  const base = baseOf(format);
  const parsed = parse(source, base);
  if (parsed.diagnostics.length > 0) return parsed;
  const linked = linkShared(parsed.nodes, options.shared, base);
  if (linked.diagnostics.length > 0) {
    return { nodes: parsed.nodes, diagnostics: linked.diagnostics };
  }
  return { nodes: parsed.nodes, ...checkAndCompile(linked.nodes, options) };
};

/**
 * Parses and checks a template. The diagnostics include syntax errors. The template can be
 * compiled only when there are no diagnostics. A diagnostic inside a shared source carries the
 * name of the source in `loc.file`.
 */
export const checkTemplate = (source: string, options: CheckOptions = {}): CheckResult => {
  const { nodes, diagnostics } = prepare(source, options);
  return { nodes, diagnostics };
};

/**
 * Checks shared sources on their own: their syntax, and every component with unknown prop
 * types. Components are checked again, with the types of the props, in each template that
 * places them.
 */
export const checkShared = (shared: SharedSources, options: CheckOptions = {}): CheckResult => {
  const name = options.format ?? "html";
  const format = resolveFormat(name, options.formats);
  if (format === undefined) {
    const loc = { line: 1, column: 1 };
    return {
      nodes: [],
      diagnostics: [{ code: "format/unknown", message: `unknown output format: ${name}`, loc }],
    };
  }
  const parsed = parseSharedSources(shared, baseOf(format));
  if (parsed.diagnostics.length > 0) return parsed;
  // A view's required components are placed by its templates, not by the shared sources.
  const diagnostics = check(parsed.nodes, { ...options, requiredComponents: [] });
  return { nodes: parsed.nodes, diagnostics };
};

export type CompileResult =
  | { readonly ok: true; readonly program: Program }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/**
 * Parses, checks, and compiles a template. Returns the diagnostics if there are any. Without a
 * schema in the options, the template reads any name from the data.
 */
export const compileTemplate = (source: string, options: CheckOptions = {}): CompileResult => {
  const { program, diagnostics } = prepare(source, options);
  if (program === undefined) return { ok: false, diagnostics };
  return { ok: true, program };
};
