/**
 * Generates AI-authored templates for the notation comparison protocol (v2) with up to 3 repair
 * rounds, saving raw JSONL records under `bench/notation/results/`.
 *
 * Usage:
 *   node bench/notation/generate.ts --dry-run
 *   node bench/notation/generate.ts [--models opus,sonnet,haiku] [--trials 5] [--concurrency 3]
 *   node bench/notation/generate.ts --count-tokens-only
 */
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { promisify } from "node:util";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { liquidPartials, liquidTemplates } from "../liquid.ts";
import {
  buildRepairPrompt,
  buildTaskPrompt,
  systemPromptFor,
  systemPromptTokenCounts,
} from "./prompts.ts";
import { checkPreRegistration } from "./score.ts";
import { NOTATION_TASKS } from "./tasks/index.ts";
import type { Notation, NotationTask, RoundRecord, TokenUsage, TrialRecord } from "./types.ts";

const execFileAsync = promisify(execFile);

const PROTOCOL_VERSION = "v2";
const MAX_REPAIR_ROUNDS = 3;
const RESULTS_DIR = new URL("./results/", import.meta.url);
const BENCH_DIR = new URL("../templates/", import.meta.url);

const DEFAULT_MODELS = ["opus", "sonnet", "haiku"] as const;

/** Approximate list prices per 1M tokens (USD) used strictly for pre-run cost estimation. */
const EST_PRICING_PER_M: Readonly<
  Record<string, { readonly input: number; readonly output: number }>
> = {
  opus: { input: 15, output: 75 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 1, output: 5 },
};

const stripCodeFence = (text: string): string => {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return match !== null ? (match[1] ?? trimmed) : trimmed;
};

const numField = (obj: Record<string, unknown>, key: string): number => {
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const callClaude = async (
  systemPrompt: string,
  userPrompt: string,
  modelAlias: string,
): Promise<{
  readonly rawResponse: string;
  readonly template: string;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly durationMs: number;
}> => {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const started = Date.now();
    try {
      const { stdout } = await execFileAsync(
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
          modelAlias,
          "--system-prompt",
          systemPrompt,
          "--output-format",
          "json",
        ],
        { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 180_000 },
      );
      const durationMs = Date.now() - started;
      const parsed: unknown = JSON.parse(stdout);
      if (!isRecord(parsed)) throw new Error("unexpected claude JSON output");
      if (parsed["is_error"] === true) {
        const msg = typeof parsed["result"] === "string" ? parsed["result"] : "claude error";
        throw new Error(msg);
      }
      const rawResponse = typeof parsed["result"] === "string" ? parsed["result"] : "";
      let model = modelAlias;
      const modelUsage = parsed["modelUsage"];
      if (isRecord(modelUsage)) {
        const keys = Object.keys(modelUsage);
        const matched = keys.find((k) => k.includes(modelAlias)) ?? keys.at(-1);
        if (matched !== undefined) model = matched;
      }
      const usageObj = isRecord(parsed["usage"]) ? parsed["usage"] : {};
      const usage: TokenUsage = {
        inputTokens: numField(usageObj, "input_tokens"),
        cacheCreationInputTokens: numField(usageObj, "cache_creation_input_tokens"),
        cacheReadInputTokens: numField(usageObj, "cache_read_input_tokens"),
        outputTokens: numField(usageObj, "output_tokens"),
        costUsd: numField(parsed, "total_cost_usd"),
      };
      return { rawResponse, template: stripCodeFence(rawResponse), model, usage, durationMs };
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (/5-hour limit|usage credits|rate limit/i.test(msg)) throw error;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }
  throw lastError;
};

/** Counts tokens using Anthropic's `/v1/messages/count_tokens` API when `ANTHROPIC_API_KEY` is set. */
const countAnthropicTokens = async (text: string, model: string): Promise<number> => {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  if (apiKey === undefined || apiKey === "") {
    throw new Error("ANTHROPIC_API_KEY is not set");
  }
  const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: text }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Anthropic count_tokens HTTP ${res.status}: ${await res.text()}`);
  }
  const data: unknown = await res.json();
  if (!isRecord(data) || typeof data["input_tokens"] !== "number") {
    throw new Error("unexpected count_tokens response");
  }
  return data["input_tokens"];
};

const writeBenchTokenCounts = async (): Promise<void> => {
  mkdirSync(RESULTS_DIR, { recursive: true });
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
  const hasKey = Boolean(process.env["ANTHROPIC_API_KEY"]);
  const model = "claude-sonnet-4-6";
  const rows = [];
  for (const p of pairs) {
    rows.push({
      name: p.name,
      loominateO200k: countTokens(p.loom),
      liquidO200k: countTokens(p.liquid),
      ...(hasKey
        ? {
            loominateAnthropic: await countAnthropicTokens(p.loom, model),
            liquidAnthropic: await countAnthropicTokens(p.liquid, model),
          }
        : {}),
    });
  }
  const sysCounts = systemPromptTokenCounts();
  writeFileSync(
    new URL("bench-tokens.json", RESULTS_DIR),
    `${JSON.stringify(
      {
        anthropicApiUsed: hasKey,
        anthropicModel: hasKey ? model : null,
        systemPrompts: {
          ...sysCounts,
          ...(hasKey
            ? {
                loominateAnthropic: await countAnthropicTokens(systemPromptFor("loominate"), model),
                liquidAnthropic: await countAnthropicTokens(systemPromptFor("liquid"), model),
              }
            : {}),
        },
        templates: rows,
      },
      null,
      2,
    )}\n`,
  );
};

const loadExistingKeys = (fileUrl: URL): Set<string> => {
  const keys = new Set<string>();
  if (!existsSync(fileUrl)) return keys;
  const content = readFileSync(fileUrl, "utf8");
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (
      isRecord(parsed) &&
      typeof parsed["taskId"] === "string" &&
      typeof parsed["notation"] === "string" &&
      typeof parsed["trial"] === "number"
    ) {
      keys.add(`${parsed["taskId"]}::${parsed["notation"]}::${parsed["trial"]}`);
    }
  }
  return keys;
};

const runSingleTrial = async (
  task: NotationTask,
  notation: Notation,
  modelAlias: string,
  trial: number,
): Promise<TrialRecord> => {
  const systemPrompt = systemPromptFor(notation);
  const rounds: RoundRecord[] = [];
  let prompt = buildTaskPrompt(task, notation);
  let resolvedModel = modelAlias;

  for (let round = 1; round <= 1 + MAX_REPAIR_ROUNDS; round++) {
    const response = await callClaude(systemPrompt, prompt, modelAlias);
    resolvedModel = response.model;
    const reg = await checkPreRegistration(task, notation, response.template);
    const feedback = reg.ok ? null : `[${reg.stage}] ${reg.feedback}`;
    rounds.push({
      round,
      prompt,
      rawResponse: response.rawResponse,
      template: response.template,
      feedback,
      usage: response.usage,
      o200kPromptTokens: countTokens(systemPrompt) + countTokens(prompt),
      o200kOutputTokens: countTokens(response.template),
      durationMs: response.durationMs,
    });
    if (reg.ok) break;
    if (round <= MAX_REPAIR_ROUNDS) {
      prompt = buildRepairPrompt(task, notation, response.template, reg.feedback, round);
    }
  }

  return {
    protocolVersion: PROTOCOL_VERSION,
    taskId: task.id,
    notation,
    modelAlias,
    model: resolvedModel,
    trial,
    timestamp: new Date().toISOString(),
    rounds,
  };
};

const printDryRun = (models: readonly string[], trials: number): void => {
  const sys = systemPromptTokenCounts();
  const baseCallsPerModel = NOTATION_TASKS.length * 2 * trials;
  const totalBaseCalls = baseCallsPerModel * models.length;
  const maxCalls = totalBaseCalls * (1 + MAX_REPAIR_ROUNDS);

  const avgPromptLoom =
    NOTATION_TASKS.reduce((s, t) => s + countTokens(buildTaskPrompt(t, "loominate")), 0) /
    NOTATION_TASKS.length;
  const avgPromptLiq =
    NOTATION_TASKS.reduce((s, t) => s + countTokens(buildTaskPrompt(t, "liquid")), 0) /
    NOTATION_TASKS.length;
  // Conservative estimates: ~1,300 input tokens / round (sys + task; repair adds ~350 tokens),
  // ~180 output tokens / round, and ~1.25–1.60 average rounds per trial (expected) vs 4.0 max.
  const avgInputRound1 = Math.round(
    (sys.loominateO200k + avgPromptLoom + sys.liquidO200k + avgPromptLiq) / 2,
  );
  const avgOutput = 180;
  const expectedMult = 1.4;

  console.log("## Dry-run estimate (Protocol v2)\n");
  console.log(`- Tasks: ${NOTATION_TASKS.length}`);
  console.log(`- Notations: 2 (loominate, liquid)`);
  console.log(`- Models: ${models.join(", ")} (${models.length})`);
  console.log(`- Trials per cell: ${trials}`);
  console.log(
    `- Max repair rounds: ${MAX_REPAIR_ROUNDS} (up to ${1 + MAX_REPAIR_ROUNDS} calls/trial)`,
  );
  console.log(
    `- System prompt tokens (o200k_base): Loominate=${sys.loominateO200k}, Liquid=${sys.liquidO200k}`,
  );
  console.log(`- Base calls (Round 1): ${totalBaseCalls}`);
  console.log(
    `- Expected total calls (~${expectedMult}x avg rounds): ~${Math.round(totalBaseCalls * expectedMult)}`,
  );
  console.log(`- Worst-case total calls (all 4 rounds): ${maxCalls}`);
  console.log(`- ANTHROPIC_API_KEY set: ${Boolean(process.env["ANTHROPIC_API_KEY"])}\n`);

  console.log(
    "| Model | Base calls | Expected calls | Expected input tok | Expected output tok | Est. cost (expected) | Est. cost (worst-case 4x) |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  let totalEstExp = 0;
  let totalEstMax = 0;
  for (const m of models) {
    const p = EST_PRICING_PER_M[m] ?? { input: 3, output: 15 };
    const expCalls = Math.round(baseCallsPerModel * expectedMult);
    const maxM = baseCallsPerModel * (1 + MAX_REPAIR_ROUNDS);
    const expIn = expCalls * (avgInputRound1 + 120);
    const expOut = expCalls * avgOutput;
    const maxIn = maxM * (avgInputRound1 + 350);
    const maxOut = maxM * avgOutput;
    const expUsd = (expIn / 1e6) * p.input + (expOut / 1e6) * p.output;
    const maxUsd = (maxIn / 1e6) * p.input + (maxOut / 1e6) * p.output;
    totalEstExp += expUsd;
    totalEstMax += maxUsd;
    console.log(
      `| ${m} | ${baseCallsPerModel} | ~${expCalls} | ~${expIn.toLocaleString("en")} | ~${expOut.toLocaleString("en")} | ~$${expUsd.toFixed(2)} | ~$${maxUsd.toFixed(2)} |`,
    );
  }
  console.log(
    `| **Total** | **${totalBaseCalls}** | **~${Math.round(totalBaseCalls * expectedMult)}** | | | **~$${totalEstExp.toFixed(2)}** | **~$${totalEstMax.toFixed(2)}** |`,
  );
};

const parseFlag = (name: string): string | undefined => {
  const idx = process.argv.indexOf(name);
  return idx === -1 ? undefined : process.argv[idx + 1];
};

/**
 * Counts exact Anthropic tokens (via `/v1/messages/count_tokens`) for every prompt and generated
 * template stored in `bench/notation/results/*.jsonl`, deduplicating identical texts and writing
 * `bench/notation/results/anthropic-tokens.json` so `vp run bench:notation` stays offline.
 */
const writeResultAnthropicTokens = async (concurrency: number): Promise<void> => {
  const model = "claude-sonnet-4-6";
  const files = readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith(".jsonl"))
    .toSorted();
  const uniqueTexts = new Set<string>([systemPromptFor("loominate"), systemPromptFor("liquid")]);
  for (const file of files) {
    const content = readFileSync(new URL(file, RESULTS_DIR), "utf8");
    for (const line of content.split("\n")) {
      if (line.trim() === "") continue;
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed) || !Array.isArray(parsed["rounds"])) continue;
      for (const r of parsed["rounds"]) {
        if (!isRecord(r)) continue;
        if (typeof r["prompt"] === "string") uniqueTexts.add(r["prompt"]);
        if (typeof r["template"] === "string") uniqueTexts.add(r["template"]);
      }
    }
  }

  const outUrl = new URL("anthropic-tokens.json", RESULTS_DIR);
  const counts: Record<string, number> = {};
  if (existsSync(outUrl)) {
    const existing: unknown = JSON.parse(readFileSync(outUrl, "utf8"));
    if (isRecord(existing) && isRecord(existing["counts"])) {
      for (const [k, v] of Object.entries(existing["counts"])) {
        if (typeof v === "number") counts[k] = v;
      }
    }
  }
  const { createHash } = await import("node:crypto");
  const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
  const pending = [...uniqueTexts]
    .map((text) => ({ hash: hashOf(text), text }))
    .filter((item) => counts[item.hash] === undefined);

  process.stderr.write(
    `Counting Anthropic tokens for ${pending.length} unique strings (${Object.keys(counts).length} cached)...\n`,
  );
  let cursor = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++;
      const item = pending[idx];
      if (item === undefined) return;
      let lastErr: unknown;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          counts[item.hash] = await countAnthropicTokens(item.text, model);
          lastErr = undefined;
          break;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, attempt * 1500));
        }
      }
      if (lastErr !== undefined) throw lastErr;
      done++;
      if (done % 50 === 0 || done === pending.length) {
        process.stderr.write(`Counted ${done}/${pending.length}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()));
  writeFileSync(
    outUrl,
    `${JSON.stringify({ model, count: Object.keys(counts).length, counts }, null, 2)}\n`,
  );
};

const run = async (): Promise<void> => {
  const modelsArg = parseFlag("--models");
  const models =
    modelsArg === undefined ? [...DEFAULT_MODELS] : modelsArg.split(",").filter(Boolean);
  const trials = Number(parseFlag("--trials") ?? "5");
  const concurrency = Math.max(1, Number(parseFlag("--concurrency") ?? "4"));

  if (process.argv.includes("--dry-run")) {
    printDryRun(models, trials);
    return;
  }

  if (process.argv.includes("--count-tokens-only")) {
    await writeBenchTokenCounts();
    console.log("Wrote bench/notation/results/bench-tokens.json");
    return;
  }

  if (process.argv.includes("--count-results")) {
    await writeBenchTokenCounts();
    await writeResultAnthropicTokens(Math.max(concurrency, 12));
    console.log("Wrote bench/notation/results/anthropic-tokens.json");
    return;
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  const benchTokensUrl = new URL("bench-tokens.json", RESULTS_DIR);
  if (Boolean(process.env["ANTHROPIC_API_KEY"]) || !existsSync(benchTokensUrl)) {
    await writeBenchTokenCounts();
  }

  for (const modelAlias of models) {
    const outUrl = new URL(`${modelAlias}.jsonl`, RESULTS_DIR);
    const doneKeys = loadExistingKeys(outUrl);
    const queue: {
      readonly task: NotationTask;
      readonly notation: Notation;
      readonly trial: number;
    }[] = [];
    for (let trial = 1; trial <= trials; trial++) {
      for (const task of NOTATION_TASKS) {
        for (const notation of ["loominate", "liquid"] as const) {
          const key = `${task.id}::${notation}::${trial}`;
          if (!doneKeys.has(key)) queue.push({ task, notation, trial });
        }
      }
    }
    process.stderr.write(
      `[${modelAlias}] ${doneKeys.size} already done, ${queue.length} remaining (concurrency=${concurrency})\n`,
    );
    let cursor = 0;
    let completed = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const idx = cursor++;
        const job = queue[idx];
        if (job === undefined) return;
        const record = await runSingleTrial(job.task, job.notation, modelAlias, job.trial);
        appendFileSync(outUrl, `${JSON.stringify(record)}\n`);
        completed++;
        const last = record.rounds.at(-1);
        process.stderr.write(
          `[${modelAlias}] ${completed}/${queue.length} ${job.task.id} ${job.notation} t${job.trial} (${record.rounds.length}r, ${last?.feedback === null ? "reg-ok" : "reg-fail"})\n`,
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  }
};

await run();
