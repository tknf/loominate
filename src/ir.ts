import type { Shape } from "./json.ts";
import type { BinaryOp, Literal } from "./ast.ts";

/** Value reference. `root` is -1 for the root data, or a non-negative slot index. */
export type ValueRef = { readonly root: number; readonly keys: readonly string[] };

/** Properties of `loop`. */
export type LoopProperty = "index" | "index0" | "first" | "last" | "length";

export type CExpr =
  | { readonly k: "v"; readonly v: ValueRef }
  | { readonly k: "lit"; readonly value: Literal }
  | { readonly k: "not"; readonly e: CExpr }
  | { readonly k: "bin"; readonly op: BinaryOp; readonly l: CExpr; readonly r: CExpr }
  | {
      readonly k: "f";
      readonly name: string;
      readonly input: CExpr;
      readonly args: readonly Literal[];
    }
  /** The message for `key` with each `{name}` replaced by the value of that name. */
  | {
      readonly k: "msg";
      readonly key: CExpr;
      readonly values: readonly { readonly name: string; readonly e: CExpr }[];
    }
  /** The value written as JSON by its shape. */
  | { readonly k: "json"; readonly e: CExpr; readonly shape: Shape }
  /** `loop` property for the loop whose item is stored in `slot`. */
  | { readonly k: "lp"; readonly slot: number; readonly p: LoopProperty }
  | { readonly k: "range"; readonly from: number; readonly to: number }
  /** A string joined from parts. Only strings and numbers are joined. */
  | { readonly k: "cat"; readonly parts: readonly CExpr[] }
  /** Inline `if`: `a` when `t` is truthy, otherwise `b`. */
  | { readonly k: "cond"; readonly t: CExpr; readonly a: CExpr; readonly b: CExpr };

/** Output escape mode. */
/**
 * `urlList` checks every URL in attributes that accept multiple URLs, such as `srcset`.
 * `css` checks `url()` in attributes parsed as CSS values, such as SVG `fill`.
 * `script` escapes JSON for the text of a `script` element.
 */
export const Escape = { text: 0, attr: 1, url: 2, html: 3, urlList: 4, css: 5, script: 6 } as const;
export type Escape = (typeof Escape)[keyof typeof Escape];

/**
 * IR instruction. A string represents concatenated static markup containing no values, blocks, or components.
 */
export type Op =
  | string
  | { readonly k: "out"; readonly e: CExpr; readonly esc: Escape }
  /** Evaluates `??` operands left to right once each, emitting the first non-null value with its escape mode. */
  | {
      readonly k: "co";
      readonly parts: readonly { readonly e: CExpr; readonly esc: Escape }[];
    }
  | {
      readonly k: "if";
      readonly t: CExpr;
      readonly consequent: readonly Op[];
      readonly alternate: readonly Op[];
    }
  | {
      readonly k: "each";
      readonly list: CExpr;
      readonly slot: number;
      readonly body: readonly Op[];
      /** Instructions executed when the list is empty. */
      readonly alternate: readonly Op[];
      /** Maximum item count derived from the schema's `maxItems` and filters. */
      readonly max: number;
    }
  | {
      readonly k: "pc";
      readonly name: string;
      readonly props: readonly (readonly [string, CExpr])[];
    }
  /**
   * Data form: begins an object or array. In an array, the engine first outputs the item
   * separator, so a value needs no separate instruction for it.
   */
  | { readonly k: "db"; readonly t: "object" | "array" }
  /** Data form: ends the innermost object or array. */
  | { readonly k: "de" }
  /** Data form: the key of an object member. */
  | { readonly k: "dk"; readonly name: string }
  /** Data form: a value. Outputs the item separator first in an array. */
  | { readonly k: "dv"; readonly e: CExpr }
  /** Table form: the next cell of the current row. */
  | { readonly k: "cell"; readonly e: CExpr }
  /** Table form: ends the current row. */
  | { readonly k: "re" }
  /** Text form: a value in a line. */
  | { readonly k: "tv"; readonly e: CExpr }
  /**
   * An attribute whose value may be null or a boolean. Null omits the attribute. A boolean is
   * written as the name alone or omitted when `bool` is true, otherwise as `"true"` or `"false"`.
   */
  | {
      readonly k: "at";
      readonly name: string;
      readonly e: CExpr;
      readonly esc: Escape;
      readonly bool: boolean;
    }
  /** A `class` attribute joined from parts. Null, false, and empty parts are skipped. */
  | { readonly k: "cl"; readonly parts: readonly CExpr[] }
  /** `let` with an expression: stores the value in `slot`. */
  | { readonly k: "lv"; readonly slot: number; readonly e: CExpr }
  /** `let` with `object { }` or `array { }`: runs `body` to build the value and stores it in `slot`. */
  | { readonly k: "lb"; readonly slot: number; readonly body: readonly Op[] }
  /**
   * Builds a `let` value, like `db`, `de`, `dk`, and `dv` in the data form: `bo` begins an object
   * or array, `bc` ends it, `bk` sets the key of the next member, and `bv` adds a value of any type.
   */
  | { readonly k: "bo"; readonly t: "object" | "array" }
  | { readonly k: "bc" }
  | { readonly k: "bk"; readonly name: string }
  | { readonly k: "bv"; readonly e: CExpr }
  /** Calls component `c` with the given argument expressions, each evaluated once at the call site. */
  | { readonly k: "call"; readonly c: number; readonly args: readonly CExpr[] };

/** Compiled component. One entry is created per combination of prop types. */
export type ComponentProgram = {
  /** Slot indices holding the prop values. */
  readonly params: readonly number[];
  /** Slot range used by the body (`[slotStart, slotEnd)`). Saved and restored around recursion. */
  readonly slotStart: number;
  readonly slotEnd: number;
  readonly body: readonly Op[];
  /** Maximum self-placement depth. Non-recursive components use 1. */
  readonly depth: number;
};

/**
 * Version of the IR. It changes whenever a stored program of an older engine would not render
 * correctly, so the engine can reject the program instead of producing wrong output.
 */
export const IR_VERSION = 4;

/** Error thrown when a program was compiled for another IR version. Compile the template again. */
export class IrVersionError extends Error {
  readonly version: unknown;
  constructor(version: unknown) {
    super(
      `the program has IR version ${String(version)}, but this engine renders version ${IR_VERSION}; compile the template again`,
    );
    this.version = version;
  }
}

export type Program = {
  /** The IR version the program was compiled for (`IR_VERSION`). */
  readonly version: number;
  /** The name of the output format. The engine looks up its functions when rendering. */
  readonly format: string;
  readonly ops: readonly Op[];
  readonly components: readonly ComponentProgram[];
  /** Total number of slots. */
  readonly slots: number;
  /**
   * Maximum operation count computed from the schema's `maxItems`. `Infinity` when the template
   * goes through a list without `maxItems` or was checked without a schema; JSON writes that as
   * `null`.
   */
  readonly maxOps: number;
  /**
   * The URL schemes a value of a URL attribute may have, in lowercase, when the platform set
   * them. Without it, the default schemes apply.
   */
  readonly schemes?: readonly string[];
  /** True when a cell of a table format is written as it is, even where it starts a formula. */
  readonly formulas?: true;
};
