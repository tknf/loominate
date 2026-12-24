/** Void elements that have no closing tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/** Element names starting with an uppercase letter represent component invocations. */
export const isComponentTag = (tag: string): boolean => /^[A-Z]/.test(tag);

/**
 * Normalize whitespace containing newlines. Whitespace around newlines is removed at string edges
 * and collapsed to a single space inside the string. Whitespace-only strings become empty.
 */
export const normalizeText = (text: string): string => {
  if (/^\s*$/.test(text)) return "";
  return text
    .replace(/^\s*\n\s*/, "")
    .replace(/\s*\n\s*$/, "")
    .replace(/\s*\n\s*/g, " ");
};
