/**
 * Notation comparison benchmark:
 * 1. Measures token counts (`o200k_base`) of `bench/templates/*.loom` vs equivalent LiquidJS
 *    templates in `bench/liquid.ts` (including partials used by `detail` and `top`).
 * 2. Evaluates AI-authored Loominate and LiquidJS templates for 8 tasks, classifying errors into
 *    "detected before registration" (Loominate checker or LiquidJS parse / strictVariables /
 *    strictFilters error) vs "reached output" (HTML mismatch against expected output).
 *
 * Usage:
 *   vp run bench:notation              evaluate token counts and committed generated templates
 *   node bench/notation/run.ts --generate   regenerate templates with Claude CLI and evaluate
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Liquid } from "liquidjs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { checkTemplate, compileTemplate, render } from "../../src/index.ts";
import { liquidPartials, liquidTemplates } from "../liquid.ts";
import { buildTaskPrompt, LIQUID_SYSTEM_PROMPT, LOOMINATE_SYSTEM_PROMPT } from "./prompts.ts";
import { NOTATION_TASKS, type NotationTask } from "./tasks.ts";

const GENERATED_DIR = new URL("./generated/", import.meta.url);
const METADATA_URL = new URL("./generated/metadata.json", import.meta.url);
const BENCH_DIR = new URL("../templates/", import.meta.url);

type GeneratedMetadata = {
  readonly model: string;
  readonly cli: string;
  readonly tokenizer: string;
  readonly generatedAt: string;
  readonly systemPrompts: {
    readonly loominate: string;
    readonly liquid: string;
  };
  readonly tasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly loominatePrompt: string;
    readonly liquidPrompt: string;
  }[];
};

type EvalStatus = "pass" | "detected" | "reached-output";

type TaskEvalResult = {
  readonly id: string;
  readonly status: EvalStatus;
  readonly tokens: number;
  readonly detail: string;
};

/**
 * Normalizes HTML formatting whitespace and void-element self-closing slashes so insignificant
 * indentation differences do not count as errors while preserving attributes, escaping, and text.
 */
const normalizeHtml = (html: string): string =>
  html
    .trim()
    .replace(/>\s+</g, "><")
    .replace(/\s+\/>/g, ">")
    .replace(/\s{2,}/g, " ")
    .replace(/<(img|br|hr|input|meta|link)\b([^>]*?)\s*\/>/gi, "<$1$2>");

/**
 * Canonicalizes attribute order inside start tags and quote entities in text nodes (`&quot;` /
 * `&#34;` -> `"`, which HTML5 parses identically outside attribute values) for fair comparison.
 */
const canonicalizeHtml = (html: string): string =>
  normalizeHtml(html)
    .split(/(<[^>]+>)/g)
    .map((part) => {
      if (!part.startsWith("<")) {
        return part.replace(/&quot;|&#34;/g, '"');
      }
      return part.replace(/^<([a-z][a-z0-9]*)(\s[^>]+)>$/i, (_, tag: string, rawAttrs: string) => {
        const attrs = [...rawAttrs.matchAll(/([a-zA-Z0-9_:-]+)(?:="([^"]*)")?/g)].map((m) => m[0]);
        if (attrs.length <= 1) return `<${tag}${rawAttrs}>`;
        attrs.sort();
        return `<${tag} ${attrs.join(" ")}>`;
      });
    })
    .join("");

const stripCodeFence = (text: string): string => {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/.exec(trimmed);
  return match !== null ? (match[1] ?? trimmed) : trimmed;
};

const callClaude = (
  systemPrompt: string,
  userPrompt: string,
  modelArg: string,
): { readonly text: string; readonly model: string } => {
  const stdout = execFileSync(
    "claude",
    [
      "-p",
      userPrompt,
      "--tools",
      "",
      "--setting-sources",
      "",
      "--no-session-persistence",
      "--model",
      modelArg,
      "--system-prompt",
      systemPrompt,
      "--output-format",
      "json",
    ],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("unexpected claude JSON output");
  }
  const result = "result" in parsed && typeof parsed.result === "string" ? parsed.result : "";
  let model = modelArg;
  if (
    "modelUsage" in parsed &&
    typeof parsed.modelUsage === "object" &&
    parsed.modelUsage !== null
  ) {
    const keys = Object.keys(parsed.modelUsage);
    const matched = keys.find((k) => k.includes(modelArg)) ?? keys.at(-1);
    if (matched !== undefined) model = matched;
  }
  return { text: stripCodeFence(result), model };
};

const generateAll = (modelArg: string): void => {
  mkdirSync(GENERATED_DIR, { recursive: true });
  let resolvedModel = modelArg;
  const taskRecords: {
    readonly id: string;
    readonly title: string;
    readonly loominatePrompt: string;
    readonly liquidPrompt: string;
  }[] = [];

  for (const task of NOTATION_TASKS) {
    const loominatePrompt = buildTaskPrompt(task, "loominate");
    const liquidPrompt = buildTaskPrompt(task, "liquid");
    process.stderr.write(`Generating ${task.id} (loominate)...\n`);
    const loom = callClaude(LOOMINATE_SYSTEM_PROMPT, loominatePrompt, modelArg);
    resolvedModel = loom.model;
    writeFileSync(new URL(`${task.id}.loom`, GENERATED_DIR), `${loom.text}\n`);

    process.stderr.write(`Generating ${task.id} (liquid)...\n`);
    const liq = callClaude(LIQUID_SYSTEM_PROMPT, liquidPrompt, modelArg);
    writeFileSync(new URL(`${task.id}.liquid`, GENERATED_DIR), `${liq.text}\n`);

    taskRecords.push({
      id: task.id,
      title: task.title,
      loominatePrompt,
      liquidPrompt,
    });
  }

  const metadata: GeneratedMetadata = {
    model: resolvedModel,
    cli: `claude -p --tools "" --setting-sources "" --no-session-persistence --model ${modelArg}`,
    tokenizer: "gpt-tokenizer (o200k_base)",
    generatedAt: new Date().toISOString(),
    systemPrompts: {
      loominate: LOOMINATE_SYSTEM_PROMPT,
      liquid: LIQUID_SYSTEM_PROMPT,
    },
    tasks: taskRecords,
  };
  writeFileSync(METADATA_URL, `${JSON.stringify(metadata, null, 2)}\n`);
};

const evaluateLoominate = (task: NotationTask, source: string): TaskEvalResult => {
  const tokens = countTokens(source);
  const checked = checkTemplate(source, { schema: task.schema, format: "html" });
  if (checked.diagnostics.length > 0) {
    const codes = checked.diagnostics.map((d) => `${d.code} (${d.message})`).join("; ");
    return { id: task.id, status: "detected", tokens, detail: codes };
  }
  const compiled = compileTemplate(source, { schema: task.schema, format: "html" });
  if (!compiled.ok) {
    const codes = compiled.diagnostics.map((d) => `${d.code} (${d.message})`).join("; ");
    return { id: task.id, status: "detected", tokens, detail: codes };
  }
  for (const c of task.cases) {
    try {
      const actual = render(compiled.program, c.data, { context: { timeZoneOffset: 0 } });
      if (canonicalizeHtml(actual) !== canonicalizeHtml(c.expectedHtml)) {
        return {
          id: task.id,
          status: "reached-output",
          tokens,
          detail: `case "${c.name}" mismatch:\n  expected: ${canonicalizeHtml(c.expectedHtml)}\n  actual:   ${canonicalizeHtml(actual)}`,
        };
      }
    } catch (error) {
      return {
        id: task.id,
        status: "reached-output",
        tokens,
        detail: `case "${c.name}" runtime error: ${String(error)}`,
      };
    }
  }
  return { id: task.id, status: "pass", tokens, detail: "ok" };
};

const evaluateLiquid = async (task: NotationTask, source: string): Promise<TaskEvalResult> => {
  const tokens = countTokens(source);
  const engine = new Liquid({
    strictVariables: true,
    strictFilters: true,
    outputEscape: "escape",
    timezoneOffset: 0,
  });
  let parsed: ReturnType<Liquid["parse"]>;
  try {
    parsed = engine.parse(source);
  } catch (error) {
    return {
      id: task.id,
      status: "detected",
      tokens,
      detail: `parse error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  for (const c of task.cases) {
    try {
      const actual = String(await engine.render(parsed, c.data));
      if (canonicalizeHtml(actual) !== canonicalizeHtml(c.expectedHtml)) {
        return {
          id: task.id,
          status: "reached-output",
          tokens,
          detail: `case "${c.name}" mismatch:\n  expected: ${canonicalizeHtml(c.expectedHtml)}\n  actual:   ${canonicalizeHtml(actual)}`,
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isStrictError =
        /undefined variable|undefined filter|token|syntax|tag .* not closed/i.test(message);
      return {
        id: task.id,
        status: isStrictError ? "detected" : "reached-output",
        tokens,
        detail: `case "${c.name}" error: ${message}`,
      };
    }
  }
  return { id: task.id, status: "pass", tokens, detail: "ok" };
};

const run = async (): Promise<void> => {
  const generate = process.argv.includes("--generate");
  const modelIndex = process.argv.indexOf("--model");
  const modelArg = modelIndex === -1 ? "sonnet" : (process.argv[modelIndex + 1] ?? "sonnet");
  if (generate) generateAll(modelArg);

  // 1. Token counts on benchmark templates
  const benchPairs: readonly {
    readonly name: string;
    readonly loom: string;
    readonly liquid: string;
  }[] = [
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

  console.log("## 1. Token count comparison (`o200k_base` via `gpt-tokenizer`)\n");
  console.log("| Template | Loominate | LiquidJS | Ratio (Loominate / LiquidJS) |");
  console.log("| --- | ---: | ---: | ---: |");
  let totalLoom = 0;
  let totalLiquid = 0;
  for (const pair of benchPairs) {
    const loomTokens = countTokens(pair.loom);
    const liquidTokens = countTokens(pair.liquid);
    totalLoom += loomTokens;
    totalLiquid += liquidTokens;
    const pct = ((loomTokens / liquidTokens) * 100).toFixed(1);
    console.log(`| ${pair.name} | ${loomTokens} | ${liquidTokens} | ${pct}% |`);
  }
  console.log(
    `| **Total** | **${totalLoom}** | **${totalLiquid}** | **${((totalLoom / totalLiquid) * 100).toFixed(1)}%** |\n`,
  );

  // 2. AI-authored templates evaluation
  const rawMeta: unknown = JSON.parse(readFileSync(METADATA_URL, "utf8"));
  const modelName =
    typeof rawMeta === "object" &&
    rawMeta !== null &&
    "model" in rawMeta &&
    typeof rawMeta.model === "string"
      ? rawMeta.model
      : "unknown";
  console.log(
    `## 2. AI-authored templates (${NOTATION_TASKS.length} tasks, model: \`${modelName}\`)\n`,
  );
  console.log("| Task | Loominate | Loom tokens | LiquidJS | Liquid tokens |");
  console.log("| --- | --- | ---: | --- | ---: |");

  const loomResults: TaskEvalResult[] = [];
  const liquidResults: TaskEvalResult[] = [];
  for (const task of NOTATION_TASKS) {
    const loomSrc = readFileSync(new URL(`${task.id}.loom`, GENERATED_DIR), "utf8");
    const liqSrc = readFileSync(new URL(`${task.id}.liquid`, GENERATED_DIR), "utf8");
    const lRes = evaluateLoominate(task, loomSrc);
    const qRes = await evaluateLiquid(task, liqSrc);
    loomResults.push(lRes);
    liquidResults.push(qRes);
    console.log(
      `| ${task.id} | ${lRes.status} | ${lRes.tokens} | ${qRes.status} | ${qRes.tokens} |`,
    );
  }

  const summarize = (results: readonly TaskEvalResult[]) => ({
    pass: results.filter((r) => r.status === "pass").length,
    detected: results.filter((r) => r.status === "detected").length,
    reached: results.filter((r) => r.status === "reached-output").length,
    tokens: results.reduce((sum, r) => sum + r.tokens, 0),
  });
  const lSum = summarize(loomResults);
  const qSum = summarize(liquidResults);

  console.log("\n### Summary\n");
  console.log(
    "| Notation | Passed | Detected before registration | Reached output | Total tokens |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: |");
  console.log(
    `| Loominate | ${lSum.pass}/${NOTATION_TASKS.length} | ${lSum.detected} | ${lSum.reached} | ${lSum.tokens} |`,
  );
  console.log(
    `| LiquidJS | ${qSum.pass}/${NOTATION_TASKS.length} | ${qSum.detected} | ${qSum.reached} | ${qSum.tokens} |`,
  );

  const failures = [
    ...loomResults
      .filter((r) => r.status !== "pass")
      .map((r) => `- Loominate \`${r.id}\` [${r.status}]: ${r.detail}`),
    ...liquidResults
      .filter((r) => r.status !== "pass")
      .map((r) => `- LiquidJS \`${r.id}\` [${r.status}]: ${r.detail}`),
  ];
  if (failures.length > 0) {
    console.log("\n### Error details\n");
    for (const line of failures) console.log(line);
  }
};

await run();
