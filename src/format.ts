import { scan, type ScanContext } from "./scan.ts";

const INDENT = "  ";

/**
 * The deepest level a line is indented to. Without it, the size of the output would grow with
 * the square of the nesting depth of the input.
 */
const MAX_INDENT_LEVEL = 100;

/**
 * Formats a template: indents each line by two spaces per open `{` or `(` (up to 100 levels),
 * removes trailing spaces, and keeps at most one blank line in a row. Lines are neither joined nor split, and
 * the inside of a string is left as written, so the output of the template does not change.
 */
export const formatTemplate = (source: string): string => {
  const lines: {
    readonly offset: number;
    readonly context: ScanContext;
    readonly depth: number;
  }[] = [];
  const last = scan(source, source.length, (offset, state) => {
    lines.push({ offset, context: state.context, depth: state.brackets.length });
  });
  const out: string[] = [];
  lines.forEach((line, i) => {
    const next = lines[i + 1];
    const raw = source.slice(line.offset, next === undefined ? source.length : next.offset - 1);
    // Spaces at the end of a line are content only when the line ends inside a string.
    const text = isCode(next?.context ?? last.context) ? raw.trimEnd() : raw;
    if (line.context !== "code") {
      out.push(text);
      return;
    }
    const body = text.trimStart();
    if (body === "") {
      // Drop blank lines at the start and collapse repeated ones.
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      return;
    }
    const closers = /^[})\s]*/.exec(body)?.[0].replace(/\s/g, "").length ?? 0;
    out.push(INDENT.repeat(Math.min(MAX_INDENT_LEVEL, Math.max(0, line.depth - closers))) + body);
  });
  while (out.length > 0 && out[out.length - 1] === "" && isCode(last.context)) out.pop();
  return out.length === 0 ? "" : `${out.join("\n")}\n`;
};

/** A comment ends with its line, so the next line starts in code either way. */
const isCode = (context: ScanContext): boolean => context === "code" || context === "comment";
