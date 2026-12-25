import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  render,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const num: JsonSchema = { type: "number", description: "number" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    count: num,
    open: { type: "boolean", description: "open" },
    url: { type: "string", format: "uri", description: "url" },
    body: { type: "string", contentMediaType: "text/html", description: "html" },
    note: { type: ["string", "null"], description: "note" },
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
  },
  required: ["title", "count", "open", "url", "body", "note", "tags"],
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "Page",
  count: 3,
  open: true,
  url: "/a",
  body: "<b>bold</b>",
  note: null,
  tags: ["x", "y"],
  ...overrides,
});

const diagnosticsOf = (source: string, extra: Partial<CheckOptions> = {}) =>
  checkTemplate(source, { schema, ...extra }).diagnostics;

const codesOf = (source: string, extra: Partial<CheckOptions> = {}): string[] =>
  diagnosticsOf(source, extra).map((d) => d.code);

const messageOf = (source: string, extra: Partial<CheckOptions> = {}): string =>
  diagnosticsOf(source, extra)[0]?.message ?? "";

const renderOf = (
  source: string,
  data: unknown = makeData(),
  extra: Partial<CheckOptions> = {},
): string => {
  const result = compileTemplate(source, { schema, ...extra });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data);
};

describe("comments", () => {
  test("a comment runs to the end of its line and is not output", () => {
    expect(renderOf("// heading\nh1 { =title } // the title\n// end")).toBe("<h1>Page</h1>");
  });

  test("a comment may follow an opening brace or stand inside a block", () => {
    const source = "ul { // list\n  each t in tags { // every tag\n    li { =t }\n  }\n}";
    expect(renderOf(source)).toBe("<ul><li>x</li><li>y</li></ul>");
  });

  test("a comment may stand between attributes", () => {
    const source =
      'a(\n  href=url // the link\n  // styling\n  class="x" if open // only when open\n) { }';
    expect(renderOf(source)).toBe('<a href="/a" class="x"></a>');
  });

  test("a comment may stand inside a parenthesized expression", () => {
    const source = 'p(class=(\n  if open then "a" // open\n  else "b" // closed\n)) { }';
    expect(renderOf(source)).toBe('<p class="a"></p>');
  });

  test("a comment may follow a condition, a list, and a let", () => {
    const source = "let t = title // name\nif open // check\n{ =t }\neach x in tags // all\n{ =x }";
    expect(renderOf(source)).toBe("Pagexy");
  });

  test("two slashes inside a string are text", () => {
    expect(renderOf('p(title="a // b") { "c // d" }')).toBe('<p title="a // b">c // d</p>');
  });

  test("a comment works in the data form", () => {
    const result = compileTemplate('object { // root\n  "a": =title // value\n}', {
      schema,
      format: "json",
    });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(JSON.parse(render(result.program, makeData()))).toEqual({ a: "Page" });
  });

  test("a single slash does not start a comment", () => {
    expect(codesOf("p { } / note")).toContain("syntax/item");
    expect(messageOf("p { } / note")).toContain("expected an element");
  });

  test("a template of comments alone renders nothing", () => {
    expect(renderOf("// nothing here")).toBe("");
  });
});

describe("values embedded in strings", () => {
  test("an attribute value embeds values between text", () => {
    expect(renderOf('li(id="tag-{count}" data-label="{title} ({count})") { }')).toBe(
      '<li id="tag-3" data-label="Page (3)"></li>',
    );
  });

  test("an embedded value is escaped for its position", () => {
    const data = makeData({ title: '<a href="x">&' });
    expect(renderOf('p(title="t: {title}") { "t: {title}" }', data)).toBe(
      '<p title="t: &lt;a href=&quot;x&quot;&gt;&amp;">t: &lt;a href="x"&gt;&amp;</p>',
    );
  });

  test("text in an element embeds values, like values written between strings", () => {
    const embedded = renderOf('p { "Total: {count} items in {title}" }');
    const separate = renderOf('p { "Total: " =count " items in " =title }');
    expect(embedded).toBe("<p>Total: 3 items in Page</p>");
    expect(embedded).toBe(separate);
  });

  test("an embedded value may use filters and a fallback", () => {
    expect(renderOf('p(title="{title | upcase}: {note ?? "none"}") { }')).toBe(
      '<p title="PAGE: none"></p>',
    );
  });

  test("an embedded value may be an inline if", () => {
    expect(renderOf('p(class="box {if open then "is-open" else "is-closed"}") { }')).toBe(
      '<p class="box is-open"></p>',
    );
  });

  test("spaces around an embedded value are allowed", () => {
    expect(renderOf('p(title="a { title } b") { }')).toBe('<p title="a Page b"></p>');
  });

  test("a backslash writes a literal brace", () => {
    expect(renderOf('p(data-x="\\{ n: {count} }") { "\\{literal}" }', makeData())).toBe(
      '<p data-x="{ n: 3 }">{literal}</p>',
    );
  });

  test("a closing brace outside an embedded value is text", () => {
    expect(renderOf('p { "a } b" }')).toBe("<p>a } b</p>");
  });

  test("a string with embedded values is a value in expressions", () => {
    const source = 'let label = "{title} #{count}"\np(title=label) { =label }';
    expect(renderOf(source)).toBe('<p title="Page #3">Page #3</p>');
    expect(renderOf('p { =if open then "{title}!" else "-" }')).toBe("<p>Page!</p>");
    expect(renderOf('if "{title}-{count}" == "Page-3" { "same" }')).toBe("same");
  });

  test("an embedded value works in a component prop and a conditional attribute", () => {
    const source =
      'component Tag(id) { span(id=id) { } }\nTag(id="tag-{count}")\np(id="p-{count}" if open) { }';
    expect(renderOf(source)).toBe('<span id="tag-3"></span><p id="p-3"></p>');
    expect(renderOf(source, makeData({ open: false }))).toBe('<span id="tag-3"></span><p></p>');
  });

  test("a class with embedded values joins with other classes", () => {
    expect(renderOf('p.box(class="n-{count}" class="x" if open) { }')).toBe(
      '<p class="box n-3 x"></p>',
    );
  });

  test("embedded values work in the data, table, and text forms", () => {
    const json = compileTemplate('object { "label": "{title} ({count})" }', {
      schema,
      format: "json",
    });
    if (!json.ok) throw new Error(JSON.stringify(json.diagnostics));
    expect(JSON.parse(render(json.program, makeData()))).toEqual({ label: "Page (3)" });
    const csv = compileTemplate('row { "{title}, {count}" =count }', { schema, format: "csv" });
    if (!csv.ok) throw new Error(JSON.stringify(csv.diagnostics));
    expect(render(csv.program, makeData({ title: 'a"b' }))).toBe('"a""b, 3","3"\r\n');
    const text = compileTemplate('line { "{title}: {count}" }', { schema, format: "text" });
    if (!text.ok) throw new Error(JSON.stringify(text.diagnostics));
    expect(render(text.program, makeData({ title: "a\nb" }))).toBe("a b: 3\n");
  });

  test("a URL attribute accepts embedded values after a leading #", () => {
    expect(renderOf('a(href="#tag-{count}") { }')).toBe('<a href="#tag-3"></a>');
    expect(renderOf('svg { use(href="#icon-{title}") }', makeData({ title: 'a"b' }))).toBe(
      '<svg><use href="#icon-a&quot;b"></use></svg>',
    );
    expect(codesOf('a(href="/tags/{title}") { }')).toEqual(["type/url-required"]);
    expect(messageOf('a(href="/tags/{title}") { }')).toContain("starts with `#`");
    expect(codesOf('a(href="{title}#x") { }')).toEqual(["type/url-required"]);
  });

  test("a value that starts with # is a URL when passed on", () => {
    const source = 'let target = "#sec-{count}"\na(href=target) { }';
    expect(renderOf(source)).toBe('<a href="#sec-3"></a>');
  });

  test("a URL list attribute checks the joined value when rendering", () => {
    const source = 'img(srcset="#a-{title}" alt="")';
    expect(renderOf(source, makeData({ title: "x" }))).toBe('<img srcset="#a-x" alt="">');
    expect(renderOf(source, makeData({ title: "x, javascript:alert(1) 2x" }))).toBe(
      '<img srcset="about:invalid#loominate" alt="">',
    );
  });

  test("only strings and numbers that are not null can be embedded", () => {
    expect(codesOf('p(title="{open}") { }')).toContain("syntax/quoted-expression");
    expect(codesOf('p(title="is {open}") { }')).toEqual(["type/embed"]);
    expect(codesOf('p(title="tags {tags}") { }')).toEqual(["type/embed"]);
    expect(codesOf('p(title="note {note}") { }')).toEqual(["type/nullable"]);
    expect(messageOf('p(title="note {note}") { }')).toContain('{note ?? "..."}');
    expect(codesOf('p { "body {body}" }')).toEqual(["type/embed"]);
    expect(messageOf('p { "body {body}" }')).toContain("`=body`");
    expect(codesOf('if note { p(title="note {note}") { } }')).toEqual([]);
  });

  test("a value alone in quotes is reported with the way to write it", () => {
    expect(codesOf('a(title="{title}") { }')).toEqual(["syntax/quoted-expression"]);
    expect(messageOf('a(title="{ title | upcase }") { }')).toContain("`title=title | upcase`");
  });

  test("a malformed embedded value is reported with the escape for a brace", () => {
    expect(codesOf('p(x-data="{ open: false }") { }')).toEqual(["syntax/embed"]);
    expect(messageOf('p(x-data="{ open: false }") { }')).toContain("write `\\{`");
    expect(codesOf('p { "a {} b" }')).toEqual(["syntax/embed"]);
    expect(codesOf('p { "a {title" }')).toEqual(["syntax/embed"]);
    expect(codesOf('p { =title ?? "a {" }')).toEqual(["syntax/embed"]);
    expect(codesOf('p(x-data="\\{ open: false }") { }')).toEqual([]);
  });

  test("a string inside an embedded value cannot embed again", () => {
    expect(codesOf('p { "a {note ?? "b {title}"}" }')).toEqual(["syntax/embed"]);
    expect(messageOf('p { "a {note ?? "b {title}"}" }')).toContain("cannot embed another value");
    expect(renderOf('p { "a {note ?? "b \\{x}"}" }')).toBe("<p>a b {x}</p>");
  });

  test("a key and a filter argument cannot embed a value", () => {
    expect(codesOf('object { "k{count}": "v" }', { format: "json" })).toEqual(["syntax/embed"]);
    expect(codesOf('p { =tags | join("{title}") }')).toEqual(["syntax/expression"]);
    const json = compileTemplate('object { "k\\{1}": "v" }', { schema, format: "json" });
    if (!json.ok) throw new Error(JSON.stringify(json.diagnostics));
    expect(JSON.parse(render(json.program, makeData()))).toEqual({ "k{1}": "v" });
  });

  test("an unclosed string is still reported as unclosed", () => {
    expect(codesOf('p { "a {title} ')).toContain("syntax/string");
    expect(codesOf('p(title="a {title} ) { }')).toContain("syntax/unclosed-string");
  });

  test("a joined string over the output limit stops rendering", () => {
    const result = compileTemplate('let t = "{title}{title}"\np { }', { schema });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const data = makeData({ title: "x".repeat(40) });
    expect(() => render(result.program, data, { maxOutput: 50 })).toThrow(
      "output length exceeded the limit of 50",
    );
  });

  test("embedded values count toward the operation bound of filters", () => {
    const result = compileTemplate('p(title="tags: {tags | join(",")}") { }', { schema });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.program.maxOps).toBeGreaterThan(5);
  });
});
