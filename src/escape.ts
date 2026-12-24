/**
 * HTML escaping. Skips replacement when no characters need escaping, and replaces in one pass otherwise.
 */
const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const toEntity = (char: string): string => ENTITIES[char] ?? char;

const TEXT_CHARS = /[&<>]/;
const TEXT_CHARS_ALL = /[&<>]/g;
const ATTR_CHARS = /[&<>"']/;
const ATTR_CHARS_ALL = /[&<>"']/g;

/** Escape a string for element text content. */
export const escapeText = (value: string): string =>
  TEXT_CHARS.test(value) ? value.replace(TEXT_CHARS_ALL, toEntity) : value;

/** Escape a quoted attribute value. */
export const escapeAttr = (value: string): string =>
  ATTR_CHARS.test(value) ? value.replace(ATTR_CHARS_ALL, toEntity) : value;
