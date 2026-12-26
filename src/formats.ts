import type { BaseForm, Diagnostic, Node } from "./ast.ts";
import { escapeAttr, escapeText } from "./escape.ts";
import { VOID_ELEMENTS } from "./html.ts";
import { ownValue } from "./own.ts";

/** An additional rule a format applies when the checker checks a template. */
export type FormatRule = (nodes: readonly Node[]) => readonly Diagnostic[];

/** A value the data form outputs. */
export type DataValue = string | number | boolean | null;

type FormatBase = {
  /** The name the platform specifies for a view type. Stored in the compiled program. */
  readonly name: string;
  readonly rules?: FormatRule;
};

/** A format of the element tree form, such as HTML or an XML sitemap. */
export type TreeFormat = FormatBase & {
  readonly base: "tree";
  readonly escapeText: (value: string) => string;
  readonly escapeAttr: (value: string) => string;
  /** The element names a template can write. Omit to accept any name. */
  readonly elements?: readonly string[];
  /** Elements that have no end tag and no children. */
  readonly voidElements?: readonly string[];
};

/** A format of the data form, such as JSON or YAML. `depth` is the nesting depth of the container. */
export type DataFormat = FormatBase & {
  readonly base: "data";
  readonly begin: (type: "object" | "array", depth: number) => string;
  readonly end: (type: "object" | "array", depth: number, count: number) => string;
  /** Output before the value of the member at `index` of an object. */
  readonly key: (name: string, depth: number, index: number) => string;
  /** Output before the item at `index` of an array. */
  readonly item: (depth: number, index: number) => string;
  readonly value: (value: DataValue, depth: number) => string;
};

/** A format of the table form, such as CSV or TSV. */
export type TableFormat = FormatBase & {
  readonly base: "table";
  /** Output of the cell at `index` of a row, including any separator. */
  readonly cell: (value: string, index: number) => string;
  readonly rowEnd: string;
};

/** A format of the text form, such as plain text or Markdown. */
export type TextFormat = FormatBase & {
  readonly base: "text";
  /** Escapes a value. The result must not contain a line break. */
  readonly value: (value: string) => string;
  readonly lineEnd: string;
};

export type OutputFormat = TreeFormat | DataFormat | TableFormat | TextFormat;

export const HTML_FORMAT: TreeFormat = Object.freeze({
  name: "html",
  base: "tree",
  escapeText,
  escapeAttr,
  voidElements: Object.freeze([...VOID_ELEMENTS]),
});

export const JSON_FORMAT: DataFormat = {
  name: "json",
  base: "data",
  begin: (type) => (type === "object" ? "{" : "["),
  end: (type) => (type === "object" ? "}" : "]"),
  key: (name, _, index) => `${index > 0 ? "," : ""}${JSON.stringify(name)}:`,
  item: (_, index) => (index > 0 ? "," : ""),
  value: (value) =>
    typeof value === "number" && !Number.isFinite(value) ? "null" : JSON.stringify(value),
};

/** RFC 4180: every cell is quoted, and a quote in a value is doubled. Rows end with CRLF. */
export const CSV_FORMAT: TableFormat = {
  name: "csv",
  base: "table",
  cell: (value, index) => `${index > 0 ? "," : ""}"${value.replaceAll('"', '""')}"`,
  rowEnd: "\r\n",
};

/** Replaces each line break (CR, LF, CRLF) in a value with a space, so one node is one line. */
export const TEXT_FORMAT: TextFormat = {
  name: "text",
  base: "text",
  value: (value) => value.replace(/\r\n|\r|\n/g, " "),
  lineEnd: "\n",
};

export const BUILTIN_FORMATS: Readonly<Record<string, OutputFormat>> = Object.freeze({
  html: HTML_FORMAT,
  json: JSON_FORMAT,
  csv: CSV_FORMAT,
  text: TEXT_FORMAT,
});

/**
 * Returns the format with `name`. A built-in format takes precedence, so a platform format cannot
 * replace HTML and turn off its security checks.
 */
export const resolveFormat = (
  name: string,
  formats: Readonly<Record<string, OutputFormat>> | undefined,
): OutputFormat | undefined => ownValue(BUILTIN_FORMATS, name) ?? ownValue(formats, name);

/** Thrown when the options or a program name an output format that is not registered. */
export class UnknownFormatError extends Error {
  constructor(name: string) {
    super(`unknown output format: ${name}`);
    this.name = "UnknownFormatError";
  }
}

export const baseOf = (format: OutputFormat): BaseForm => format.base;
