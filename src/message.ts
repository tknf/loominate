import { RenderLimitError } from "./limits.ts";
import { ownValue } from "./own.ts";

/** The names of the forms of a message that depends on a count. */
export const PLURAL_FORMS = ["zero", "one", "two", "few", "many", "other"] as const;

/** A message with one text for each form of a count. `other` is the text of every other count. */
export type PluralMessage = Readonly<Partial<Record<(typeof PLURAL_FORMS)[number], string>>>;

/** A message: a text, or the texts of a message that depends on a count. */
export type Message = string | PluralMessage;

/** Messages by key, in any one language. */
export type Messages = Readonly<Record<string, Message>>;

/** The form of a count where the platform gives no rule: `zero` for 0 and `one` for 1. */
export const defaultPlural = (count: number): string =>
  count === 0 ? "zero" : count === 1 ? "one" : "other";

const isForms = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/**
 * Returns the text of a message. A message that depends on a count gives the form `plural` names
 * for the count, or `other` when it has no such form or the count is not a number.
 */
export const messageText = (
  message: unknown,
  count: unknown,
  plural: (count: number) => string,
): string | undefined => {
  if (typeof message === "string") return message;
  if (!isForms(message)) return undefined;
  const form = typeof count === "number" ? plural(count) : "other";
  const text = typeof form === "string" ? ownValue(message, form) : undefined;
  const chosen = typeof text === "string" ? text : ownValue(message, "other");
  return typeof chosen === "string" ? chosen : undefined;
};

/** Returns the placeholders of every form of a message, each once. */
export const messagePlaceholders = (message: Message): string[] =>
  typeof message === "string"
    ? placeholdersOf(message)
    : [
        ...new Set(
          Object.values(message).flatMap((text) =>
            typeof text === "string" ? placeholdersOf(text) : [],
          ),
        ),
      ];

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
