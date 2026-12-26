import { describe, expect, test } from "vite-plus/test";
import { check, type CheckOptions } from "../src/check.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parse.ts";
import { render, RenderLimitError } from "../src/render.ts";
import { isSafeCssValue } from "../src/url.ts";
import {
  describe as describeSchema,
  extendDescribed,
  linkSchema,
  schemaStructureError,
  validateSchema,
  type JsonSchema,
} from "../src/schema.ts";

const str = (description = "string"): JsonSchema => ({ type: "string", description });
const num = (description = "number"): JsonSchema => ({ type: "number", description });
const listOf = (items: JsonSchema, maxItems = 10): JsonSchema => ({
  type: "array",
  description: "list",
  maxItems,
  items,
});
const objectOf = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "object",
  description: "object",
  properties,
  required: Object.keys(properties),
});
const schemaOf = (
  properties: Record<string, JsonSchema>,
  extra: Partial<JsonSchema> = {},
): JsonSchema => ({
  ...objectOf(properties),
  ...extra,
});

type Options = Partial<Omit<CheckOptions, "schema">> & {
  readonly messages?: Record<string, string>;
};

const setup = (source: string, schema: JsonSchema, options: Options = {}) => {
  const parsed = parse(source);
  const checkOptions: CheckOptions = {
    schema,
    common: [],
    platformComponents: {},
    requiredComponents: [],
    ...options,
    messageKeys: options.messages === undefined ? undefined : Object.keys(options.messages),
  };
  const codes = [...parsed.diagnostics, ...check(parsed.nodes, checkOptions)].map((d) => d.code);
  /** Only compile when there are no diagnostics, since compile expects a checked AST. */
  const program = () => {
    expect(codes).toEqual([]);
    return compile(parsed.nodes, checkOptions);
  };
  const run = (data: unknown, limit?: number): string => {
    const compiled = program();
    return render(compiled, data, {
      platform: {},
      limit: limit ?? compiled.maxOps,
      context: { timeZoneOffset: 540, messages: options.messages ?? {} },
    });
  };
  return { codes, program, run };
};

/** Verifies there are no diagnostics, then renders within the operation limit. */
const renderOk = (
  source: string,
  schema: JsonSchema,
  data: unknown,
  options: Options = {},
): string => {
  const { codes, run } = setup(source, schema, options);
  expect(codes).toEqual([]);
  return run(data);
};

describe("conditionals", () => {
  const schema = schemaOf({ rating: num() });
  const source = 'if rating >= 4 { "high" } else if rating >= 2 { "medium" } else { "low" }';

  test("branches across three or more cases with else if", () => {
    expect(renderOk(source, schema, { rating: 5 })).toBe("high");
    expect(renderOk(source, schema, { rating: 3 })).toBe("medium");
    expect(renderOk(source, schema, { rating: 1 })).toBe("low");
  });

  test("reports ordering comparison on non-numeric values", () => {
    expect(setup('if title > 3 { "x" }', schemaOf({ title: str() })).codes).toEqual([
      "type/not-number",
    ]);
  });
});

describe("missing values", () => {
  const schema = schemaOf({ price: { type: ["string", "null"], description: "price" } });

  test("outputs fallback value with ??", () => {
    expect(renderOk('p { =price ?? "free" }', schema, { price: null })).toBe("<p>free</p>");
    expect(renderOk('p { =price ?? "free" }', schema, { price: "$1" })).toBe("<p>$1</p>");
  });

  test("reports possible null when no fallback is provided", () => {
    expect(setup("p { =price }", schema).codes).toEqual(["type/nullable"]);
  });
});

describe("filters", () => {
  const schema = schemaOf({
    title: str(),
    tags: listOf(str(), 10),
    count: num(),
    published: { type: "string", format: "date-time", description: "published at" },
    works: listOf(objectOf({ title: str(), kind: str() }), 20),
  });

  test("applies string, number, and list filters", () => {
    const data = {
      title: "abcdef",
      tags: ["a", "b", "c"],
      count: 1234567,
      published: "2026-12-01T15:30:00Z",
      works: [],
    };
    expect(renderOk("=title | upcase | truncate(3)", schema, data)).toBe("ABC…");
    expect(renderOk('=tags | join(", ")', schema, data)).toBe("a, b, c");
    expect(renderOk("=tags | size", schema, data)).toBe("3");
    expect(renderOk("=count | number", schema, data)).toBe("1,234,567");
  });

  test("formats dates in the platform timezone", () => {
    const data = { title: "", tags: [], count: 0, published: "2026-12-01T15:30:00Z", works: [] };
    expect(renderOk('=published | date("YYYY-M-D HH:mm")', schema, data)).toBe("2026-12-2 00:30");
  });

  test("limits items with take and lowers maxOps", () => {
    const source = "each w in works | take(2) { li { =w.title } }";
    const data = {
      title: "",
      tags: [],
      count: 0,
      published: "2026-12-01",
      works: [1, 2, 3].map((n) => ({ title: `w${n}`, kind: "a" })),
    };
    expect(renderOk(source, schema, data)).toBe("<li>w1</li><li>w2</li>");
    const limited = setup(source, schema).program().maxOps;
    const full = setup("each w in works { li { =w.title } }", schema).program().maxOps;
    expect(limited).toBeLessThan(full);
  });

  test("filters list items with where", () => {
    const data = {
      title: "",
      tags: [],
      count: 0,
      published: "2026-12-01",
      works: [
        { title: "a", kind: "novel" },
        { title: "b", kind: "poem" },
      ],
    };
    expect(renderOk('each w in works | where("kind", "poem") { =w.title }', schema, data)).toBe(
      "b",
    );
  });

  test("outputs message text by key and reports unknown keys", () => {
    const messages = { "nav.home": "Home" };
    expect(renderOk('="nav.home" | t', schema, {}, { messages })).toBe("Home");
    expect(setup('="nav.hom" | t', schema, { messages }).codes).toEqual(["filter/unknown-message"]);
  });

  test("reports unknown filters and mismatched input types", () => {
    expect(setup("=title | upcas", schema).codes).toEqual(["filter/unknown"]);
    expect(setup("=count | upcase", schema).codes).toEqual(["filter/type"]);
  });
});

describe("loops", () => {
  const schema = schemaOf({ items: listOf(str(), 5) });

  test("reads position and first/last from loop variable", () => {
    const source = 'each x in items { =loop.index ":" =x if loop.last { "." } else { "," } }';
    expect(renderOk(source, schema, { items: ["a", "b"] })).toBe("1:a,2:b.");
  });

  test("outputs else branch when the list is empty", () => {
    expect(renderOk('each x in items { =x } else { "none" }', schema, { items: [] })).toBe("none");
  });

  test("outputs rating stars with a literal range", () => {
    const stars = schemaOf({ rating: num() });
    const source = 'each i in 1..5 { if i <= rating { "*" } else { "-" } }';
    expect(renderOk(source, stars, { rating: 3 })).toBe("***--");
  });

  test("reports loop referenced outside each", () => {
    expect(setup("=loop.index", schema).codes).toEqual(["type/unknown-field"]);
  });
});

describe("recursion", () => {
  const schema: JsonSchema = schemaOf(
    { categories: listOf({ $ref: "#/$defs/category" }, 5) },
    {
      $defs: {
        category: objectOf({ name: str(), children: listOf({ $ref: "#/$defs/category" }, 5) }),
      },
    },
  );
  const tree = (depth: number) => `
    component Tree(node) depth ${depth} {
      li {
        =node.name
        if node.children { ul { each child in node.children { Tree(node=child) } } }
      }
    }
    ul { each c in categories { Tree(node=c) } }`;
  const data = {
    categories: [
      { name: "a", children: [{ name: "a1", children: [{ name: "a1x", children: [] }] }] },
    ],
  };

  test("outputs nested data up to the depth limit", () => {
    expect(renderOk(tree(5), schema, data)).toBe(
      "<ul><li>a<ul><li>a1<ul><li>a1x</li></ul></li></ul></li></ul>",
    );
  });

  test("omits children beyond the depth limit", () => {
    expect(renderOk(tree(2), schema, data)).toBe(
      "<ul><li>a<ul><li>a1<ul></ul></li></ul></li></ul>",
    );
  });

  test("reports recursion without a depth limit", () => {
    const source = tree(5).replace(" depth 5", "");
    expect(setup(source, schema).codes).toEqual(["component/recursion"]);
  });

  test("renders within the operation limit", () => {
    const { codes, program, run } = setup(tree(3), schema);
    expect(codes).toEqual([]);
    expect(Number.isFinite(program().maxOps)).toBe(true);
    expect(() => run(data)).not.toThrow();
    expect(() => run(data, 3)).toThrow(RenderLimitError);
  });
});

describe("discriminated blocks", () => {
  const hero = objectOf({
    type: { type: "string", const: "hero", description: "kind" },
    heading: str(),
  });
  const text = objectOf({
    type: { type: "string", const: "text", description: "kind" },
    body: str(),
  });
  const schema = schemaOf({
    blocks: listOf({ anyOf: [hero, text], description: "block" }, 10),
  });
  const data = {
    blocks: [
      { type: "hero", heading: "Welcome" },
      { type: "text", body: "Body" },
    ],
  };

  test("allows variant-specific fields after narrowing on type", () => {
    const source = `each b in blocks {
      if b.type == "hero" { h1 { =b.heading } } else if b.type == "text" { p { =b.body } }
    }`;
    expect(renderOk(source, schema, data)).toBe("<h1>Welcome</h1><p>Body</p>");
  });

  test("reports accessing variant-specific fields without narrowing", () => {
    expect(setup("each b in blocks { =b.heading }", schema).codes).toEqual(["type/variant"]);
  });
});

const html = (): JsonSchema => ({
  type: "string",
  contentMediaType: "text/html",
  description: "HTML",
});
const uri = (): JsonSchema => ({ type: "string", format: "uri", description: "URL" });
const nullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: "null" }],
  description: "nullable value",
});
const variantOf = (type: string, properties: Record<string, JsonSchema>): JsonSchema =>
  objectOf({ type: { type: "string", const: type, description: "kind" }, ...properties });
const SCRIPT = "<script>alert(1)</script>";
const ESCAPED = "&lt;script&gt;alert(1)&lt;/script&gt;";

describe("?? output", () => {
  test("escapes left and right operands according to their own types", () => {
    const schema = schemaOf({ body: nullable(html()), plain: str() });
    const source = "p { =body ?? plain }";
    expect(renderOk(source, schema, { body: null, plain: SCRIPT })).toBe(`<p>${ESCAPED}</p>`);
    expect(renderOk(source, schema, { body: "<b>x</b>", plain: "" })).toBe("<p><b>x</b></p>");
  });

  test("requires URL type on the right side in URL attributes", () => {
    const schema = schemaOf({ link: nullable(uri()), plain: str() });
    expect(setup('a(href=link ?? plain) { "x" }', schema).codes).toEqual(["type/url-required"]);
  });

  test("disallows ?? on lists and suggests branching with if", () => {
    const schema = schemaOf({ small: nullable(listOf(str(), 1)), large: listOf(str(), 50) });
    expect(setup("each x in small ?? large { =x }", schema).codes).toEqual(["type/coalesce"]);
  });

  test("uses the right type when the left is a null literal", () => {
    expect(renderOk('=null ?? "ok"', schemaOf({}), {})).toBe("ok");
  });

  test("disallows ordering comparison on nullable numbers without narrowing", () => {
    const schema = schemaOf({ rating: { type: ["number", "null"], description: "rating" } });
    expect(setup('if rating > 3 { "ok" }', schema).codes).toEqual(["type/nullable"]);
  });
});

describe("variant compilation", () => {
  test("escapes narrowed variant fields using their variant type", () => {
    const schema = schemaOf({
      blocks: listOf(
        {
          anyOf: [variantOf("rich", { body: html() }), variantOf("text", { body: str() })],
          description: "block",
        },
        5,
      ),
    });
    const source = `each b in blocks {
      if b.type == "rich" { div { =b.body } } else if b.type == "text" { p { =b.body } }
    }`;
    const data = {
      blocks: [
        { type: "text", body: SCRIPT },
        { type: "rich", body: "<b>x</b>" },
      ],
    };
    expect(renderOk(source, schema, data)).toBe(`<p>${ESCAPED}</p><div><b>x</b></div>`);
  });

  test("computes maxOps using the narrowed variant list length", () => {
    const schema = schemaOf({
      blocks: listOf(
        {
          anyOf: [
            variantOf("small", { items: listOf(str(), 1) }),
            variantOf("big", { items: listOf(str(), 20) }),
          ],
          description: "block",
        },
        1,
      ),
    });
    const source = 'each b in blocks { if b.type == "big" { each x in b.items { =x } } }';
    const data = { blocks: [{ type: "big", items: Array.from({ length: 20 }, () => "a") }] };
    expect(renderOk(source, schema, data)).toBe("a".repeat(20));
  });

  test("reports mismatched field types across remaining variants", () => {
    const schema = schemaOf({
      blocks: listOf(
        {
          anyOf: [variantOf("a", { x: str() }), variantOf("b", { x: nullable(str()) })],
          description: "block",
        },
        5,
      ),
    });
    expect(setup("each b in blocks { =b.x }", schema).codes).toEqual(["type/variant"]);
  });
});

describe("recursive compilation", () => {
  test("compiles separately for different prop type combinations", () => {
    const schema = schemaOf({ h: html(), p: str(), s: listOf(str(), 0) });
    const source = `component Box(c, list) depth 2 { p { =c } each x in list { Box(c=c, list=list) } }
      Box(c=h, list=s) Box(c=p, list=s)`;
    expect(renderOk(source, schema, { h: "<b>ok</b>", p: SCRIPT, s: [] })).toBe(
      `<p><b>ok</b></p><p>${ESCAPED}</p>`,
    );
  });

  test("computes maxOps using per-call list lengths", () => {
    const schema = schemaOf({ small: listOf(str(), 1), big: listOf(str(), 10) });
    const source = `component List(items) depth 1 { each x in items { =x } }
      List(items=small) List(items=big)`;
    const big = Array.from({ length: 10 }, () => "b");
    expect(renderOk(source, schema, { small: ["s"], big })).toBe(`s${"b".repeat(10)}`);
  });

  test("reports recursive call passing a static string of a different type", () => {
    const schema: JsonSchema = schemaOf(
      { root: { $ref: "#/$defs/node" } },
      { $defs: { node: objectOf({ name: str() }) } },
    );
    const source = 'component Tree(n) depth 2 { =n.name Tree(n="bad") } Tree(n=root)';
    expect(setup(source, schema).codes).toEqual(["component/recursive-type"]);
  });

  test("allows recursive call passing another string field of the same type", () => {
    const schema: JsonSchema = schemaOf(
      { root: { $ref: "#/$defs/node" }, prefix: str() },
      { $defs: { node: objectOf({ name: str(), children: listOf({ $ref: "#/$defs/node" }, 3) }) } },
    );
    const source = `component Tree(n, label) depth 2 {
      =label each c in n.children { Tree(n=c, label=c.name) }
    } Tree(n=root, label=prefix)`;
    expect(setup(source, schema).codes).toEqual([]);
  });

  test("requires null check inside component for nullable prop", () => {
    const schema = schemaOf({ items: listOf(str(), 3) });
    expect(setup("component C(x) { p { =x } } C(x=items | first)", schema).codes).toEqual([
      "type/nullable",
    ]);
  });
});

describe("malformed input resilience", () => {
  test("terminates when an attribute value has an unclosed quote", () => {
    expect(setup('a(href="https://example.com)', schemaOf({})).codes).toContain(
      "syntax/unclosed-string",
    );
  });

  test("accepts nullable list schema defined with anyOf", () => {
    const schema = schemaOf({ tags: nullable(listOf(str(), 3)) });
    expect(validateSchema(schema)).toEqual([]);
  });

  test("reports disallowed keywords inside anyOf members", () => {
    const member: JsonSchema = Object.assign(str(), { patternProperties: {} });
    const codes = validateSchema(schemaOf({ x: nullable(member) })).map((d) => d.code);
    expect(codes).toEqual(["schema/keyword"]);
  });

  test("reports children on platform components", () => {
    const codes = setup('Box { p { "hi" } }', schemaOf({}), {
      platformComponents: { Box: { props: [] } },
    }).codes;
    expect(codes).toEqual(["component/children"]);
  });

  test("aborts before allocating a range that exceeds the operation limit", () => {
    const source = "each i in 1..100000000 { =i }";
    expect(setup(source, schemaOf({})).codes).toEqual(["limit/ops"]);
    const { run } = setup(source, schemaOf({}), { limits: { ops: Number.POSITIVE_INFINITY } });
    expect(() => run({}, 10)).toThrow(RenderLimitError);
  });
});

describe("where values", () => {
  test("filters by number and boolean values", () => {
    const schema = schemaOf({
      works: listOf(
        objectOf({
          title: str(),
          rank: num(),
          pickup: { type: "boolean", description: "featured" },
        }),
        5,
      ),
    });
    const data = {
      works: [
        { title: "a", rank: 1, pickup: true },
        { title: "b", rank: 2, pickup: false },
      ],
    };
    expect(renderOk('each w in works | where("rank", 2) { =w.title }', schema, data)).toBe("b");
    expect(renderOk('each w in works | where("pickup", true) { =w.title }', schema, data)).toBe(
      "a",
    );
  });
});

describe("chained ??", () => {
  test("checks all operands for their output position", () => {
    const schema = schemaOf({ link: nullable(uri()), plain: nullable(str()), fallback: uri() });
    expect(setup('a(href=link ?? plain ?? fallback) { "x" }', schema).codes).toEqual([
      "type/url-required",
    ]);
  });

  test("escapes each operand according to its own type in body text", () => {
    const schema = schemaOf({ h: nullable(html()), p: nullable(str()), f: str() });
    const source = "p { =h ?? p ?? f }";
    expect(renderOk(source, schema, { h: null, p: SCRIPT, f: "ok" })).toBe(`<p>${ESCAPED}</p>`);
    expect(renderOk(source, schema, { h: "<b>x</b>", p: null, f: "ok" })).toBe("<p><b>x</b></p>");
    expect(renderOk(source, schema, { h: null, p: null, f: "ok" })).toBe("<p>ok</p>");
  });

  test("evaluates each operand once and renders within maxOps", () => {
    const schema = schemaOf({ a: listOf(str(), 10), b: listOf(str(), 10) });
    const ten = Array.from({ length: 10 }, (_, i) => `v${i}`);
    const one = schemaOf({ items: listOf(str(), 10) });
    expect(renderOk('=items | take(10) | first ?? "none"', one, { items: ten })).toBe("v0");
    const data = { a: [], b: ten };
    expect(renderOk('=a | take(10) | first ?? b | take(10) | first ?? "none"', schema, data)).toBe(
      "v0",
    );
    expect(
      renderOk('=a | take(10) | first ?? (b | take(10) | first ?? "none")', schema, data),
    ).toBe("v0");
  });

  test("does not cascade errors from earlier diagnostics", () => {
    expect(setup('each x in notList { =x ?? "a" }', schemaOf({ notList: str() })).codes).toEqual([
      "type/not-list",
    ]);
  });
});

describe("review 2 findings", () => {
  test("checks all candidates in a static srcset", () => {
    const codes = (srcset: string) => setup(`img(srcset="${srcset}" alt="a")`, schemaOf({})).codes;
    expect(codes("/local.png 1x, https://evil.example/a.png 2x")).toEqual([
      "security/external-resource",
    ]);
    expect(codes("/local.png 1x, javascript:alert(1) 2x")).toEqual(["security/javascript-url"]);
  });

  test("reports disallowed keywords in anyOf null member", () => {
    const nullMember: JsonSchema = Object.assign({ type: "null" }, { patternProperties: {} });
    const schema = schemaOf({ x: { anyOf: [str(), nullMember], description: "x" } });
    expect(validateSchema(schema).map((d) => d.code)).toEqual(["schema/keyword"]);
  });

  test("reports missing description on a definition shared between anyOf and a field", () => {
    const shared: JsonSchema = { type: "object", properties: { name: str() } };
    const schema = schemaOf({
      opt: { anyOf: [shared, { type: "null" }], description: "opt" },
      req: shared,
    });
    expect(validateSchema(schema).map((d) => d.code)).toEqual(["schema/description"]);
  });

  test("allows passing a narrowed nullable value to a recursive call", () => {
    const schema = schemaOf({ s: str(), opt: nullable(str()) });
    const source = "component C(x, n) depth 2 { =x if n != null { C(x=n, n=n) } } C(x=s, n=opt)";
    expect(setup(source, schema).codes).toEqual([]);
  });

  test("displays 'this expression' for ordering comparison on a keyless expression", () => {
    const schema = schemaOf({ a: nullable(num()), b: nullable(num()) });
    const parsed = parse('if (a ?? b) > 3 { "ok" }');
    const messages = check(parsed.nodes, {
      schema,
      common: [],
      platformComponents: {},
      requiredComponents: [],
    }).map((d) => d.message);
    expect(messages).toEqual(["this expression may be null; check it before comparing"]);
  });

  test("reports when where value type differs from the field type", () => {
    const schema = schemaOf({ works: listOf(objectOf({ title: str(), rank: num() }), 5) });
    expect(setup('each w in works | where("rank", "two") { =w.title }', schema).codes).toEqual([
      "filter/type",
    ]);
  });
});

describe("review 3 findings", () => {
  const nullableByType = (type: string): JsonSchema => ({
    type: [type, "null"],
    description: "value",
  });

  test("allows passing a type-array nullable value to a recursive call after narrowing", () => {
    const schema = schemaOf({ s: str(), opt: nullableByType("string") });
    const source = "component C(x, n) depth 2 { =x if n != null { C(x=n, n=n) } } C(x=s, n=opt)";
    expect(setup(source, schema).codes).toEqual([]);
  });

  test("treats ?? result as non-null when the last operand is narrowed", () => {
    const schema = schemaOf({ a: nullable(num()), b: nullable(num()) });
    expect(setup('if b != null { if (a ?? b) > 3 { "ok" } }', schema).codes).toEqual([]);
  });

  test("checks all-null ?? for its output position", () => {
    expect(setup("p { =null ?? null }", schemaOf({})).codes).toContain("type/nullable");
    // A null attribute value omits the attribute.
    expect(setup('a(href=null ?? null) { "x" }', schemaOf({})).codes).toEqual([]);
  });

  test("disallows mixing different types in ?? outside body text", () => {
    const schema = schemaOf({ n: nullable(num()), s: str() });
    expect(setup('if (n ?? s) > 3 { "ok" }', schema).codes).toContain("type/coalesce-kind");
    expect(renderOk('p { =n ?? "none" }', schema, { n: null, s: "" })).toBe("<p>none</p>");
  });

  test("reports a shared broken $ref once between anyOf and a field", () => {
    const missing: JsonSchema = { $ref: "#/$defs/missing" };
    const schema = schemaOf({
      opt: { anyOf: [missing, { type: "null" }], description: "opt" },
      req: missing,
    });
    const codes = validateSchema(schema).map((d) => d.code);
    expect(codes.filter((code) => code === "schema/ref")).toEqual(["schema/ref"]);
  });

  test("disallows where on list or object fields", () => {
    const schema = schemaOf({
      works: listOf(objectOf({ title: str(), tags: listOf(str(), 3) }), 5),
    });
    expect(setup('each w in works | where("tags", "a") { =w.title }', schema).codes).toEqual([
      "filter/type",
    ]);
  });
});

test("rejects javascript: URL with embedded tab in srcset", () => {
  // srcset separates URLs and descriptors with whitespace, so check every whitespace-delimited part.
  expect(
    setup('img(srcset="/a.png 1x, java\tscript:alert(1) 2x" alt="a")', schemaOf({})).codes,
  ).toEqual(["security/unsafe-url"]);
});

describe("review 4 findings", () => {
  test("detects mixed-case forbidden elements and uppercase attribute names", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    expect(codes('sCrIpT { "alert(1)" }')).toEqual(["security/forbidden-element"]);
    expect(codes('iMg(src="/a.png")')).toEqual(["a11y/img-alt"]);
    expect(codes('img(src="/a.png" ALT="description")')).toEqual([]);
    expect(renderOk('tEmPlAtE { "hi" } P { }'.replace(" P { }", ""), schemaOf({}), {})).toBe("hi");
  });

  test("detects external static URLs containing tabs, newlines, or backslashes", () => {
    const codes = (src: string) => setup(`img(src="${src}" alt="a")`, schemaOf({})).codes;
    for (const src of [
      "ht\ttps://evil.example/a.png",
      "ht\ntps://evil.example/a.png",
      "/\t/evil.example/a.png",
      // `\\` in a template string stands for one backslash.
      "\\\\\\\\evil.example/a.png",
      "https:\\\\\\\\evil.example/a.png",
    ]) {
      expect(codes(src)).toEqual(["security/external-resource"]);
    }
  });

  test("allows only http:, https:, mailto:, and relative static URLs", () => {
    expect(setup('a(href="vbscript:msgbox(1)") { "x" }', schemaOf({})).codes).toEqual([
      "security/unsafe-url",
    ]);
    expect(setup('a(href="mailto:a@example.com") { "x" }', schemaOf({})).codes).toEqual([]);
  });

  test("evaluates filter arguments passed to components once at the call site", () => {
    const items = listOf(objectOf({ name: str() }), 10);
    const schema = schemaOf({ items, tags: listOf(str(), 10) });
    const data = {
      items: Array.from({ length: 10 }, (_, i) => ({ name: `n${i}` })),
      tags: Array.from({ length: 10 }, (_, i) => `t${i}`),
    };
    expect(
      renderOk(
        "component C(item) { if item != null { =item.name =item.name } } C(item=items | first)",
        schema,
        data,
      ),
    ).toBe("n0n0");
    expect(
      renderOk('component C(s) { each x in items { =s } } C(s=tags | join(","))', schema, data, {
        common: ["items"],
      }),
    ).toBe(Array.from({ length: 10 }, () => data.tags.join(",")).join(""));
    expect(
      renderOk("component C(xs) { each x in xs { =x.name } } C(xs=items | take(10))", schema, data),
    ).toBe(data.items.map((i) => i.name).join(""));
  });

  test("requires maxItems to be a non-negative integer", () => {
    for (const maxItems of [-1, 0.5, Number.NaN]) {
      const codes = validateSchema(schemaOf({ items: listOf(str(), maxItems) })).map((d) => d.code);
      expect(codes).toEqual(["schema/max-items"]);
    }
  });

  test("terminates when resolving schemas with pure $ref cycles", () => {
    const schema: JsonSchema = schemaOf(
      { x: { $ref: "#/$defs/a" } },
      { $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } },
    );
    expect(() => setup("p { }", schema)).not.toThrow();
  });

  test("reports duplicate props on component placement", () => {
    const schema = schemaOf({ x: str(), y: str() });
    expect(setup("component C(a) { =a } C(a=x a=y)", schema).codes).toEqual([
      "structure/duplicate-attribute",
    ]);
  });

  test("disallows where on fields with different types across variants", () => {
    const schema = schemaOf({
      works: listOf(
        {
          anyOf: [
            variantOf("a", { flag: { type: "boolean", description: "flag" } }),
            variantOf("b", { flag: str() }),
          ],
          description: "work",
        },
        5,
      ),
    });
    expect(setup('each w in works | where("flag", true) { =w.type }', schema).codes).toEqual([
      "filter/type",
    ]);
  });

  test("t does not treat prototype keys as messages", () => {
    expect(renderOk('="toString" | t', schemaOf({}), {})).toBe("toString");
  });

  test("parses long integer ranges and reports unsafe integers", () => {
    expect(
      setup("each i in 100000000000000000000..100000000000000000005 { =i }", schemaOf({})).codes,
    ).toContain("syntax/range");
  });

  test("allows list filters on type-array nullable lists after narrowing", () => {
    const schema = schemaOf({
      items: { type: ["array", "null"], maxItems: 5, items: str(), description: "list" },
    });
    expect(
      renderOk("if items != null { each x in items | take(2) { =x } }", schema, {
        items: ["a", "b", "c"],
      }),
    ).toBe("ab");
  });

  test("applies facts from the left side of and to the right side", () => {
    const schema = schemaOf({
      b: nullable({
        anyOf: [variantOf("a", { h: str() }), variantOf("b", { k: str() })],
        description: "block",
      }),
    });
    expect(setup('if b != null and b.type == "a" { =b.h }', schema).codes).toEqual([]);
  });

  test("treats ?? with a non-null left and null right as non-null", () => {
    expect(setup("=s ?? null", schemaOf({ s: str() })).codes).toEqual([]);
  });
});

describe("review 5 findings", () => {
  test("counts iterations for each blocks with empty bodies", () => {
    const empty = setup("each i in 1..100000 { }", schemaOf({}));
    expect(empty.codes).toEqual(["limit/ops"]);
    const schema = schemaOf({ items: listOf(str(), 1) });
    const { program, run } = setup("each a in items { }", schema);
    expect(program().maxOps).toBeGreaterThanOrEqual(2);
    // Data exceeding schema maxItems is aborted by the operation limit.
    const items = Array.from({ length: 50_000 }, () => "a");
    expect(() => run({ items })).toThrow(RenderLimitError);
  });

  test("scales checking and compilation linearly for nested component placements", () => {
    const definitions = ["component C0(x) { =x =x }"];
    for (let i = 1; i <= 30; i++) {
      definitions.push(`component C${i}(x) { C${i - 1}(x=x) C${i - 1}(x=x) }`);
    }
    const source = `${definitions.join("\n")}\nC30(x=s)`;
    const { codes } = setup(source, schemaOf({ s: str() }));
    expect(codes).toEqual(["limit/ops"]);
    const small = `${definitions.slice(0, 4).join("\n")}\nC3(x=s)`;
    expect(renderOk(small, schemaOf({ s: str() }), { s: "a" })).toBe("a".repeat(16));
  });

  test("rejects external static URLs without double slashes", () => {
    const codes = (attrs: string) => setup(`img(${attrs} alt="a")`, schemaOf({})).codes;
    for (const attrs of [
      'src="http:/evil.example/a.png"',
      'src="http:\\\\evil.example/a.png"',
      'src="http:evil.example/a.png"',
      'srcset="http:/evil.example/a.png 1x"',
    ]) {
      expect(codes(attrs)).toEqual(["security/external-resource"]);
    }
  });

  test("rejects external URLs in SVG href, background, and ping attributes", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    for (const source of [
      'svg { image(href="https://evil.example/a.png") }',
      'svg { use(href="https://evil.example/a.svg#x") }',
      'svg { filter { feImage(href="https://evil.example/a.png") } }',
      'table(background="https://evil.example/bg.png") { "hi" }',
      'a(href="/" ping="https://evil.example/track") { "hi" }',
    ]) {
      expect(codes(source)).toEqual(["security/external-resource"]);
    }
    expect(codes('a(href="/" ping="javascript:alert(1)") { "hi" }')).toEqual([
      "security/javascript-url",
    ]);
    expect(codes('a(href="https://example.com/") { "link" }')).toEqual([]);
    expect(codes('svg { use(href="#icon") }')).toEqual([]);
  });

  test("disallows SVG animations from targeting URL attributes", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    expect(codes('svg { a { set(attributeName="href" to="javascript:alert(1)") } }')).toEqual([
      "security/forbidden-attribute",
    ]);
    expect(codes('svg { rect { animate(attributeName="width" values="1;2") } }')).toEqual([]);
  });

  test("checks all candidate URLs in dynamic srcset", () => {
    const schema = schemaOf({ u: { type: "string", format: "uri", description: "image" } });
    const html = (u: string) => renderOk('img(srcset=u alt="a")', schema, { u });
    expect(html("/a.png 1x, javascript:alert(1) 2x")).toBe(
      '<img srcset="about:invalid#loominate" alt="a">',
    );
    expect(html("/a.png 1x, /b.png 2x")).toBe('<img srcset="/a.png 1x, /b.png 2x" alt="a">');
  });

  test("does not treat prototype keys as filter, field, or definition names", () => {
    const schema = schemaOf({ s: str(), obj: objectOf({ name: str() }) });
    expect(setup("=s | toString", schema).codes).toEqual(["filter/unknown"]);
    expect(setup("=s | constructor", schema).codes).toEqual(["filter/unknown"]);
    expect(setup("=obj.toString", schema).codes).toEqual(["type/unknown-field"]);
    const ref = schemaOf({ x: { $ref: "#/$defs/toString" } });
    expect(validateSchema(linkSchema(ref)).map((d) => d.code)).toEqual(["schema/ref"]);
    const works = schemaOf({ works: listOf(objectOf({ title: str() }), 5) });
    expect(setup('each w in works | where("toString", "x") { =w.title }', works).codes).toEqual([
      "filter/type",
    ]);
  });

  test("rejects templates exceeding nesting depth or node count limits", () => {
    const deep = `${"div { ".repeat(33)}${"} ".repeat(33)}`;
    expect(setup(deep, schemaOf({})).codes).toEqual(["limit/depth"]);
    const ok = `${"div { ".repeat(32)}${"} ".repeat(32)}`;
    expect(setup(ok, schemaOf({})).codes).toEqual([]);
    expect(setup("p { } ".repeat(2001), schemaOf({})).codes).toEqual(["limit/nodes"]);
    expect(setup("p { } ".repeat(2000), schemaOf({})).codes).toEqual([]);
  });

  test("aborts rendering when output length exceeds the limit", () => {
    const schema = schemaOf({ items: listOf(str(), 3), big: str() });
    const { run } = setup("each x in items { =big }", schema);
    const big = "A".repeat(1_000_000);
    expect(() => run({ items: ["1", "2", "3"], big })).toThrow(RenderLimitError);
    expect(run({ items: ["1", "2"], big })).toHaveLength(2_000_000);
  });

  test("reports duplicate or invalid prop names in component definitions", () => {
    const schema = schemaOf({ s: str() });
    expect(setup("component C(a, a) { =a } C(a=s)", schema).codes).toEqual([
      "component/duplicate-prop",
    ]);
    expect(setup('component C(a b) { "ok" } C(a="x")', schema).codes).toContain("syntax/component");
    const props = Array.from({ length: 50 }, (_, i) => `p${i}`);
    const long = `component C(${props.join(", ")}) { =p0 } C(${props.map((p) => `${p}=s`).join(" ")})`;
    expect(setup(long, schema).codes).toEqual([]);
  });

  test("reports attributes on template elements", () => {
    expect(setup('template(id="x") { "hi" }', schemaOf({})).codes).toEqual([
      "structure/template-attribute",
    ]);
  });

  test("validates unreferenced $defs entries", () => {
    const schema = schemaOf(
      { x: str() },
      { $defs: { bad: Object.assign(str(), { patternProperties: {} }) } },
    );
    expect(validateSchema(linkSchema(schema)).map((d) => d.code)).toEqual(["schema/keyword"]);
  });
});

describe("review 6 findings", () => {
  const toList = {
    input: ["string"],
    args: [],
    output: { type: "array", maxItems: 5, items: str(), description: "list" },
  } as const;
  const toHtml = {
    input: ["string"],
    args: [],
    output: { type: "string", contentMediaType: "text/html", description: "HTML" },
  } as const;
  /** Checks, compiles, and renders with registered platform filters. */
  const withFilters = (source: string, schema: JsonSchema, data: unknown) => {
    const options: CheckOptions = {
      schema,
      common: [],
      platformComponents: {},
      requiredComponents: [],
      filters: { toList, toHtml },
    };
    const parsed = parse(source);
    const codes = check(parsed.nodes, options).map((d) => d.code);
    if (codes.length > 0) return { codes, html: undefined };
    const program = compile(parsed.nodes, options);
    const html = render(program, data, {
      platform: {},
      limit: program.maxOps,
      filters: {
        toList: () => Array.from({ length: 200_000 }, () => "x"),
        toHtml: () => "<b>ok</b>",
      },
    });
    return { codes, html };
  };

  test("scales linearly when passing list filter results to nested components", () => {
    for (const filter of ["reverse", "take(1)", "skip(0)"]) {
      const definitions = ["component C0(xs) { each x in xs { =x } }"];
      for (let i = 1; i <= 30; i++) {
        definitions.push(
          `component C${i}(xs) { C${i - 1}(xs=xs | ${filter}) C${i - 1}(xs=xs | ${filter}) }`,
        );
      }
      const source = `${definitions.join("\n")}\nC30(xs=items)`;
      expect(setup(source, schemaOf({ items: listOf(str(), 1) })).codes).toEqual(["limit/ops"]);
    }
    const small = [
      "component C0(xs) { each x in xs { =x } }",
      "component C1(xs) { C0(xs=xs | reverse) C0(xs=xs | reverse) }",
      "C1(xs=items)",
    ].join("\n");
    const { program } = setup(small, schemaOf({ items: listOf(str(), 2) }));
    expect(program().components).toHaveLength(2);
  });

  test("computes maxOps for nested loops inside a list with maxItems 0", () => {
    const schema = schemaOf({ empty: listOf(str(), 0) });
    const { codes, html } = withFilters(
      'each z in empty { each x in "hi" | toList { =x } }',
      schema,
      {
        empty: [],
      },
    );
    expect(codes).toEqual([]);
    expect(html).toBe("");
    expect(() =>
      withFilters('each z in empty { each x in "hi" | toList { =x } }', schema, {
        empty: ["trigger"],
      }),
    ).toThrow(RenderLimitError);
  });

  test("checker also reports schema validation errors", () => {
    const schema = schemaOf({ unbounded: { type: "array", items: str(), description: "list" } });
    expect(setup("each x in unbounded { =x }", schema).codes).toContain("schema/max-items");
  });

  test("SVG attribute url() allows only same-document #id references", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    for (const source of [
      'svg { rect(fill="url(https://evil.example/g.svg#g)") }',
      "svg { rect(filter=\"URL('//evil.example/f.svg#f')\") }",
      'svg { path(marker-start="url(https://evil.example/m.svg#m)") }',
      'svg { rect(cursor="url(https://evil.example/c.cur), auto") }',
      'svg { rect(fill="\\\\75rl(https://evil.example/g)") }',
      'svg { rect { animate(attributeName="fill" values="url(https://evil.example/g.svg#g)") } }',
    ]) {
      expect(codes(source)).toEqual(["security/external-resource"]);
    }
    expect(codes('svg { rect(fill="url(#g)" stroke="red") }')).toEqual([]);
  });

  test("disallows SVG animations from targeting forbidden attributes", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    for (const target of ["style", "STYLE", "onmouseover", "srcdoc"]) {
      expect(codes(`svg { a { set(attributeName="${target}" to="x") } }`)).toEqual([
        "security/forbidden-attribute",
      ]);
    }
  });

  test("applies filters to literals and static string props using the same type as the checker", () => {
    const schema = schemaOf({});
    expect(withFilters('="hi" | toHtml', schema, {}).html).toBe("<b>ok</b>");
    expect(withFilters('component C(s) { =s | toHtml } C(s="hi")', schema, {}).html).toBe(
      "<b>ok</b>",
    );
    const { program } = setup('component C(s) { =s } C(s="hi")', schema);
    expect(program().maxOps).toBeLessThan(10);
  });

  test("rejects templates whose component placement nesting exceeds the limit", () => {
    const definitions = ["component C0() { }"];
    for (let i = 1; i <= 3000; i++) definitions.push(`component C${i}() { C${i - 1}() }`);
    const codes = setup(`${definitions.join("\n")}\nC3000()`, schemaOf({})).codes;
    expect(codes).toContain("limit/depth");
  });

  test("does not count else if chains toward nesting depth", () => {
    const source = `if n == 0 { "0" }${Array.from({ length: 40 }, (_, i) => ` else if n == ${i + 1} { "${i + 1}" }`).join("")}`;
    expect(renderOk(source, schemaOf({ n: num() }), { n: 40 })).toBe("40");
  });

  test("checks the body of unplaced components", () => {
    expect(
      setup('component Unused(x) { script { "alert(1)" } =x | upcase } p { "ok" }', schemaOf({}))
        .codes,
    ).toEqual(["security/forbidden-element"]);
  });

  test("rejects frameset, applet, portal, and mailto: in resource attributes", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    for (const tag of ["frameset", "applet", "portal"]) {
      expect(codes(`${tag} { }`)).toEqual(["security/forbidden-element"]);
    }
    expect(codes('img(src="mailto:a@example.com" alt="a")')).toEqual(["security/unsafe-url"]);
    expect(codes('a(href="mailto:a@example.com") { "email" }')).toEqual([]);
  });
});

describe("review 7 findings", () => {
  test("enforces placement nesting limit even when lower components are placed first", () => {
    const definitions = ["component C0() { }"];
    for (let i = 1; i <= 40; i++) definitions.push(`component C${i}() { C${i - 1}() }`);
    const placements = Array.from({ length: 41 }, (_, i) => `C${i}()`).join(" ");
    expect(setup(`${definitions.join("\n")}\n${placements}`, schemaOf({})).codes).toEqual([
      "limit/depth",
    ]);
    const ok = definitions.slice(0, 32).join("\n");
    expect(setup(`${ok}\nC31()`, schemaOf({})).codes).toEqual([]);
  });

  test("counts component placements toward the structural node limit", () => {
    const definitions = "component C() { }";
    const placements = "C() ".repeat(2001);
    expect(setup(`${definitions}\n${placements}`, schemaOf({})).codes).toEqual(["limit/nodes"]);
  });

  test("uses the following operand's type for ?? after a null literal", () => {
    const schema = schemaOf({
      h: { type: "string", contentMediaType: "text/html", description: "HTML" },
    });
    expect(renderOk("component C(x) { =x } C(x=null ?? h)", schema, { h: "<b>ok</b>" })).toBe(
      "<b>ok</b>",
    );
  });

  test("compiler narrows variants on the right side of and using the left side", () => {
    const variant = (type: string, maxItems: number): JsonSchema => ({
      type: "object",
      description: type,
      properties: { type: { const: type, description: "kind" }, items: listOf(str(), maxItems) },
      required: ["type", "items"],
    });
    const source = (type: string) =>
      `if b.type == "${type}" and (b.items | reverse | size) > 0 { "ok" }`;
    const smallFirst = schemaOf({
      b: { anyOf: [variant("small", 1), variant("huge", 500_000)], description: "b" },
    });
    expect(setup(source("huge"), smallFirst).codes).toEqual(["limit/ops"]);
    const hugeFirst = schemaOf({
      b: { anyOf: [variant("huge", 500_000), variant("small", 1)], description: "b" },
    });
    expect(renderOk(source("small"), hugeFirst, { b: { type: "small", items: ["a"] } })).toBe("ok");
  });

  test("does not treat required components inside unplaced components as placed", () => {
    const options = {
      platformComponents: { PurchaseForm: { props: ["id"] } },
      requiredComponents: ["PurchaseForm"],
    };
    expect(
      setup('component Unused() { PurchaseForm(id="1") } p { "no" }', schemaOf({}), options).codes,
    ).toEqual(["component/required-missing"]);
  });

  test("rejects external attributionsrc URLs and omits unsafe dynamic url()", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    expect(codes('img(src="/a.png" alt="a" attributionsrc="https://evil.example/t")')).toEqual([
      "security/external-resource",
    ]);
    expect(codes('svg { rect { set(attributeName="attributionsrc" to="/t") } }')).toEqual([
      "security/forbidden-attribute",
    ]);
    const schema = schemaOf({ s: str() });
    expect(renderOk("svg { rect(fill=s) }", schema, { s: "url(https://evil.example/g)" })).toBe(
      '<svg><rect fill=""></rect></svg>',
    );
    expect(renderOk("svg { rect(fill=s) }", schema, { s: "red" })).toBe(
      '<svg><rect fill="red"></rect></svg>',
    );
  });

  test("counts else { if } toward nesting depth", () => {
    const source = `${'if a { "0" } else { '.repeat(40)}"x"${" }".repeat(40)}`;
    expect(setup(source, schemaOf({ a: { type: "boolean", description: "a" } })).codes).toEqual([
      "limit/depth",
    ]);
  });

  test("validates $defs declared alongside anyOf", () => {
    const schema: JsonSchema = {
      description: "root",
      anyOf: [str(), { type: "null" }],
      $defs: { bad: { type: "array", items: str(), description: "no maxItems" } },
    };
    expect(validateSchema(linkSchema(schema)).map((d) => d.code)).toEqual(["schema/max-items"]);
  });
});

describe("review 8 findings", () => {
  test("terminates on a lone dot in syntax G", () => {
    for (const source of [".", ".1", "..", "div ."]) {
      expect(parse(source).diagnostics.length).toBeGreaterThan(0);
    }
  });

  test("limits component body checking work when prop-type combinations grow exponentially", () => {
    const n = 20;
    const params = Array.from({ length: n }, (_, i) => `p${i}`);
    const definitions = Array.from({ length: n }, (_, level) => {
      const args = (value: string) =>
        params.map((p, i) => `${p}=${i === level ? value : p}`).join(" ");
      return `component C${level}(${params.join(", ")}) { C${level + 1}(${args("s")}) C${level + 1}(${args("n")}) }`;
    });
    definitions.push(`component C${n}(${params.join(", ")}) { "x" }`);
    const source = `${definitions.join("\n")}\nC0(${params.map((p) => `${p}=s`).join(" ")})`;
    const started = performance.now();
    const { codes } = setup(source, schemaOf({ s: str(), n: num() }), { common: ["s", "n"] });
    expect(codes).toEqual(["limit/ops"]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("reports self-referential anyOf definitions as unresolvable", () => {
    const self = schemaOf(
      { x: { $ref: "#/$defs/A" } },
      { $defs: { A: { anyOf: [{ $ref: "#/$defs/A" }, { type: "null" }], description: "A" } } },
    );
    expect(validateSchema(linkSchema(self)).map((d) => d.code)).toContain("schema/type");
    const mutual = schemaOf(
      { x: { $ref: "#/$defs/A" } },
      {
        $defs: {
          A: { anyOf: [{ $ref: "#/$defs/B" }, { type: "null" }], description: "A" },
          B: { anyOf: [{ $ref: "#/$defs/A" }, { type: "null" }], description: "B" },
        },
      },
    );
    expect(validateSchema(linkSchema(mutual)).map((d) => d.code)).toContain("schema/type");
  });

  test("disallows using loop as a value", () => {
    const schema = schemaOf({ items: listOf(str(), 3) });
    expect(setup('each x in items { if loop { "yes" } }', schema).codes).toEqual(["type/loop"]);
    expect(
      setup("component C(l) { =l.index } each x in items { C(l=loop) }", schema).codes,
    ).toContain("type/loop");
    expect(renderOk("each x in items { =loop.index }", schema, { items: ["a", "b"] })).toBe("12");
  });

  test("?? operands with different formats give a value without a format", () => {
    const schema = schemaOf({ u: nullable(uri()), s: str() });
    // The value may be a plain string, so it is not accepted as a URL where it is passed on.
    expect(setup('component C(x) { a(href=x) { "go" } } C(x=u ?? s)', schema).codes).toEqual([
      "type/url-required",
    ]);
    expect(setup('component C(x) { p(title=x) { "go" } } C(x=u ?? s)', schema).codes).toEqual([]);
    expect(setup('component C(x) { a(href=x) { "go" } } C(x=u ?? "/")', schema).codes).toEqual([]);
  });

  test("disallows type keywords alongside anyOf", () => {
    const schema = schemaOf({
      x: { description: "x", type: "array", anyOf: [str(), { type: "null" }] },
    });
    expect(validateSchema(linkSchema(schema)).map((d) => d.code)).toEqual(["schema/keyword"]);
  });

  test("rejects quoted URLs in CSS values and animations targeting attributeName", () => {
    const codes = (source: string) => setup(source, schemaOf({})).codes;
    expect(codes(`svg { rect(cursor="image-set('https://evil.example/a.png' 1x)") }`)).toEqual([
      "security/external-resource",
    ]);
    expect(codes('svg { a { set(attributeName="attributeName" to="href") } }')).toEqual([
      "security/forbidden-attribute",
    ]);
    expect(codes('svg { rect(fill="url(\'#g\')" stroke="rgb(0 0 0 / 50%)") }')).toEqual([]);
  });
});

describe("review 9 findings", () => {
  test("validates anyOf definitions shared via $ref in linear time", () => {
    const defs: Record<string, JsonSchema> = {
      Leaf: { type: "object", description: "leaf", properties: {} },
    };
    const depth = 40;
    for (let i = 0; i < depth; i++) {
      const next = i === depth - 1 ? "Leaf" : `D${i + 1}`;
      defs[`D${i}`] = {
        description: `D${i}`,
        anyOf: [{ $ref: `#/$defs/${next}` }, { $ref: `#/$defs/${next}` }],
      };
    }
    const schema = schemaOf({ x: { $ref: "#/$defs/D0" } }, { $defs: defs });
    const started = performance.now();
    validateSchema(linkSchema(schema));
    setup('p { "ok" }', schema);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("counts prop count toward checking work for components with many props", () => {
    const n = 14;
    const params = Array.from({ length: 100 }, (_, i) => `p${i}`);
    const definitions = Array.from({ length: n }, (_, level) => {
      const args = (value: string) =>
        params.map((p, i) => `${p}=${i === level ? value : p}`).join(" ");
      return `component C${level}(${params.join(", ")}) { C${level + 1}(${args("s")}) C${level + 1}(${args("n")}) }`;
    });
    definitions.push(`component C${n}(${params.join(", ")}) { "x" }`);
    const source = `${definitions.join("\n")}\nC0(${params.map((p) => `${p}=s`).join(" ")})`;
    const started = performance.now();
    const { codes } = setup(source, schemaOf({ s: str(), n: num() }), { common: ["s", "n"] });
    expect(codes).toEqual(["limit/ops"]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test("treats null in type arrays and nested anyOf members as nullable", () => {
    const object = (type: string): JsonSchema => ({
      type: "object",
      description: type,
      properties: { type: { const: type, description: "kind" }, v: str() },
      required: ["type", "v"],
    });
    const withNullType: JsonSchema = { ...object("a"), type: ["object", "null"] };
    const typeArray = schemaOf({ b: { description: "b", anyOf: [withNullType, object("b")] } });
    expect(setup("=b.v", typeArray).codes).toEqual(["type/nullable"]);
    const nested = schemaOf({
      b: { description: "b", anyOf: [{ anyOf: [object("a"), { type: "null" }] }, object("b")] },
    });
    expect(setup('if b != null and b.type == "a" { =b.v }', nested).codes).toEqual([]);
    expect(setup("=b.v", nested).codes).toEqual(["type/nullable"]);
  });

  test("compiler assigns the same type to loop properties as the checker", () => {
    const schema = schemaOf({ items: listOf(str(), 10) });
    expect(
      renderOk(
        'component C(n) { if n > 1 { "after" } } each x in items { C(n=loop.index) }',
        schema,
        {
          items: ["a", "b"],
        },
      ),
    ).toBe("after");
  });

  test("reports invalid const value types and $schema alongside anyOf", () => {
    const codes = (x: JsonSchema) => validateSchema(linkSchema(schemaOf({ x }))).map((d) => d.code);
    expect(codes({ description: "x", const: null })).toContain("schema/type");
    expect(codes({ description: "x", type: "string", const: true })).toContain("schema/type");
    expect(
      codes({
        description: "x",
        $schema: "https://json-schema.org/draft/2020-12/schema",
        anyOf: [str(), { type: "null" }],
      }),
    ).toEqual(["schema/keyword"]);
  });
});

describe("review 10 findings", () => {
  test("counts expression size toward checking work for components with long expressions", () => {
    const n = 12;
    const params = Array.from({ length: n }, (_, i) => `p${i}`);
    const definitions = Array.from({ length: n }, (_, level) => {
      const args = (value: string) =>
        params.map((p, i) => `${p}=${i === level ? value : p}`).join(" ");
      return `component C${level}(${params.join(", ")}) { C${level + 1}(${args("s")}) C${level + 1}(${args("n")}) }`;
    });
    definitions.push(`component C${n}(${params.join(", ")}) { =s${" | upcase".repeat(250)} }`);
    const source = `${definitions.join("\n")}\nC0(${params.map((p) => `${p}=s`).join(" ")})`;
    const started = performance.now();
    const { codes } = setup(source, schemaOf({ s: str(), n: num() }), { common: ["s", "n"] });
    expect(codes).toEqual(["limit/ops"]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("resolves cyclic anyOf definition types independently of declaration order", () => {
    const defs = (order: readonly ("A" | "B")[]) => {
      const all = {
        A: { description: "A", anyOf: [{ $ref: "#/$defs/B" }, { type: "null" }] },
        B: { description: "B", anyOf: [{ $ref: "#/$defs/A" }, { type: "string" }] },
      } satisfies Record<string, JsonSchema>;
      return Object.fromEntries(order.map((name) => [name, all[name]]));
    };
    const nullableOf = (order: readonly ("A" | "B")[]) => {
      const linked = linkSchema(schemaOf({ x: { $ref: "#/$defs/A" } }, { $defs: defs(order) }));
      validateSchema(linked);
      const b = linked.$defs?.B;
      return b === undefined ? undefined : describeSchema(b);
    };
    expect(nullableOf(["A", "B"])).toEqual(nullableOf(["B", "A"]));
  });

  test("disallows fractional const for integer and unrepresentable numbers", () => {
    const schema = schemaOf({ x: { description: "x", type: "integer", const: 1.5 } });
    expect(validateSchema(linkSchema(schema)).map((d) => d.code)).toEqual(["schema/type"]);
    expect(parse(`=${"9".repeat(400)}`).diagnostics.map((d) => d.code)).toContain(
      "syntax/expression",
    );
  });
});

describe("review 11 findings", () => {
  test("handles long whitespace and unclosed url( runs in CSS validation quickly", () => {
    const started = performance.now();
    for (const value of [`url(${" ".repeat(20_000)}`, "url(".repeat(5_000), "/*".repeat(5_000)]) {
      isSafeCssValue(value);
    }
    expect(performance.now() - started).toBeLessThan(500);
    expect(isSafeCssValue("background: url( javascript:alert(1) )")).toBe(false);
  });

  test("checks null literals against their output position", () => {
    const schema = schemaOf({ s: str() });
    expect(setup("=null", schema).codes).toContain("type/nullable");
    // A null attribute value omits the attribute.
    expect(setup("img(src=null alt=s)", schema).codes).toEqual([]);
    expect(setup("each x in null { =x }", schema).codes).toContain("type/nullable");
    expect(setup("component C(x) { p { =x } }\nC(x=null)", schema).codes).not.toEqual([]);
  });

  test("disallows join on a list that may contain null", () => {
    const item: JsonSchema = { description: "item", anyOf: [{ type: "string" }, { type: "null" }] };
    expect(setup('=xs | join(",")', schemaOf({ xs: listOf(item) })).codes).toEqual(["filter/type"]);
  });

  test("validates deeply nested schemas without stack overflow", () => {
    let deep: JsonSchema = str();
    for (let i = 0; i < 5_000; i++) deep = objectOf({ a: deep });
    expect(validateSchema(linkSchema(deep))).toEqual([]);
    expect(setup("=1", deep).codes).toEqual([]);
  });

  test("terminates when checking nesting of cyclic schemas", () => {
    const schema = schemaOf(
      { x: { $ref: "#/$defs/T" } },
      {
        $defs: {
          T: { description: "tree", type: "object", properties: { child: { $ref: "#/$defs/T" } } },
        },
      },
    );
    expect(validateSchema(linkSchema(schema))).toEqual([]);
  });

  test("where compares only own properties", () => {
    const schema = schemaOf({ os: listOf(objectOf({ k: str() })) });
    const source = 'each o in os | where("k", "a") { =o.k }';
    expect(renderOk(source, schema, { os: [{ k: "a" }, { k: "b" }, { k: "a" }] })).toBe("aa");
    expect(setup('each o in os | where("constructor", "a") { =o.k }', schema).codes).toEqual([
      "filter/type",
    ]);
  });
});

describe("review 12 findings", () => {
  const deepSchema = (properties: Record<string, JsonSchema>, defs: Record<string, JsonSchema>) =>
    schemaOf(properties, { $defs: defs });

  test("validates long $ref chains and cycles without stack overflow", () => {
    const defs: Record<string, JsonSchema> = {};
    for (let i = 0; i < 5_000; i++) {
      defs[`D${i}`] = objectOf({ next: { $ref: `#/$defs/D${i + 1}` } });
    }
    defs.D5000 = str();
    expect(setup("=1", deepSchema({ x: { $ref: "#/$defs/D0" } }, defs)).codes).toEqual([]);
    defs.D5000 = { $ref: "#/$defs/D0" };
    expect(setup("=1", deepSchema({ x: { $ref: "#/$defs/D0" } }, defs)).codes).toEqual([]);
  });

  test("validates shared definitions referenced from deep positions without stack overflow", () => {
    const shared: JsonSchema[] = [];
    let current = str();
    for (let i = 0; i < 5_000; i++) {
      current = objectOf({ a: current });
      shared.push(current);
    }
    const properties = Object.fromEntries(shared.map((s, i) => [`p${i}`, s]));
    expect(setup("=1", schemaOf(properties)).codes).toEqual([]);
  });

  test("accepts recursive schema definitions", () => {
    const schema = deepSchema(
      { tree: { $ref: "#/$defs/T" } },
      { T: objectOf({ children: listOf({ $ref: "#/$defs/T" }) }) },
    );
    expect(setup("=1", schema).codes).toEqual([]);
  });

  test("reports malformed schemas without throwing", () => {
    const malformed: unknown[] = [
      null,
      { description: "r", type: "object", properties: { a: null } },
      { description: 5, type: "object" },
      { description: "r", type: "object", anyOf: {} },
      { description: "r", type: "array", maxItems: 1, items: "x" },
    ];
    for (const schema of malformed) {
      expect(schemaStructureError(schema)?.code).toBe("schema/type");
    }
  });

  test("join aborts before creating a string that exceeds maxOutput", () => {
    const schema = schemaOf({ xs: listOf(str(), 500) });
    const { program } = setup(`=xs | join("${"a".repeat(50_000)}") | size`, schema);
    const compiled = program();
    const data = { xs: Array.from({ length: 500 }, () => "x") };
    expect(() =>
      render(compiled, data, { platform: {}, limit: compiled.maxOps, maxOutput: 100 }),
    ).toThrow(RenderLimitError);
  });

  test("rejects values that construct an external url( around url(#id)", () => {
    expect(isSafeCssValue("uurl(#a)rl(https://evil.example/x)")).toBe(false);
    expect(isSafeCssValue("fill: url(#a)")).toBe(true);
  });

  test("treats a null-typed field the same as a null literal", () => {
    const schema = schemaOf({ n: { description: "null", type: "null" } });
    expect(setup("=n", schema).codes).toEqual(setup("=null", schema).codes);
    expect(setup("component C(x) depth 2 { if x { C(x=null) } }\nC(x=n)", schema).codes).toEqual(
      [],
    );
  });
});

describe("review 13 findings", () => {
  test("accepts schemas with many self-references and many recursive anyOf variants", () => {
    const refs = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`c${i}`, { $ref: "#/$defs/Node" }]),
    );
    const flat = schemaOf({ node: { $ref: "#/$defs/Node" } }, { $defs: { Node: objectOf(refs) } });
    expect(setup("=1", flat).codes).toEqual([]);
    const variants = Array.from({ length: 64 }, (_, i) => ({
      ...objectOf({
        kind: { description: "kind", type: "string", const: `k${i}` },
        children: listOf({ $ref: "#/$defs/Block" }, 5),
        alt: { $ref: "#/$defs/Block" },
      }),
    }));
    const blocks = schemaOf(
      { block: { $ref: "#/$defs/Block" } },
      { $defs: { Block: { description: "block", anyOf: variants } } },
    );
    expect(setup("=1", blocks).codes).toEqual([]);
  });

  test("resolves deeply nested anyOf and list types without stack overflow", () => {
    let nested: JsonSchema = str();
    for (let i = 0; i < 5_000; i++)
      nested = { description: "value", anyOf: [nested, { type: "null" }] };
    expect(describeSchema(nested).kind).toBe("string");
    let list: JsonSchema = str();
    for (let i = 0; i < 5_000; i++) list = listOf(list, 1);
    expect(setup("component C(x) { =1 }\nC(x=xs)", schemaOf({ xs: list })).codes).toEqual([]);
  });

  test("disallows $ref at the top level", () => {
    const schema: JsonSchema = {
      description: "root",
      $ref: "#/$defs/R",
      $defs: { R: objectOf({ a: str() }), Unused: { type: "string" } },
    };
    expect(setup("=1", schema).codes).toEqual(["schema/ref"]);
  });

  test("reports malformed const and type values without throwing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(schemaStructureError(schemaOf({ x: { description: "x" } }))).toBeUndefined();
    expect(
      schemaStructureError({
        ...schemaOf({}),
        properties: { x: { description: "x", const: circular } },
      })?.code,
    ).toBe("schema/type");
    const sparse: string[] = [];
    sparse.length = 1;
    expect(schemaStructureError({ description: "r", type: sparse })?.code).toBe("schema/type");
  });

  test("does not disable maxOutput when passed NaN", () => {
    const schema = schemaOf({ xs: listOf(str(), 5) });
    const compiled = setup('=xs | join("12345") | size', schema).program();
    expect(() =>
      render(
        compiled,
        { xs: ["a", "b"] },
        {
          platform: {},
          limit: compiled.maxOps,
          maxOutput: Number.NaN,
        },
      ),
    ).toThrow(RenderLimitError);
  });

  test("passes a null-typed field as nullable even inside a condition", () => {
    const schema = schemaOf({ n: { description: "null", type: "null" } });
    expect(
      setup("component C(x) depth 2 { if x { C(x=null) } }\nif n { C(x=n) }", schema).codes,
    ).toEqual([]);
  });
});

describe("review 14 findings", () => {
  test("rejects schemas with keywords inherited from the prototype without throwing", () => {
    const root: unknown = Object.create({
      description: "r",
      type: "object",
      properties: { x: "not-an-object" },
    });
    expect(schemaStructureError(root)?.code).toBe("schema/type");
    const child: unknown = Object.create({ description: "c", anyOf: "not-an-array" });
    expect(schemaStructureError({ ...schemaOf({}), properties: { c: child } })?.code).toBe(
      "schema/type",
    );
  });

  test("collects variants of deeply nested object anyOf in linear time", () => {
    const variant = (i: number): JsonSchema =>
      objectOf({ kind: { description: "kind", type: "string", const: `k${i}` } });
    let nested: JsonSchema = variant(0);
    for (let i = 1; i < 8_000; i++) nested = { description: "block", anyOf: [nested, variant(i)] };
    const started = performance.now();
    expect(describeSchema(nested).variants?.length).toBe(8_000);
    expect(validateSchema(linkSchema(schemaOf({ x: nested })))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("flattens variants of nested anyOf containing null", () => {
    const [a, b, c] = [1, 2, 3].map((i) =>
      objectOf({ kind: { description: "kind", type: "string", const: `k${i}` } }),
    );
    if (a === undefined || b === undefined || c === undefined)
      throw new Error("missing definition");
    const middle: JsonSchema = {
      description: "middle",
      anyOf: [{ description: "inner", anyOf: [a, b] }, { type: "null" }],
    };
    expect(describeSchema(middle).variants).toEqual([a, b]);
    expect(describeSchema({ description: "outer", anyOf: [middle, c] }).variants).toEqual([
      a,
      b,
      c,
    ]);
  });

  test("does not disable the node limit when passed NaN", () => {
    expect(
      setup('p { "a" } p { "b" }', schemaOf({}), {
        limits: { nodes: Number.NaN },
      }).codes,
    ).toContain("limit/nodes");
  });

  test("disallows non-finite numbers in const", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(schemaStructureError({ description: "r", type: "number", const: value })?.code).toBe(
        "schema/type",
      );
    }
  });

  test("reports non-string top-level $ref as a schema type error", () => {
    expect(schemaStructureError({ description: "r", $ref: 123 })?.code).toBe("schema/type");
  });

  test("disallows non-root $defs and sibling keywords alongside $ref", () => {
    for (const ref of ["#/$defs/Missing", "#/$defs/Ok"]) {
      const schema = schemaOf(
        { x: { $ref: ref, $defs: { Bad: { description: "b", type: "invalid" } } } },
        { $defs: { Ok: str() } },
      );
      expect(validateSchema(linkSchema(schema)).map((d) => d.code)).toEqual(["schema/keyword"]);
    }
    const sibling = schemaOf(
      { x: { $ref: "#/$defs/Ok", type: "number" } },
      { $defs: { Ok: str() } },
    );
    expect(setup("=1", sibling).codes).toEqual(["schema/keyword"]);
    const described = schemaOf(
      { x: { $ref: "#/$defs/Ok", description: "ref" } },
      { $defs: { Ok: str() } },
    );
    expect(setup("=x", described).codes).toEqual([]);
  });
});

describe("review 15 findings", () => {
  test("collects variants of nested anyOf with interleaved null in linear time", () => {
    const variant = (i: number): JsonSchema =>
      objectOf({ kind: { description: "kind", type: "string", const: `k${i}` } });
    let nested: JsonSchema = variant(0);
    for (let i = 1; i < 6_000; i++) {
      nested = { description: "block", anyOf: [nested, variant(i)] };
      nested = { description: "block", anyOf: [nested, { type: "null" }] };
    }
    const started = performance.now();
    expect(setup('if x { p { "ok" } }', schemaOf({ x: nested })).codes).toEqual([]);
    expect(describeSchema(nested).variants?.length).toBe(6_000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("reports malformed child definitions before top-level $ref", () => {
    expect(
      schemaStructureError({ description: "r", $ref: "#/$defs/A", properties: "x" })?.code,
    ).toBe("schema/type");
  });
});

describe("review 16 findings", () => {
  test("ignores undefined keyword values alongside $ref", () => {
    const schema = schemaOf(
      { x: { $ref: "#/$defs/Ok", description: "ref", type: undefined } },
      { $defs: { Ok: str() } },
    );
    expect(schemaStructureError(schema)).toBeUndefined();
  });

  test("reports non-object child definitions before top-level $ref", () => {
    for (const extra of [{ properties: { a: "x" } }, { anyOf: ["x"] }, { items: "x" }]) {
      expect(schemaStructureError({ description: "r", $ref: "#/$defs/A", ...extra })?.code).toBe(
        "schema/type",
      );
    }
  });

  test("preserves other fields and variants when extending a described type", () => {
    const [a, b] = [1, 2].map((i) =>
      objectOf({ kind: { description: "kind", type: "string", const: `k${i}` } }),
    );
    if (a === undefined || b === undefined) throw new Error("missing definition");
    const described = describeSchema({ description: "block", anyOf: [a, b] });
    const withKey = extendDescribed(described, { key: "x" });
    const copy = extendDescribed(withKey, { nullable: true });
    expect(copy).toMatchObject({ key: "x", nullable: true });
    expect(copy.variants).toBe(described.variants);
  });
});

describe("review 17 findings", () => {
  test("treats keywords with undefined values as omitted in every schema", () => {
    const schema = schemaOf({
      a: { description: "a", anyOf: [str(), { type: "null" }], type: undefined },
      b: Object.assign(str("b"), { title: undefined }),
    });
    expect(validateSchema(linkSchema(schema))).toEqual([]);
  });

  test("reports malformed child values before $ref/$defs rule errors", () => {
    const schema = {
      description: "r",
      $ref: "#/$defs/Ok",
      properties: { a: { description: "a", type: 123 } },
      $defs: { Ok: str() },
    };
    expect(schemaStructureError(schema)?.code).toBe("schema/type");
  });
});

describe("URL normalization", () => {
  test("removes control characters and spaces and turns backslashes into slashes", async () => {
    const { normalizeUrl, isSafeUrl } = await import("../src/url.ts");
    expect(normalizeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(normalizeUrl(" java\tscript:\\\\x")).toBe("javascript://x");
    expect(isSafeUrl("java\nscript:alert(1)", false)).toBe(false);
    expect(isSafeUrl("/path?q=1", false)).toBe(true);
  });
});

describe("platform component props", () => {
  test("a prop named __proto__ reaches the renderer as an own property", () => {
    const parsed = parse("Widget(__proto__=title)");
    const options: CheckOptions = {
      schema: schemaOf({ title: str() }),
      common: [],
      platformComponents: JSON.parse('{"Widget": {"props": ["__proto__"]}}'),
      requiredComponents: [],
    };
    expect(check(parsed.nodes, options)).toEqual([]);
    const seen: unknown[] = [];
    render(
      compile(parsed.nodes, options),
      { title: "t" },
      {
        platform: { Widget: (props) => (seen.push(Object.hasOwn(props, "__proto__")), "") },
        limit: 100,
      },
    );
    expect(seen).toEqual([true]);
  });
});
