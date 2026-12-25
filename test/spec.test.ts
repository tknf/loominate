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

describe("Syntax: strings, attributes, and let", () => {
  const bool: JsonSchema = { type: "boolean", description: "b" };
  const schema = object({
    title: str(),
    open: bool,
    current: nullable(str()),
    works: list(object({ title: str(), url: uri, featured: bool })),
  });
  const data = {
    title: "T",
    open: true,
    current: null,
    works: [
      { title: "A", url: "/a", featured: false },
      { title: "B", url: "/b", featured: true },
    ],
  };

  test('\\" and \\\\ stand for a quote and a backslash; other backslashes are kept', () => {
    expect(output('p { "\\"a\\" \\\\ \\n" }', schema, data)).toBe('<p>"a" \\ \\n</p>');
  });

  test("attribute lists and expressions in parentheses may span lines", () => {
    expect(output('p(\n  title=(if open\n    then "a"\n    else "b")\n) { }', schema, data)).toBe(
      '<p title="a"></p>',
    );
  });

  test("an attribute followed by if is written only when the condition is true", () => {
    const source =
      'each w in works { a(href=w.url class="is-active" if w.featured aria-current="page" if w.featured) { } }';
    expect(output(source, schema, data)).toBe(
      '<a href="/a"></a><a href="/b" class="is-active" aria-current="page"></a>',
    );
  });

  test("component props cannot be conditional", () => {
    expect(codes("component C(x) { p { =x } }\nC(x=title if open)", schema)).toContain(
      "component/conditional-prop",
    );
  });

  test("class may be written several times and joins its values", () => {
    expect(
      output('li.item(class=(if open then "is-active" else "is-inactive")) { }', schema, data),
    ).toBe('<li class="item is-active"></li>');
    expect(codes('p(id="a" id="b") { }', schema)).toContain("structure/duplicate-attribute");
  });

  test("the let examples of the document render", () => {
    const source = `let featured = array { each w in works { if w.featured { =w } } }
let links = array { each w in works { object { "title": =w.title "url": =w.url } } }
let titles = array { each w in works { =w.title } }
let menu = array {
  object { "label": "Home" "url": "/" }
  object { "label": "Books" "url": "/books" }
}
each w in featured { p { =w.title } }
each l in links { a(href=l.url) { =l.title } }
p { =titles | join(",") }
each m in menu { a(href=m.url) { =m.label } }`;
    expect(output(source, schema, data)).toBe(
      '<p>B</p><a href="/a">A</a><a href="/b">B</a><p>A,B</p><a href="/">Home</a><a href="/books">Books</a>',
    );
  });

  test("let values cannot contain elements or component placements", () => {
    expect(codes("let xs = array { p { } }", schema)).toContain("syntax/item");
    expect(codes("component C() { }\nlet xs = array { C() }", schema)).toContain("let/context");
  });

  test("a let name is visible after it in the same block, and not in component bodies", () => {
    expect(codes("if open { let t = title }\np { =t }", schema)).toContain("type/unknown-field");
    expect(codes("let t = title\ncomponent C() { p { =t } }\nC()", schema)).toContain(
      "type/unknown-field",
    );
  });

  test("a let name cannot repeat a visible name", () => {
    expect(codes("let title = open", schema)).toContain("let/duplicate");
    expect(codes("each w in works { let loop = w }", schema)).toContain("let/duplicate");
  });

  test("a member written in only some branches is nullable, and items share one type", () => {
    expect(codes('let o = object { if open { "a": "x" } }\np { =o.a }', schema)).toContain(
      "type/nullable",
    );
    expect(codes('let xs = array { "a" =open }', schema)).toContain("let/item-type");
  });

  test("a relative URL written in a let value can be used in URL attributes", () => {
    expect(codes('let u = object { "href": "/a" }\na(href=u.href) { }', schema)).toEqual([]);
    expect(codes('let u = "/a"\na(href=u) { }', schema)).toEqual([]);
    expect(codes('let u = "https://example.com"\na(href=u) { }', schema)).toContain(
      "type/url-required",
    );
    expect(
      codes('let u = object { "href": "https://example.com" }\na(href=u.href) { }', schema),
    ).toContain("type/url-required");
  });

  test("the maximum item count of a built list follows its structure", () => {
    const limits = { ops: 30 };
    // 10 works, each giving at most one item: 10 iterations of the second each.
    const source =
      "let xs = array { each w in works { if w.featured { =w.title } } }\neach x in xs { p { =x } }";
    expect(codes(source, schema, { limits })).toContain("limit/ops");
    expect(codes(source, schema, { limits: { ops: 100 } })).toEqual([]);
  });
});

describe("Expressions: inline if", () => {
  const schema = object({
    stock: num,
    price: nullable(num),
    body: { ...str(), contentMediaType: "text/html" },
  });

  test("chooses the first true branch, and gives null without else", () => {
    const source =
      'p { =if stock == 0 then "Sold out" else if stock < 5 then "Few left" else "In stock" }';
    expect(output(source, schema, { stock: 3, price: null, body: "" })).toBe("<p>Few left</p>");
    expect(
      output('p { =if stock > 5 then "many" }', schema, { stock: 3, price: null, body: "" }),
    ).toBe("<p></p>");
  });

  test("the value after then cannot be an unparenthesized inline if", () => {
    expect(codes('p { =if stock > 0 then if stock > 1 then "a" else "b" }', schema)).toContain(
      "syntax/expression",
    );
  });

  test("facts from the condition apply to the then value", () => {
    expect(codes('p { =if price then price else "Free" }', schema)).toEqual([]);
  });

  test("branches of a value output may mix types; elsewhere they must match", () => {
    expect(codes('p { =if stock > 0 then body else "none" }', schema)).toEqual([]);
    expect(codes('p(title=(if stock > 0 then stock else "none")) { }', schema)).toContain(
      "type/conditional-kind",
    );
    expect(
      codes('component C(x) { p { =x } }\nC(x=(if stock > 0 then body else "none"))', schema),
    ).toContain("type/conditional-html");
  });
});

describe("Null Handling: attributes", () => {
  const bool: JsonSchema = { type: "boolean", description: "b" };
  const schema = object({ current: nullable(str()), open: bool, cover: nullable(uri) });

  test("a null attribute value omits the attribute, including URL attributes", () => {
    expect(
      output('a(aria-current=current href=cover) { "x" }', schema, {
        current: null,
        open: true,
        cover: null,
      }),
    ).toBe("<a>x</a>");
  });

  test("boolean attributes and hidden are written by presence; others as true or false", () => {
    const data = { current: null, open: false, cover: null };
    expect(output("div(hidden=open aria-hidden=open) { }", schema, data)).toBe(
      '<div aria-hidden="false"></div>',
    );
    expect(output("input(checked=open)", schema, { ...data, open: true })).toBe("<input checked>");
  });

  test("booleans are not allowed in URL attributes, and nulls are still errors in body text", () => {
    expect(codes("a(href=open) { }", schema)).toContain("type/url-required");
    expect(codes("p { =current }", schema)).toContain("type/nullable");
  });
});
