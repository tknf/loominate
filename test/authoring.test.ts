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

  test("a relative URL written as a let value is a URL when passed on", () => {
    expect(renderOf('let base = "/books"\na(href=base) { =base }')).toBe(
      '<a href="/books">/books</a>',
    );
  });

  test("a multi-URL attribute rejects embedded values and checks runtime URL lists", () => {
    expect(codesOf('img(srcset="#a-{title}" alt="")')).toEqual(["type/url-required"]);
    const source = 'img(srcset=url alt="")';
    expect(renderOf(source, makeData({ url: "/a.png 1x, /b.png 2x" }))).toBe(
      '<img srcset="/a.png 1x, /b.png 2x" alt="">',
    );
    expect(renderOf(source, makeData({ url: "x, javascript:alert(1) 2x" }))).toBe(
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

describe("unknown element names", () => {
  test("a misspelled element is reported with the closest name", () => {
    expect(codesOf("dvi { }")).toEqual(["structure/unknown-element"]);
    expect(messageOf("dvi { }")).toBe("<dvi> is not an HTML element; did you mean `div`?");
    expect(messageOf("sectoin { }")).toContain("did you mean `section`?");
  });

  test("a very long unknown name is reported without comparing it to every known name", () => {
    // Two million characters: comparing them with each known element would not finish in time.
    const source = `${"a".repeat(2_000_000)} { }`;
    expect(codesOf(source)).toEqual(["structure/unknown-element"]);
    expect(messageOf(source)).toContain("a custom element needs a hyphen");
  });

  test("an unknown name without a close match names the rule for custom elements", () => {
    expect(messageOf("wrapper { }")).toContain("a custom element needs a hyphen");
  });

  test("HTML, SVG, and MathML elements and custom elements are accepted", () => {
    const source =
      'main { search { } hgroup { } svg { linearGradient(id="g") { stop(offset="0") } feGaussianBlur() } math { mfrac { mi { "a" } mn { "2" } } } my-card(data-x="1") { } }';
    expect(codesOf(source)).toEqual([]);
    expect(renderOf("my-card { =title }")).toBe("<my-card>Page</my-card>");
  });

  test("a forbidden element is reported as forbidden only", () => {
    expect(codesOf("frameset { }")).toEqual(["security/forbidden-element"]);
  });

  test("element names of other tree formats are not checked against HTML", () => {
    const xml = {
      name: "xml",
      base: "tree" as const,
      escapeText: (value: string) => value,
      escapeAttr: (value: string) => value,
      voidElements: [],
    };
    expect(codesOf("urlset { loc { =title } }", { format: "xml", formats: { xml } })).toEqual([]);
  });
});

describe("hints for syntax of other languages", () => {
  test.each([
    ["for t in tags { li { =t } }", "each item in list"],
    ["foreach (tags as t) { li { } }", "each item in list"],
    ["while open { }", "each item in list"],
    ["if open { } elsif count > 1 { }", "else if cond"],
    ["unless open { p { } }", "if not cond"],
    ['include "header"', "place a component"],
    ["assign x = title", "let name = value"],
    ["echo title", "=value"],
    ["{{ title }}", "=value"],
    ["{% if open %}", "if cond { }"],
    ["<div>", "without angle brackets"],
    ['<a href="x">', "without angle brackets"],
    ["<!-- note -->", "// ..."],
    ["/* note */", "// ..."],
    ["p { $title }", "without `$`"],
    [
      'h1 "Hello"',
      'Content after an element must be inside braces. Write `h1 { "Hello" }` instead of `h1 "Hello"`.',
    ],
    [
      "p.customer =title",
      "Content after an element must be inside braces. Write `p.customer { =title }` instead of `p.customer =title`.",
    ],
    [
      'li.empty(id="a") "None"',
      'Content after an element must be inside braces. Write `li.empty(id="a") { "None" }` instead of `li.empty(id="a") "None"`.',
    ],
    [
      'p """Raw"""',
      'Content after an element must be inside braces. Write `p { """Raw""" }` instead of `p """Raw"""`.',
    ],
  ])("%s", (source, hint) => {
    expect(codesOf(source)[0]).toBe("syntax/foreign");
    expect(messageOf(source)).toContain(hint);
  });

  test("does not report inline content for empty lines, void elements, next-line content, or empty braces", () => {
    expect(codesOf("div.spacer")).toEqual([]);
    expect(codesOf('img(src=url alt="a") "caption"')).toEqual([]);
    expect(codesOf('h1\n"Hello"')).toEqual([]);
    expect(codesOf("p.customer\n=title")).toEqual([]);
    expect(codesOf("h2 {} =title")).toEqual([]);
  });

  test("inline element content followed by a brace on the same line has no fix and uses a generic message", () => {
    for (const source of ['div { h1 "Hello" }', 'p "hi" span { "there" }', "div { p.x =title }"]) {
      const [diagnostic] = checkTemplate(source, { schema }).diagnostics;
      expect(diagnostic?.code).toBe("syntax/foreign");
      expect(diagnostic?.message).toBe("Content after an element must be inside braces.");
      expect(diagnostic !== undefined && "fix" in diagnostic).toBe(false);
    }
  });

  test("a statement of another language reports once and keeps its braces matched", () => {
    expect(codesOf("ul { for t in tags { li { } } }\np { }")).toEqual(["syntax/foreign"]);
    expect(codesOf("p { {{ title }} }")).toEqual(["syntax/foreign"]);
    expect(codesOf("<!-- a\nb -->\np { }")).toEqual(["syntax/foreign"]);
  });

  test("a closing keyword alone is reported as an unknown element with the hint", () => {
    expect(codesOf("if open { p { } }\nendif")).toEqual(["structure/unknown-element"]);
    expect(messageOf("if open { p { } }\nendif")).toContain("blocks end with `}`");
  });

  test("a word of another language is still an element name in other tree formats", () => {
    const xml = {
      name: "xml",
      base: "tree" as const,
      escapeText: (value: string) => value,
      escapeAttr: (value: string) => value,
      voidElements: [],
    };
    const options = { format: "xml", formats: { xml } };
    expect(codesOf('include(href="a")\nfor { =title }', options)).toEqual([]);
  });

  test.each([
    ["p { =count + 1 }", "`+` is not available"],
    ['p { =title + "!" }', "embed values in a string"],
    ["p { =count - 1 }", "arithmetic is not available"],
    ["p { =count * 2 }", "arithmetic is not available"],
    ["p { =count / 2 }", "arithmetic is not available"],
    ["p { =count % 2 }", "arithmetic is not available"],
    ["p(title=(count + 1)) { }", "`+` is not available"],
    ['p(title="n {count + 1}") { }', "`+` is not available"],
    ["if open && count > 1 { }", "write `and`"],
    ["if open || count > 1 { }", "write `or`"],
    ["if !open { }", "write `not value`"],
    ['p { =open ? "a" : "b" }', "if cond then a else b"],
    ["if count === 1 { }", "write `==`"],
    ["if count !== 1 { }", "write `!=`"],
    ["if count = 1 { }", "write `==` to compare"],
  ])("%s", (source, hint) => {
    expect(codesOf(source)[0]).toMatch(/^syntax\/(expression|embed)$/);
    expect(messageOf(source)).toContain(hint);
  });

  test("a comment after a value is not arithmetic", () => {
    expect(renderOf("p { =count // the count\n}")).toBe("<p>3</p>");
    expect(renderOf("p(title=(count // the count\n)) { }")).toBe('<p title="3"></p>');
  });

  test.each([
    ['p { =note | default("-") }', "value ?? fallback"],
    ["p { =title | escape }", "escaped automatically"],
    ["p { =body | raw }", "HTML type"],
    ['p { =title | append("!") }', "embed values in a string"],
    ["p { =tags | length }", "use `size`"],
    ["p { =title | upper }", "use `upcase`"],
    ["p { =tags | sort }", "done by the platform"],
    ["p { =count | plus(1) }", "calculations are done by the platform"],
    ['p { =title | replace("a", "b") }', "register a filter"],
    ["p { =title | upcas }", "did you mean `upcase`?"],
  ])("%s", (source, hint) => {
    expect(codesOf(source)).toEqual(["filter/unknown"]);
    expect(messageOf(source)).toContain(hint);
  });

  test("a platform filter with the name of a foreign filter is used as registered", () => {
    const filters = { default: { input: ["string" as const], args: [], output: str } };
    expect(codesOf("p { =title | default }", { filters })).toEqual([]);
  });

  test("the length of a list or string is reported with the size filter", () => {
    expect(messageOf("p { =tags.length }")).toContain("write `tags | size` for its length");
    expect(messageOf("p { =title.size }")).toContain("write `title | size` for its length");
    expect(messageOf("p { =count.length }")).toBe("`count` has no properties");
  });
});

describe("relative URLs written in a template", () => {
  test("a string in an expression is a URL in a URL attribute", () => {
    expect(renderOf('a(href=(if open then "/a" else "/b")) { }')).toBe('<a href="/a"></a>');
    expect(renderOf('a(href=(if open then url else "/none")) { }')).toBe('<a href="/a"></a>');
    expect(codesOf('a(href=note ?? "/none") { }')).toEqual(["type/url-required"]);
    expect(renderOf('img(src=(if open then "/a.png" else "/b.png") alt="")')).toBe(
      '<img src="/a.png" alt="">',
    );
  });

  test("a quoted prop is a URL where the component passes it on", () => {
    const source = 'component Link(to) { a(href=to) { =to } }\nLink(to="/books")';
    expect(renderOf(source)).toBe('<a href="/books">/books</a>');
    expect(codesOf('component Link(to) { a(href=to) { } }\nLink(to="https://x.test/")')).toEqual([
      "type/url-required",
    ]);
  });

  test("only relative URLs are accepted", () => {
    for (const url of [
      "https://x.test/",
      "//x.test/a",
      "/\\\\x.test/a",
      "javascript:alert(1)",
      "java\tscript:alert(1)",
      " javascript:alert(1)",
      "data:text/html,x",
      "mailto:a@x.test",
    ]) {
      expect(codesOf(`a(href=(if open then "${url}" else "/b")) { }`)).toEqual([
        "type/url-required",
      ]);
    }
  });

  test("a URL and a plain string may be mixed where no URL is required", () => {
    expect(renderOf('let tone = "plain"\np(class=(if open then tone else title)) { }')).toBe(
      '<p class="plain"></p>',
    );
    expect(codesOf('let to = "/a"\na(href=(if open then to else title)) { }')).toEqual([
      "type/url-required",
    ]);
  });
});

describe("where to write what a template cannot", () => {
  test.each([
    ['style { "p \\{ color: red }" }', "put the CSS in a separate file"],
    ['script { "go()" }', "put the JavaScript in a separate file"],
    ['link(rel="stylesheet" href="/a.css")', "to load a stylesheet"],
    ['meta(charset="utf-8")', "the platform emits it"],
    ['form(action="/x") { }', "a form sends data to the platform"],
    ['iframe(src="/x")', "it loads another document or program"],
  ])("%s", (source, hint) => {
    expect(codesOf(source)).toEqual(["security/forbidden-element"]);
    expect(messageOf(source)).toContain(hint);
  });

  test.each([
    ['p(style="color: red") { }', "give the element a class"],
    ['button(onclick="go()") { }', "a `data-` attribute"],
  ])("%s", (source, hint) => {
    expect(codesOf(source)).toEqual(["security/forbidden-attribute"]);
    expect(messageOf(source)).toContain(hint);
  });

  test("a class and a data attribute, which the messages name, are accepted", () => {
    expect(codesOf('button.buy(data-action="open") { "Buy" }')).toEqual([]);
  });
});
