import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  render,
  type CheckOptions,
  type JsonSchema,
  type Messages,
} from "../src/index.ts";
import { readMessages } from "../cli/config.ts";

const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    count: { type: "number", description: "count" },
    name: { type: "string", description: "name" },
  },
  required: ["count", "name"],
};

const messages = {
  items: { zero: "No items", one: "{count} item", other: "{count} items" },
  left: { one: "One left for {name}", other: "{count} left for {name}" },
  files: { other: "Files" },
  plain: "{count} in all",
} satisfies Messages;

const makeData = (count: number, name = "Ada") => ({ count, name });

const diagnosticsOf = (source: string, options: Partial<CheckOptions> = { messages }) =>
  checkTemplate(source, { schema, ...options }).diagnostics;

const codesOf = (source: string, options?: Partial<CheckOptions>) =>
  diagnosticsOf(source, options).map((d) => d.code);

const renderOf = (
  source: string,
  count: number,
  context: { messages?: Messages; plural?: (count: number) => string } = {},
) => {
  const result = compileTemplate(source, { schema, messages });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, makeData(count), { context: { messages, ...context } });
};

describe("a message with a form for each count", () => {
  const source = 'p { ="items" | t(count=count) }';

  test.each([
    [0, "<p>No items</p>"],
    [1, "<p>1 item</p>"],
    [2, "<p>2 items</p>"],
    [21, "<p>21 items</p>"],
    [1.5, "<p>1.5 items</p>"],
    [-1, "<p>-1 items</p>"],
  ])("count %s", (count, html) => {
    expect(renderOf(source, count)).toBe(html);
  });

  test("a count without a form of its own uses other", () => {
    expect(renderOf('p { ="left" | t(count=count, name=name) }', 0)).toBe("<p>0 left for Ada</p>");
    expect(renderOf('p { ="left" | t(count=count, name=name) }', 1)).toBe(
      "<p>One left for Ada</p>",
    );
  });

  test("the other values fill the chosen form", () => {
    expect(renderOf('p { ="left" | t(name=name, count=count) }', 7)).toBe("<p>7 left for Ada</p>");
  });

  test("a message of one text takes count as any other value", () => {
    expect(renderOf('p { ="plain" | t(count=count) }', 1)).toBe("<p>1 in all</p>");
  });

  test("the form is chosen in an attribute too", () => {
    expect(renderOf('p(title="items" | t(count=count)) { }', 1)).toBe('<p title="1 item"></p>');
  });
});

describe("the rule of the platform for the forms", () => {
  const source = 'p { ="rows" | t(count=count) }';
  const translated = {
    rows: { one: "{count} ряд", few: "{count} ряда", many: "{count} рядов", other: "{count} ряда" },
  } satisfies Messages;
  const plural = (count: number): string => {
    const ten = count % 10;
    const hundred = count % 100;
    if (ten === 1 && hundred !== 11) return "one";
    if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return "few";
    return "many";
  };
  const html = (count: number) => {
    const result = compileTemplate(source, { schema, messages: translated });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return render(result.program, makeData(count), { context: { messages: translated, plural } });
  };

  test.each([
    [1, "<p>1 ряд</p>"],
    [3, "<p>3 ряда</p>"],
    [5, "<p>5 рядов</p>"],
    [11, "<p>11 рядов</p>"],
    [21, "<p>21 ряд</p>"],
  ])("count %s", (count, expected) => {
    expect(html(count)).toBe(expected);
  });

  test("a form the message does not have falls back to other", () => {
    expect(renderOf('p { ="items" | t(count=count) }', 3, { plural: () => "few" })).toBe(
      "<p>3 items</p>",
    );
    expect(renderOf('p { ="items" | t(count=count) }', 3, { plural: () => "toString" })).toBe(
      "<p>3 items</p>",
    );
  });

  test("the messages given when rendering may have other forms than the checked ones", () => {
    const html = renderOf('p { ="items" | t(count=count) }', 0, {
      messages: { items: { other: "{count} 件" } },
    });
    expect(html).toBe("<p>0 件</p>");
  });

  test("a message without the other form shows its key", () => {
    const html = renderOf('p { ="items" | t(count=count) }', 5, {
      messages: { items: { one: "{count} item" } },
    });
    expect(html).toBe("<p>items</p>");
  });
});

describe("checking a message with forms", () => {
  test("the count is required even when no form shows it", () => {
    expect(codesOf('p { ="files" | t }')).toEqual(["filter/missing-placeholder"]);
    expect(diagnosticsOf('p { ="files" | t }')[0]?.message).toContain(
      'write `"files" | t(count=...)`',
    );
    expect(codesOf('p { ="files" | t(count=count) }')).toEqual([]);
  });

  test("the count must be a number", () => {
    expect(codesOf('p { ="items" | t(count=name) }')).toEqual(["filter/type"]);
    expect(diagnosticsOf('p { ="items" | t(count=name) }')[0]?.message).toContain(
      "must be a number",
    );
    expect(codesOf('p { ="plain" | t(count=name) }')).toEqual([]);
  });

  test("a placeholder of any form needs a value", () => {
    expect(codesOf('p { ="left" | t(count=count) }')).toEqual(["filter/missing-placeholder"]);
  });

  test("a value no form shows is reported", () => {
    expect(codesOf('p { ="items" | t(count=count, name=name) }')).toEqual([
      "filter/unknown-placeholder",
    ]);
  });

  test("a message without the other form is reported", () => {
    const options = { messages: { items: { one: "{count} item" } } };
    expect(codesOf('p { ="items" | t(count=count) }', options)).toEqual(["filter/message-form"]);
  });
});

describe("a messages file with forms", () => {
  const fileOf = async (content: unknown): Promise<string> => {
    const path = join(await mkdtemp(join(tmpdir(), "loominate-")), "messages.json");
    await writeFile(path, JSON.stringify(content));
    return path;
  };

  test("a message is a string or an object of forms", async () => {
    const path = await fileOf({ a: "A", items: { one: "{count} item", other: "{count} items" } });
    expect(await readMessages(path)).toEqual({
      a: "A",
      items: { one: "{count} item", other: "{count} items" },
    });
  });

  test.each([
    [{ items: { one: "x" } }, "missing the required `other` form"],
    [{ items: { other: "x", ones: "y" } }, "unknown plural form `ones`"],
    [{ items: { other: 1 } }, "form `other` must be a string"],
    [{ items: ["x"] }, "must be a string or a plural forms object"],
    [{ items: 1 }, "must be a string or a plural forms object"],
  ])("%j is refused", async (content, message) => {
    await expect(readMessages(await fileOf(content))).rejects.toThrow(message);
  });
});
