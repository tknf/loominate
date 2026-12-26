import { describe, expect, test } from "vite-plus/test";
import {
  completeTemplate,
  hoverTemplate,
  typeLabel,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const work: JsonSchema = {
  type: "object",
  description: "A work in the catalog",
  properties: {
    title: { type: "string", description: "Title of the work" },
    url: { type: "string", format: "uri", description: "Link to the work" },
    price: { type: ["number", "null"], description: "Price, or null when free" },
  },
  required: ["title", "url", "price"],
};
const block: JsonSchema = {
  description: "A block of the page",
  anyOf: [
    {
      type: "object",
      description: "hero",
      properties: { type: { const: "hero", description: "kind" }, heading: str },
      required: ["type", "heading"],
    },
    {
      type: "object",
      description: "text",
      properties: {
        type: { const: "text", description: "kind" },
        body: { type: "string", contentMediaType: "text/html", description: "Body as HTML" },
      },
      required: ["type", "body"],
    },
  ],
};
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: { type: "string", description: "Title of the page" },
    site: { type: "string", description: "Name of the site" },
    works: { type: "array", description: "Works on the page", maxItems: 50, items: work },
    block,
  },
  required: ["title", "site", "works", "block"],
};

const options: CheckOptions = {
  schema,
  common: ["site"],
  platformComponents: { Buy: { props: ["id", "label"] } },
  shared: { "parts.loom": "component Header(title, lead) { h1 { =title } }" },
};

/** Completes at the `^` of `text` and returns the labels. */
const labelsAt = (text: string, extra: Partial<CheckOptions> = {}): string[] => {
  const offset = text.indexOf("^");
  const source = text.slice(0, offset) + text.slice(offset + 1);
  return completeTemplate(source, offset, { ...options, ...extra }).map((item) => item.label);
};

const itemsAt = (text: string) => {
  const offset = text.indexOf("^");
  return completeTemplate(text.slice(0, offset) + text.slice(offset + 1), offset, options);
};

describe("completeTemplate", () => {
  test("suggests the fields of the data after =", () => {
    expect(labelsAt("p { =^ }")).toEqual(["title", "site", "works", "block"]);
    expect(labelsAt("p { =ti^ }")).toEqual(["title"]);
  });

  test("a suggestion carries the type and the description of the field", () => {
    expect(itemsAt("p { =wo^ }")).toEqual([
      {
        label: "works",
        kind: "value",
        detail: "list of object (up to 50)",
        documentation: "Works on the page",
      },
    ]);
  });

  test("suggests the properties of an item after a dot", () => {
    expect(labelsAt("each w in works { p { =w.^ } }")).toEqual(["title", "url", "price"]);
    expect(labelsAt("each w in works { a(href=w.u^) { } }")).toEqual(["url"]);
  });

  test("suggests the item, loop, and let names that are in scope", () => {
    const labels = labelsAt('let greeting = "hi"\neach w in works { p { =^ } }');
    expect(labels).toEqual(["title", "site", "works", "block", "greeting", "w", "loop"]);
    expect(labelsAt("each w in works { p { =loop.^ } }")).toEqual([
      "index",
      "index0",
      "first",
      "last",
      "length",
    ]);
  });

  test("works while the template does not parse yet", () => {
    expect(labelsAt("ul {\n  each w in works {\n    li { =w.t^")).toEqual(["title"]);
    expect(labelsAt("each w in ^")).toEqual(["title", "site", "works", "block"]);
    expect(labelsAt("if ^")).toEqual(["title", "site", "works", "block"]);
  });

  test("suggests values in conditions, attribute conditions, and embedded values", () => {
    expect(labelsAt("if title and s^ { }")).toEqual(["site"]);
    expect(labelsAt('p(class="x" if t^) { }')).toEqual(["title"]);
    expect(labelsAt('p(id="p-{ti^}") { }')).toEqual(["title"]);
    expect(labelsAt('p { "Hello {s^}" }')).toEqual(["site"]);
    expect(labelsAt("p(title=(if title then s^)) { }")).toEqual(["site"]);
    expect(labelsAt("p { =title ?? s^ }")).toEqual(["site"]);
  });

  test("replaces the whole name when the cursor is inside it", () => {
    expect(labelsAt("p { =ti^tle }")).toEqual(["title"]);
  });

  test("suggests the properties of the variants that remain after a condition", () => {
    expect(labelsAt("p { =block.^ }")).toEqual(["type", "heading", "body"]);
    expect(labelsAt('if block.type == "text" { p { =block.^ } }')).toEqual(["type", "body"]);
  });

  test("a component body sees its props, the common values, and its content", () => {
    expect(labelsAt("component Card(work) { p { =^ } }\neach w in works { Card(work=w) }")).toEqual(
      ["site", "slot", "work"],
    );
    expect(
      labelsAt("component Card(work) { p { =work.^ } }\neach w in works { Card(work=w) }"),
    ).toEqual(["title", "url", "price"]);
  });

  test("suggests filters after a pipe", () => {
    expect(labelsAt("p { =title | up^ }")).toEqual(["upcase"]);
    expect(itemsAt("p { =title | tru^ }")).toEqual([
      { label: "truncate", kind: "filter", detail: "truncate(length)" },
    ]);
    const filters = { shout: { input: ["string" as const], args: [], output: str } };
    expect(labelsAt("p { =title | sh^ }", { filters })).toEqual(["shout"]);
    expect(labelsAt("if title || s^ { }")).not.toContain("size");
  });

  test("suggests blocks, elements, and components where a node starts", () => {
    expect(labelsAt("^")).toContain("each");
    expect(labelsAt("sec^")).toEqual(["section"]);
    expect(labelsAt("div {\n  H^\n}")).toEqual(["Header"]);
    expect(labelsAt("sc^")).toEqual([]);
    expect(itemsAt("Bu^")).toEqual([
      { label: "Buy", kind: "component", detail: "Buy(id= label=)" },
    ]);
  });

  test("suggests the structure nodes of the data form", () => {
    expect(labelsAt("ob^", { format: "json" })).toEqual(["object"]);
    expect(labelsAt("di^", { format: "json" })).toEqual([]);
  });

  test("suggests the props of a component that are not written yet", () => {
    expect(labelsAt("Header(^)")).toEqual(["title", "lead"]);
    expect(labelsAt("Header(title=title ^)")).toEqual(["lead"]);
    expect(labelsAt("Buy(l^)")).toEqual(["label"]);
    expect(labelsAt("component Own(a, b) { }\nOwn(^)")).toEqual(["a", "b"]);
    expect(labelsAt("Header(title=^)")).toEqual(["title", "site", "works", "block"]);
  });

  test("suggests nothing for the attributes of an element, in strings, and in comments", () => {
    expect(labelsAt("a(hr^) { }")).toEqual([]);
    expect(labelsAt('p { "ti^" }')).toEqual([]);
    expect(labelsAt("// ti^")).toEqual([]);
    expect(labelsAt('p { "{title ?? "ti^"}" }')).toEqual([]);
  });

  test("suggests nothing for an unknown format", () => {
    expect(labelsAt("p { =^ }", { format: "nope" })).toEqual([]);
    expect(labelsAt("^", { format: "nope" })).toEqual([]);
  });
});

describe("hoverTemplate", () => {
  const hoverAt = (text: string) => {
    const offset = text.indexOf("^");
    return hoverTemplate(text.slice(0, offset) + text.slice(offset + 1), offset, options);
  };

  test("returns the type and description of a field", () => {
    expect(hoverAt("h1 { =ti^tle }")).toEqual({
      name: "title",
      type: "string",
      description: "Title of the page",
      start: 6,
      end: 11,
    });
  });

  test("returns the segment under the position of a longer reference", () => {
    const source = "each w in works { a(href=w.u^rl) { =w.price ?? 0 } }";
    expect(hoverAt(source)).toMatchObject({ name: "w.url", type: "string (URL)" });
    expect(hoverAt("each w in works { p { =^w.price ?? 0 } }")).toMatchObject({
      name: "w",
      type: "object",
      description: "A work in the catalog",
    });
    expect(hoverAt("each w in works { p { =w.pri^ce ?? 0 } }")).toMatchObject({
      name: "w.price",
      type: "number or null",
    });
  });

  test("returns nothing outside a reference", () => {
    expect(hoverAt("h1^ { =title }")).toBeUndefined();
    expect(hoverAt('h1 { "ti^tle" }')).toBeUndefined();
    expect(hoverAt("h1 { =mis^sing }")).toBeUndefined();
  });

  test("works on a reference inside a string and a component", () => {
    expect(hoverAt('p(id="p-{ti^tle}") { }')).toMatchObject({ name: "title" });
    expect(hoverAt("component C(x) { p { =^x } }\nC(x=title)")).toMatchObject({
      name: "x",
      type: "string",
    });
  });
});

describe("typeLabel", () => {
  test.each([
    [str, "string"],
    [{ type: "string", contentMediaType: "text/html", description: "d" }, "string (HTML)"],
    [{ type: "string", format: "date", description: "d" }, "string (date)"],
    [{ type: ["string", "null"], format: "uri", description: "d" }, "string (URL) or null"],
    [{ type: "array", items: str, maxItems: 3, description: "d" }, "list of string (up to 3)"],
    [{ type: "array", description: "d" }, "list of values"],
    [{ type: "boolean", description: "d" }, "boolean"],
    [{ type: "null", description: "d" }, "null"],
  ] satisfies [JsonSchema, string][])("%j", (value, label) => {
    expect(typeLabel(value)).toBe(label);
  });

  test("completeTemplate handles long identifier prefixes linearly without ReDoS and supports if (", () => {
    const hostile = `${"a".repeat(50_000)}!(`;
    const start = performance.now();
    expect(completeTemplate(hostile, hostile.length, { schema })).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2_000);
    const inIfParen = completeTemplate("if (ti) { }", 6, { schema }).map((c) => c.label);
    expect(inIfParen).toContain("title");
  });

  test("hoverTemplate omits sentinel description in schemaless mode", () => {
    const hover = hoverTemplate("h1 { =title }", 8, {});
    expect(hover).toMatchObject({ name: "title", type: "unknown", description: undefined });
  });

  test("completeTemplate ignores raw strings and embedded strings when tracking written component props", () => {
    const src = 'component Card(a, b, c) { p { =a } }\nCard(a="""x\\""" b="{ title ?? "c=1" }" ';
    const labels = completeTemplate(src, src.length, { schema }).map((c) => c.label);
    expect(labels).toEqual(["c"]);
  });
});
