import { RenderLimitError } from "./limits.ts";

/** A placeholder in a message: a name in braces, such as `{count}`. */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Returns the names of the placeholders in a message, each once, in order of first appearance. */
export const placeholdersOf = (message: string): string[] => {
  const names = new Set<string>();
  for (const match of message.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names];
};

/**
 * Replaces each placeholder that has a value with that value. A placeholder without a value stays
 * as written, and a value is never scanned for placeholders. Computes the length first and aborts
 * before building a string over the output limit.
 */
export const fillMessage = (
  message: string,
  values: ReadonlyMap<string, string>,
  maxOutput: number,
): string => {
  let length = message.length;
  for (const match of message.matchAll(PLACEHOLDER)) {
    const value = match[1] === undefined ? undefined : values.get(match[1]);
    if (value !== undefined) length += value.length - match[0].length;
  }
  if (!(length <= maxOutput)) throw new RenderLimitError("output", maxOutput);
  return message.replace(PLACEHOLDER, (whole, name: string) => values.get(name) ?? whole);
};
