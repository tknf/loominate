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
