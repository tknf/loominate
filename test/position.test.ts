import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  fixTemplate,
  parse,
  render,
  type JsonSchema,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
    works: {
      type: "array",
      description: "works",
      maxItems: 50,
      items: {
        type: "object",
        description: "work",
        properties: { title: str },
        required: ["title"],
      },
    },
  },
  required: ["tags", "works"],
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  tags: ["x", "y", "z"],
  works: [{ title: "A" }, { title: "B" }, { title: "C" }],
  ...overrides,
});

const diagnosticsOf = (source: string, format?: string) =>
  checkTemplate(source, { schema, format }).diagnostics;

const renderOf = (source: string, data: unknown = makeData()): string => {
  const result = compileTemplate(source, { schema });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data);
};

describe("an item of a list by its position", () => {
  test("nth takes the item at a position counted from 1", () => {
    expect(renderOf('p { =tags | nth(1) ?? "-" } p { =tags | nth(3) ?? "-" }')).toBe(
      "<p>x</p><p>z</p>",
    );
  });

  test("a position past the end of the list is null", () => {
    expect(renderOf('p { =tags | nth(4) ?? "none" }')).toBe("<p>none</p>");
    expect(renderOf('p { =tags | nth(1) ?? "none" }', makeData({ tags: [] }))).toBe("<p>none</p>");
  });

  test("an object taken with nth is named and checked before it is read", () => {
    expect(renderOf("let work = works | nth(2)\nif work { p { =work.title } }")).toBe("<p>B</p>");
    expect(renderOf('if works | nth(9) { p { "some" } } else { p { "none" } }')).toBe(
      "<p>none</p>",
    );
  });

  test("nth follows other list filters", () => {
    expect(renderOf('p { =tags | reverse | nth(1) ?? "-" }')).toBe("<p>z</p>");
    expect(renderOf('p { =tags | skip(1) | nth(1) ?? "-" }')).toBe("<p>y</p>");
  });

  test("the result may be null, so it needs a check or a fallback", () => {
    const [diagnostic] = diagnosticsOf("p { =tags | nth(2) }");
    expect(diagnostic?.code).toBe("type/nullable");
    expect(diagnostic?.message).toContain("`tags | nth(2)` may be null");
  });

  test.each([["nth(0)"], ["nth(1.5)"], ["nth(-1)"], ['nth("a")'], ["nth"], ["nth(1, 2)"]])(
    "%s is not a position",
    (filter) => {
      const diagnostics = diagnosticsOf(`p { =tags | ${filter} ?? "-" }`);
      expect(diagnostics.map((d) => d.code)).toEqual(["filter/type"]);
      expect(diagnostics[0]?.message).toContain("1-based positive integer");
    },
  );

  test("nth applies only to a list", () => {
    expect(diagnosticsOf('p { ="a" | nth(1) }').map((d) => d.code)).toEqual(["filter/type"]);
  });

  test("the output is the same on every render", () => {
    const source = 'p { =tags | nth(2) ?? "-" }';
    expect(renderOf(source)).toBe(renderOf(source));
  });
});

describe("brackets after a list", () => {
  test("a position in brackets names nth, counted from 1, and is corrected", () => {
    const [diagnostic] = diagnosticsOf("p { =tags[0] }");
    expect(diagnostic?.code).toBe("syntax/expression");
    expect(diagnostic?.message).toContain("write `tags | nth(1)` instead of `tags[0]`");
    expect(fixTemplate('p { =tags[2] ?? "-" }')).toBe('p { =tags | nth(3) ?? "-" }');
    expect(fixTemplate('p(title=tags[0] class="x") { }')).toBe(
      'p(title=tags | nth(1) class="x") { }',
    );
    expect(renderOf(fixTemplate('p { =tags[2] ?? "-" }'))).toBe("<p>z</p>");
  });

  test("a field read from the item names let, and is not corrected", () => {
    const source = "p { =works[1].title }";
    const diagnostics = diagnosticsOf(source);
    expect(diagnostics.map((d) => d.code)).toEqual(["syntax/expression"]);
    expect(diagnostics[0]?.message).toContain("let item = works | nth(2)");
    expect(fixTemplate(source)).toBe(source);
  });

  test("a position that is not a number written in the template is not corrected", () => {
    const source = 'p { =tags[i] ?? "-" }';
    expect(diagnosticsOf(source)[0]?.message).toContain("`[ ]` indexing is not supported");
    expect(fixTemplate(source)).toBe(source);
  });
});

describe("the text of a filter result in a message", () => {
  test("a filter result is shown as it is written", () => {
    expect(diagnosticsOf("p { =tags | first }")[0]?.message).toContain(
      'write `if tags | first { =tags | first }` or `=tags | first ?? "..."`',
    );
    expect(diagnosticsOf("p { =tags | skip(1) | last }")[0]?.message).toContain(
      "`tags | skip(1) | last` may be null",
    );
    expect(diagnosticsOf('p { =works | where("title", "A") | first }')[0]?.message).toContain(
      '`works | where("title", "A") | first`',
    );
  });

  test("a check of a filter result still holds for the same filter and arguments only", () => {
    expect(renderOf("if tags | nth(2) { p { =tags | nth(2) } }")).toBe("<p>y</p>");
    expect(diagnosticsOf("if tags | nth(2) { p { =tags | nth(3) } }").map((d) => d.code)).toEqual([
      "type/nullable",
    ]);
  });
});

describe("a block without a name", () => {
  test("braces alone are reported once, with the way to write an element and a value", () => {
    const source =
      "ul {\n  each tag in tags {\n    { =tag }\n    li { =tag }\n  } else {\n    li { }\n  }\n}";
    const diagnostics = diagnosticsOf(source);
    expect(diagnostics.map((d) => [d.code, d.loc.line, d.loc.column])).toEqual([
      ["syntax/item", 3, 5],
    ]);
    expect(diagnostics[0]?.message).toContain("needs a name before it, like `div { }`");
    expect(diagnostics[0]?.message).toContain("`=value`");
  });

  test("braces that are not closed are reported as unclosed", () => {
    expect(parse("{ p { }").diagnostics.map((d) => d.code)).toEqual([
      "syntax/item",
      "structure/unclosed",
    ]);
  });

  test("braces alone as a value in the data form are an object, and are corrected", () => {
    const source = 'object { "a": { "b": "c" } }';
    const diagnostics = diagnosticsOf(source, "json");
    expect(diagnostics.map((d) => d.code)).toEqual(["syntax/entry"]);
    expect(diagnostics[0]?.message).toContain("`object { }`");
    expect(applyFixOnce(source, "json")).toBe('object { "a": object { "b": "c" } }');
  });
});

/** The source after the fixes of one check in the given format. */
const applyFixOnce = (source: string, format: string): string => {
  let out = source;
  const fixes = diagnosticsOf(source, format).flatMap((d) => (d.fix === undefined ? [] : [d.fix]));
  for (const fix of fixes.toSorted((a, b) => b.start - a.start)) {
    out = out.slice(0, fix.start) + fix.text + out.slice(fix.end);
  }
  return out;
};

describe("strings in single quotes", () => {
  test.each([
    ["p { ='x' }", 'p { ="x" }'],
    ["p(class='a b' id='c') { 'text' }", 'p(class="a b" id="c") { "text" }'],
    ["if title == 'x' { }", 'if title == "x" { }'],
    ["p { =tags | join(', ') }", 'p { =tags | join(", ") }'],
    ["p { \"a {note ?? 'x'}\" }", 'p { "a {note ?? "x"}" }'],
    ["'a' 'b'", '"a" "b"'],
  ])("%s becomes %s", (source, expected) => {
    expect(parse(source).diagnostics[0]?.message).toContain("double quotes");
    expect(fixTemplate(source)).toBe(expected);
    expect(parse(expected).diagnostics).toEqual([]);
  });

  test.each([["p { 'it\\'s' }"], ["p { 'say \"hi\"' }"], ["p { '{x}' }"], ["p { 'open }"]])(
    "%s is reported and left as written",
    (source) => {
      expect(parse(source).diagnostics[0]?.message).toContain("double quotes");
      expect(fixTemplate(source)).toBe(source);
    },
  );
});
