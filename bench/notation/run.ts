/**
 * Offline aggregator for the notation comparison benchmark (Protocol v2).
 * Reads raw JSONL trial records from `bench/notation/results/*.jsonl`, scores every round
 * deterministically without calling any AI, computes Wilson 95% confidence intervals and exact
 * two-sided McNemar's tests, and writes `bench/notation/RESULTS.md`.
 *
 * Usage:
 *   vp run bench:notation
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { liquidPartials, liquidTemplates } from "../liquid.ts";
import { systemPromptFor, systemPromptTokenCounts } from "./prompts.ts";
import { evaluateTemplate } from "./score.ts";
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
    .filter((f) => f.endsWith(".jsonl"))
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

type AnthropicCountCache = {
  readonly model: string;
  readonly counts: Readonly<Record<string, number>>;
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
    const round1 = await evaluateTemplate(task, record.notation, first.template);
    const final =
      record.rounds.length === 1
        ? round1
        : await evaluateTemplate(task, record.notation, last.template);
    scored.push({ record, round1, final });
  }

  const models = [...new Set(scored.map((s) => s.record.model))].toSorted();
  const md: string[] = [
    "# Notation Comparison Results (Protocol v2)",
    "",
    "Generated offline by `vp run bench:notation` from raw trial logs in `bench/notation/results/*.jsonl` under the protocol locked in [`PROTOCOL.md`](./PROTOCOL.md).",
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
      "Tokenizer: `o200k_base` (`gpt-tokenizer`). Anthropic `count_tokens` API was not available (`ANTHROPIC_API_KEY` unset); Claude token totals for generated templates and repair rounds are reported from Claude CLI `usage` below.",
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
      ? `System prompt token counts: Loominate **${sysTokens.loominateO200k}** (\`o200k_base\`) / **${sysLoomAnthropic}** (Anthropic), LiquidJS **${sysTokens.liquidO200k}** (\`o200k_base\`) / **${sysLiqAnthropic}** (Anthropic).`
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
      ? `Both \`o200k_base\` (\`gpt-tokenizer\`) and Anthropic \`count_tokens\` API (\`${anthropicCache.model}\`) measure pure prompt + generated template tokens (excluding Claude Code CLI harness context). CLI \`Cost (USD)\` reflects raw Claude CLI session accounting including CLI harness cache.`
      : "Pure prompt + template tokens measured with `o200k_base`; CLI `Cost (USD)` reflects raw Claude CLI session accounting.",
    "",
    anthropicCache !== undefined
      ? "| Model | Notation | Trials | Total rounds | Final templates (`o200k`) | Final templates (Anthropic) | Total I/O (`o200k`) | Total I/O (Anthropic) | CLI cost (USD) |"
      : "| Model | Notation | Trials | Total rounds | Final templates (`o200k`) | Total I/O (`o200k`) | Claude output tokens | CLI cost (USD) |",
    anthropicCache !== undefined
      ? "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
      : "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  const countA = (text: string): number => anthropicCache?.counts[hashOf(text)] ?? 0;

  const addTokenRow = (
    labelModel: string,
    notation: Notation,
    subset: readonly ScoredTrial[],
  ): void => {
    const sysText = systemPromptFor(notation);
    const sysA = countA(sysText);
    let totalRounds = 0;
    let finalTplO200k = 0;
    let finalTplAnthropic = 0;
    let totalIoO200k = 0;
    let totalIoAnthropic = 0;
    let claudeOut = 0;
    let costUsd = 0;
    for (const s of subset) {
      totalRounds += s.record.rounds.length;
      const last = s.record.rounds.at(-1);
      finalTplO200k += last?.o200kOutputTokens ?? 0;
      if (last !== undefined && anthropicCache !== undefined) {
        finalTplAnthropic += countA(last.template);
      }
      for (const r of s.record.rounds) {
        totalIoO200k += r.o200kPromptTokens + r.o200kOutputTokens;
        if (anthropicCache !== undefined) {
          totalIoAnthropic += sysA + countA(r.prompt) + countA(r.template);
        }
        claudeOut += r.usage.outputTokens;
        costUsd += r.usage.costUsd;
      }
    }
    if (anthropicCache !== undefined) {
      md.push(
        `| ${labelModel} | ${notation} | ${subset.length} | ${totalRounds} | ${finalTplO200k.toLocaleString("en")} | ${finalTplAnthropic.toLocaleString("en")} | ${totalIoO200k.toLocaleString("en")} | ${totalIoAnthropic.toLocaleString("en")} | $${costUsd.toFixed(2)} |`,
      );
    } else {
      md.push(
        `| ${labelModel} | ${notation} | ${subset.length} | ${totalRounds} | ${finalTplO200k.toLocaleString("en")} | ${totalIoO200k.toLocaleString("en")} | ${claudeOut.toLocaleString("en")} | $${costUsd.toFixed(2)} |`,
      );
    }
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

  // Check for quoted-attribute-expression mistake in LiquidJS (to evaluate design.md's claim)
  const liquidQuotedAttrBugs = scored.filter(
    (s) =>
      s.record.notation === "liquid" &&
      s.round1.category !== "pass" &&
      /\b[a-z-]+="[^"]*\{\{[^}]+\}\}[^"]*"/.test(s.record.rounds[0]?.template ?? ""),
  ).length;
  const loomQuotedAttrBugs = scored.filter(
    (s) =>
      s.record.notation === "loominate" &&
      (s.record.rounds[0]?.feedback ?? "").includes("syntax/quoted-expression"),
  ).length;
  md.push(
    "## 7. Diagnostic Notes",
    "",
    `- Round 1 Loominate \`syntax/quoted-expression\` occurrences: **${loomQuotedAttrBugs}** of ${scored.filter((s) => s.record.notation === "loominate").length} trials.`,
    `- Round 1 LiquidJS non-pass trials containing quoted \`{{ ... }}\` attributes: **${liquidQuotedAttrBugs}** of ${scored.filter((s) => s.record.notation === "liquid").length} trials (note: double-quoted attributes around \`{{ ... }}\` are valid and required in HTML/Liquid, so this does not measure a quoting error by itself).`,
    "",
  );

  writeFileSync(RESULTS_MD_URL, `${md.join("\n")}\n`);
  console.log(md.join("\n"));
};

await run();
