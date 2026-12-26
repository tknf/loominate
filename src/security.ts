import { FORBIDDEN_ELEMENTS } from "./html.ts";

/**
 * Security rules for HTML output and table formats (such as CSV formula protection).
 * Defaults assume untrusted template authors; set individual options or `false` to relax them for
 * trusted templates.
 */
export type SecurityRules = {
  /** Element names disallowed in HTML templates. An empty list allows all elements. */
  readonly forbiddenElements?: readonly string[];
  /**
   * Attribute names disallowed in HTML templates. A trailing `*` matches any attribute with that
   * prefix (for example, `on*`). An empty list allows all attributes by name.
   */
  readonly forbiddenAttributes?: readonly string[];
  /**
   * Allowed URL schemes for URL attributes, without the colon (a trailing colon is tolerated).
   * Relative URLs are always allowed, except protocol-relative URLs (`//...`) when neither `http`
   * nor `https` is listed. `false` disables scheme checks on non-resource URL attributes (which
   * then accept any string with standard attribute escaping only); resource attributes remain
   * governed by `externalResources`.
   */
  readonly urlSchemes?: readonly string[] | false;
  /**
   * Whether templates may load external resources (such as `img(src="https://example.com/a.png")`)
   * or reference external URLs in CSS `url()`.
   */
  readonly externalResources?: boolean;
  /**
   * Whether table-format cells may start with a spreadsheet formula trigger. When `false`, string
   * cells starting with `=`, `+`, `-`, `@`, a tab, a line break, full-width `＝`/`＋`/`－`/`＠`
   * followed by another character—or leading spaces/vertical whitespace before those triggers—are
   * prefixed with `'` so spreadsheets treat them as text. Numbers and single-character strings
   * (such as `-`) are left unchanged.
   */
  readonly formulas?: boolean;
};

/** Default security rules applied when `security` is omitted. */
export const DEFAULT_SECURITY = Object.freeze({
  forbiddenElements: Object.freeze([...FORBIDDEN_ELEMENTS]),
  forbiddenAttributes: Object.freeze(["style", "on*", "srcdoc"]),
  urlSchemes: Object.freeze(["http", "https", "mailto"]),
  externalResources: false,
  formulas: false,
}) satisfies Required<SecurityRules>;

/**
 * Diagnostic rules a platform can disable via `CheckOptions.disable`. Without `schema/max-items`,
 * array fields may omit `maxItems`; templates iterating over such lists have no static operation
 * bound and rely on the render-time operation limit.
 */
export type OptionalRule =
  | "a11y/img-alt"
  | "structure/unknown-element"
  | "schema/description"
  | "schema/max-items";

/** Normalized security rules used by the checker and compiler. */
export type Security = {
  readonly forbidsElement: (tag: string) => boolean;
  readonly forbidsAttribute: (name: string) => boolean;
  /** True when attribute restrictions, URL scheme restrictions, or external resource restrictions are active. */
  readonly limitsAttributes: boolean;
  /** Allowed URL schemes, or `undefined` when scheme checks are disabled. */
  readonly schemes: ReadonlySet<string> | undefined;
  /** Non-default allowed URL schemes stored in the compiled program. */
  readonly customSchemes: readonly string[] | undefined;
  readonly externalResources: boolean;
  readonly formulas: boolean;
};

const lowercase = (names: readonly string[]): string[] => names.map((name) => name.toLowerCase());

/** Resolves platform security rules. `false` disables all rules. */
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
  // Tolerate trailing colons such as `tel:`.
  const schemes =
    urlSchemes === false
      ? undefined
      : new Set(lowercase(urlSchemes).map((scheme) => scheme.replace(/:$/, "")));
  const isDefault =
    schemes !== undefined &&
    schemes.size === DEFAULT_SECURITY.urlSchemes.length &&
    DEFAULT_SECURITY.urlSchemes.every((scheme) => schemes.has(scheme));
  const externalResources = off || (set.externalResources ?? DEFAULT_SECURITY.externalResources);
  return {
    forbidsElement: (tag) => elements.has(tag),
    forbidsAttribute: (name) =>
      names.has(name) || prefixes.some((prefix) => name.startsWith(prefix)),
    limitsAttributes: attributes.length > 0 || schemes !== undefined || !externalResources,
    schemes,
    customSchemes: schemes === undefined || isDefault ? undefined : [...schemes].sort(),
    externalResources,
    formulas: off || (set.formulas ?? DEFAULT_SECURITY.formulas),
  };
};
