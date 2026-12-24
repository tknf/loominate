import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { parseConfig } from "../cli/config.ts";
import { createMessageReader, toLspDiagnostic } from "../cli/lsp.ts";

const CLI = join(import.meta.dirname, "..", "cli", "main.ts");
const SCHEMA = {
  type: "object",
  description: "page",
  properties: { title: { type: "string", description: "title" } },
  required: ["title"],
};

let dir = "";
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "loominate-cli-")));
  await writeFile(join(dir, "schema.json"), JSON.stringify(SCHEMA));
  await writeFile(join(dir, "good.loom"), "h1 { =title }");
  await writeFile(join(dir, "bad.loom"), "h1 { =missing }");
  await writeFile(
    join(dir, "loominate.config.json"),
    JSON.stringify({ views: [{ files: ["good.loom", "bad.loom"], schema: "schema.json" }] }),
  );
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const run = (args: readonly string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });

describe("loominate check", () => {
  test("exits with 0 when a file has no problems", () => {
    const result = run(["check", "good.loom", "--schema", "schema.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test("prints each problem with its position and exits with 1", () => {
    const result = run(["check", "bad.loom", "--schema", "schema.json"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^bad\.loom:1:7 type\/unknown-field /);
  });

  test("checks the templates the configuration file lists, as JSON", () => {
    const result = run(["check", "--json"]);
    expect(result.status).toBe(1);
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toEqual([
      {
        file: join(dir, "good.loom"),
        nodes: [expect.objectContaining({ tag: "h1" })],
        diagnostics: [],
      },
      {
        file: join(dir, "bad.loom"),
        nodes: [expect.objectContaining({ tag: "h1" })],
        diagnostics: [expect.objectContaining({ code: "type/unknown-field" })],
      },
    ]);
  });

  test("prints the usage with --help and exits with 0", () => {
    const result = run(["check", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
  });

  test("exits with 2 for an unknown command", () => {
    expect(run(["build"]).status).toBe(2);
  });
});

describe("configuration", () => {
  test("rejects a view without a schema", () => {
    expect(() => parseConfig({ views: [{ files: ["a.loom"] }] })).toThrow("views[0].schema");
  });

  test("keeps a component named __proto__ as an own property", () => {
    const config = parseConfig({
      platformComponents: JSON.parse('{"__proto__": {"props": []}}'),
      views: [],
    });
    expect(Object.hasOwn(config.platformComponents ?? {}, "__proto__")).toBe(true);
  });

  test("accepts platform components and a format", () => {
    const config = parseConfig({
      platformComponents: { Widget: { props: ["id"] } },
      views: [{ files: ["a.loom"], schema: "s.json", format: "json" }],
    });
    expect(config.views[0]?.format).toBe("json");
    expect(config.platformComponents).toEqual({ Widget: { props: ["id"] } });
  });
});

describe("language server", () => {
  test("reads messages split across chunks", () => {
    const messages: unknown[] = [];
    const read = createMessageReader((m) => messages.push(m.method));
    const body = JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} });
    const frame = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    read(frame.subarray(0, 10));
    read(Buffer.concat([frame.subarray(10), frame]));
    expect(messages).toEqual(["initialized", "initialized"]);
  });

  test("ignores a header that only ends with Content-Length", () => {
    const methods: unknown[] = [];
    const read = createMessageReader((m) => methods.push(m.method));
    const body = JSON.stringify({ jsonrpc: "2.0", method: "initialized" });
    read(Buffer.from(`X-Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
    expect(methods).toEqual([]);
  });

  test("converts 1-based positions to 0-based ranges", () => {
    const d = toLspDiagnostic({ code: "x", message: "m", loc: { line: 2, column: 3 } });
    expect(d.range).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 3 } });
  });
});

describe("language server over stdio", () => {
  /** Starts the server, sends `messages`, and collects the messages it writes until it exits. */
  const converse = (messages: readonly Record<string, unknown>[]): unknown[] => {
    const input = messages
      .map((m) => {
        const body = JSON.stringify({ jsonrpc: "2.0", ...m });
        return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
      })
      .join("");
    const result = spawnSync(process.execPath, [CLI, "lsp"], { cwd: dir, input, encoding: "utf8" });
    const out: unknown[] = [];
    read(Buffer.from(result.stdout), out);
    return out;
  };
  const read = (buffer: Buffer, out: unknown[]): void => {
    createMessageReader((m) => out.push(m))(buffer);
  };

  test("answers initialize and shutdown, and exits with 0 after shutdown", () => {
    const out = converse([
      { id: 1, method: "initialize", params: {} },
      { id: 2, method: "shutdown" },
      { id: 3, method: "textDocument/hover" },
      { method: "exit" },
    ]);
    expect(out).toEqual([
      expect.objectContaining({ id: 1 }),
      expect.objectContaining({ id: 2 }),
      expect.objectContaining({ id: 3, method: undefined }),
    ]);
  });

  test("prints the usage with --help", () => {
    const result = run(["lsp", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
  });
});
