import { FORBIDDEN_ELEMENTS } from "./html.ts";

/**
 * Rules that limit what a template can write: those of the HTML format, and `formulas` for the
 * table formats. Each rule has a default that is safe for templates whose authors the platform
 * does not trust; a platform that trusts its templates relaxes a rule or turns it off.
 */
export type SecurityRules = {
  /** Names of the elements a template cannot write. An empty list allows every element. */
  readonly forbiddenElements?: readonly string[];
  /**
   * Names of the attributes a template cannot write. A name that ends in `*` forbids every
   * attribute that starts with the part before it, like `on*`. An empty list allows every
   * attribute.
   */
  readonly forbiddenAttributes?: readonly string[];
  /**
   * URL schemes a URL attribute accepts, without the colon. A URL without a scheme is always
   * accepted. `false` accepts every URL: a URL attribute then takes any string and is output with
   * the escaping of an attribute only.
   */
  readonly urlSchemes?: readonly string[] | false;
  /**
   * Whether a template can load a resource from another server, like
   * `img(src="https://example.com/a.png")`, and write a CSS `url()` that refers outside the
   * document.
   */
  readonly externalResources?: boolean;
  /**
   * Whether a cell of a table format can start a formula. Without it, a cell whose text starts
   * with a character a spreadsheet reads as the start of a formula (`=`, `+`, `-`, `@`, a tab, or
   * a line end) and goes on after it is written after a `'`, which makes the spreadsheet read it
   * as text. A number, and one such character alone, is written as it is.
   */
  readonly formulas?: boolean;
};

/** The rules that apply where a platform sets none. */
export const DEFAULT_SECURITY = {
  forbiddenElements: [...FORBIDDEN_ELEMENTS],
  forbiddenAttributes: ["style", "on*", "srcdoc"],
  urlSchemes: ["http", "https", "mailto"],
  externalResources: false,
  formulas: false,
} satisfies Required<SecurityRules>;

/**
 * Rules a platform can turn off by their diagnostic code. Without `schema/max-items`, a list
 * may have no `maxItems`; a template that goes through such a list has no bound the checker can
 * compute, so only the operation count of the engine limits its rendering.
 */
export type OptionalRule =
  | "a11y/img-alt"
  | "structure/unknown-element"
  | "schema/description"
  | "schema/max-items";

/** The rules in the form the checker and the compiler ask them. */
export type Security = {
  readonly forbidsElement: (tag: string) => boolean;
  readonly forbidsAttribute: (name: string) => boolean;
  /** True when the rules limit attributes: a forbidden attribute or the schemes of URLs. */
  readonly limitsAttributes: boolean;
  /** The accepted URL schemes, or `undefined` when every URL is accepted. */
  readonly schemes: ReadonlySet<string> | undefined;
  /** The accepted schemes when they are not the default ones. The program carries them. */
  readonly customSchemes: readonly string[] | undefined;
  readonly externalResources: boolean;
  readonly formulas: boolean;
};

const lowercase = (names: readonly string[]): string[] => names.map((name) => name.toLowerCase());

/** Resolves the rules a platform sets. `false` turns every rule off. */
export const resolveSecurity = (rules: SecurityRules | false | undefined): Security => {
  const off = rules === false;
  const set = rules === false || rules === undefined ? {} : rules;
  const elements = new Set(
    lowercase(off ? [] : (set.forbiddenElements ?? DEFAULT_SECURITY.forbiddenElements)),
  );
  const attributes = lowercase(
    off ? [] : (set.forbiddenAttributes ?? DEFAULT_SECURITY.forbiddenAttributes),
  );
  const names = new Set(attributes.filter((name) => !name.endsWith("*")));
  const prefixes = attributes.filter((name) => name.endsWith("*")).map((name) => name.slice(0, -1));
  const urlSchemes = off ? false : (set.urlSchemes ?? DEFAULT_SECURITY.urlSchemes);
  // A scheme may be written with its colon, like `tel:`.
  const schemes =
    urlSchemes === false
      ? undefined
      : new Set(lowercase(urlSchemes).map((scheme) => scheme.replace(/:$/, "")));
  const isDefault =
    schemes !== undefined &&
    schemes.size === DEFAULT_SECURITY.urlSchemes.length &&
    DEFAULT_SECURITY.urlSchemes.every((scheme) => schemes.has(scheme));
  return {
    forbidsElement: (tag) => elements.has(tag),
    forbidsAttribute: (name) =>
      names.has(name) || prefixes.some((prefix) => name.startsWith(prefix)),
    limitsAttributes: attributes.length > 0 || schemes !== undefined,
    schemes,
    customSchemes: schemes === undefined || isDefault ? undefined : [...schemes].sort(),
    externalResources: off || (set.externalResources ?? DEFAULT_SECURITY.externalResources),
    formulas: off || (set.formulas ?? DEFAULT_SECURITY.formulas),
  };
};
