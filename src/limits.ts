export type Limits = {
  readonly ops: number;
  readonly depth: number;
  readonly nodes: number;
  readonly output: number;
};

/** Default resource limits. Platforms may override these. */
export const DEFAULT_LIMITS = {
  /** Number of operations executed during rendering. */
  ops: 100_000,
  /** Maximum nesting depth of elements and blocks in a template. */
  depth: 32,
  /** Maximum number of nodes in a template. */
  nodes: 2_000,
  /** Maximum output length in UTF-16 code units. */
  output: 2_000_000,
} as const satisfies Limits;

/**
 * Parsing limits to bound stack usage because parsing, checking, compiling, and rendering
 * traverse nesting recursively. Kept well above `DEFAULT_LIMITS` so templates exceeding the
 * allowed limits can still be reported as errors.
 */
export const PARSE_LIMITS = {
  /** Maximum nesting depth of elements, blocks, and chained `else if` clauses. */
  nesting: 256,
  /** Maximum number of values, `not` operators, and filters in a single expression. */
  exprNodes: 256,
} as const;

/** Error thrown when a render limit is exceeded. `kind` is either `ops` or `output`. */
export class RenderLimitError extends Error {
  readonly kind: "ops" | "output";
  readonly limit: number;
  constructor(kind: "ops" | "output", limit: number) {
    super(
      kind === "ops"
        ? `render operation count exceeded the limit of ${limit}`
        : `output length exceeded the limit of ${limit}`,
    );
    this.kind = kind;
    this.limit = limit;
  }
}
