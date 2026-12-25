import type { BaseForm, ParseResult } from "./ast.ts";
import { limitNesting } from "./nesting.ts";
import { parseG } from "./parse-g.ts";

/**
 * Parses a template. Returns an error without an AST if nesting exceeds the parse limit. `file`
 * names a shared source; its positions carry the name.
 */
export const parse = (source: string, base: BaseForm = "tree", file?: string): ParseResult =>
  limitNesting(parseG(source, base, file));
