import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  DEFAULT_LIMITS,
  render,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

/**
 * Conformance tests: each test states a rule of `docs/design.md` and checks it through the public
 * API. The section names follow the document.
 */
const str = (description = "s"): JsonSchema => ({ type: "string", description });
const num: JsonSchema = { type: "number", description: "n" };
const uri: JsonSchema = { type: "string", format: "uri", description: "u" };
const nullable = (schema: JsonSchema): JsonSchema => ({
  ...schema,
  type: [String(schema.type), "null"],
});
const object = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "object",
  description: "o",
  properties,
  required: Object.keys(properties),
});
const list = (items: JsonSchema, maxItems = 10): JsonSchema => ({
  type: "array",
  description: "l",
  maxItems,
  items,
});

const optionsOf = (schema: JsonSchema, extra: Partial<CheckOptions> = {}): CheckOptions => ({
  schema,
  common: [],
  platformComponents: {},
  requiredComponents: [],
  ...extra,
});
const codes = (source: string, schema: JsonSchema, extra: Partial<CheckOptions> = {}) =>
  checkTemplate(source, optionsOf(schema, extra)).diagnostics.map((d) => d.code);
const output = (
  source: string,
  schema: JsonSchema,
  data: unknown,
  extra: Partial<CheckOptions> = {},
  platform: Record<string, (props: Readonly<Record<string, unknown>>) => string> = {},
): string => {
  const result = compileTemplate(source, optionsOf(schema, extra));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data, { platform, limit: result.program.maxOps });
};

describe("Syntax", () => {
  const works = object({
    works: list(
      object({
        url: uri,
        cover: nullable(object({ src: uri, alt: str() })),
        title: str(),
        id: str(),
      }),
    ),
  });

  test("the example of the document renders", () => {
    const source = `ul.works {
  each work in works {
    li {
      a(href=work.url) {
        if work.cover {
          img(src=work.cover.src alt=work.cover.alt)
        }
        h2 { =work.title }
      }
      PurchaseForm(work=work.id)
    }
  }
}`;
    const data = {
      works: [
        { url: "/a", cover: { src: "/a.png", alt: "A" }, title: "A & B", id: "1" },
        { url: "/b", cover: null, title: "C", id: "2" },
      ],
    };
    const html = output(
      source,
      works,
      data,
      { platformComponents: { PurchaseForm: { props: ["work"] } } },
      { PurchaseForm: (props) => `<form data-id="${String(props["work"])}"></form>` },
    );
    expect(html).toBe(
      '<ul class="works"><li><a href="/a"><img src="/a.png" alt="A"><h2>A &amp; B</h2></a><form data-id="1"></form></li>' +
        '<li><a href="/b"><h2>C</h2></a><form data-id="2"></form></li></ul>',
    );
  });

  test("an element without a name is a div", () => {
    expect(output('.box { "x" }', object({}), {})).toBe('<div class="box">x</div>');
  });

  test("the else of each runs when the list is empty", () => {
    const schema = object({ tags: list(str()) });
    expect(output('each t in tags { =t } else { "none" }', schema, { tags: [] })).toBe("none");
  });

  test("a literal integer range iterates over each integer", () => {
    expect(output("each n in 1..3 { =n }", object({}), {})).toBe("123");
  });

  test("a self-recursive component needs a depth limit", () => {
    const schema = object({ s: str() });
    expect(codes("component R(x) { =x R(x=x) } R(x=s)", schema)).toContain("component/recursion");
    expect(output("component R(x) depth 3 { =x R(x=x) } R(x=s)", schema, { s: "a" })).toBe("aaa");
  });
});

describe("Expressions", () => {
  const schema = object({ a: num, b: num, s: str(), o: nullable(str()), p: nullable(str()) });
  const data = { a: 1, b: 2, s: "x", o: null, p: "y" };

  test("comparisons and logical operators work in conditions", () => {
    const source = 'if a < b and not (s == "y") or a >= b { "yes" } else { "no" }';
    expect(output(source, schema, data)).toBe("yes");
  });

  test("ordering comparisons are only allowed between numbers", () => {
    expect(codes('if s < "z" { }', schema)).toContain("type/not-number");
  });

  test("?? returns the first non-null value from left to right", () => {
    expect(output('=o ?? p ?? "z"', schema, data)).toBe("y");
    expect(output('=o ?? "z"', schema, data)).toBe("z");
  });

  test("?? is only allowed on strings, numbers, and booleans", () => {
    const withList = object({ l: nullable(list(str())) });
    expect(codes("each x in l ?? l { }", withList).length).toBeGreaterThan(0);
  });

  test("filters apply left to right", () => {
    expect(output('="  ab  " | strip | upcase | truncate(1)', schema, data)).toBe("A…");
  });

  test("loop provides index, index0, first, last, and length", () => {
    const tags = object({ tags: list(str()) });
    const source =
      'each t in tags { =loop.index "/" =loop.index0 "/" =loop.length if loop.first { "F" } if loop.last { "L" } ";" }';
    expect(output(source, tags, { tags: ["a", "b"] })).toBe("1/0/2F;2/1/2L;");
  });

  test("loop cannot be passed as a value", () => {
    const tags = object({ tags: list(str()) });
    expect(codes("each t in tags { if loop { } }", tags)).toContain("type/loop");
  });
});

describe("Null Handling", () => {
  const schema = object({ o: nullable(str()), l: list(str()) });

  test("a nullable field needs an if guard or ??", () => {
    expect(codes("=o", schema)).toContain("type/nullable");
    expect(codes("if o { =o }", schema)).toEqual([]);
    expect(codes('=o ?? "-"', schema)).toEqual([]);
  });

  test("the result of first follows the same rule", () => {
    expect(codes("=l | first", schema)).toContain("type/nullable");
    expect(codes('=l | first ?? "-"', schema)).toEqual([]);
  });

  test("the data form outputs a nullable value as null", () => {
    expect(output('object { "o": =o }', schema, { o: null, l: [] }, { format: "json" })).toBe(
      '{"o":null}',
    );
  });
});

describe("Discriminated Union Field Access", () => {
  const block: JsonSchema = {
    anyOf: [
      object({ type: { const: "hero", type: "string", description: "t" }, heading: str() }),
      object({ type: { const: "text", type: "string", description: "t" }, body: str() }),
    ],
    description: "block",
  };
  const schema = object({ blocks: list(block) });

  test("a field of some members needs a guard on the discriminator", () => {
    expect(codes("each b in blocks { =b.heading }", schema).length).toBeGreaterThan(0);
    const source = 'each b in blocks { if b.type == "hero" { =b.heading } else { =b.type } }';
    expect(codes(source, schema)).toEqual([]);
    const data = {
      blocks: [
        { type: "hero", heading: "H" },
        { type: "text", body: "B" },
      ],
    };
    expect(output(source, schema, data)).toBe("Htext");
  });
});

describe("Component Scope", () => {
  test("a component can access only its props and common values", () => {
    const schema = object({ site: str(), page: str() });
    expect(codes("component C() { =page } C()", schema, { common: ["site"] })).toContain(
      "type/unknown-field",
    );
    expect(
      output("component C() { =site } C()", schema, { site: "S", page: "P" }, { common: ["site"] }),
    ).toBe("S");
  });
});

describe("Output Formats", () => {
  test("the JSON example of the document renders", () => {
    const schema = object({
      page: object({ title: str() }),
      works: list(object({ id: str(), title: str() })),
    });
    const source = `object {
  "title": =page.title
  "works": array { each w in works { object { "id": =w.id "title": =w.title } } }
}`;
    const data = {
      page: { title: "T" },
      works: [
        { id: "1", title: "A" },
        { id: "2", title: "B" },
      ],
    };
    expect(JSON.parse(output(source, schema, data, { format: "json" }))).toEqual({
      title: "T",
      works: [
        { id: "1", title: "A" },
        { id: "2", title: "B" },
      ],
    });
  });
});

describe("Principles", () => {
  test("3. raw output is only for the sanitized HTML type", () => {
    const schema = object({
      s: str(),
      h: { type: "string", contentMediaType: "text/html", description: "h" },
    });
    expect(output("p { =s } div { =h }", schema, { s: "<b>", h: "<b>" })).toBe(
      "<p>&lt;b&gt;</p><div><b></div>",
    );
  });

  test("3. a javascript: URL in data is replaced", () => {
    const schema = object({ u: uri });
    expect(output('a(href=u) { "x" }', schema, { u: "javascript:alert(1)" })).toBe(
      '<a href="about:invalid#loominate">x</a>',
    );
  });

  test("4. each needs a list with a maximum length", () => {
    const schema = object({ l: { type: "array", description: "l", items: str() } });
    expect(codes("each x in l { =x }", schema).length).toBeGreaterThan(0);
  });

  test("4. the default limits match the document", () => {
    expect(DEFAULT_LIMITS).toMatchObject({
      ops: 100_000,
      depth: 32,
      nodes: 2_000,
      output: 2_000_000,
    });
  });

  test("7. the same template and data always give the same output", () => {
    const schema = object({ l: list(object({ s: str() })) });
    const data = { l: [{ s: "a" }, { s: "b" }] };
    const source = "each x in l { p { =x.s } }";
    expect(output(source, schema, data)).toBe(output(source, schema, data));
  });
});
