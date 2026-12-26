import { describe, expect, test } from "vite-plus/test";
import {
  RenderLimitError,
  checkTemplate,
  compileTemplate,
  render,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    price: { type: ["number", "null"], description: "price" },
    open: { type: "boolean", description: "open" },
    work: {
      type: "object",
      description: "work",
      properties: {
        name: str,
        tags: { type: "array", description: "tags", maxItems: 3, items: str },
        cover: {
          description: "cover",
          anyOf: [
            { type: "null" },
            { type: "object", properties: { src: str }, required: ["src"] },
          ],
        },
      },
      required: ["name", "tags", "cover"],
    },
    sections: {
      type: "array",
      description: "sections",
      maxItems: 4,
      items: {
        description: "section",
        anyOf: [
          {
            type: "object",
            properties: { kind: { const: "a", description: "kind" }, x: str },
            required: ["kind"],
          },
          {
            type: "object",
            properties: { kind: { const: "b", description: "kind" }, y: str },
            required: ["kind"],
          },
        ],
      },
    },
    tree: { $ref: "#/$defs/node" },
  },
  required: ["title", "price", "open", "work", "sections", "tree"],
  $defs: {
    node: {
      type: "object",
      description: "node",
      properties: {
        name: str,
        children: {
          type: "array",
          description: "children",
          maxItems: 2,
          items: { $ref: "#/$defs/node" },
        },
      },
      required: ["name", "children"],
    },
  },
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "T",
  price: 12.5,
  open: true,
  work: { name: "W", tags: ["a", "b"], cover: { src: "/c.png" }, secret: "hidden" },
  sections: [],
  tree: { name: "root", children: [] },
  ...overrides,
});

const off = { security: false } as const;

const diagnosticsOf = (source: string, extra: Partial<CheckOptions> = {}) =>
  checkTemplate(source, { schema, ...extra }).diagnostics;

const codesOf = (source: string, extra: Partial<CheckOptions> = {}) =>
  diagnosticsOf(source, extra).map((d) => d.code);

const renderOf = (
  source: string,
  data: unknown = makeData(),
  extra: Partial<CheckOptions> = {},
  maxOutput?: number,
) => {
  const result = compileTemplate(source, { schema, ...extra });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  return render(result.program, data, { maxOutput });
};

describe("a value written as JSON", () => {
  test("a string, a number, a boolean, and null", () => {
    expect(renderOf("p(data-a=title | json data-b=price | json data-c=open | json) { }")).toBe(
      '<p data-a="&quot;T&quot;" data-b="12.5" data-c="true"></p>',
    );
    expect(renderOf("p(data-b=price | json) { }", makeData({ price: null }))).toBe(
      '<p data-b="null"></p>',
    );
  });

  test("an object is written by its declared fields, in their order", () => {
    expect(renderOf("p(data-work=work | json) { }")).toBe(
      '<p data-work="{&quot;name&quot;:&quot;W&quot;,&quot;tags&quot;:[&quot;a&quot;,&quot;b&quot;],&quot;cover&quot;:{&quot;src&quot;:&quot;/c.png&quot;}}"></p>',
    );
  });

  test("a field the definition does not declare is never written", () => {
    expect(renderOf("p(data-work=work | json) { }")).not.toContain("hidden");
  });

  test("a field that is not set is left out and a null field is null", () => {
    const data = makeData({ work: { tags: [], cover: null } });
    expect(renderOf("p { =work | json }", data)).toBe('<p>{"tags":[],"cover":null}</p>');
  });

  test("a value of another type than its definition is null", () => {
    const data = makeData({ work: { name: { a: 1 }, tags: "x", cover: [] } });
    expect(renderOf("p { =work | json }", data)).toBe(
      '<p>{"name":null,"tags":null,"cover":null}</p>',
    );
  });

  test("a value built with let", () => {
    const source = `let item = object { "@type": "Book" "name": =work.name "tags": =work.tags }
p { =item | json }`;
    expect(renderOf(source)).toBe('<p>{"@type":"Book","name":"W","tags":["a","b"]}</p>');
  });

  test("a list of a filter", () => {
    expect(renderOf("p { =work.tags | take(1) | json }")).toBe('<p>["a"]</p>');
  });
});

describe("JSON in a script element", () => {
  test("is written without HTML escaping", () => {
    const source = 'script(type="application/ld+json") { =work | json }';
    expect(renderOf(source, makeData(), off)).toBe(
      '<script type="application/ld+json">{"name":"W","tags":["a","b"],"cover":{"src":"/c.png"}}</script>',
    );
  });

  test("cannot end the element or start a comment", () => {
    const data = makeData({ title: "</script><script>alert(1)</script><!-- & \u2028\u2029" });
    const html = renderOf("script { =title | json }", data, off);
    expect(html).toBe(
      '<script>"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e\\u003c!-- \\u0026 \\u2028\\u2029"</script>',
    );
    const inner: unknown = JSON.parse(html.slice("<script>".length, -"</script>".length));
    expect(inner).toBe(data.title);
  });

  test("stands next to text", () => {
    const source = 'script { "const work = " =work.name | json ";" }';
    expect(renderOf(source, makeData(), off)).toBe('<script>const work = "W";</script>');
  });

  test("any other value is still refused", () => {
    expect(codesOf("script { =title }", off)).toEqual(["structure/raw-text"]);
    expect(diagnosticsOf("script { =title }", off)[0]?.message).toContain("`=item | json`");
    expect(codesOf("script { =title | json | truncate(3) }", off)).toEqual(["structure/raw-text"]);
    expect(codesOf('script { "{title | json}" }', off)).toEqual(["structure/raw-text"]);
  });

  test("style takes no value", () => {
    expect(codesOf("style { =title | json }", off)).toEqual(["structure/raw-text"]);
  });
});

describe("types json does not write", () => {
  test("an object of several kinds", () => {
    expect(codesOf("p { =sections | json }")).toEqual(["filter/type"]);
    expect(diagnosticsOf("p { =sections | json }")[0]?.message).toContain("union of object types");
  });

  test("a value that contains values of its own type", () => {
    expect(codesOf("p { =tree | json }")).toEqual(["filter/type"]);
    expect(diagnosticsOf("p { =tree | json }")[0]?.message).toContain("`let item = object {");
  });

  test("an argument", () => {
    expect(codesOf("p { =title | json(2) }")).toEqual(["filter/type"]);
  });
});

describe("limits of json", () => {
  test("the values it writes count toward the operations", () => {
    const programOf = (source: string) => {
      const result = compileTemplate(source, { schema });
      if (!result.ok) throw new Error("not compiled");
      return result.program;
    };
    const plain = programOf("p { =title }").maxOps;
    // work: itself, name, tags and 3 items, cover and src.
    expect(programOf("p { =work | json }").maxOps).toBe(plain + 8);
    expect(() =>
      render(programOf("p { =work | json }"), makeData({ work: { tags: Array(50).fill("x") } }), {
        limit: 20,
      }),
    ).toThrow(RenderLimitError);
  });

  test("the text it writes counts toward the output", () => {
    const data = makeData({ title: "x".repeat(500) });
    expect(() => renderOf("p { =title | json }", data, {}, 100)).toThrow(RenderLimitError);
  });
});
