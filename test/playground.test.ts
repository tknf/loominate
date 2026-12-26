import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  render,
  validateData,
  type CheckOptions,
  type JsonSchema,
  type Messages,
} from "../src/index.ts";

type Example = {
  readonly name: string;
  readonly file: string;
  readonly format: string;
  readonly rules?: string;
  readonly schema?: boolean;
  readonly problems?: boolean;
};

const read = (name: string): string =>
  readFileSync(new URL(`../playground/examples/${name}`, import.meta.url), "utf8");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isExample = (value: unknown): value is Example =>
  isRecord(value) &&
  typeof value["name"] === "string" &&
  typeof value["file"] === "string" &&
  typeof value["format"] === "string";
const isMessages = (value: unknown): value is Messages =>
  isRecord(value) && Object.values(value).every((m) => typeof m === "string" || isRecord(m));

const readExamples = (): Example[] => {
  const examples: unknown = JSON.parse(read("examples.json"));
  if (!Array.isArray(examples) || !examples.every(isExample)) {
    throw new Error("examples.json must list the examples");
  }
  return examples;
};
const readSchema = (): JsonSchema => {
  const schema: unknown = JSON.parse(read("schema.json"));
  if (!isRecord(schema)) throw new Error("schema.json must be an object");
  return schema;
};
const readMessages = (): Messages => {
  const messages: unknown = JSON.parse(read("messages.json"));
  if (!isMessages(messages)) throw new Error("messages.json must be an object of messages");
  return messages;
};

describe("the examples of the playground", () => {
  const schema = readSchema();
  const messages = readMessages();
  const data: unknown = JSON.parse(read("data.json"));
  const optionsOf = (example: Example): CheckOptions => ({
    ...(example.schema === false ? {} : { schema }),
    format: example.format,
    messages,
    platformComponents: { PurchaseForm: { props: ["work"] } },
    ...(example.rules === "off" ? { security: false } : {}),
  });

  test("the data matches the data definition", () => {
    expect(validateData(schema, data)).toEqual([]);
  });

  test.each(readExamples().filter((example) => example.problems !== true))(
    "$name has no problems and renders",
    (example) => {
      const result = compileTemplate(read(example.file), optionsOf(example));
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const output = render(result.program, data, {
        platform: { PurchaseForm: () => "<button>Buy</button>" },
        context: { messages },
      });
      expect(output).toContain("The Quiet Harbor");
    },
  );

  test.each(readExamples().filter((example) => example.problems === true))(
    "$name reports problems",
    (example) => {
      const { diagnostics } = checkTemplate(read(example.file), optionsOf(example));
      expect(diagnostics.length).toBeGreaterThan(3);
      expect(diagnostics.some((d) => d.fix !== undefined)).toBe(true);
    },
  );

  test("playground bundle safely escapes embedded scripts and keeps iframe sandboxed", () => {
    const root = join(import.meta.dirname, "..");
    execFileSync("vp", ["run", "playground"], { cwd: root, stdio: "pipe" });
    const html = readFileSync(join(root, "playground/dist/index.html"), "utf8");
    expect(html).toContain('<iframe class="pane" id="preview" sandbox=""');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBe(2);
    expect((html.match(/<\/script/gi) ?? []).length).toBe(2);
    for (const [, body] of scripts) {
      expect(body).not.toMatch(/<\/script/i);
      expect(body).not.toContain("<!--");
    }
  });
});
