import type { BaseForm, ParseResult } from "./ast.ts";
import { limitNesting } from "./nesting.ts";
import { parseG } from "./parse-g.ts";

/** Parses a template. Returns an error without an AST if nesting exceeds the parse limit. */
export const parse = (source: string, base: BaseForm = "tree"): ParseResult =>
  limitNesting(parseG(source, base));
