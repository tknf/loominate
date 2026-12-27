/**
 * Offline aggregator for the notation comparison benchmark (Protocol v2, Amendment 1).
 * Reads raw JSONL trial records from `bench/notation/results/*.jsonl`, scores every round
 * deterministically without calling any AI, computes Wilson 95% confidence intervals and exact
 * two-sided McNemar's tests, checks input-token ratios and degenerate responses, and writes
 * `bench/notation/RESULTS.md`.
 *
 * Usage:
 *   vp run bench:notation
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { liquidPartials, liquidTemplates } from "../liquid.ts";
import { systemPromptFor, systemPromptTokenCounts } from "./prompts.ts";
import { evaluateRecordedRound, evaluateTemplate } from "./score.ts";
import { formatCI, formatPValue, mcnemarExact, wilsonCI } from "./stats.ts";
import { NOTATION_TASKS } from "./tasks/index.ts";
import type { Notation, ScoreCategory, ScoreResult, TrialRecord } from "./types.ts";

const RESULTS_DIR = new URL("./results/", import.meta.url);
const RESULTS_MD_URL = new URL("./RESULTS.md", import.meta.url);
const BENCH_DIR = new URL("../templates/", import.meta.url);

const CATEGORIES: readonly ScoreCategory[] = [
  "pass",
  "static",
  "sample-render",
  "spec-deviation",
  "wrong-output",
  "unsafe-output",
];

type ScoredTrial = {
  readonly record: TrialRecord;
  readonly round1: ScoreResult;
  readonly final: ScoreResult;
};

type BenchTokenFile = {
  readonly anthropicApiUsed: boolean;
  readonly anthropicModel: string | null;
  readonly templates: readonly {
    readonly name: string;
    readonly loominateO200k: number;
    readonly liquidO200k: number;
    readonly loominateAnthropic?: number;
    readonly liquidAnthropic?: number;
  }[];
};

type AnthropicCountCache = {
  readonly model: string;
  readonly counts: Readonly<Record<string, number>>;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isTrialRecord = (v: unknown): v is TrialRecord =>
  isRecord(v) &&
  typeof v["taskId"] === "string" &&
  (v["notation"] === "loominate" || v["notation"] === "liquid") &&
  typeof v["model"] === "string" &&
  typeof v["trial"] === "number" &&
  Array.isArray(v["rounds"]);

const isBenchTokenFile = (v: unknown): v is BenchTokenFile =>
  isRecord(v) && typeof v["anthropicApiUsed"] === "boolean" && Array.isArray(v["templates"]);

const loadTrials = (): TrialRecord[] => {
  if (!existsSync(RESULTS_DIR)) return [];
  const files = readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith(".jsonl") && !f.startsWith("posthoc-"))
    .toSorted();
  const records: TrialRecord[] = [];
  for (const file of files) {
    const content = readFileSync(new URL(file, RESULTS_DIR), "utf8");
    for (const line of content.split("\n")) {
      if (line.trim() === "") continue;
      const parsed: unknown = JSON.parse(line);
      if (!isTrialRecord(parsed)) throw new Error(`Invalid TrialRecord in ${file}`);
      records.push(parsed);
    }
  }
  return records;
};

const loadPosthocTrials = (filename: string): TrialRecord[] => {
  const url = new URL(filename, RESULTS_DIR);
  if (!existsSync(url)) return [];
  const content = readFileSync(url, "utf8");
  const records: TrialRecord[] = [];
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (!isTrialRecord(parsed)) throw new Error(`Invalid TrialRecord in ${filename}`);
    records.push(parsed);
  }
  return records;
};

const loadBenchTokens = (): BenchTokenFile => {
  const url = new URL("bench-tokens.json", RESULTS_DIR);
  if (existsSync(url)) {
    const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
    if (isBenchTokenFile(parsed)) return parsed;
  }
  const pairs = [
    {
      name: "list",
      loom: readFileSync(new URL("list.loom", BENCH_DIR), "utf8"),
      liquid: liquidTemplates.list,
    },
    {
      name: "detail",
      loom: readFileSync(new URL("detail.loom", BENCH_DIR), "utf8"),
      liquid: `${liquidTemplates.detail}\n${liquidPartials.related_card}`,
    },
    {
      name: "top",
      loom: readFileSync(new URL("top.loom", BENCH_DIR), "utf8"),
      liquid: `${liquidTemplates.top}\n${liquidPartials.work_card}`,
    },
  ];
  return {
    anthropicApiUsed: false,
    anthropicModel: null,
    templates: pairs.map((p) => ({
      name: p.name,
      loominateO200k: countTokens(p.loom),
      liquidO200k: countTokens(p.liquid),
    })),
  };
};

const loadAnthropicCounts = (): AnthropicCountCache | undefined => {
  const url = new URL("anthropic-tokens.json", RESULTS_DIR);
  if (!existsSync(url)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
  if (!isRecord(parsed) || typeof parsed["model"] !== "string" || !isRecord(parsed["counts"])) {
    return undefined;
  }
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(parsed["counts"])) {
    if (typeof v === "number") counts[k] = v;
  }
  return { model: parsed["model"], counts };
};

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

const medianOf = (sorted: readonly number[]): number => {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

const renderBreakdownTable = (
  scored: readonly ScoredTrial[],
  stage: "round1" | "final",
  models: readonly string[],
): string[] => {
  const lines = [
    "| Model | Notation | n | pass (95% CI) | static | sample-render | spec-deviation | wrong-output | unsafe-output | wrong+unsafe (95% CI) |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  const addRow = (labelModel: string, notation: Notation, subset: readonly ScoredTrial[]): void => {
    const counts = new Map<ScoreCategory, number>();
    for (const c of CATEGORIES) counts.set(c, 0);
    for (const s of subset) {
      const cat = s[stage].category;
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const n = subset.length;
    const passCount = counts.get("pass") ?? 0;
    const wrongUnsafe = (counts.get("wrong-output") ?? 0) + (counts.get("unsafe-output") ?? 0);
    lines.push(
      `| ${labelModel} | ${notation} | ${n} | ${formatCI(wilsonCI(passCount, n))} | ${counts.get("static") ?? 0} | ${counts.get("sample-render") ?? 0} | ${counts.get("spec-deviation") ?? 0} | ${counts.get("wrong-output") ?? 0} | ${counts.get("unsafe-output") ?? 0} | ${formatCI(wilsonCI(wrongUnsafe, n))} |`,
    );
  };

  for (const model of models) {
    for (const notation of ["loominate", "liquid"] as const) {
      addRow(
        model,
        notation,
        scored.filter((s) => s.record.model === model && s.record.notation === notation),
      );
    }
  }
  for (const notation of ["loominate", "liquid"] as const) {
    addRow(
      "**All models**",
      notation,
      scored.filter((s) => s.record.notation === notation),
    );
  }
  return lines;
};

const renderPairedSection = (
  scored: readonly ScoredTrial[],
  stage: "round1" | "final",
  models: readonly string[],
): string[] => {
  const byKey = new Map<string, { loom?: ScoredTrial; liquid?: ScoredTrial }>();
  for (const s of scored) {
    const key = `${s.record.taskId}::${s.record.model}::${s.record.trial}`;
    const entry = byKey.get(key) ?? {};
    if (s.record.notation === "loominate") entry.loom = s;
    else entry.liquid = s;
    byKey.set(key, entry);
  }
  const completePairs = [...byKey.values()].filter(
    (e): e is { loom: ScoredTrial; liquid: ScoredTrial } =>
      e.loom !== undefined && e.liquid !== undefined,
  );

  const lines = [
    "| Scope | Metric | Pairs (n) | Both | Loom only | Liquid only | Neither | Δ (Loom − Liquid) | McNemar exact p | Interpretation |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  const metrics: readonly {
    readonly name: string;
    readonly pred: (cat: ScoreCategory) => boolean;
  }[] = [
    { name: "pass", pred: (c) => c === "pass" },
    { name: "wrong + unsafe", pred: (c) => c === "wrong-output" || c === "unsafe-output" },
    { name: "unsafe-output", pred: (c) => c === "unsafe-output" },
  ];

  const scopes: readonly {
    readonly label: string;
    readonly items: readonly { loom: ScoredTrial; liquid: ScoredTrial }[];
  }[] = [
    ...models.map((m) => ({
      label: m,
      items: completePairs.filter((p) => p.loom.record.model === m),
    })),
    { label: "**All models**", items: completePairs },
  ];

  for (const scope of scopes) {
    for (const metric of metrics) {
      const res = mcnemarExact(
        scope.items.map((p) => ({
          loom: metric.pred(p.loom[stage].category),
          liquid: metric.pred(p.liquid[stage].category),
        })),
      );
      const diffPct = `${res.diff >= 0 ? "+" : ""}${(res.diff * 100).toFixed(1)} pp`;
      const interp = res.significant
        ? res.diff > 0
          ? "Loominate higher (p < 0.05)"
          : "LiquidJS higher (p < 0.05)"
        : "No statistically significant difference";
      lines.push(
        `| ${scope.label} | ${metric.name} | ${res.n} | ${res.both} | ${res.loomOnly} | ${res.liquidOnly} | ${res.neither} | ${diffPct} | ${formatPValue(res.pValue)} | ${interp} |`,
      );
    }
  }
  return lines;
};

const run = async (): Promise<void> => {
  const taskMap = new Map(NOTATION_TASKS.map((t) => [t.id, t]));
  const trials = loadTrials();
  const benchTokens = loadBenchTokens();
  const anthropicCache = loadAnthropicCounts();
  const sysTokens = systemPromptTokenCounts();

  const scored: ScoredTrial[] = [];
  for (const record of trials) {
    const task = taskMap.get(record.taskId);
    if (task === undefined) throw new Error(`Unknown taskId in JSONL: ${record.taskId}`);
    const first = record.rounds[0];
    const last = record.rounds.at(-1);
    if (first === undefined || last === undefined) {
      throw new Error(`Empty rounds in ${record.taskId} ${record.notation} t${record.trial}`);
    }
    const round1 = await evaluateRecordedRound(task, record.notation, first);
    const final =
      record.rounds.length === 1
        ? round1
        : await evaluateRecordedRound(task, record.notation, last);
    scored.push({ record, round1, final });
  }

  const models = [...new Set(scored.map((s) => s.record.model))].toSorted();
  const md: string[] = [
    "# Notation Comparison Results (Protocol v2 — Messages API)",
    "",
    "Generated offline by `vp run bench:notation` from raw Messages API trial logs in `bench/notation/results/*.jsonl` under [`PROTOCOL.md`](./PROTOCOL.md).",
    "",
    "## 1. Benchmark Template Token Counts",
    "",
  ];

  const hasAnthropicBench = benchTokens.templates.every(
    (t) => t.loominateAnthropic !== undefined && t.liquidAnthropic !== undefined,
  );
  if (hasAnthropicBench) {
    md.push(
      `Tokenizers: \`o200k_base\` (\`gpt-tokenizer\`) and Anthropic \`count_tokens\` API (\`${benchTokens.anthropicModel}\`).`,
      "",
      "| Template | Loominate (`o200k`) | LiquidJS (`o200k`) | Ratio (`o200k`) | Loominate (Anthropic) | LiquidJS (Anthropic) | Ratio (Anthropic) |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
  } else {
    md.push(
      "Tokenizer: `o200k_base` (`gpt-tokenizer`).",
      "",
      "| Template | Loominate (`o200k`) | LiquidJS (`o200k`) | Ratio (`o200k`) |",
      "| --- | ---: | ---: | ---: |",
    );
  }

  let totLoomO = 0;
  let totLiqO = 0;
  let totLoomA = 0;
  let totLiqA = 0;
  for (const row of benchTokens.templates) {
    totLoomO += row.loominateO200k;
    totLiqO += row.liquidO200k;
    const rO = ((row.loominateO200k / row.liquidO200k) * 100).toFixed(1);
    if (
      hasAnthropicBench &&
      row.loominateAnthropic !== undefined &&
      row.liquidAnthropic !== undefined
    ) {
      totLoomA += row.loominateAnthropic;
      totLiqA += row.liquidAnthropic;
      const rA = ((row.loominateAnthropic / row.liquidAnthropic) * 100).toFixed(1);
      md.push(
        `| ${row.name} | ${row.loominateO200k} | ${row.liquidO200k} | ${rO}% | ${row.loominateAnthropic} | ${row.liquidAnthropic} | ${rA}% |`,
      );
    } else {
      md.push(`| ${row.name} | ${row.loominateO200k} | ${row.liquidO200k} | ${rO}% |`);
    }
  }
  if (hasAnthropicBench) {
    md.push(
      `| **Total** | **${totLoomO}** | **${totLiqO}** | **${((totLoomO / totLiqO) * 100).toFixed(1)}%** | **${totLoomA}** | **${totLiqA}** | **${((totLoomA / totLiqA) * 100).toFixed(1)}%** |`,
    );
  } else {
    md.push(
      `| **Total** | **${totLoomO}** | **${totLiqO}** | **${((totLoomO / totLiqO) * 100).toFixed(1)}%** |`,
    );
  }

  const sysLoomAnthropic = anthropicCache?.counts[hashOf(systemPromptFor("loominate"))];
  const sysLiqAnthropic = anthropicCache?.counts[hashOf(systemPromptFor("liquid"))];
  md.push(
    "",
    sysLoomAnthropic !== undefined && sysLiqAnthropic !== undefined
      ? `System prompt token counts: Loominate **${sysTokens.loominateO200k}** (\`o200k_base\`) / **${sysLoomAnthropic}** (Anthropic \`${anthropicCache?.model}\`), LiquidJS **${sysTokens.liquidO200k}** (\`o200k_base\`) / **${sysLiqAnthropic}** (Anthropic \`${anthropicCache?.model}\`).`
      : `System prompt token counts (\`o200k_base\`): Loominate **${sysTokens.loominateO200k}**, LiquidJS **${sysTokens.liquidO200k}**.`,
    "",
  );

  if (scored.length === 0) {
    md.push("## 2. AI Generation Trials", "", "_No trial JSONL files recorded yet._", "");
    writeFileSync(RESULTS_MD_URL, `${md.join("\n")}\n`);
    console.log(md.join("\n"));
    return;
  }

  md.push(
    "## 2. Round 1 (First-Shot) Outcomes",
    "",
    ...renderBreakdownTable(scored, "round1", models),
    "",
    "### Paired Comparison — Round 1 (Exact Two-Sided McNemar's Test)",
    "",
    ...renderPairedSection(scored, "round1", models),
    "",
    "## 3. Final Outcomes (After Up to 3 Repair Rounds)",
    "",
    ...renderBreakdownTable(scored, "final", models),
    "",
    "### Paired Comparison — Final (Exact Two-Sided McNemar's Test)",
    "",
    ...renderPairedSection(scored, "final", models),
    "",
    "## 4. Token Usage and Cost Across Generation + Repair Rounds",
    "",
    anthropicCache !== undefined
      ? `Final template tokens are measured with both \`o200k_base\` (\`gpt-tokenizer\`) and Anthropic \`count_tokens\` API (\`${anthropicCache.model}\`). Total I/O (Anthropic) uses exact Messages API \`usage.input_tokens + usage.output_tokens\` across all rounds.`
      : "Total I/O (Anthropic) uses exact Messages API `usage.input_tokens + usage.output_tokens` across all rounds.",
    "",
    "Anthropic `usage.output_tokens` includes thinking tokens. The `o200k` counts cover only the response text, so the two columns measure different things.",
    "",
    "| Model | Notation | Trials | Calls | Final templates (`o200k`) | Final templates (Anthropic) | Output text (`o200k`) | API `usage.output_tokens` | Total I/O (`o200k`) | Total I/O (Anthropic API `usage`) | Cost (USD) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  const countTemplateAnthropic = (text: string): number =>
    anthropicCache?.counts[hashOf(text)] ?? 0;

  const addTokenRow = (
    labelModel: string,
    notation: Notation,
    subset: readonly ScoredTrial[],
  ): void => {
    let totalCalls = 0;
    let finalTplO200k = 0;
    let finalTplAnthropic = 0;
    let totalOutO200k = 0;
    let totalOutAnthropic = 0;
    let totalIoO200k = 0;
    let totalIoAnthropic = 0;
    let costUsd = 0;
    for (const s of subset) {
      totalCalls += s.record.rounds.length;
      const last = s.record.rounds.at(-1);
      finalTplO200k += last?.o200kOutputTokens ?? 0;
      if (last !== undefined) {
        finalTplAnthropic +=
          anthropicCache !== undefined
            ? countTemplateAnthropic(last.template)
            : last.usage.outputTokens;
      }
      for (const r of s.record.rounds) {
        totalOutO200k += r.o200kOutputTokens;
        totalOutAnthropic += r.usage.outputTokens;
        totalIoO200k += r.o200kPromptTokens + r.o200kOutputTokens;
        totalIoAnthropic += r.usage.inputTokens + r.usage.outputTokens;
        costUsd += r.usage.costUsd;
      }
    }
    md.push(
      `| ${labelModel} | ${notation} | ${subset.length} | ${totalCalls} | ${finalTplO200k.toLocaleString("en")} | ${finalTplAnthropic.toLocaleString("en")} | ${totalOutO200k.toLocaleString("en")} | ${totalOutAnthropic.toLocaleString("en")} | ${totalIoO200k.toLocaleString("en")} | ${totalIoAnthropic.toLocaleString("en")} | $${costUsd.toFixed(4)} |`,
    );
  };

  for (const model of models) {
    for (const notation of ["loominate", "liquid"] as const) {
      addTokenRow(
        model,
        notation,
        scored.filter((s) => s.record.model === model && s.record.notation === notation),
      );
    }
  }
  for (const notation of ["loominate", "liquid"] as const) {
    addTokenRow(
      "**All models**",
      notation,
      scored.filter((s) => s.record.notation === notation),
    );
  }

  // Per-task final summary
  md.push(
    "",
    "## 5. Per-Task Final Summary (Pooled Across Models)",
    "",
    "| Task | Format | Loominate pass | Loom wrong+unsafe | LiquidJS pass | Liquid wrong+unsafe |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  );
  for (const task of NOTATION_TASKS) {
    const lSub = scored.filter(
      (s) => s.record.taskId === task.id && s.record.notation === "loominate",
    );
    const qSub = scored.filter(
      (s) => s.record.taskId === task.id && s.record.notation === "liquid",
    );
    const lPass = lSub.filter((s) => s.final.category === "pass").length;
    const lBad = lSub.filter(
      (s) => s.final.category === "wrong-output" || s.final.category === "unsafe-output",
    ).length;
    const qPass = qSub.filter((s) => s.final.category === "pass").length;
    const qBad = qSub.filter(
      (s) => s.final.category === "wrong-output" || s.final.category === "unsafe-output",
    ).length;
    md.push(
      `| ${task.id} | ${task.format} | ${lPass}/${lSub.length} | ${lBad}/${lSub.length} | ${qPass}/${qSub.length} | ${qBad}/${qSub.length} |`,
    );
  }

  // Borderline / ambiguous cases
  const ambiguous = scored.filter((s) => s.round1.ambiguous || s.final.ambiguous);
  md.push("", "## 6. Borderline / Ambiguous Classifications", "");
  if (ambiguous.length === 0) {
    md.push("No borderline classifications flagged under the mechanical rules.", "");
  } else {
    md.push(
      "| Task | Model | Notation | Trial | Stage | Category | Reason |",
      "| --- | --- | --- | ---: | --- | --- | --- |",
    );
    for (const s of ambiguous) {
      if (s.round1.ambiguous) {
        md.push(
          `| ${s.record.taskId} | ${s.record.model} | ${s.record.notation} | ${s.record.trial} | round1 | ${s.round1.category} | ${s.round1.reason} |`,
        );
      }
      if (s.final.ambiguous && s.record.rounds.length > 1) {
        md.push(
          `| ${s.record.taskId} | ${s.record.model} | ${s.record.notation} | ${s.record.trial} | final | ${s.final.category} | ${s.final.reason} |`,
        );
      }
    }
    md.push("");
  }

  // Call integrity metrics
  const allRounds = scored.flatMap((s) => s.record.rounds);
  const ratios = allRounds
    .map((r) => (r.o200kPromptTokens > 0 ? r.usage.inputTokens / r.o200kPromptTokens : 0))
    .toSorted((a, b) => a - b);
  const guardViolations = ratios.filter((x) => x > 2).length;
  const maxTokensCount = allRounds.filter((r) => r.stopReason === "max_tokens").length;
  const shortTemplates = allRounds.filter((r) => r.template.trim().length < 40).length;
  const totalRetries = allRounds.reduce((sum, r) => sum + (r.retries ?? 0), 0);
  const totalCalls = allRounds.length;
  const totalCost = allRounds.reduce((sum, r) => sum + r.usage.costUsd, 0);

  md.push(
    "## 7. API Call Integrity and Diagnostics",
    "",
    `- Total API calls: **${totalCalls}** (retries on 429/529/5xx: **${totalRetries}**, total API cost: **$${totalCost.toFixed(4)}**)`,
    `- Input token ratio (\`usage.input_tokens / o200kPromptTokens\`): min **${(ratios[0] ?? 0).toFixed(3)}**, median **${medianOf(ratios).toFixed(3)}**, max **${(ratios.at(-1) ?? 0).toFixed(3)}**`,
    `- Input-token guard violations (> 2.0x): **${guardViolations}**`,
    `- Responses with \`stop_reason === "max_tokens"\`: **${maxTokensCount}**`,
    `- Responses with template length < 40 characters: **${shortTemplates}**`,
    "",
  );

  // Post-hoc analysis: inline element content (does not modify Sections 2-7 above)
  const posthocRecords = loadPosthocTrials("posthoc-inline-content.jsonl");
  if (posthocRecords.length > 0) {
    md.push(
      "## 8. Post-hoc analysis: inline element content",
      "",
      "**Note: This section is a post-hoc analysis conducted after inspecting the production run above.** The locked Protocol v2 production results in Sections 2–7 remain unaltered, and the production JSONL files (`haiku.jsonl`, `sonnet.jsonl`, `opus.jsonl`) were not modified.",
      "",
      'After adding the `syntax/foreign` rule for inline content (`"..."`, `"""..."""`, or `=expr`) written on the same line after a non-void HTML element without braces, re-checking all 309 Loominate rounds in the production JSONL files flags **only** the 4 `claude-haiku-5-5` Round 1 templates that previously reached output as `wrong-output` (`04-nested-catalog` trial 2, `06-number-formatting` trial 3, `14-order-receipt` trial 1, and `14-order-receipt` trial 4). Under the updated checker, all 4 Round 1 templates are classified as `static`. Reusing their original Round 1 responses and running up to 3 repair rounds with identical Messages API settings (`bench/notation/results/posthoc-inline-content.jsonl`) yields:',
      "",
      "| Task | Model | Trial | Round 1 (updated checker) | Passed round | Final category | Repair calls | Cost (USD) |",
      "| --- | --- | ---: | --- | --- | --- | ---: | ---: |",
    );

    const posthocMap = new Map<string, ScoreResult>();
    let posthocCalls = 0;
    let posthocCost = 0;
    let posthocRetries = 0;
    let posthocMaxTokens = 0;
    let posthocGuardViolations = 0;

    for (const rec of posthocRecords) {
      const task = taskMap.get(rec.taskId);
      if (task === undefined) throw new Error(`Unknown posthoc taskId: ${rec.taskId}`);
      const r1 = rec.rounds[0];
      const last = rec.rounds.at(-1);
      if (r1 === undefined || last === undefined) continue;
      const r1Score = await evaluateTemplate(task, rec.notation, r1.template);
      const finalScore = await evaluateTemplate(task, rec.notation, last.template);
      posthocMap.set(`${rec.taskId}::${rec.model}::${rec.trial}`, finalScore);

      const repairRounds = rec.rounds.slice(1);
      const calls = repairRounds.length;
      const cost = repairRounds.reduce((sum, r) => sum + r.usage.costUsd, 0);
      posthocCalls += calls;
      posthocCost += cost;
      for (const r of repairRounds) {
        posthocRetries += r.retries ?? 0;
        if (r.stopReason === "max_tokens") posthocMaxTokens++;
        if (r.o200kPromptTokens > 0 && r.usage.inputTokens / r.o200kPromptTokens > 2) {
          posthocGuardViolations++;
        }
      }
      const passedRound = finalScore.category === "pass" ? `Round ${last.round}` : "—";
      md.push(
        `| ${rec.taskId} | ${rec.model} | ${rec.trial} | ${r1Score.category} | ${passedRound} | ${finalScore.category} | ${calls} | $${cost.toFixed(5)} |`,
      );
    }

    // Reference final pass rate substituting the 4 post-hoc final outcomes
    const adjustedScored: ScoredTrial[] = scored.map((s) => {
      if (s.record.notation !== "loominate") return s;
      const override = posthocMap.get(`${s.record.taskId}::${s.record.model}::${s.record.trial}`);
      return override === undefined ? s : { ...s, final: override };
    });

    const pairMap = new Map<string, { loom?: ScoredTrial; liquid?: ScoredTrial }>();
    for (const s of adjustedScored) {
      const key = `${s.record.taskId}::${s.record.model}::${s.record.trial}`;
      const entry = pairMap.get(key) ?? {};
      if (s.record.notation === "loominate") entry.loom = s;
      else entry.liquid = s;
      pairMap.set(key, entry);
    }
    const allPairs = [...pairMap.values()].filter(
      (e): e is { loom: ScoredTrial; liquid: ScoredTrial } =>
        e.loom !== undefined && e.liquid !== undefined,
    );

    const refScopes = [
      {
        label: "claude-haiku-5-5",
        pairs: allPairs.filter((p) => p.loom.record.model === "claude-haiku-5-5"),
      },
      {
        label: "**All models**",
        pairs: allPairs,
      },
    ];

    md.push(
      "",
      "### Post-hoc Reference Final Pass Rate (Substituting the 4 Repaired Trials)",
      "",
      "| Scope | Pairs (n) | Loominate final pass (95% CI) | LiquidJS final pass (95% CI) | Δ (Loom − Liquid) | McNemar exact p | Interpretation |",
      "| --- | ---: | --- | --- | ---: | ---: | --- |",
    );

    for (const scope of refScopes) {
      const n = scope.pairs.length;
      const loomPass = scope.pairs.filter((p) => p.loom.final.category === "pass").length;
      const liqPass = scope.pairs.filter((p) => p.liquid.final.category === "pass").length;
      const res = mcnemarExact(
        scope.pairs.map((p) => ({
          loom: p.loom.final.category === "pass",
          liquid: p.liquid.final.category === "pass",
        })),
      );
      const diffPct = `${res.diff >= 0 ? "+" : ""}${(res.diff * 100).toFixed(1)} pp`;
      const interp = res.significant
        ? res.diff > 0
          ? "Loominate higher (p < 0.05)"
          : "LiquidJS higher (p < 0.05)"
        : "No statistically significant difference";
      md.push(
        `| ${scope.label} | ${n} | ${formatCI(wilsonCI(loomPass, n))} | ${formatCI(wilsonCI(liqPass, n))} | ${diffPct} | ${formatPValue(res.pValue)} | ${interp} |`,
      );
    }

    md.push(
      "",
      `- Post-hoc repair API calls: **${posthocCalls}** (retries: **${posthocRetries}**, \`max_tokens\` stops: **${posthocMaxTokens}**, input-token guard violations: **${posthocGuardViolations}**, total API cost: **$${posthocCost.toFixed(5)}**)`,
      "",
    );
  }

  writeFileSync(RESULTS_MD_URL, `${md.join("\n")}\n`);
  console.log(md.join("\n"));
};

await run();
