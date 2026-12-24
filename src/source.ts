import type { Loc } from "./ast.ts";

/** Create a function that converts a character offset to line and column numbers. */
export const createLocator = (source: string): ((offset: number) => Loc) => {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") lineStarts.push(i + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const start = lineStarts[mid] ?? 0;
      if (start <= offset) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: offset - (lineStarts[low] ?? 0) + 1 };
  };
};

export const isIdentStart = (c: string | undefined): boolean =>
  c !== undefined && /[A-Za-z_]/.test(c);

export const isIdentPart = (c: string | undefined): boolean =>
  c !== undefined && /[A-Za-z0-9_-]/.test(c);
