/** Allow only `http:`, `https:`, `mailto:`, and schemeless relative URLs. */
export const SAFE_URL = /^(?:(?:https?|mailto):|[^:/?#]*(?:[/?#]|$))/i;

/**
 * URLs pointing to an external server. Browsers resolve URLs like `http:/a` or `http:a` without
 * double slashes as another server when the scheme differs from the view, so match by scheme only.
 */
export const EXTERNAL_URL = /^(?:https?:|\/\/)/i;

/** Attributes whose values are resolved as URLs in HTML and SVG. */
export const URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "href",
  "xlink:href",
  "src",
  "srcset",
  "action",
  "formaction",
  "poster",
  "cite",
  "data",
  "background",
  "ping",
  "longdesc",
  "manifest",
  "codebase",
  "archive",
  "icon",
  "usemap",
  "attributionsrc",
]);

/** Attributes that can contain multiple URLs. `srcset` uses comma-separated candidates and `ping` uses whitespace-separated URLs. */
export const URL_LIST_ATTRIBUTES: ReadonlySet<string> = new Set([
  "srcset",
  "ping",
  "attributionsrc",
]);

/**
 * SVG attributes parsed as CSS values that load references via `url()`, plus animation value attributes.
 * Only same-document `#id` references are allowed inside `url()`.
 */
export const CSS_URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
  "values",
  "from",
  "to",
  "by",
]);

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/**
 * Return true if a CSS value does not reference anything outside the same document. Only same-document
 * `#id` references are allowed inside `url()`, and quotes outside `url()` are rejected (which also
 * blocks `image-set()`, `src()`, etc.). Backslashes are rejected because CSS escapes can spell `url`.
 * Scans linearly to avoid regex backtracking.
 */
export const isSafeCssValue = (value: string): boolean => {
  if (value.includes("\\")) return false;
  const opening = /url\(/gi;
  let outside = "";
  let from = 0;
  for (let match = opening.exec(value); match !== null; match = opening.exec(value)) {
    outside += value.slice(from, match.index);
    let p = match.index + 4;
    while (isSpace(value[p])) p++;
    const quote = value[p] === '"' || value[p] === "'" ? value[p] : undefined;
    if (quote !== undefined) p++;
    while (isSpace(value[p])) p++;
    if (value[p] !== "#") return false;
    while (p < value.length && !`"'()`.includes(value[p] ?? "")) p++;
    if (quote !== undefined) {
      if (value[p] !== quote) return false;
      p++;
    }
    while (isSpace(value[p])) p++;
    if (value[p] !== ")") return false;
    from = p + 1;
    opening.lastIndex = from;
  }
  outside += value.slice(from);
  return !/url\(|["']/i.test(outside);
};

/**
 * Matches a character `normalizeUrl` changes: U+0000 to U+0020 and `\`. Written as the complement
 * of the other code units, `!` to `[` and `]` to U+FFFF.
 */
const IGNORED_URL_CHAR = /[^!-[\]-\uffff]/;

/**
 * Remove characters browsers ignore during URL parsing: control characters (tabs, newlines, etc.)
 * and spaces, and normalize `\` to `/` since browsers treat `\` as `/`.
 */
export const normalizeUrl = (url: string): string => {
  // Most URLs need no change, so skip building a new string for them.
  const first = url.search(IGNORED_URL_CHAR);
  if (first === -1) return url;
  let out = url.slice(0, first);
  for (let i = first; i < url.length; i++) {
    if (url.charCodeAt(i) <= 0x20) continue;
    out += url[i] === "\\" ? "/" : url[i];
  }
  return out;
};

/**
 * Return normalized URL parts to validate. Multi-URL attributes are split on whitespace and commas.
 * Descriptors like widths are also checked as relative URLs, which does not change the result.
 */
export const urlParts = (value: string, list: boolean): readonly string[] =>
  list
    ? value
        .split(/[\s,]+/)
        .filter((part) => part !== "")
        .map(normalizeUrl)
    : [normalizeUrl(value)];

/** Return true if every URL in the value uses an allowed scheme or is a relative URL. */
/** Tests a normalized URL with `SAFE_URL`. The common `https:` and `/` prefixes skip the regex. */
const isSafeUrlPart = (url: string): boolean =>
  url.startsWith("https:") || url.startsWith("/") || SAFE_URL.test(url);

export const isSafeUrl = (value: string, list: boolean): boolean =>
  list ? urlParts(value, list).every(isSafeUrlPart) : isSafeUrlPart(normalizeUrl(value));

/** The scheme of a normalized URL in lowercase, or `undefined` for a URL without a scheme. */
export const schemeOf = (url: string): string | undefined => {
  const match = /^([^:/?#]*):/.exec(url);
  return match === null ? undefined : (match[1] ?? "").toLowerCase();
};

/** Returns true if every URL in the value has one of the schemes or no scheme. */
export const hasSchemeOf = (value: string, list: boolean, schemes: ReadonlySet<string>): boolean =>
  urlParts(value, list).every((url) => {
    const scheme = schemeOf(url);
    return scheme === undefined || schemes.has(scheme);
  });
