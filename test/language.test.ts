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
const bool: JsonSchema = { type: "boolean", description: "boolean" };
const uri: JsonSchema = { type: "string", format: "uri", description: "url" };
const html: JsonSchema = { type: "string", contentMediaType: "text/html", description: "html" };
const nullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: "null" }],
  description: "nullable",
});
const work: JsonSchema = {
  type: "object",
  description: "work",
  properties: {
    title: str,
    url: uri,
    price: nullable(num),
    featured: bool,
    stock: num,
    cover: nullable(uri),
  },
  required: ["title", "url", "price", "featured", "stock", "cover"],
};
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    body: html,
    open: bool,
    current: nullable(str),
    works: { type: "array", description: "works", maxItems: 10, items: work },
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
  },
  required: ["title", "body", "open", "current", "works", "tags"],
};

const makeWork = (overrides: Record<string, unknown> = {}) => ({
  title: "A",
  url: "/a",
  price: 100,
  featured: false,
  stock: 3,
  cover: null,
  ...overrides,
});

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "Page",
  body: "<b>bold</b>",
  open: true,
  current: null,
  works: [makeWork(), makeWork({ title: "B", url: "/b", price: null, featured: true, stock: 0 })],
  tags: ["x", "y"],
  ...overrides,
});

const optionsFor = (extra: Partial<CheckOptions> = {}): CheckOptions => ({
  schema,
  common: [],
  platformComponents: {},
  requiredComponents: [],
  ...extra,
});

const codesOf = (source: string, extra: Partial<CheckOptions> = {}): string[] =>
  checkTemplate(source, optionsFor(extra)).diagnostics.map((d) => d.code);

const renderOf = (
  source: string,
  data: unknown = makeData(),
  extra: Partial<CheckOptions> = {},
  formats?: Readonly<Record<string, OutputFormat>>,
): string => {
  const result = compileTemplate(source, optionsFor({ ...extra, formats }));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data, { platform: {}, limit: 100_000, formats });
};

describe("string escapes", () => {
  test('\\" and \\\\ stand for a quote and a backslash in every string', () => {
    expect(renderOf('p(title="a \\"b\\"") { "say \\"hi\\" \\\\ ok" }')).toBe(
      '<p title="a &quot;b&quot;">say "hi" \\ ok</p>',
    );
    expect(renderOf('if title == "Pa\\"ge" { "yes" } else { "no" }')).toBe("no");
  });

  test("other backslashes are kept as written", () => {
    expect(renderOf('p { "a\\nb" }')).toBe("<p>a\\nb</p>");
  });

  test("escapes work in the keys and strings of the data form", () => {
    const result = compileTemplate('object { "a\\"b": "c\\\\d" }', optionsFor({ format: "json" }));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const out = render(result.program, makeData(), { platform: {}, limit: 1000 });
    expect(JSON.parse(out)).toEqual({ 'a"b': "c\\d" });
  });
});

describe("layout over several lines", () => {
  test("an attribute list may span lines", () => {
    expect(renderOf('a(\n  href="/a"\n  title=title\n) { "x" }')).toBe(
      '<a href="/a" title="Page">x</a>',
    );
  });

  test("an expression in parentheses may span lines", () => {
    const source = `each w in works {
  p(class=(
    if w.stock == 0 then "is-sold-out"
    else if w.stock < 5 then "is-few"
    else "is-available"
  )) { =w.title }
}`;
    expect(renderOf(source)).toBe('<p class="is-few">A</p><p class="is-sold-out">B</p>');
  });

  test("an expression outside parentheses ends at the line", () => {
    expect(codesOf("p { =if open\nthen title }")).toContain("syntax/expression");
  });
});

describe("inline if", () => {
  test("chooses the first branch whose condition is true", () => {
    const source = `each w in works { span { =if w.stock == 0 then "Sold out" else if w.stock < 5 then "Few left" else "In stock" } }`;
    expect(renderOf(source)).toBe("<span>Few left</span><span>Sold out</span>");
    expect(renderOf(source, makeData({ works: [makeWork({ stock: 9 })] }))).toBe(
      "<span>In stock</span>",
    );
  });

  test("outputs nothing when no condition is true and there is no else", () => {
    expect(renderOf('p { =if not open then "closed" }')).toBe("<p></p>");
  });

  test("narrows a nullable value in its then branch", () => {
    const source = 'each w in works { p { =if w.price then w.price else "Free" } }';
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe("<p>100</p><p>Free</p>");
    expect(codesOf('each w in works { p { =if w.featured then w.price else "Free" } }')).toContain(
      "type/nullable",
    );
  });

  test("branches of a value output may mix types and escape HTML by their own type", () => {
    expect(renderOf("p { =if open then body else title }")).toBe("<p><b>bold</b></p>");
    expect(renderOf("p { =if open then title else body }")).toBe("<p>Page</p>");
    expect(renderOf('p { =if open then 1 else "none" }')).toBe("<p>1</p>");
  });

  test("works in conditions, props, and fallbacks", () => {
    expect(renderOf('if (if open then title else "") { "yes" }')).toBe("yes");
    expect(renderOf('component C(x) { p { =x } }\nC(x=(if open then "a" else "b"))')).toBe(
      "<p>a</p>",
    );
    expect(renderOf('p { =(if open then current) ?? "none" }')).toBe("<p>none</p>");
  });

  test("an inline if without else gives a nullable prop", () => {
    expect(codesOf('component C(x) { p { =x } }\nC(x=(if open then "a"))')).toContain(
      "type/nullable",
    );
  });

  test("outputs null in the data form and an empty cell in the table form", () => {
    const json = compileTemplate(
      "array { =if open then title  =if not open then title }",
      optionsFor({ format: "json" }),
    );
    if (!json.ok) throw new Error(JSON.stringify(json.diagnostics));
    expect(JSON.parse(render(json.program, makeData(), { platform: {}, limit: 1000 }))).toEqual([
      "Page",
      null,
    ]);
    const csv = compileTemplate(
      'row { =if not open then title "end" }',
      optionsFor({ format: "csv" }),
    );
    if (!csv.ok) throw new Error(JSON.stringify(csv.diagnostics));
    expect(render(csv.program, makeData(), { platform: {}, limit: 1000 })).toBe('"","end"\r\n');
  });
});

describe("conditional attributes", () => {
  test("writes an attribute only when its condition is true", () => {
    const source =
      'each w in works { a(href=w.url class="is-featured" if w.featured aria-current="page" if w.featured) { =w.title } }';
    expect(renderOf(source)).toBe(
      '<a href="/a">A</a><a href="/b" class="is-featured" aria-current="page">B</a>',
    );
  });

  test("works with attributes written without a value", () => {
    expect(renderOf('each w in works { button(disabled if w.stock == 0) { "Buy" } }')).toBe(
      "<button>Buy</button><button disabled>Buy</button>",
    );
  });

  test("narrows the value of the attribute", () => {
    const source = 'each w in works { span(data-price=w.price if w.price) { "x" } }';
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe('<span data-price="100">x</span><span>x</span>');
  });

  test("still checks static values for security", () => {
    expect(codesOf('a(href="javascript:alert(1)" if open) { }')).toContain(
      "security/javascript-url",
    );
  });
});

describe("null and boolean attribute values", () => {
  test("omits an attribute whose value is null", () => {
    expect(renderOf('a(href="/" aria-current=current) { "Home" }')).toBe('<a href="/">Home</a>');
    expect(
      renderOf('a(href="/" aria-current=current) { "Home" }', makeData({ current: "page" })),
    ).toBe('<a href="/" aria-current="page">Home</a>');
    expect(renderOf('each w in works { img(src=w.cover alt="") }')).toBe(
      '<img alt=""><img alt="">',
    );
  });

  test("writes boolean attributes by presence", () => {
    expect(renderOf("details(open=open) { }")).toBe("<details open></details>");
    expect(renderOf("details(open=open) { }", makeData({ open: false }))).toBe(
      "<details></details>",
    );
    expect(renderOf("div(hidden=open) { }", makeData({ open: false }))).toBe("<div></div>");
    expect(renderOf("INPUT(DISABLED=open)".replace("INPUT", "input"))).toBe("<input DISABLED>");
  });

  test("writes other booleans as true or false", () => {
    expect(renderOf("button(aria-expanded=open data-open=open) { }")).toBe(
      '<button aria-expanded="true" data-open="true"></button>',
    );
    expect(renderOf("button(aria-expanded=open) { }", makeData({ open: false }))).toBe(
      '<button aria-expanded="false"></button>',
    );
  });

  test("booleans are not URLs", () => {
    expect(codesOf("a(href=open) { }")).toContain("type/url-required");
  });

  test("nullable values are still errors in body text and platform props", () => {
    expect(codesOf("p { =current }")).toContain("type/nullable");
    expect(
      codesOf("Widget(id=current)", { platformComponents: { Widget: { props: ["id"] } } }),
    ).toContain("type/nullable");
    expect(
      codesOf("Widget(id=open)", { platformComponents: { Widget: { props: ["id"] } } }),
    ).toContain("type/not-printable");
  });

  test("other tree formats write booleans as true or false and omit null", () => {
    const xml: OutputFormat = {
      name: "xml",
      base: "tree",
      escapeText: (v) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
      escapeAttr: (v) => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;"),
    };
    expect(
      renderOf("item(open=open note=current) { }", makeData(), { format: "xml" }, { xml }),
    ).toBe('<item open="true"></item>');
    expect(
      renderOf("item(open=open) { }", makeData({ open: false }), { format: "xml" }, { xml }),
    ).toBe('<item open="false"></item>');
  });
});

describe("class written several times", () => {
  test("joins the shorthand, plain, and conditional values in order", () => {
    const source =
      'each w in works { li.item(class="card" class="is-featured" if w.featured class=(if w.stock == 0 then "is-sold-out")) { } }';
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe(
      '<li class="item card"></li><li class="item card is-featured is-sold-out"></li>',
    );
  });

  test("omits the attribute when no part remains", () => {
    expect(renderOf('p(class="a" if not open class=current) { }')).toBe("<p></p>");
  });

  test("swaps classes with an inline if", () => {
    expect(renderOf('li(class=(if open then "is-active" else "is-inactive")) { }')).toBe(
      '<li class="is-active"></li>',
    );
  });

  test("escapes the joined value", () => {
    expect(renderOf("p.a(class=title) { }", makeData({ title: '"x"' }))).toBe(
      '<p class="a &quot;x&quot;"></p>',
    );
  });

  test("other attributes cannot be written twice", () => {
    expect(codesOf('p(title="a" title="b") { }')).toContain("structure/duplicate-attribute");
  });
});

describe("let", () => {
  test("names the value of an expression", () => {
    expect(renderOf("let t = title | upcase\nh1 { =t } p { =t }")).toBe("<h1>PAGE</h1><p>PAGE</p>");
  });

  test("defines a list of objects in the template", () => {
    const source = `let menu = array {
  object { "label": "Home" "url": "/" }
  object { "label": "Books" "url": "/books" }
}
nav { each item in menu { a(href=item.url) { =item.label } } }`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe('<nav><a href="/">Home</a><a href="/books">Books</a></nav>');
  });

  test("filters and reshapes an existing list with each and if", () => {
    const source = `let featured = array { each w in works { if w.featured { =w } } }
let titles = array { each w in works { =w.title } }
each w in featured { a(href=w.url) { =w.title } }
p { =titles | join(", ") }
p { =featured | size }`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe('<a href="/b">B</a><p>A, B</p><p>1</p>');
  });

  test("builds objects from items", () => {
    const source = `let links = array { each w in works { object { "title": =w.title "url": =w.url "price": =w.price } } }
each l in links { a(href=l.url) { =l.title " " =l.price ?? "free" } }`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe('<a href="/a">A 100</a><a href="/b">B free</a>');
    expect(
      codesOf(`let links = array { each w in works { object { "price": =w.price } } }
each l in links { p { =l.price } }`),
    ).toContain("type/nullable");
  });

  test("a member written in one branch of an if is nullable", () => {
    const source = `let o = object { "a": "x" if open { "b": "y" } }
p { =o.a }
if o.b { p { =o.b } }`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe("<p>x</p><p>y</p>");
    expect(renderOf(source, makeData({ open: false }))).toBe("<p>x</p>");
    expect(codesOf('let o = object { if open { "b": "y" } }\np { =o.b }')).toContain(
      "type/nullable",
    );
  });

  test("a nullable value needs a check", () => {
    expect(codesOf("let c = current\np { =c }")).toContain("type/nullable");
    expect(renderOf("let c = current\nif c { p { =c } }", makeData({ current: "now" }))).toBe(
      "<p>now</p>",
    );
  });

  test("a name is visible only after the let and inside the same block", () => {
    expect(codesOf("p { =t }\nlet t = title")).toContain("type/unknown-field");
    expect(codesOf("if open { let t = title }\np { =t }")).toContain("type/unknown-field");
    expect(renderOf("if open { let t = title\np { =t } }")).toBe("<p>Page</p>");
  });

  test("a top-level let is not visible in components", () => {
    expect(codesOf("let t = title\ncomponent C() { p { =t } }\nC()")).toContain(
      "type/unknown-field",
    );
    expect(renderOf("component C(x) { p { =x } }\nlet t = title\nC(x=t)")).toBe("<p>Page</p>");
  });

  test("lets inside components and loops get new values each time", () => {
    const source = `component C(w) { let t = w.title | downcase\np { =t } }
each w in works { let n = loop.index\nC(w=w) span { =n } }`;
    expect(renderOf(source)).toBe("<p>a</p><span>1</span><p>b</p><span>2</span>");
  });

  test("a let can use a previous let, including inside a value", () => {
    const source = `let picked = array { each w in works { if w.featured { =w } } }
let names = array { let n = picked | size
  each w in picked { object { "name": =w.title "of": =n } } }
each x in names { p { =x.name "/" =x.of } }`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe("<p>B/1</p>");
  });

  test("bounds each over a built list by its structure", () => {
    const limits = { ops: 20 };
    expect(codesOf('let xs = array { "a" "b" }\neach x in xs { p { =x } }', { limits })).toEqual(
      [],
    );
    expect(
      codesOf("let xs = array { each w in works { =w } }\neach x in xs { p { =x.title } }", {
        limits,
      }),
    ).toContain("limit/ops");
  });

  test("works in the data, table, and text forms", () => {
    const json = compileTemplate(
      'let names = array { each w in works { =w.title } }\nobject { "names": array { each n in names { =n } } }',
      optionsFor({ format: "json" }),
    );
    if (!json.ok) throw new Error(JSON.stringify(json.diagnostics));
    expect(JSON.parse(render(json.program, makeData(), { platform: {}, limit: 1000 }))).toEqual({
      names: ["A", "B"],
    });
    const csv = compileTemplate(
      "let t = title\neach w in works { row { =t =w.title } }",
      optionsFor({ format: "csv" }),
    );
    if (!csv.ok) throw new Error(JSON.stringify(csv.diagnostics));
    expect(render(csv.program, makeData(), { platform: {}, limit: 1000 })).toBe(
      '"Page","A"\r\n"Page","B"\r\n',
    );
    const text = compileTemplate("let t = title\nline { =t }", optionsFor({ format: "text" }));
    if (!text.ok) throw new Error(JSON.stringify(text.diagnostics));
    expect(render(text.program, makeData(), { platform: {}, limit: 1000 })).toBe("Page\n");
  });

  test("objects and lists cannot be output as a single value", () => {
    expect(codesOf('let o = object { "a": "x" }\np { =o }')).toContain("type/not-printable");
  });

  test("keeps keys such as __proto__ as members", () => {
    const source = 'let o = object { "__proto__": "x" }\np { =o.__proto__ }';
    expect(renderOf(source)).toBe("<p>x</p>");
  });

  test("passes built values to components", () => {
    const source = `component List(items) { ul { each i in items { li { =i.label } } } }
let menu = array { object { "label": "A" } object { "label": "B" } }
List(items=menu)`;
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source)).toBe("<ul><li>A</li><li>B</li></ul>");
  });

  test("counts building toward the operation limit at render time", () => {
    const result = compileTemplate(
      "let xs = array { each w in works { =w } }\np { =xs | size }",
      optionsFor(),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(() => render(result.program, makeData(), { platform: {}, limit: 3 })).toThrow();
  });
});

describe("edge cases of the new syntax", () => {
  test("members in both branches of an if merge their types", () => {
    const source = 'let o = object { if open { "a": "x" } else { "a": "y" } }\np { =o.a }';
    expect(codesOf(source)).toEqual([]);
    expect(renderOf(source, makeData({ open: false }))).toBe("<p>y</p>");
    expect(codesOf('let o = object { if open { "a": "x" } else { "a": =open } }')).toContain(
      "let/item-type",
    );
    expect(codesOf('let o = object { "a": "x" if open { "a": "y" } }')).toContain(
      "structure/duplicate-key",
    );
  });

  test("a let inside an object is visible to later members", () => {
    const source = 'let o = object { let t = title | upcase\n"a": =t }\np { =o.a }';
    expect(renderOf(source)).toBe("<p>PAGE</p>");
  });

  test("a value cannot be written directly in an object", () => {
    expect(codesOf('let o = object { "a" }')).toContain("structure/context");
  });

  test("reports syntax errors in let values and attribute conditions", () => {
    expect(codesOf("let t = )")).toContain("syntax/expression");
    expect(codesOf('p(title="a" if ) { }')).toContain("syntax/expression");
    expect(codesOf("p(title=title if ) { }")).toContain("syntax/expression");
    expect(codesOf("p(hidden if ) { }")).toContain("syntax/expression");
    expect(codesOf("p { =if open then }")).toContain("syntax/expression");
  });

  test("an empty list built by let has no items", () => {
    expect(renderOf('let xs = array { }\neach x in xs { p { } } else { "none" }')).toBe("none");
  });
});
