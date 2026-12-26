import type { BaseForm, Diagnostic } from "./ast.ts";
import { checkAndCompile } from "./check.ts";
import { parse } from "./parse.ts";

/** Maximum passes of `fixTemplate`. Each pass fixes at most one issue per expression. */
const MAX_PASSES = 50;

const BASE_FORMAT: Readonly<Record<BaseForm, string>> = {
  tree: "html",
  data: "json",
  table: "csv",
  text: "text",
};

/**
 * Applies diagnostic fixes matching `file` (default `undefined`, the main template) to `source`.
 * Skips diagnostics from other files, overlapping fixes, duplicate zero-width insertions at the
 * same offset, and fixes with out-of-range offsets.
 */
export const applyFixes = (
  source: string,
  diagnostics: readonly Diagnostic[],
  file?: string,
): string => {
  const fixes = diagnostics
    .flatMap((d) => (d.fix === undefined || d.loc.file !== file ? [] : [d.fix]))
    .filter(
      (fix) =>
        Number.isInteger(fix.start) &&
        Number.isInteger(fix.end) &&
        0 <= fix.start &&
        fix.start <= fix.end &&
        fix.end <= source.length,
    )
    .toSorted((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  let lastInsert = -1;
  for (const fix of fixes) {
    if (fix.start < at) continue;
    if (fix.start === fix.end && fix.start === lastInsert) continue;
    out += source.slice(at, fix.start) + fix.text;
    at = fix.end;
    lastInsert = fix.start === fix.end ? fix.start : -1;
  }
  return out + source.slice(at);
};

/**
 * Applies unambiguous auto-fixes (such as `&&` to `and` and convertible strftime `date` formats)
 * to a template. Re-parses after each pass up to a bounded number of passes so chained fixes in
 * the same expression are all applied. `base` specifies the format base shape (`"tree"`, `"data"`,
 * `"table"`, or `"text"`).
 */
export const fixTemplate = (source: string, base: BaseForm = "tree"): string => {
  let current = source;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const parsed = parse(current, base);
    const diagnostics =
      parsed.diagnostics.length > 0
        ? parsed.diagnostics
        : checkAndCompile(parsed.nodes, { format: BASE_FORMAT[base] }, undefined, false)
            .diagnostics;
    const next = applyFixes(current, diagnostics);
    if (next === current) break;
    current = next;
  }
  return current;
};
