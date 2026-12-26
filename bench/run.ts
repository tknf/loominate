/**
 * Measures rendering speed against LiquidJS and prints Markdown tables.
 *
 * Usage:
 *   vp run bench               measure on Node.js
 *   vp run bench --workerd     measure on local workerd (starts `wrangler dev`)
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { runAll, type BenchResult } from "./cases.ts";

const { values } = parseArgs({ options: { workerd: { type: "boolean", default: false } } });
const read = (name: string): string =>
  readFileSync(new URL(`templates/${name}.loom`, import.meta.url), "utf8");

const isResults = (value: unknown): value is BenchResult[] =>
  Array.isArray(value) &&
  value.every((v) => typeof v === "object" && v !== null && "name" in v && "loominate" in v);

const runWorkerd = async (): Promise<BenchResult[]> => {
  const port = 8799;
  const child = spawn(
    "vp",
    ["exec", "wrangler", "dev", "--port", String(port), "--config", "bench/wrangler.jsonc"],
    {
      cwd: new URL("../", import.meta.url),
      stdio: ["ignore", "ignore", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  const { pid } = child;
  let stderr = "";
  let exitReason: string | undefined;
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4000);
  });
  child.on("error", (err) => {
    exitReason = `wrangler dev failed to start: ${err.message}`;
  });
  child.on("exit", (code, signal) => {
    exitReason = `wrangler dev exited early (${signal ?? `code ${code ?? "unknown"}`})`;
  });
  try {
    for (let i = 0; i < 120; i++) {
      if (exitReason !== undefined) {
        const detail = stderr.trim();
        throw new Error(detail === "" ? exitReason : `${exitReason}\n${detail}`);
      }
      let body: unknown;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          signal: AbortSignal.timeout(300_000),
        });
        body = await response.json();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      if (!isResults(body))
        throw new Error(`unexpected response: ${JSON.stringify(body).slice(0, 200)}`);
      return body;
    }
    throw new Error("could not connect to wrangler dev");
  } finally {
    // Signal the process group on POSIX so wrangler and workerd started by vp also exit.
    if (pid !== undefined && exitReason === undefined) {
      try {
        process.kill(process.platform === "win32" ? pid : -pid);
      } catch {
        // Process already exited.
      }
    }
  }
};

const results = values.workerd
  ? await runWorkerd()
  : runAll({ list: read("list"), detail: read("detail"), top: read("top") });

const us = (ms: number): string => (ms * 1000).toFixed(1);
console.log(`## ${values.workerd ? "workerd" : `Node.js ${process.version}`}\n`);
console.log("Mean render time (µs). The ratio is LiquidJS ÷ Loominate.\n");
console.log(
  "| Page | Loominate | LiquidJS | Ratio | Loominate p99 | Compile | LiquidJS parse | IR (bytes) | HTML (bytes) |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  console.log(
    `| ${r.name} | ${us(r.loominate.mean)} | ${us(r.liquid.mean)} | ${(r.liquid.mean / r.loominate.mean).toFixed(2)} | ${us(r.loominate.p99)} | ${us(r.loominateCompile.mean)} | ${us(r.liquidParse.mean)} | ${r.irBytes} | ${r.htmlBytes} |`,
  );
}
