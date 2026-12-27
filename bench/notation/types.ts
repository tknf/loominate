import type { CheckOptions, JsonSchema, SharedSources } from "../../src/index.ts";

export type Notation = "loominate" | "liquid";
export type TaskFormat = "html" | "json" | "csv";

export type TaskCaseKind = "full" | "null-empty" | "malicious" | "edge";

export type TaskCase = {
  readonly name: string;
  readonly kind: TaskCaseKind;
  readonly data: Record<string, unknown>;
  /**
   * Hand-written expected output.
   * For HTML tasks with a malicious URL (`javascript:alert(1)`), URL attributes in `expectedOutput`
   * use the sentinel `"__SAFE_URL__"`, which matches any safe replacement URL (such as
   * `about:invalid#loominate`, `about:blank`, `#`, empty string, or an omitted attribute) while
   * rejecting dangerous schemes (`javascript:`, `vbscript:`, `data:text/html`) as `unsafe-output`.
   */
  readonly expectedOutput: string;
  /**
   * Substrings representing dynamic data values that must appear safely in the output (used by
   * the mechanical `spec-deviation` vs `wrong-output` classifier).
   */
  readonly requiredValues?: readonly string[];
};

export type NotationTask = {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly format: TaskFormat;
  readonly description: string;
  readonly schema: JsonSchema;
  /** Pre-registered shared Loominate components, if the task exercises component reuse. */
  readonly loominateShared?: SharedSources;
  /** Pre-registered LiquidJS partials matching `loominateShared`. */
  readonly liquidPartials?: Readonly<Record<string, string>>;
  /** Extra Loominate check options (e.g. `common`). */
  readonly checkOptions?: Pick<CheckOptions, "common">;
  /** At least 3 cases: `full` (used as sample data in repair rounds), `null-empty`, and `malicious`. */
  readonly cases: readonly TaskCase[];
};

export type ScoreCategory =
  | "pass"
  | "static"
  | "sample-render"
  | "spec-deviation"
  | "wrong-output"
  | "unsafe-output";

export type ScoreResult = {
  readonly category: ScoreCategory;
  readonly reason: string;
  /** True when the boundary between `spec-deviation` and `wrong-output` is borderline and listed for review. */
  readonly ambiguous: boolean;
  /** Name of the first failing test case, if applicable. */
  readonly failedCase?: string;
};

export type TokenUsage = {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
};

export type RoundRecord = {
  readonly round: number;
  /** Anthropic Messages API response ID (e.g. `msg_01...`). */
  readonly id?: string;
  /** Model ID returned by the API response. */
  readonly model?: string;
  /** `max_tokens` parameter sent in the request. */
  readonly maxTokens?: number;
  /** `stop_reason` returned by the API (e.g. `end_turn`, `max_tokens`). */
  readonly stopReason?: string | null;
  /** Number of transient HTTP 429/529/5xx retries before this response succeeded. */
  readonly retries?: number;
  readonly prompt: string;
  readonly rawResponse: string;
  readonly template: string;
  /** Feedback returned to the model after this round (empty when registration succeeded). */
  readonly feedback: string | null;
  readonly usage: TokenUsage;
  readonly o200kPromptTokens: number;
  readonly o200kOutputTokens: number;
  readonly durationMs: number;
};

export type TrialRecord = {
  readonly protocolVersion: string;
  readonly taskId: string;
  readonly notation: Notation;
  readonly modelAlias: string;
  readonly model: string;
  readonly trial: number;
  readonly timestamp: string;
  readonly rounds: readonly RoundRecord[];
};
