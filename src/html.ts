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
 * Attributes written without a value when `true` and omitted when `false`: the boolean attributes
 * of the HTML Standard, plus `hidden`, because `hidden="false"` still hides the element.
 */
export const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  "allowfullscreen",
  "alpha",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "customelementregistry",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "headingreset",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
  "shadowrootclonable",
  "shadowrootcustomelementregistry",
  "shadowrootdelegatesfocus",
  "shadowrootserializable",
  "switch",
]);
