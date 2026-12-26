import { RenderLimitError } from "./limits.ts";
import { ownValue } from "./own.ts";

/** CLDR plural category names for count-dependent messages. */
export const PLURAL_FORMS = ["zero", "one", "two", "few", "many", "other"] as const;

/** Plural forms for a count-dependent message. `other` is the required fallback form. */
export type PluralMessage = Readonly<Partial<Record<(typeof PLURAL_FORMS)[number], string>>>;

/** A localized message: either a plain string or a plural forms object. */
export type Message = string | PluralMessage;

/** Localized messages keyed by message ID in a single reference language. */
export type Messages = Readonly<Record<string, Message>>;

/** Default plural category rule when no custom `plural` function is provided: 0 is `zero`, 1 is `one`, others are `other`. */
export const defaultPlural = (count: number): string =>
  count === 0 ? "zero" : count === 1 ? "one" : "other";

const isForms = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/**
 * Resolves a message to a string. For plural messages, selects the category returned by `plural`
 * for `count`, falling back to `other` if that category is absent or `count` is not a number.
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

/** Returns all unique placeholder names across every form of a message. */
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

/** Placeholder syntax inside a message string, such as `{count}`. */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Returns unique placeholder names in a message string, in order of first appearance. */
export const placeholdersOf = (message: string): string[] => {
  const names = new Set<string>();
  for (const match of message.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names];
};

/**
 * Replaces each placeholder present in `values` with its corresponding string. Placeholders
 * without a value remain verbatim, and replacement values are never re-scanned for placeholders.
 * Checks total output length before building the resulting string.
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
