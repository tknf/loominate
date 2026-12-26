import type { BaseForm, Diagnostic } from "./ast.ts";
import { parse } from "./parse.ts";

/** Passes of `fixTemplate`. One pass corrects at most one problem of each expression. */
const MAX_PASSES = 50;

/**
 * Applies the fixes of the given diagnostics to the source they were reported in. A fix that
 * overlaps one already applied, or whose offsets are not whole numbers inside the source, is left
 * out.
 */
export const applyFixes = (source: string, diagnostics: readonly Diagnostic[]): string => {
  const fixes = diagnostics
    .flatMap((d) => (d.fix === undefined ? [] : [d.fix]))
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
  for (const fix of fixes) {
    if (fix.start < at) continue;
    out += source.slice(at, fix.start) + fix.text;
    at = fix.end;
  }
  return out + source.slice(at);
};

/**
 * Corrects the problems of a template that have one certain correction, such as `&&` for `and`.
 * A correction can uncover the next problem of the same expression, so the template is parsed
 * again after each pass, for a bounded number of passes. `base` is the base shape of the format
 * the template is written for, because the problems of a template depend on it.
 */
export const fixTemplate = (source: string, base: BaseForm = "tree"): string => {
  let current = source;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = applyFixes(current, parse(current, base).diagnostics);
    if (next === current) break;
    current = next;
  }
  return current;
};
