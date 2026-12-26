import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { loadConfig, parseConfig } from "../cli/config.ts";
import {
  createMessageReader,
  offsetAt,
  positionAt,
  toLspCompletion,
  toLspDiagnostic,
} from "../cli/lsp.ts";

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

  test("checks a file without a schema as a template that reads any name", () => {
    const result = run(["check", "bad.loom"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test("rejects --schema without files", () => {
    const result = run(["check", "--schema", "schema.json"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("require one or more template files");
  });

  test("rejects --config combined with positional template files", () => {
    const result = run(["check", "--config", "loominate.config.json", "good.loom"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--config cannot be combined");
  });

  test("rejects --format without positional files in check", () => {
    const result = run(["check", "--format", "json"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("require one or more template files");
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

describe("loominate check with shared files", () => {
  beforeAll(async () => {
    await writeFile(join(dir, "parts.loom"), "component Title(text) { h1 { =text } }");
    await writeFile(join(dir, "broken.loom"), "component Broken() { dvi { } }");
    await writeFile(join(dir, "page.loom"), "Title(text=title)");
    await writeFile(join(dir, "wrong.loom"), "Title(text=title)\nBroken()");
    await writeFile(
      join(dir, "shared.config.json"),
      JSON.stringify({
        views: [
          { files: ["page.loom"], schema: "schema.json", shared: ["parts.loom", "broken.loom"] },
        ],
      }),
    );
  });

  test("a template places a component of a file given with --shared", () => {
    const result = run(["check", "page.loom", "--schema", "schema.json", "--shared", "parts.loom"]);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  test("a problem inside a shared file names that file and the template", () => {
    const result = run([
      "check",
      "wrong.loom",
      "--schema",
      "schema.json",
      "--shared",
      "parts.loom,broken.loom",
    ]);
    expect(result.status).toBe(1);
    const lines = result.stdout.trim().split("\n");
    expect(lines).toContainEqual(
      expect.stringMatching(/^broken\.loom:1:22 structure\/unknown-element /),
    );
    expect(lines).toContainEqual(expect.stringMatching(/\(placed in wrong\.loom\)$/));
  });

  test("the shared files of a view are checked on their own", () => {
    const result = run(["check", "--config", "shared.config.json", "--json"]);
    expect(result.status).toBe(1);
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toEqual([
      expect.objectContaining({ file: join(dir, "parts.loom"), diagnostics: [] }),
      expect.objectContaining({
        file: join(dir, "broken.loom"),
        diagnostics: [expect.objectContaining({ code: "structure/unknown-element" })],
      }),
      expect.objectContaining({ file: join(dir, "page.loom"), diagnostics: [] }),
    ]);
  });
});

describe("loominate fmt", () => {
  const messy = "ul {\neach t in tags {\nli { =t }   \n}\n}\n";
  const tidy = "ul {\n  each t in tags {\n    li { =t }\n  }\n}\n";

  test("--check lists the files that are not formatted and changes nothing", async () => {
    await writeFile(join(dir, "messy.loom"), messy);
    await writeFile(join(dir, "tidy.loom"), tidy);
    const result = run(["fmt", "--check", "messy.loom", "tidy.loom"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("messy.loom\n");
    expect(await readFile(join(dir, "messy.loom"), "utf8")).toBe(messy);
  });

  test("formats the given files in place", async () => {
    await writeFile(join(dir, "messy.loom"), messy);
    const result = run(["fmt", "messy.loom"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Formatted 1 of 1 file(s)");
    expect(await readFile(join(dir, "messy.loom"), "utf8")).toBe(tidy);
    expect(run(["fmt", "--check", "messy.loom"]).status).toBe(0);
  });

  test("formats the templates and shared files of the configuration", async () => {
    await writeFile(join(dir, "view.loom"), "p {\n=title\n}\n");
    await writeFile(join(dir, "kit.loom"), "component K() {\np { }\n}\n");
    await writeFile(
      join(dir, "fmt.config.json"),
      JSON.stringify({
        views: [
          { files: ["view.loom"], schema: "schema.json", shared: ["kit.loom"] },
          { files: ["view.loom"], schema: "schema.json" },
        ],
      }),
    );
    const result = run(["fmt", "--config", "fmt.config.json"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Formatted 2 of 2 file(s)");
    expect(await readFile(join(dir, "view.loom"), "utf8")).toBe("p {\n  =title\n}\n");
    expect(await readFile(join(dir, "kit.loom"), "utf8")).toBe("component K() {\n  p { }\n}\n");
  });

  test("prints the usage with --help", () => {
    expect(run(["fmt", "--help"]).stdout).toContain("loominate fmt");
  });
});

describe("loominate check --fix", () => {
  test("corrects the templates and the shared files, then checks them", async () => {
    const sub = join(dir, "fix-config");
    await mkdir(sub);
    await writeFile(join(sub, "schema.json"), JSON.stringify(SCHEMA));
    await writeFile(
      join(sub, "kit.loom"),
      'component Title(text) { h1(title="{text}") { =text } }',
    );
    await writeFile(join(sub, "page.loom"), "if title && title { Title(text=$title) }");
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({
        views: [{ files: ["page.loom"], schema: "schema.json", shared: ["kit.loom"] }],
      }),
    );
    const result = spawnSync(process.execPath, [CLI, "check", "--fix"], {
      cwd: sub,
      encoding: "utf8",
    });
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Fixed 2 file(s)");
    expect(result.status).toBe(0);
    expect(await readFile(join(sub, "page.loom"), "utf8")).toBe(
      "if title and title { Title(text=title) }",
    );
    expect(await readFile(join(sub, "kit.loom"), "utf8")).toBe(
      "component Title(text) { h1(title=text) { =text } }",
    );
  });

  test("corrects a template by the format of its view", async () => {
    const sub = join(dir, "fix-format");
    await mkdir(sub);
    await writeFile(join(sub, "schema.json"), JSON.stringify(SCHEMA));
    await writeFile(join(sub, "feed.loom"), 'object { "a": { "b": =title } }');
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({ views: [{ files: ["feed.loom"], schema: "schema.json", format: "json" }] }),
    );
    const result = spawnSync(process.execPath, [CLI, "check", "--fix"], {
      cwd: sub,
      encoding: "utf8",
    });
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Fixed 1 file(s)");
    expect(result.status).toBe(0);
    expect(await readFile(join(sub, "feed.loom"), "utf8")).toBe(
      'object { "a": object { "b": =title } }',
    );
  });

  test("leaves the other problems and exits with 1", async () => {
    await writeFile(join(dir, "half.loom"), "if title && title { =missing }");
    const result = run(["check", "half.loom", "--schema", "schema.json", "--fix"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^half\.loom:1:23 type\/unknown-field /);
    expect(await readFile(join(dir, "half.loom"), "utf8")).toBe("if title and title { =missing }");
  });

  test("writes no file without a fix", async () => {
    const result = run(["check", "good.loom", "--schema", "schema.json", "--fix"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Fixed 0 file(s)");
    expect(await readFile(join(dir, "good.loom"), "utf8")).toBe("h1 { =title }");
  });
});

describe("loominate render", () => {
  const setup = async (name: string, files: Readonly<Record<string, string>>): Promise<string> => {
    const sub = join(dir, name);
    await mkdir(sub);
    await Promise.all(
      Object.entries(files).map(([file, content]) => writeFile(join(sub, file), content)),
    );
    return sub;
  };
  const runIn = (cwd: string, args: readonly string[]) =>
    spawnSync(process.execPath, [CLI, "render", ...args], { cwd, encoding: "utf8" });

  test("writes the output of a template for the data of a file", async () => {
    const sub = await setup("render-flags", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "A & B" }),
      "page.loom": "h1 { =title }",
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json", "--schema", "schema.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("<h1>A &amp; B</h1>");
  });

  test("renders without a schema when there is no configuration file", async () => {
    const sub = await setup("render-schemaless", {
      "data.json": JSON.stringify({ title: "A & B", items: [{ name: "x" }] }),
      "page.loom": "h1 { =title } each item in items { p { =item.name } }",
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("<h1>A &amp; B</h1><p>x</p>");
  });

  test("asks for a schema when the configuration does not list the template", async () => {
    const sub = await setup("render-unlisted", {
      "data.json": JSON.stringify({ title: "A" }),
      "page.loom": "h1 { =title }",
      "loominate.config.json": JSON.stringify({ views: [] }),
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("pass --schema");
  });

  test("renders a view the configuration lists without a schema", async () => {
    const sub = await setup("render-config-schemaless", {
      "data.json": JSON.stringify({ title: "A" }),
      "page.loom": "h1 { =title }",
      "loominate.config.json": JSON.stringify({ views: [{ files: ["page.loom"] }] }),
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("<h1>A</h1>");
  });

  test("takes the view, the shared files, and the messages from the configuration", async () => {
    const sub = await setup("render-config", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "Ada" }),
      "messages.json": JSON.stringify({ hello: "Hello, {name}!" }),
      "kit.loom": "component Title(text) { h1 { =text } }",
      "page.loom": 'Title(text="hello" | t(name=title))',
      "loominate.config.json": JSON.stringify({
        messages: "messages.json",
        views: [{ files: ["page.loom"], schema: "schema.json", shared: ["kit.loom"] }],
      }),
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("<h1>Hello, Ada!</h1>");
  });

  test("writes another format as it is", async () => {
    const sub = await setup("render-json", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "Ada" }),
      "page.loom": 'object { "name": =title }',
    });
    const result = runIn(sub, [
      "page.loom",
      "--data",
      "data.json",
      "--schema",
      "schema.json",
      "--format",
      "json",
    ]);
    expect(JSON.parse(result.stdout)).toEqual({ name: "Ada" });
  });

  test("prints the problems of a template and exits with 1", async () => {
    const sub = await setup("render-bad", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "Ada" }),
      "page.loom": "h1 { =missing }",
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json", "--schema", "schema.json"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^page\.loom:1:7 type\/unknown-field /);
  });

  test("prints where the data does not match the definition and renders nothing", async () => {
    const sub = await setup("render-data", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: 3 }),
      "page.loom": "h1 { =title }",
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json", "--schema", "schema.json"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("data.json: $.title must be string, but is number");
    expect(result.stderr).toContain("nothing was rendered");
  });

  test("supports standalone view flags even when loominate.config.json exists", async () => {
    const sub = await setup("render-adhoc-flags", {
      "loominate.config.json": JSON.stringify({ views: [{ files: ["other.loom"] }] }),
      "other.loom": "p { }",
      "adhoc.loom": 'object { "name": =name }',
      "data.json": JSON.stringify({ name: "Ada" }),
    });
    const result = runIn(sub, ["adhoc.loom", "--data", "data.json", "--format", "json"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ name: "Ada" });
  });

  test("rejects combining --config with view flags in render", async () => {
    const sub = await setup("render-conflict", {
      "loominate.config.json": JSON.stringify({ views: [] }),
      "adhoc.loom": "p { }",
      "data.json": "{}",
    });
    const result = runIn(sub, [
      "adhoc.loom",
      "--data",
      "data.json",
      "--config",
      "loominate.config.json",
      "--format",
      "json",
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--config cannot be combined");
  });

  test("names the platform components that write nothing", async () => {
    const sub = await setup("render-platform", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "Ada" }),
      "page.loom": "p { =title } Widget(id=title)",
      "loominate.config.json": JSON.stringify({
        platformComponents: { Widget: { props: ["id"] } },
        views: [{ files: ["page.loom"], schema: "schema.json" }],
      }),
    });
    const result = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("<p>Ada</p>");
    expect(result.stderr).toContain("Widget");
  });

  test("requires the data, one template, and a view", async () => {
    const sub = await setup("render-usage", {
      "schema.json": JSON.stringify(SCHEMA),
      "data.json": JSON.stringify({ title: "Ada" }),
      "page.loom": "h1 { =title }",
      "loominate.config.json": JSON.stringify({ views: [{ files: [], schema: "schema.json" }] }),
    });
    expect(runIn(sub, ["page.loom"]).stderr).toContain("--data is required");
    expect(runIn(sub, ["--data", "data.json"]).stderr).toContain("one template file");
    const unlisted = runIn(sub, ["page.loom", "--data", "data.json"]);
    expect(unlisted.status).toBe(2);
    expect(unlisted.stderr).toContain("pass --schema");
  });
});

describe("configuration", () => {
  test("accepts a view without a schema and rejects a schema that is not a string", () => {
    expect(parseConfig({ views: [{ files: ["a.loom"] }] }).views[0]?.schema).toBeUndefined();
    expect(() => parseConfig({ views: [{ files: ["a.loom"], schema: 1 }] })).toThrow(
      "views[0].schema must be a string",
    );
  });

  test("keeps a component named __proto__ as an own property", () => {
    const config = parseConfig({
      platformComponents: JSON.parse('{"__proto__": {"props": []}}'),
      views: [],
    });
    expect(Object.hasOwn(config.platformComponents ?? {}, "__proto__")).toBe(true);
  });

  test("accepts shared files of a view and rejects a value that is not a list", () => {
    const config = parseConfig({ views: [{ files: [], schema: "s.json", shared: ["a.loom"] }] });
    expect(config.views[0]?.shared).toEqual(["a.loom"]);
    expect(() =>
      parseConfig({ views: [{ files: [], schema: "s.json", shared: "a.loom" }] }),
    ).toThrow("views[0].shared");
  });

  test("accepts platform components and a format", () => {
    const config = parseConfig({
      platformComponents: { Widget: { props: ["id"] } },
      views: [{ files: ["a.loom"], schema: "s.json", format: "json" }],
    });
    expect(config.views[0]?.format).toBe("json");
    expect(config.platformComponents).toEqual({ Widget: { props: ["id"] } });
  });

  test("reads the messages file the configuration names", async () => {
    const sub = join(dir, "with-messages");
    await mkdir(sub);
    await writeFile(join(sub, "schema.json"), JSON.stringify(SCHEMA));
    await writeFile(join(sub, "messages.json"), JSON.stringify({ hello: "Hello, {name}!" }));
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({ messages: "messages.json", views: [{ files: [], schema: "schema.json" }] }),
    );
    const [view] = await loadConfig(join(sub, "loominate.config.json"));
    expect(view?.options.messages).toEqual({ hello: "Hello, {name}!" });
  });

  test("rejects a messages file with a value that is not a string", async () => {
    const sub = join(dir, "bad-messages");
    await mkdir(sub);
    await writeFile(join(sub, "schema.json"), JSON.stringify(SCHEMA));
    await writeFile(join(sub, "messages.json"), JSON.stringify({ hello: 1 }));
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({ messages: "messages.json", views: [{ files: [], schema: "schema.json" }] }),
    );
    await expect(loadConfig(join(sub, "loominate.config.json"))).rejects.toThrow("message `hello`");
    expect(() => parseConfig({ messages: 1, views: [] })).toThrow("messages must be a string");
  });

  test("rejects unknown keys in configuration files", () => {
    expect(() => parseConfig({ views: [], unknownKey: true })).toThrow(
      "unknown property `unknownKey`",
    );
    expect(() => parseConfig({ views: [{ files: [], schemas: "a.json" }] })).toThrow(
      "unknown property `schemas`",
    );
    expect(() => parseConfig({ views: [], security: { nope: true } })).toThrow(
      "unknown property `nope`",
    );
  });

  test("rejects paths escaping the configuration directory", async () => {
    const sub = join(dir, "traversal");
    await mkdir(sub);
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({ views: [{ files: ["../good.loom"] }] }),
    );
    await expect(loadConfig(join(sub, "loominate.config.json"))).rejects.toThrow(
      "must stay within the configuration directory",
    );
    await writeFile(
      join(sub, "loominate.config.json"),
      JSON.stringify({ views: [{ files: ["/etc/passwd"] }] }),
    );
    await expect(loadConfig(join(sub, "loominate.config.json"))).rejects.toThrow(
      "must be relative to the configuration directory",
    );
  });
});

describe("language server", () => {
  test("reads messages split across chunks including multi-byte UTF-8", () => {
    const messages: unknown[] = [];
    const read = createMessageReader((m) => messages.push(m));
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method: "initialized",
      params: { text: "日本語🎉" },
    });
    const frame = Buffer.from(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
    read(frame.subarray(0, 10));
    read(Buffer.concat([frame.subarray(10), frame]));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ method: "initialized", params: { text: "日本語🎉" } });
  });

  test("drops oversized headers and invalid Content-Length without stalling", () => {
    const methods: unknown[] = [];
    const read = createMessageReader((m) => methods.push(m.method));
    read(Buffer.from("A".repeat(16 * 1024)));
    read(Buffer.from("Content-Length: 999999999999999999999\r\n\r\n"));
    const body = JSON.stringify({ jsonrpc: "2.0", method: "initialized" });
    read(Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
    expect(methods).toEqual(["initialized"]);
  });

  test("ignores a header that only ends with Content-Length", () => {
    const methods: unknown[] = [];
    const read = createMessageReader((m) => methods.push(m.method));
    const body = JSON.stringify({ jsonrpc: "2.0", method: "initialized" });
    read(Buffer.from(`X-Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
    expect(methods).toEqual([]);
  });

  test("converts between positions and offsets including negative and CRLF lines", () => {
    const text = "ab\ncde\n";
    expect(offsetAt(text, { line: 0, character: 1 })).toBe(1);
    expect(offsetAt(text, { line: 1, character: 2 })).toBe(5);
    expect(offsetAt(text, { line: 1, character: 99 })).toBe(6);
    expect(offsetAt(text, { line: 9, character: 0 })).toBe(text.length);
    expect(offsetAt(text, { line: -1, character: -5 })).toBe(0);
    expect(offsetAt("ab\r\ncd\r\n", { line: 0, character: 99 })).toBe(2);
    expect(positionAt(text, 5)).toEqual({ line: 1, character: 2 });
    expect(positionAt(text, 0)).toEqual({ line: 0, character: 0 });
    expect(positionAt(text, text.length)).toEqual({ line: 2, character: 0 });
  });

  test("converts a suggestion to a completion item", () => {
    const item = toLspCompletion({ label: "title", kind: "value", detail: "string" });
    expect(item).toEqual({ label: "title", kind: 5, detail: "string", documentation: undefined });
  });

  test("shows a problem inside another file at the start of the document", () => {
    const loc = { line: 4, column: 5, file: "/x/parts.loom" };
    const d = toLspDiagnostic({ code: "x", message: "m", loc }, "/x/page.loom");
    expect(d.range.start).toEqual({ line: 0, character: 0 });
    expect(d.message).toBe("/x/parts.loom:4:5: m");
    const own = toLspDiagnostic({ code: "x", message: "m", loc }, "/x/parts.loom");
    expect(own.range.start).toEqual({ line: 3, character: 4 });
    expect(own.message).toBe("m");
  });

  test("converts 1-based positions to 0-based ranges", () => {
    const d = toLspDiagnostic({ code: "x", message: "m", loc: { line: 2, column: 3 } });
    expect(d.range).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 3 } });
  });
});

describe("language server over stdio", () => {
  /** Starts the server, sends `messages`, and collects the messages and exit code. */
  const converse = (
    messages: readonly Record<string, unknown>[],
  ): { readonly status: number | null; readonly out: unknown[] } => {
    const input = messages
      .map((m) => {
        const body = JSON.stringify({ jsonrpc: "2.0", ...m });
        return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
      })
      .join("");
    const result = spawnSync(process.execPath, [CLI, "lsp"], { cwd: dir, input, encoding: "utf8" });
    const out: unknown[] = [];
    read(Buffer.from(result.stdout), out);
    return { status: result.status, out };
  };
  const read = (buffer: Buffer, out: unknown[]): void => {
    createMessageReader((m) => out.push(m))(buffer);
  };

  test("starts with the --stdio flag an editor client adds", () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const input = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    const result = spawnSync(process.execPath, [CLI, "lsp", "--stdio"], {
      cwd: dir,
      input,
      encoding: "utf8",
    });
    expect(result.stdout).toContain('"serverInfo":{"name":"loominate"}');
  });

  test("answers initialize and shutdown, and exits with 0 after shutdown", () => {
    const { status, out } = converse([
      { id: 1, method: "initialize", params: {} },
      { id: 2, method: "shutdown" },
      { id: 3, method: "textDocument/hover" },
      { method: "exit" },
    ]);
    expect(status).toBe(0);
    expect(out).toEqual([
      expect.objectContaining({ id: 1 }),
      expect.objectContaining({ id: 2 }),
      expect.objectContaining({ id: 3, method: undefined }),
    ]);
  });

  test("exits with 1 when exit is sent without shutdown", () => {
    const { status } = converse([{ id: 1, method: "initialize", params: {} }, { method: "exit" }]);
    expect(status).toBe(1);
  });

  test("handles malformed file: URIs without crashing", () => {
    const uri = "file://invalid-remote-host/bad.loom";
    const { out } = converse([
      { id: 1, method: "initialize", params: {} },
      { method: "textDocument/didOpen", params: { textDocument: { uri, text: "if a && b { }" } } },
      {
        id: 2,
        method: "textDocument/codeAction",
        params: {
          textDocument: { uri },
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } },
        },
      },
    ]);
    expect(out).toContainEqual(expect.objectContaining({ id: 2 }));
  });

  /** Reads the responses the server wrote, by request id. */
  const responsesOf = (stdout: string): Map<unknown, unknown> => {
    const responses = new Map<unknown, unknown>();
    let rest = Buffer.from(stdout);
    for (;;) {
      const headerEnd = rest.indexOf("\r\n\r\n");
      const match = /Content-Length: (\d+)/.exec(
        rest.subarray(0, Math.max(0, headerEnd)).toString(),
      );
      if (headerEnd === -1 || match === null) return responses;
      const start = headerEnd + 4;
      const body: unknown = JSON.parse(rest.subarray(start, start + Number(match[1])).toString());
      rest = rest.subarray(start + Number(match[1]));
      if (typeof body === "object" && body !== null && "id" in body && "result" in body) {
        responses.set(body.id, body.result);
      }
    }
  };

  type Request = {
    readonly id: number;
    readonly method: string;
    readonly position?: { readonly line: number; readonly character: number };
    readonly range?: {
      readonly start: { readonly line: number; readonly character: number };
      readonly end: { readonly line: number; readonly character: number };
    };
  };

  const fileUri = (file: string): string => pathToFileURL(join(dir, file)).href;

  /** Sends requests about an open document and returns the results by request id. */
  const ask = (file: string, text: string, requests: readonly Request[]) => {
    const uri = fileUri(file);
    const messages = [
      { id: 1, method: "initialize", params: {} },
      { method: "textDocument/didOpen", params: { textDocument: { uri, text } } },
      ...requests.map(({ id, method, position, range }) => ({
        id,
        method,
        params: { textDocument: { uri }, position, range },
      })),
    ];
    const input = messages
      .map((m) => {
        const body = JSON.stringify({ jsonrpc: "2.0", ...m });
        return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
      })
      .join("");
    const result = spawnSync(process.execPath, [CLI, "lsp"], { cwd: dir, input, encoding: "utf8" });
    return responsesOf(result.stdout);
  };

  test("advertises completion, hover, and formatting", () => {
    const responses = ask("good.loom", "h1 { =title }", []);
    expect(responses.get(1)).toMatchObject({
      capabilities: {
        completionProvider: { triggerCharacters: [".", "=", "|"] },
        hoverProvider: true,
        documentFormattingProvider: true,
      },
    });
  });

  test("offers a quick fix for a problem with one certain correction", () => {
    const line = (n: number) => ({
      start: { line: n, character: 0 },
      end: { line: n, character: 9 },
    });
    const responses = ask("good.loom", "h1 { =title }\nif title && title { }", [
      { id: 2, method: "textDocument/codeAction", range: line(1) },
      { id: 3, method: "textDocument/codeAction", range: line(0) },
      { id: 4, method: "textDocument/codeAction" },
    ]);
    expect(responses.get(1)).toMatchObject({
      capabilities: { codeActionProvider: { codeActionKinds: ["quickfix"] } },
    });
    expect(responses.get(2)).toEqual([
      {
        title: "write `and` instead of `&&`",
        kind: "quickfix",
        isPreferred: true,
        diagnostics: [expect.objectContaining({ code: "syntax/expression" })],
        edit: {
          changes: {
            [fileUri("good.loom")]: [
              {
                range: { start: { line: 1, character: 9 }, end: { line: 1, character: 11 } },
                newText: "and",
              },
            ],
          },
        },
      },
    ]);
    expect(responses.get(3)).toEqual([]);
    expect(responses.get(4)).toEqual([]);
  });

  test("offers the closest name as a quick fix that is not preferred", () => {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 12 } };
    const responses = ask("good.loom", "h1 { =titel }", [
      { id: 2, method: "textDocument/codeAction", range },
    ]);
    expect(responses.get(2)).toEqual([
      {
        title: "Change to `title`",
        kind: "quickfix",
        isPreferred: false,
        diagnostics: [expect.objectContaining({ code: "type/unknown-field" })],
        edit: {
          changes: {
            [fileUri("good.loom")]: [
              {
                range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
                newText: "title",
              },
            ],
          },
        },
      },
    ]);
  });

  test("completes the fields of the view of a template", () => {
    const responses = ask("good.loom", "h1 { =ti }", [
      { id: 2, method: "textDocument/completion", position: { line: 0, character: 8 } },
    ]);
    expect(responses.get(2)).toEqual([
      { label: "title", kind: 5, detail: "string", documentation: "title" },
    ]);
  });

  test("shows the type of a field on hover", () => {
    const responses = ask("good.loom", "h1 { =title }", [
      { id: 2, method: "textDocument/hover", position: { line: 0, character: 8 } },
      { id: 3, method: "textDocument/hover", position: { line: 0, character: 1 } },
    ]);
    expect(responses.get(2)).toEqual({
      contents: { kind: "markdown", value: "`title`: string\n\ntitle" },
      range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
    });
    expect(responses.get(3)).toBeNull();
  });

  test("formats a document with one edit, and returns no edit when nothing changes", () => {
    const messy = ask("good.loom", "h1 {\n=title\n}", [
      { id: 2, method: "textDocument/formatting" },
    ]);
    expect(messy.get(2)).toEqual([
      {
        range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
        newText: "h1 {\n  =title\n}\n",
      },
    ]);
    const tidy = ask("good.loom", "h1 { =title }\n", [
      { id: 2, method: "textDocument/formatting" },
    ]);
    expect(tidy.get(2)).toEqual([]);
  });

  test("answers null for a document no configuration lists and for a missing position", () => {
    const responses = ask("unlisted.loom", "h1 { =ti }", [
      { id: 2, method: "textDocument/completion", position: { line: 0, character: 8 } },
      { id: 3, method: "textDocument/hover" },
    ]);
    expect(responses.get(2)).toBeNull();
    expect(responses.get(3)).toBeNull();
  });

  test("completes inside a shared file with the common values", async () => {
    await writeFile(join(dir, "kit2.loom"), "component K() { p { } }");
    const original = JSON.stringify({
      views: [{ files: ["good.loom", "bad.loom"], schema: "schema.json" }],
    });
    const config = {
      common: ["title"],
      views: [{ files: ["good.loom", "bad.loom"], schema: "schema.json", shared: ["kit2.loom"] }],
    };
    await writeFile(join(dir, "loominate.config.json"), JSON.stringify(config));
    let responses: Map<unknown, unknown>;
    try {
      responses = ask("kit2.loom", "component K() { p { =t } }", [
        {
          id: 2,
          method: "textDocument/completion",
          position: { line: 0, character: 22 },
        },
      ]);
    } finally {
      await writeFile(join(dir, "loominate.config.json"), original);
    }
    expect(responses.get(2)).toEqual([
      { label: "title", kind: 5, detail: "string", documentation: "title" },
    ]);
  });

  test("prints the usage with --help", () => {
    const result = run(["lsp", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage:");
  });
});

describe("editor extension", () => {
  type ServerCommand = (input: {
    readonly configured: string;
    readonly folders: readonly string[];
    readonly platform: string;
    readonly exists: (path: string) => boolean;
  }) => string;
  const isModule = (value: unknown): value is { readonly serverCommand: ServerCommand } =>
    typeof value === "object" &&
    value !== null &&
    "serverCommand" in value &&
    typeof value.serverCommand === "function";
  const loaded: unknown = createRequire(import.meta.url)("../editors/vscode/server-command.js");
  if (!isModule(loaded)) throw new Error("server-command.js does not export serverCommand");
  const { serverCommand } = loaded;
  const local = join("/work", "node_modules", ".bin", "loominate");

  test("uses the configured command first", () => {
    const input = { configured: "/opt/loominate", folders: ["/work"], platform: "linux" };
    expect(serverCommand({ ...input, exists: () => true })).toBe("/opt/loominate");
  });

  test("uses the command installed in the first workspace folder that has it", () => {
    const input = { configured: "", folders: ["/other", "/work"], platform: "linux" };
    expect(serverCommand({ ...input, exists: (path) => path === local })).toBe(local);
  });

  test("falls back to the command on the PATH", () => {
    const input = { configured: "", folders: ["/work"], exists: () => false };
    expect(serverCommand({ ...input, platform: "linux" })).toBe("loominate");
    expect(serverCommand({ ...input, platform: "win32" })).toBe("loominate.cmd");
    expect(serverCommand({ ...input, folders: [], platform: "darwin" })).toBe("loominate");
  });

  test("the manifest starts the extension for .loom files and names the client it needs", async () => {
    const manifest: unknown = JSON.parse(
      await readFile(join(import.meta.dirname, "..", "editors", "vscode", "package.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      main: "./extension.js",
      activationEvents: ["onLanguage:loom"],
      capabilities: { untrustedWorkspaces: { supported: "limited" } },
      dependencies: { "vscode-languageclient": expect.any(String) },
    });
  });

  test("createMessageReader skips oversized bodies without losing framing on subsequent messages", () => {
    const received: unknown[] = [];
    const feed = createMessageReader((msg) => received.push(msg));
    const oversized = 16 * 1024 * 1024 + 100;
    const validBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "shutdown" });
    feed(Buffer.from(`Content-Length: ${oversized}\r\n\r\n`));
    // Stream the oversized body in chunks to verify framing resynchronizes cleanly.
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    let remaining = oversized;
    while (remaining > chunk.length) {
      feed(chunk);
      remaining -= chunk.length;
    }
    feed(
      Buffer.concat([
        Buffer.alloc(remaining, 0x20),
        Buffer.from(`Content-Length: ${Buffer.byteLength(validBody)}\r\n\r\n${validBody}`),
      ]),
    );
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ id: 1, method: "shutdown" });
  });

  test("loadConfig rejects a symlinked parent directory escaping the config directory for a nonexistent file", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "loominate-sym-")));
    const outside = await realpath(await mkdtemp(join(tmpdir(), "loominate-out-")));
    try {
      await symlink(outside, join(root, "escape"));
      const cfgPath = join(root, "loominate.config.json");
      await writeFile(cfgPath, JSON.stringify({ views: [{ files: ["escape/missing.loom"] }] }));
      await expect(loadConfig(cfgPath)).rejects.toThrow(/symlink/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("loominate view", () => {
  const extractPayload = (html: string): unknown => {
    const match = /const PAYLOAD = (\{[\s\S]*?\});/.exec(html);
    if (match?.[1] === undefined) throw new Error("PAYLOAD not found in view HTML");
    return JSON.parse(match[1]);
  };

  test("writes a standalone HTML diagram for all views in loominate.config.json to stdout", () => {
    const result = run(["view"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("<!doctype html>");
    expect(result.stdout).not.toContain("<iframe");
    expect((result.stdout.match(/<\/script/gi) ?? []).length).toBe(1);
    const payload = extractPayload(result.stdout);
    expect(payload).toMatchObject({
      templates: [
        {
          label: "good.loom",
          format: "html",
          source: "h1 { =title }",
          diagnostics: [],
          schema: SCHEMA,
          typeLabels: { title: "string" },
          maxOps: expect.any(Number),
        },
        {
          label: "bad.loom",
          format: "html",
          source: "h1 { =missing }",
          diagnostics: [expect.objectContaining({ code: "type/unknown-field" })],
          schema: SCHEMA,
          maxOps: null,
        },
      ],
    });
  });

  test("writes the HTML file to --out and reports the written path on stderr", async () => {
    const outPath = join(dir, "diagram-out.html");
    const result = run(["view", "--out", outPath]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("2 template(s)");
    const written = await readFile(outPath, "utf8");
    expect(written).toContain("<!doctype html>");
    expect(written).toContain("LoominateDiagram");
  });

  test("supports standalone template files with and without --schema", () => {
    const withSchema = run(["view", "good.loom", "--schema", "schema.json", "--format", "html"]);
    expect(withSchema.status).toBe(0);
    expect(extractPayload(withSchema.stdout)).toMatchObject({
      templates: [
        { label: "good.loom", format: "html", schema: SCHEMA, maxOps: expect.any(Number) },
      ],
    });

    const schemaless = run(["view", "bad.loom"]);
    expect(schemaless.status).toBe(0);
    expect(extractPayload(schemaless.stdout)).toMatchObject({
      templates: [
        {
          label: "bad.loom",
          format: "html",
          schema: null,
          typeLabels: {},
          maxOps: expect.any(Number),
        },
      ],
    });
  });

  test("escapes </script> and <!-- inside templates and schemas so the HTML stays intact", async () => {
    const xssDir = await realpath(await mkdtemp(join(tmpdir(), "loominate-view-xss-")));
    try {
      const nastySource = 'p { "</script><script>alert(1)</script><!-- $& -->" =title }';
      const nastySchema = {
        type: "object",
        description: "</script><script>alert(2)</script><!-- comment -->",
        properties: {
          title: { type: "string", description: "Field </SCRIPT> <!-- $$ -->" },
        },
        required: ["title"],
      };
      await writeFile(join(xssDir, "xss.loom"), nastySource);
      await writeFile(join(xssDir, "xss.schema.json"), JSON.stringify(nastySchema));
      const result = spawnSync(
        process.execPath,
        [CLI, "view", "xss.loom", "--schema", "xss.schema.json"],
        { cwd: xssDir, encoding: "utf8" },
      );
      expect(result.status).toBe(0);
      const html = result.stdout;
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
      expect(scripts.length).toBe(1);
      expect((html.match(/<\/script/gi) ?? []).length).toBe(1);
      expect(scripts[0]?.[1]).not.toMatch(/<\/script/i);
      expect(scripts[0]?.[1]).not.toContain("<!--");
      const payload = extractPayload(html);
      expect(payload).toMatchObject({
        templates: [
          {
            source: nastySource,
            schema: nastySchema,
          },
        ],
      });
    } finally {
      await rm(xssDir, { recursive: true, force: true });
    }
  });

  test("enforces config path confinement and argument validation", async () => {
    expect(run(["view", "--schema", "schema.json"]).status).toBe(2);
    expect(run(["view", "--config", "loominate.config.json", "good.loom"]).status).toBe(2);
    expect(run(["view", "--help"]).status).toBe(0);

    const confinedDir = await realpath(await mkdtemp(join(tmpdir(), "loominate-view-cfg-")));
    try {
      const cfg = join(confinedDir, "loominate.config.json");
      await writeFile(cfg, JSON.stringify({ views: [{ files: ["../outside.loom"] }] }));
      const result = spawnSync(process.execPath, [CLI, "view", "--config", cfg], {
        cwd: confinedDir,
        encoding: "utf8",
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("outside");
    } finally {
      await rm(confinedDir, { recursive: true, force: true });
    }
  });
});
