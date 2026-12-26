/**
 * Position in a template. Lines and columns are 1-based. `file` is the name of a shared source
 * when the position is inside one, and absent for the template itself.
 */
export type Loc = { readonly line: number; readonly column: number; readonly file?: string };

/** A value passed to a filter by name, such as `count=cart.count`. */
export type NamedValue = { readonly name: string; readonly value: Expr; readonly loc: Loc };

/** Source span of a literal filter argument, used to anchor fixes and suggestions. */
export type ArgSpan = {
  readonly start: number;
  readonly end: number;
  readonly loc: Loc;
  /** True when the argument was written as a raw string (`"""..."""`). */
  readonly raw?: true;
};

export type Expr =
  | { readonly kind: "path"; readonly segments: readonly string[]; readonly loc: Loc }
  | {
      readonly kind: "literal";
      readonly value: Literal;
      readonly loc: Loc;
      /** True for a string written as a raw string (`"""text"""`). */
      readonly raw?: true;
    }
  | { readonly kind: "not"; readonly operand: Expr; readonly loc: Loc }
  | {
      readonly kind: "binary";
      readonly op: BinaryOp;
      readonly left: Expr;
      readonly right: Expr;
      readonly loc: Loc;
    }
  | {
      /**
       * `input | name(arg, ...)`. Arguments must be literals. `named` holds the values written as
       * `name=value`, which only `t` takes; the field is absent when there are none.
       */
      readonly kind: "filter";
      readonly input: Expr;
      readonly name: string;
      readonly args: readonly Literal[];
      /** Source spans matching `args`, omitted when there are no positional arguments. */
      readonly argSpans?: readonly ArgSpan[];
      readonly named?: readonly NamedValue[];
      readonly loc: Loc;
    }
  | {
      /** Inline conditional: `if test then consequent else alternate`. `alternate` is undefined without `else`. */
      readonly kind: "cond";
      readonly test: Expr;
      readonly consequent: Expr;
      readonly alternate: Expr | undefined;
      readonly loc: Loc;
    }
  | {
      /**
       * A string with embedded values, such as `"work-{work.id}"`. The parts are joined in order;
       * the text between the values is stored as string literals.
       */
      readonly kind: "concat";
      readonly parts: readonly Expr[];
      readonly loc: Loc;
    }
  | {
      /** Literal integer range (`1..5`), allowed only as the list of `each`. */
      readonly kind: "range";
      readonly from: number;
      readonly to: number;
      readonly loc: Loc;
    };

export type Literal = string | number | boolean | null;

/** The structure node types of the data (`object`, `array`), table (`row`), and text (`line`) forms. */
export type StructType = "object" | "array" | "row" | "line";

/** The base form of an output format. It defines the structure nodes a template can write. */
export type BaseForm = "tree" | "data" | "table" | "text";

export type BinaryOp = "==" | "!=" | "<" | "<=" | ">" | ">=" | "??" | "and" | "or";

export type AttrValue =
  /** `bare` is true for an attribute written without a value, such as `disabled`. */
  | { readonly kind: "static"; readonly value: string; readonly bare?: boolean }
  | { readonly kind: "expr"; readonly expr: Expr };

export type Attr = {
  readonly name: string;
  readonly value: AttrValue;
  /** Condition written as `name=value if cond`. The attribute is written only when it is true. */
  readonly when?: Expr;
  readonly loc: Loc;
};

/**
 * AST shared by all four base shapes (tree, data, table, and text).
 * Elements whose tag starts with an uppercase letter represent component placements.
 * A `template` element renders only its children.
 */
export type Node =
  | {
      readonly kind: "element";
      readonly tag: string;
      readonly attrs: readonly Attr[];
      readonly children: readonly Node[];
      readonly loc: Loc;
    }
  | { readonly kind: "text"; readonly value: string; readonly loc: Loc }
  | { readonly kind: "output"; readonly expr: Expr; readonly loc: Loc }
  | {
      readonly kind: "if";
      readonly test: Expr;
      /** True for branches written as `else if`. Counted at the same nesting level as `if`. */
      readonly elseIf?: boolean;
      readonly consequent: readonly Node[];
      readonly alternate: readonly Node[];
      readonly loc: Loc;
    }
  | {
      readonly kind: "each";
      readonly list: Expr;
      readonly item: string;
      readonly body: readonly Node[];
      /** Content rendered when the list is empty. */
      readonly alternate: readonly Node[];
      readonly loc: Loc;
    }
  | {
      /** A structure node of the data, table, and text forms: `object { }`, `array { }`, `row { }`, `line { }`. */
      readonly kind: "struct";
      readonly type: StructType;
      readonly children: readonly Node[];
      readonly loc: Loc;
    }
  | {
      /** A `"key": value` member of `object { }`. The value is an output, a string, or a structure. */
      readonly kind: "entry";
      readonly key: string;
      readonly value: Node;
      readonly loc: Loc;
    }
  | {
      /**
       * `let name = value`. The value is an `output` node for an expression or a `struct` node for
       * `object { }` / `array { }`. The name is visible to the following nodes of the same block.
       */
      readonly kind: "let";
      readonly name: string;
      readonly value: Extract<Node, { kind: "output" } | { kind: "struct" }>;
      readonly loc: Loc;
    }
  | {
      readonly kind: "component";
      readonly name: string;
      readonly props: readonly string[];
      /** The props written with a default, such as `tone = "plain"`. Absent when there are none. */
      readonly defaults?: readonly { readonly name: string; readonly value: Literal }[];
      /** Maximum self-placement depth. Components without a depth cannot recurse. */
      readonly depth: number | undefined;
      readonly body: readonly Node[];
      readonly loc: Loc;
    };

/**
 * An unambiguous auto-fix for a diagnostic: replaces UTF-16 offsets `[start, end)` in the source
 * where the diagnostic was reported with `text`.
 */
export type Fix = { readonly start: number; readonly end: number; readonly text: string };

/**
 * A best-guess replacement (such as a closest known identifier): replaces `length` UTF-16 code
 * units starting at `loc` with `text`. Tools offer it for user selection rather than auto-applying.
 */
export type Suggestion = { readonly loc: Loc; readonly length: number; readonly text: string };

/** Diagnostic returned by the parser and checker. */
export type Diagnostic = {
  readonly code: string;
  readonly message: string;
  readonly loc: Loc;
  /** Present when the problem has a single unambiguous auto-fix. */
  readonly fix?: Fix;
  /** Present when the message suggests a closest known identifier. */
  readonly suggestion?: Suggestion;
};

export type ParseResult = {
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
};
