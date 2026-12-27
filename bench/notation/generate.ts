/**
 * Generates AI-authored templates for the notation comparison protocol (v2, Amendment 1) by
 * calling the Anthropic Messages API (`POST https://api.anthropic.com/v1/messages`) directly
 * via `fetch` with no tools, no prompt caching, and no `temperature` override. `thinking` and `effort` are not set, so the API defaults apply (adaptive thinking, `effort: medium`).
 *
 * Usage:
 *   ANTHROPIC_API_KEY=... node bench/notation/generate.ts --pilot
 *   ANTHROPIC_API_KEY=... node bench/notation/generate.ts [--models claude-haiku-5-5,claude-sonnet-5-6,claude-opus-5-6] [--trials 5] [--concurrency 4]
 *   ANTHROPIC_API_KEY=... node bench/notation/generate.ts --count-results
 *   ANTHROPIC_API_KEY=... node bench/notation/generate.ts --posthoc-inline
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { liquidPartials, liquidTemplates } from "../liquid.ts";
import {
  buildRepairPrompt,
  buildTaskPrompt,
  systemPromptFor,
  systemPromptTokenCounts,
} from "./prompts.ts";
import { checkPreRegistration, evaluateTemplate } from "./score.ts";
import { NOTATION_TASKS } from "./tasks/index.ts";
import type { Notation, NotationTask, RoundRecord, TokenUsage, TrialRecord } from "./types.ts";

const PROTOCOL_VERSION = "v2-messages-api";
const ANTHROPIC_API_VERSION = "2023-06-01";
const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const COUNT_TOKENS_URL = "https://api.anthropic.com/v1/messages/count_tokens";
const COUNT_TOKENS_MODEL = "claude-sonnet-5-6";
const MAX_TOKENS = 4096;
const MAX_REPAIR_ROUNDS = 3;
const MAX_RETRIES = 8;
const RESULTS_DIR = new URL("./results/", import.meta.url);
const BENCH_DIR = new URL("../templates/", import.meta.url);

const DEFAULT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"] as const;
const PILOT_TASK_IDS = ["01-works-list", "11-shared-component-reuse"] as const;
const POSTHOC_INLINE_TARGETS = [
  { taskId: "04-nested-catalog", trial: 2 },
  { taskId: "06-number-formatting", trial: 3 },
  { taskId: "14-order-receipt", trial: 1 },
  { taskId: "14-order-receipt", trial: 4 },
] as const;
const POSTHOC_MAX_CALLS = 16;

/** Official Anthropic list prices per 1M tokens (USD). */
const PRICING_PER_M: Readonly<Record<string, { readonly input: number; readonly output: number }>> =
  {
    "claude-opus-5-6": { input: 4.0, output: 20.0 },
    "claude-sonnet-5-6": { input: 2.0, output: 10.0 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  };

const MODEL_FILE_SLUG: Readonly<Record<string, string>> = {
  "claude-opus-5-6": "opus",
  "claude-sonnet-5-6": "sonnet",
  "claude-haiku-5-5": "haiku",
};

type ApiMessage = {
  readonly role: "user" | "assistant";
  readonly content: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const numField = (obj: Record<string, unknown>, key: string): number => {
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
};

const stripCodeFence = (text: string): string => {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return match !== null ? (match[1] ?? trimmed) : trimmed;
};

const requireApiKey = (): string => {
  const key = process.env["ANTHROPIC_API_KEY"];
  if (key === undefined || key === "") {
    throw new Error("ANTHROPIC_API_KEY environment variable is required");
  }
  return key;
};

const computeCostUsd = (model: string, inputTokens: number, outputTokens: number): number => {
  const pricing = PRICING_PER_M[model];
  if (pricing === undefined) return 0;
  return (inputTokens / 1e6) * pricing.input + (outputTokens / 1e6) * pricing.output;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const retryDelayMs = (attempt: number, retryAfterHeader: string | null): number => {
  if (retryAfterHeader !== null) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs) && secs > 0) return Math.min(120_000, Math.ceil(secs * 1000));
  }
  const base = Math.min(60_000, 1000 * 2 ** (attempt - 1));
  return base + Math.floor(Math.random() * 500);
};

const callMessagesApi = async (
  modelId: string,
  systemPrompt: string,
  messages: readonly ApiMessage[],
  o200kPromptTokens: number,
  label: string,
): Promise<{
  readonly id: string;
  readonly model: string;
  readonly stopReason: string | null;
  readonly retries: number;
  readonly rawResponse: string;
  readonly template: string;
  readonly usage: TokenUsage;
  readonly durationMs: number;
}> => {
  const apiKey = requireApiKey();
  const body = JSON.stringify({
    model: modelId,
    max_tokens: MAX_TOKENS,
    system: systemPrompt,
    messages,
  });

  let retries = 0;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(MESSAGES_URL, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_API_VERSION,
          "content-type": "application/json",
        },
        body,
      });
    } catch (error) {
      if (attempt > MAX_RETRIES) throw error;
      retries++;
      const delay = retryDelayMs(attempt, null);
      process.stderr.write(
        `[retry ${retries}] ${label} network error (${String(error)}); waiting ${delay}ms\n`,
      );
      await sleep(delay);
      continue;
    }

    const durationMs = Date.now() - started;
    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      const errText = await res.text();
      if (attempt > MAX_RETRIES) {
        throw new Error(`Messages API HTTP ${res.status} after ${retries} retries: ${errText}`);
      }
      retries++;
      const delay = retryDelayMs(attempt, res.headers.get("retry-after"));
      process.stderr.write(`[retry ${retries}] ${label} HTTP ${res.status}; waiting ${delay}ms\n`);
      await sleep(delay);
      continue;
    }

    if (!res.ok) {
      throw new Error(`Messages API HTTP ${res.status} (${label}): ${await res.text()}`);
    }

    const parsed: unknown = await res.json();
    if (!isRecord(parsed)) throw new Error(`unexpected Messages API JSON (${label})`);
    const id = typeof parsed["id"] === "string" ? parsed["id"] : "";
    const model = typeof parsed["model"] === "string" ? parsed["model"] : modelId;
    const stopReason = typeof parsed["stop_reason"] === "string" ? parsed["stop_reason"] : null;
    const contentBlocks = Array.isArray(parsed["content"]) ? parsed["content"] : [];
    const rawResponse = contentBlocks
      .filter((b): b is Record<string, unknown> => isRecord(b) && b["type"] === "text")
      .map((b) => (typeof b["text"] === "string" ? b["text"] : ""))
      .join("");
    const usageObj = isRecord(parsed["usage"]) ? parsed["usage"] : {};
    const inputTokens = numField(usageObj, "input_tokens");
    const outputTokens = numField(usageObj, "output_tokens");
    const cacheCreationInputTokens = numField(usageObj, "cache_creation_input_tokens");
    const cacheReadInputTokens = numField(usageObj, "cache_read_input_tokens");

    // Hard input-token guard: abort immediately if input_tokens exceeds 2x o200kPromptTokens.
    if (inputTokens > o200kPromptTokens * 2) {
      throw new Error(
        `INPUT TOKEN GUARD ABORT (${label}): usage.input_tokens=${inputTokens} exceeds 2x o200kPromptTokens=${o200kPromptTokens} (ratio ${(inputTokens / o200kPromptTokens).toFixed(2)}x)`,
      );
    }

    const usage: TokenUsage = {
      inputTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
      outputTokens,
      costUsd: computeCostUsd(model, inputTokens, outputTokens),
    };
    return {
      id,
      model,
      stopReason,
      retries,
      rawResponse,
      template: stripCodeFence(rawResponse),
      usage,
      durationMs,
    };
  }
  throw new Error(`Exhausted retries for ${label}`);
};

const countAnthropicTokens = async (text: string, model: string): Promise<number> => {
  const apiKey = requireApiKey();
  const body = JSON.stringify({
    model,
    messages: [{ role: "user", content: text }],
  });
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const res = await fetch(COUNT_TOKENS_URL, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "content-type": "application/json",
      },
      body,
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      if (attempt > MAX_RETRIES) {
        throw new Error(`count_tokens HTTP ${res.status}: ${await res.text()}`);
      }
      await sleep(retryDelayMs(attempt, res.headers.get("retry-after")));
      continue;
    }
    if (!res.ok) {
      throw new Error(`count_tokens HTTP ${res.status} (${model}): ${await res.text()}`);
    }
    const data: unknown = await res.json();
    if (!isRecord(data) || typeof data["input_tokens"] !== "number") {
      throw new Error("unexpected count_tokens response");
    }
    return data["input_tokens"];
  }
  throw new Error("Exhausted count_tokens retries");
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
  const rows = [];
  for (const p of pairs) {
    rows.push({
      name: p.name,
      loominateO200k: countTokens(p.loom),
      liquidO200k: countTokens(p.liquid),
      loominateAnthropic: await countAnthropicTokens(p.loom, COUNT_TOKENS_MODEL),
      liquidAnthropic: await countAnthropicTokens(p.liquid, COUNT_TOKENS_MODEL),
    });
  }
  const sysCounts = systemPromptTokenCounts();
  writeFileSync(
    new URL("bench-tokens.json", RESULTS_DIR),
    `${JSON.stringify(
      {
        anthropicApiUsed: true,
        anthropicModel: COUNT_TOKENS_MODEL,
        systemPrompts: {
          ...sysCounts,
          loominateAnthropic: await countAnthropicTokens(
            systemPromptFor("loominate"),
            COUNT_TOKENS_MODEL,
          ),
          liquidAnthropic: await countAnthropicTokens(
            systemPromptFor("liquid"),
            COUNT_TOKENS_MODEL,
          ),
        },
        templates: rows,
      },
      null,
      2,
    )}\n`,
  );
};

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * Counts exact Anthropic tokens (with `claude-sonnet-5-6`) for every generated template and
 * system prompt stored in `bench/notation/results/*.jsonl`.
 */
const writeResultAnthropicTokens = async (concurrency: number): Promise<void> => {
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
        if (typeof r["template"] === "string" && r["template"] !== "") {
          uniqueTexts.add(r["template"]);
        }
      }
    }
  }

  const outUrl = new URL("anthropic-tokens.json", RESULTS_DIR);
  const counts: Record<string, number> = {};
  if (existsSync(outUrl)) {
    const existing: unknown = JSON.parse(readFileSync(outUrl, "utf8"));
    if (
      isRecord(existing) &&
      existing["model"] === COUNT_TOKENS_MODEL &&
      isRecord(existing["counts"])
    ) {
      for (const [k, v] of Object.entries(existing["counts"])) {
        if (typeof v === "number") counts[k] = v;
      }
    }
  }
  const pending = [...uniqueTexts]
    .map((text) => ({ hash: hashOf(text), text }))
    .filter((item) => counts[item.hash] === undefined);

  process.stderr.write(
    `Counting Anthropic (${COUNT_TOKENS_MODEL}) tokens for ${pending.length} unique templates (${Object.keys(counts).length} cached)...\n`,
  );
  let cursor = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++;
      const item = pending[idx];
      if (item === undefined) return;
      counts[item.hash] = await countAnthropicTokens(item.text, COUNT_TOKENS_MODEL);
      done++;
      if (done % 50 === 0 || done === pending.length) {
        process.stderr.write(`Counted ${done}/${pending.length}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()));
  writeFileSync(
    outUrl,
    `${JSON.stringify(
      { model: COUNT_TOKENS_MODEL, count: Object.keys(counts).length, counts },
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
  modelId: string,
  trial: number,
): Promise<TrialRecord> => {
  const systemPrompt = systemPromptFor(notation);
  const systemTokensO200k = countTokens(systemPrompt);
  const messages: ApiMessage[] = [];
  const rounds: RoundRecord[] = [];
  let prompt = buildTaskPrompt(task, notation);
  let resolvedModel = modelId;

  for (let round = 1; round <= 1 + MAX_REPAIR_ROUNDS; round++) {
    messages.push({ role: "user", content: prompt });
    const o200kPromptTokens =
      systemTokensO200k + messages.reduce((sum, m) => sum + countTokens(m.content), 0);
    const label = `${modelId} ${task.id} ${notation} t${trial} r${round}`;
    const response = await callMessagesApi(
      modelId,
      systemPrompt,
      messages,
      o200kPromptTokens,
      label,
    );
    resolvedModel = response.model;
    const reg = await checkPreRegistration(task, notation, response.template);
    const feedback = reg.ok ? null : `[${reg.stage}] ${reg.feedback}`;
    rounds.push({
      round,
      id: response.id,
      model: response.model,
      maxTokens: MAX_TOKENS,
      stopReason: response.stopReason,
      retries: response.retries,
      prompt,
      rawResponse: response.rawResponse,
      template: response.template,
      feedback,
      usage: response.usage,
      o200kPromptTokens,
      o200kOutputTokens: countTokens(response.template),
      durationMs: response.durationMs,
    });
    if (reg.ok) break;
    if (round <= MAX_REPAIR_ROUNDS) {
      messages.push({
        role: "assistant",
        content: response.rawResponse.trim() === "" ? "(empty response)" : response.rawResponse,
      });
      prompt = buildRepairPrompt(task, notation, response.template, reg.feedback, round);
    }
  }

  return {
    protocolVersion: PROTOCOL_VERSION,
    taskId: task.id,
    notation,
    modelAlias: MODEL_FILE_SLUG[modelId] ?? modelId,
    model: resolvedModel,
    trial,
    timestamp: new Date().toISOString(),
    rounds,
  };
};

const runPilot = async (models: readonly string[], concurrency: number): Promise<void> => {
  const pilotTasks = NOTATION_TASKS.filter((t) => PILOT_TASK_IDS.some((id) => id === t.id));
  const jobs: {
    readonly task: NotationTask;
    readonly notation: Notation;
    readonly model: string;
  }[] = [];
  for (const model of models) {
    for (const task of pilotTasks) {
      for (const notation of ["loominate", "liquid"] as const) {
        jobs.push({ task, notation, model });
      }
    }
  }

  const startedAll = Date.now();
  const results: TrialRecord[] = [];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++;
      const job = jobs[idx];
      if (job === undefined) return;
      const rec = await runSingleTrial(job.task, job.notation, job.model, 1);
      results.push(rec);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
  const wallMs = Date.now() - startedAll;

  results.sort(
    (a, b) =>
      a.model.localeCompare(b.model) ||
      a.taskId.localeCompare(b.taskId) ||
      a.notation.localeCompare(b.notation),
  );

  console.log("## Pilot Results (3 models × 2 notations × 2 tasks × 1 trial; NOT in production)\n");
  console.log(
    "| Model | Task | Notation | Round | `o200kPrompt` | `usage.input` | Ratio | `usage.output` | `stop_reason` | Retries | Reg | Cost (USD) |",
  );
  console.log("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- | ---: |");

  const ratios: number[] = [];
  let totalCalls = 0;
  let totalCost = 0;
  let maxTokensStops = 0;
  let totalRetries = 0;
  const perModelCost = new Map<string, number>();
  const perModelCalls = new Map<string, number>();

  for (const rec of results) {
    for (const r of rec.rounds) {
      const ratio = r.usage.inputTokens / r.o200kPromptTokens;
      ratios.push(ratio);
      totalCalls++;
      totalCost += r.usage.costUsd;
      totalRetries += r.retries ?? 0;
      if (r.stopReason === "max_tokens") maxTokensStops++;
      perModelCost.set(rec.model, (perModelCost.get(rec.model) ?? 0) + r.usage.costUsd);
      perModelCalls.set(rec.model, (perModelCalls.get(rec.model) ?? 0) + 1);
      console.log(
        `| ${rec.model} | ${rec.taskId} | ${rec.notation} | ${r.round} | ${r.o200kPromptTokens} | ${r.usage.inputTokens} | ${ratio.toFixed(3)} | ${r.usage.outputTokens} | ${r.stopReason ?? "null"} | ${r.retries ?? 0} | ${r.feedback === null ? "ok" : "fail"} | $${r.usage.costUsd.toFixed(5)} |`,
      );
    }
  }

  ratios.sort((a, b) => a - b);
  const median = ratios[Math.floor(ratios.length / 2)] ?? 0;
  const minRatio = ratios[0] ?? 0;
  const maxRatio = ratios.at(-1) ?? 0;
  const scaleFactor = 600 / results.length; // 600 production trials / 12 pilot trials = 50x

  console.log("\n### Pilot Summary & 600-Trial Projection\n");
  console.log(
    `- Pilot trials: ${results.length}, total calls: ${totalCalls}, retries: ${totalRetries}, max_tokens stops: ${maxTokensStops}`,
  );
  console.log(
    `- Input token ratio (\`usage.input_tokens / o200kPromptTokens\`): min=${minRatio.toFixed(3)}, median=${median.toFixed(3)}, max=${maxRatio.toFixed(3)} (guard violations >2.0x: 0)`,
  );
  console.log(
    `- Pilot actual cost: $${totalCost.toFixed(4)} in ${(wallMs / 1000).toFixed(1)}s (concurrency=${concurrency})`,
  );
  console.log(
    `- Projected 600-trial calls (~${scaleFactor}x pilot): ~${Math.round(totalCalls * scaleFactor)} calls`,
  );
  console.log(`- Projected 600-trial cost: ~$${(totalCost * scaleFactor).toFixed(2)}`);
  console.log(
    `- Projected 600-trial wall time (at concurrency=${concurrency}): ~${((wallMs * scaleFactor) / 60_000).toFixed(1)} min\n`,
  );
  for (const [m, c] of perModelCost) {
    console.log(
      `  - ${m}: pilot ${perModelCalls.get(m) ?? 0} calls ($${c.toFixed(4)}) -> projected 200 trials: ~${Math.round((perModelCalls.get(m) ?? 0) * scaleFactor)} calls (~$${(c * scaleFactor).toFixed(2)})`,
    );
  }
};

const runPosthocInline = async (): Promise<void> => {
  const haikuUrl = new URL("haiku.jsonl", RESULTS_DIR);
  const outUrl = new URL("posthoc-inline-content.jsonl", RESULTS_DIR);
  const taskMap = new Map(NOTATION_TASKS.map((t) => [t.id, t]));
  const rawLines = readFileSync(haikuUrl, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "");
  const isTrialRecord = (v: unknown): v is TrialRecord =>
    isRecord(v) &&
    typeof v["taskId"] === "string" &&
    (v["notation"] === "loominate" || v["notation"] === "liquid") &&
    typeof v["model"] === "string" &&
    typeof v["trial"] === "number" &&
    Array.isArray(v["rounds"]);
  const haikuRecords: TrialRecord[] = rawLines.map((l) => {
    const parsed: unknown = JSON.parse(l);
    if (!isTrialRecord(parsed)) throw new Error("Invalid TrialRecord in haiku.jsonl");
    return parsed;
  });

  const systemPrompt = systemPromptFor("loominate");
  const systemTokensO200k = countTokens(systemPrompt);
  const outRecords: TrialRecord[] = [];
  let totalCalls = 0;
  let totalCost = 0;

  for (const target of POSTHOC_INLINE_TARGETS) {
    const orig = haikuRecords.find(
      (r) => r.notation === "loominate" && r.taskId === target.taskId && r.trial === target.trial,
    );
    if (orig === undefined || orig.rounds[0] === undefined) {
      throw new Error(`Missing original Haiku trial ${target.taskId} t${target.trial}`);
    }
    const task = taskMap.get(target.taskId);
    if (task === undefined) throw new Error(`Unknown task ${target.taskId}`);

    const origR1 = orig.rounds[0];
    const reg1 = await checkPreRegistration(task, "loominate", origR1.template);
    if (reg1.ok || reg1.stage !== "static") {
      throw new Error(
        `Expected new checker static error on ${target.taskId} t${target.trial} Round 1, got ok=${reg1.ok}`,
      );
    }

    const rounds: RoundRecord[] = [
      {
        ...origR1,
        feedback: `[${reg1.stage}] ${reg1.feedback}`,
      },
    ];
    const messages: ApiMessage[] = [
      { role: "user", content: origR1.prompt },
      {
        role: "assistant",
        content: origR1.rawResponse.trim() === "" ? "(empty response)" : origR1.rawResponse,
      },
    ];
    let prevTemplate = origR1.template;
    let prevFeedback = reg1.feedback;
    let resolvedModel = orig.model;

    for (let round = 2; round <= 1 + MAX_REPAIR_ROUNDS; round++) {
      totalCalls++;
      if (totalCalls > POSTHOC_MAX_CALLS) {
        throw new Error(`POSTHOC CALL LIMIT ABORT: exceeded ${POSTHOC_MAX_CALLS} calls`);
      }
      const prompt = buildRepairPrompt(task, "loominate", prevTemplate, prevFeedback, round - 1);
      messages.push({ role: "user", content: prompt });
      const o200kPromptTokens =
        systemTokensO200k + messages.reduce((sum, m) => sum + countTokens(m.content), 0);
      const label = `posthoc claude-haiku-5-5 ${task.id} loominate t${target.trial} r${round}`;
      const response = await callMessagesApi(
        "claude-haiku-5-5",
        systemPrompt,
        messages,
        o200kPromptTokens,
        label,
      );
      if (response.stopReason === "max_tokens") {
        throw new Error(`POSTHOC MAX_TOKENS ABORT (${label}): stop_reason === "max_tokens"`);
      }
      resolvedModel = response.model;
      totalCost += response.usage.costUsd;
      const reg = await checkPreRegistration(task, "loominate", response.template);
      const feedback = reg.ok ? null : `[${reg.stage}] ${reg.feedback}`;
      rounds.push({
        round,
        id: response.id,
        model: response.model,
        maxTokens: MAX_TOKENS,
        stopReason: response.stopReason,
        retries: response.retries,
        prompt,
        rawResponse: response.rawResponse,
        template: response.template,
        feedback,
        usage: response.usage,
        o200kPromptTokens,
        o200kOutputTokens: countTokens(response.template),
        durationMs: response.durationMs,
      });
      if (reg.ok) break;
      messages.push({
        role: "assistant",
        content: response.rawResponse.trim() === "" ? "(empty response)" : response.rawResponse,
      });
      prevTemplate = response.template;
      prevFeedback = reg.feedback;
    }

    const finalRound = rounds.at(-1);
    const score =
      finalRound === undefined
        ? { category: "static", reason: "empty" }
        : await evaluateTemplate(task, "loominate", finalRound.template);
    process.stderr.write(
      `[posthoc] ${task.id} t${target.trial}: rounds=${rounds.length}, final=${score.category} (${score.reason})\n`,
    );

    outRecords.push({
      protocolVersion: orig.protocolVersion,
      taskId: orig.taskId,
      notation: orig.notation,
      modelAlias: orig.modelAlias,
      model: resolvedModel,
      trial: orig.trial,
      timestamp: new Date().toISOString(),
      rounds,
    });
  }

  writeFileSync(outUrl, `${outRecords.map((r) => JSON.stringify(r)).join("\n")}\n`);
  console.log(
    `Post-hoc inline-content repair complete: ${outRecords.length} trials, ${totalCalls} API calls, $${totalCost.toFixed(5)} USD -> ${outUrl.pathname}`,
  );
};

const parseFlag = (name: string): string | undefined => {
  const idx = process.argv.indexOf(name);
  return idx === -1 ? undefined : process.argv[idx + 1];
};

const run = async (): Promise<void> => {
  const modelsArg = parseFlag("--models");
  const models =
    modelsArg === undefined ? [...DEFAULT_MODELS] : modelsArg.split(",").filter(Boolean);
  const trials = Number(parseFlag("--trials") ?? "5");
  const concurrency = Math.max(1, Number(parseFlag("--concurrency") ?? "4"));

  if (process.argv.includes("--pilot")) {
    await runPilot(models, concurrency);
    return;
  }

  if (process.argv.includes("--posthoc-inline")) {
    await runPosthocInline();
    return;
  }

  if (process.argv.includes("--count-results")) {
    await writeBenchTokenCounts();
    await writeResultAnthropicTokens(Math.max(concurrency, 10));
    console.log("Updated bench-tokens.json and anthropic-tokens.json with", COUNT_TOKENS_MODEL);
    return;
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  await writeBenchTokenCounts();

  for (const modelId of models) {
    const slug = MODEL_FILE_SLUG[modelId] ?? modelId;
    const outUrl = new URL(`${slug}.jsonl`, RESULTS_DIR);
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
      `[${modelId}] ${doneKeys.size} already done, ${queue.length} remaining (concurrency=${concurrency})\n`,
    );
    let cursor = 0;
    let completed = 0;
    let abortedError: unknown;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (abortedError !== undefined) return;
        const idx = cursor++;
        const job = queue[idx];
        if (job === undefined) return;
        try {
          const record = await runSingleTrial(job.task, job.notation, modelId, job.trial);
          if (abortedError !== undefined) return;
          appendFileSync(outUrl, `${JSON.stringify(record)}\n`);
          completed++;
          const last = record.rounds.at(-1);
          const ratio = last === undefined ? 0 : last.usage.inputTokens / last.o200kPromptTokens;
          process.stderr.write(
            `[${modelId}] ${completed}/${queue.length} ${job.task.id} ${job.notation} t${job.trial} (${record.rounds.length}r, ratio=${ratio.toFixed(2)}, ${last?.feedback === null ? "reg-ok" : "reg-fail"})\n`,
          );
        } catch (err) {
          abortedError = err;
          throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
    if (abortedError !== undefined) throw abortedError;
  }

  await writeResultAnthropicTokens(Math.max(concurrency, 10));
};

await run();
