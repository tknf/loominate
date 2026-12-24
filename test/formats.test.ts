import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  render,
  type CheckOptions,
  type JsonSchema,
  type OutputFormat,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const num: JsonSchema = { type: "number", description: "number" };
const nullableStr: JsonSchema = { type: ["string", "null"], description: "string or null" };
const itemSchema: JsonSchema = {
  type: "object",
  description: "item",
  properties: { name: str, price: num, note: nullableStr },
  required: ["name", "price", "note"],
};
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    items: { type: "array", description: "items", maxItems: 10, items: itemSchema },
    tags: { type: "array", description: "tags", maxItems: 10, items: str },
  },
  required: ["title", "items", "tags"],
};
const data = {
  title: 'Say "hi"\nnow',
  items: [
    { name: "a,b", price: 1.5, note: null },
    { name: "c", price: 2, note: "x" },
  ],
  tags: ["t1", "t2"],
};

const optionsFor = (format: string, extra: Partial<CheckOptions> = {}): CheckOptions => ({
  schema,
  common: [],
  platformComponents: {},
  requiredComponents: [],
  format,
  ...extra,
});

const codesOf = (source: string, format: string, extra: Partial<CheckOptions> = {}): string[] =>
  checkTemplate(source, optionsFor(format, extra)).diagnostics.map((d) => d.code);

const renderWith = (
  source: string,
  format: string,
  extra: Partial<CheckOptions> = {},
  formats?: Readonly<Record<string, OutputFormat>>,
): string => {
  const result = compileTemplate(source, optionsFor(format, { ...extra, formats }));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data, { platform: {}, limit: 100_000, formats });
};

describe("JSON", () => {
  test("outputs objects, arrays, and escaped values", () => {
    const source = `object {
      "title": =title
      "items": array {
        each item in items {
          object {
            "name": =item.name
            "price": =item.price
            "note": =item.note
          }
        }
      }
      "tags": array { each tag in tags { =tag } "end" }
      "empty": object { }
    }`;
    const output = renderWith(source, "json");
    expect(JSON.parse(output)).toEqual({
      title: data.title,
      items: [
        { name: "a,b", price: 1.5, note: null },
        { name: "c", price: 2, note: "x" },
      ],
      tags: ["t1", "t2", "end"],
      empty: {},
    });
  });

  test("members in an if branch get separators", () => {
    const source = `object { if title { "a": "1" } "b": "2" }`;
    expect(renderWith(source, "json")).toBe('{"a":"1","b":"2"}');
  });

  test("components output members and values", () => {
    const source = `component Pair(n) { "name": =n }
      object { Pair(n=title) "x": array { Item(v=title) } }
      component Item(v) { =v }`;
    expect(JSON.parse(renderWith(source, "json"))).toEqual({ name: data.title, x: [data.title] });
  });

  test("reports an object or array as a value", () => {
    expect(codesOf(`object { "items": =items }`, "json")).toContain("type/not-printable");
  });

  test("the root must be one object or array", () => {
    expect(codesOf(`"x"`, "json")).toContain("structure/data-root");
    expect(codesOf(`object { } array { }`, "json")).toContain("structure/data-root");
  });

  test("reports duplicate keys, except in different branches", () => {
    expect(codesOf(`object { "a": "1" "a": "2" }`, "json")).toContain("structure/duplicate-key");
    expect(codesOf(`object { if title { "a": "1" } else { "a": "2" } }`, "json")).toEqual([]);
  });

  test("reports a key a component outputs again", () => {
    const source = `component K() { "a": "1" } object { "a": "2" K() }`;
    expect(codesOf(source, "json")).toContain("structure/duplicate-key");
  });

  test("a component that is not placed is checked in the context its body implies", () => {
    expect(codesOf(`component M() { "a": "1" each t in tags { } } object { }`, "json")).toContain(
      "structure/context",
    );
    expect(codesOf(`component V(x) { =x } array { }`, "json")).toEqual([]);
  });

  test("each cannot output members", () => {
    expect(codesOf(`object { each t in tags { "k": =t } }`, "json")).toContain("structure/context");
  });

  test("elements cannot be written", () => {
    expect(codesOf(`object { "a": "1" } div { }`, "json")).toContain("syntax/item");
  });
});

describe("CSV", () => {
  test("quotes every cell and ends rows with CRLF", () => {
    const source = `row { "name" "price" "note" }
      each item in items { row { =item.name =item.price =item.note ?? "-" } }`;
    expect(renderWith(source, "csv")).toBe(
      '"name","price","note"\r\n"a,b","1.5","-"\r\n"c","2","x"\r\n',
    );
  });

  test("doubles quotes in a value", () => {
    expect(renderWith(`row { =title }`, "csv")).toBe('"Say ""hi""\nnow"\r\n');
  });

  test("every row must have the same number of cells", () => {
    expect(codesOf(`row { "a" "b" } row { "c" }`, "csv")).toContain("structure/cell-count");
    expect(codesOf(`row { if title { "a" } else { "b" "c" } }`, "csv")).toContain(
      "structure/cell-count",
    );
  });

  test("a component that places itself cannot output cells", () => {
    const source = `component Rec(t) depth 3 { "x" Rec(t=t) }
      row { "a" "b" "c" }
      row { Rec(t=title) }`;
    expect(codesOf(source, "csv")).toContain("structure/cell-count");
  });

  test("cells a component outputs count toward the row", () => {
    const source = `component Two() { "a" "b" } row { Two() } row { "c" "d" }`;
    expect(codesOf(source, "csv")).toEqual([]);
    expect(codesOf(`component Two() { "a" "b" } row { Two() } row { "c" }`, "csv")).toContain(
      "structure/cell-count",
    );
    expect(codesOf(`component R() { row { "a" } } R() component C() { "x" }`, "csv")).toEqual([]);
  });

  test("each cannot be written in a row", () => {
    expect(codesOf(`row { each t in tags { =t } }`, "csv")).toContain("structure/context");
  });
});

describe("text", () => {
  test("replaces line breaks in values with spaces", () => {
    const source = `line { "Title: " =title }
      each tag in tags { line { "- " =tag } }`;
    expect(renderWith(source, "text")).toBe('Title: Say "hi" now\n- t1\n- t2\n');
  });

  test("values must be written in a line", () => {
    expect(codesOf(`=title`, "text")).toContain("structure/context");
  });
});

describe("formats the platform registers", () => {
  const xml: OutputFormat = {
    name: "xml",
    base: "tree",
    escapeText: (v) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
    escapeAttr: (v) => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;"),
    elements: ["urlset", "url", "loc"],
  };
  const formats = { xml };

  test("a tree format keeps the case of element names and uses its escaping", () => {
    const source = `urlset { each tag in tags { url { loc { =tag "&" } } } }`;
    expect(renderWith(source, "xml", {}, formats)).toBe(
      "<urlset><url><loc>t1&amp;</loc></url><url><loc>t2&amp;</loc></url></urlset>",
    );
  });

  test("reports an element the format does not list", () => {
    expect(codesOf(`urlset { div { } }`, "xml", { formats })).toContain(
      "structure/unknown-element",
    );
  });

  test("applies the rules of the format", () => {
    const strict: OutputFormat = {
      ...xml,
      rules: (nodes) =>
        nodes.length > 1
          ? [{ code: "xml/root", message: "one root", loc: { line: 1, column: 1 } }]
          : [],
    };
    expect(codesOf(`url { } url { }`, "xml", { formats: { xml: strict } })).toContain("xml/root");
  });

  test("compile and render throw for an unknown format", async () => {
    const { compile, UnknownFormatError, parse } = await import("../src/index.ts");
    const nodes = parse("p { }").nodes;
    expect(() => compile(nodes, optionsFor("yaml"))).toThrow(UnknownFormatError);
    const program = compile(nodes, optionsFor("html"));
    expect(() => render({ ...program, format: "yaml" }, {}, { platform: {}, limit: 10 })).toThrow(
      UnknownFormatError,
    );
  });

  test("reports an unknown format before parsing", () => {
    expect(codesOf(`p { }`, "yaml")).toEqual(["format/unknown"]);
    expect(codesOf(`object { "a": "1" }`, "yaml")).toEqual(["format/unknown"]);
  });

  test("a platform format cannot replace a built-in format", () => {
    const html: OutputFormat = { ...xml, name: "html" };
    expect(codesOf(`p { }`, "html", { formats: { html } })).toContain("format/builtin-name");
    expect(codesOf(`script { }`, "html", { formats: { html } })).toContain(
      "security/forbidden-element",
    );
  });

  test("a platform format registered under another key cannot take a built-in name", () => {
    const html: OutputFormat = { ...xml, name: "html" };
    expect(codesOf(`url { }`, "custom", { formats: { custom: html } })).toContain(
      "format/builtin-name",
    );
  });

  test("an attribute written with an empty value keeps the value", () => {
    expect(renderWith(`url(lang="") { }`, "xml", {}, formats)).toBe('<url lang=""></url>');
    expect(renderWith(`url(lang) { }`, "xml", {}, formats)).toBe('<url lang=""></url>');
  });

  test("platform components are placed only in tree formats", () => {
    const platformComponents = { Widget: { props: [] } };
    expect(codesOf(`row { Widget() }`, "csv", { platformComponents })).toContain(
      "component/platform-form",
    );
  });
});
