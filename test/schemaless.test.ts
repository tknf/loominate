import { describe, expect, test } from "vite-plus/test";
import {
  RenderLimitError,
  checkTemplate,
  compileTemplate,
  render,
  type CheckOptions,
  type RenderOptions,
} from "../src/index.ts";

type Page = {
  readonly title: string;
  readonly url: string;
  readonly count: number;
  readonly user: { readonly name: string; readonly admin: boolean };
  readonly items: readonly { readonly name: string; readonly tags?: readonly string[] }[];
  readonly empty: null;
};

const makeData = (overrides: Partial<Page> = {}): Page => ({
  title: "A <b>",
  url: "https://example.test/a",
  count: 3,
  user: { name: "Ada", admin: true },
  items: [{ name: "x", tags: ["a", "b"] }, { name: "y" }],
  empty: null,
  ...overrides,
});

const renderOf = (
  source: string,
  data: unknown = makeData(),
  options: CheckOptions = {},
  renderOptions: RenderOptions = {},
): string => {
  const result = compileTemplate(source, options);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data, renderOptions);
};

const codesOf = (source: string, options: CheckOptions = {}): string[] =>
  checkTemplate(source, options).diagnostics.map((d) => d.code);

describe("a template without a schema", () => {
  test("reads any name from the data and escapes it as text", () => {
    expect(renderOf("h1 { =title } p { =user.name }")).toBe("<h1>A &lt;b&gt;</h1><p>Ada</p>");
  });

  test("writes nothing for a name the data does not have", () => {
    expect(renderOf("p { =missing } p { =missing.deep.path } p { =user.none }")).toBe(
      "<p></p><p></p><p></p>",
    );
  });

  test("writes nothing for an object, a list, a boolean, or null", () => {
    expect(renderOf("p { =user } p { =items } p { =user.admin } p { =empty }")).toBe(
      "<p></p><p></p><p></p><p></p>",
    );
  });

  test("renders data that is not an object as data without fields", () => {
    for (const data of ["text", 1, null, [1, 2]]) {
      expect(renderOf("p { =title }", data)).toBe("<p></p>");
    }
  });

  test("does not read inherited properties of the data", () => {
    expect(renderOf("p { =constructor.name } p { =toString } p { =__proto__.x }", {})).toBe(
      "<p></p><p></p><p></p>",
    );
  });

  test("repeats over a list and falls back when the value is not a list", () => {
    const source =
      'ul { each item in items { li { =item.name each t in item.tags { span { =t } } else { "-" } } } }';
    expect(renderOf(source)).toBe("<ul><li>x<span>a</span><span>b</span></li><li>y-</li></ul>");
    expect(renderOf('each x in title { =x } else { "none" }')).toBe("none");
  });

  test("decides conditions by the values at render", () => {
    const source =
      'if user.admin { "admin" } else { "guest" } if count > 2 { " big" } if empty == null { " null" }';
    expect(renderOf(source)).toBe("admin big null");
    expect(renderOf(source, makeData({ user: { name: "B", admin: false }, count: 1 }))).toBe(
      "guest null",
    );
  });

  test("embeds values in strings and attributes", () => {
    expect(
      renderOf('p(title=title hidden=user.admin class="n-{count}") { "Hi {user.name}" }'),
    ).toBe('<p title="A &lt;b&gt;" hidden class="n-3">Hi Ada</p>');
  });

  test("applies filters by the type of the value at render", () => {
    expect(renderOf("p { =title | upcase } p { =items | size } p { =user | upcase }")).toBe(
      "<p>A &lt;B&gt;</p><p>2</p><p></p>",
    );
    expect(renderOf("each i in items | take(1) { =i.name }")).toBe("x");
    expect(renderOf('each i in items | where("name", "y") { =i.name }')).toBe("y");
  });

  test("joins only the strings and numbers of a list", () => {
    expect(renderOf('p { =list | join(",") }', { list: ["a", 1, { b: 1 }, null, ["c"]] })).toBe(
      "<p>a,1,,,</p>",
    );
  });

  test("reads the data inside a component", () => {
    const source =
      'component Card(item) { div { =item.name " / " =title } } each i in items { Card(item=i) }';
    expect(renderOf(source, makeData({ title: "T" }))).toBe("<div>x / T</div><div>y / T</div>");
  });

  test("prefers a name the template defines over the data", () => {
    expect(renderOf('let title = "local"\np { =title }')).toBe("<p>local</p>");
    expect(renderOf("each title in items { =title.name }")).toBe("xy");
  });

  test("still reports syntax errors, unknown filters, and unknown components", () => {
    expect(codesOf("p { =title | nope }")).toEqual(["filter/unknown"]);
    expect(codesOf("p { =title")).not.toEqual([]);
    expect(codesOf("Missing(a=title)")).not.toEqual([]);
  });

  test("keeps the rules of the HTML format", () => {
    expect(codesOf('script { "x" }')).toEqual(["security/forbidden-element"]);
    expect(renderOf('a(href=url) { "x" }', makeData({ url: "javascript:alert(1)" }))).toBe(
      '<a href="about:invalid#loominate">x</a>',
    );
    expect(renderOf("div { =html }", { html: "<i>raw</i>" })).toBe(
      "<div>&lt;i&gt;raw&lt;/i&gt;</div>",
    );
  });

  test("accepts a template with no bound and stops it at the operation limit", () => {
    const result = compileTemplate("each a in items { each b in items { =b.name } }");
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const items = Array.from({ length: 400 }, () => ({ name: "x" }));
    expect(() => render(result.program, { items })).toThrow(RenderLimitError);
    expect(render(result.program, { items: items.slice(0, 3) })).toBe("x".repeat(9));
  });

  test("does not let a filter argument lower the operation count", () => {
    const result = compileTemplate("each a in items { each b in items | take(-1000) { } }");
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const items = Array.from({ length: 2_000 }, () => 1);
    expect(render(result.program, { items }, { limit: 1_000_000 })).toBe("");
    expect(() => render(result.program, { items }, { limit: 3_000 })).toThrow(RenderLimitError);
  });

  test("renders the other formats", () => {
    expect(
      renderOf('row { =title =count }\neach i in items { row { =i.name "x" } }', makeData(), {
        format: "csv",
      }),
    ).toBe('"A <b>","3"\r\n"x","x"\r\n"y","x"\r\n');
    expect(
      JSON.parse(
        renderOf(
          'object { "t": =title "names": array { each i in items { =i.name } } }',
          makeData(),
          {
            format: "json",
          },
        ),
      ),
    ).toEqual({ t: "A <b>", names: ["x", "y"] });
  });

  test("chooses the form of a message by a count from the data", () => {
    const messages = { left: { one: "{count} item", other: "{count} items" } };
    const source = 'p { ="left" | t(count=count) }';
    expect(renderOf(source, makeData(), { messages }, { context: { messages } })).toBe(
      "<p>3 items</p>",
    );
    expect(renderOf(source, makeData({ count: 1 }), { messages }, { context: { messages } })).toBe(
      "<p>1 item</p>",
    );
  });
});

describe("the json filter without a schema", () => {
  const off = { security: false } as const;

  test("writes a value by what it holds", () => {
    expect(renderOf('script(type="application/json") { =user | json }', makeData(), off)).toBe(
      '<script type="application/json">{"name":"Ada","admin":true}</script>',
    );
    expect(renderOf("p(data-items=items | json) { =count | json }")).toBe(
      '<p data-items="[{&quot;name&quot;:&quot;x&quot;,&quot;tags&quot;:[&quot;a&quot;,&quot;b&quot;]},{&quot;name&quot;:&quot;y&quot;}]">3</p>',
    );
  });

  test("writes a value built with let", () => {
    const source =
      'let o = object { "a": =title "b": =items }\nscript(type="application/ld+json") { =o | json }';
    expect(renderOf(source, makeData({ items: [{ name: "x" }] }), off)).toBe(
      '<script type="application/ld+json">{"a":"A \\u003cb\\u003e","b":[{"name":"x"}]}</script>',
    );
  });

  test("writes null for a missing value, a function, and a number that is not finite", () => {
    const data = { f: () => 1, n: Number.NaN, list: [undefined, Number.POSITIVE_INFINITY] };
    expect(
      renderOf("p { =missing | json } p { =f | json } p { =n | json } p { =list | json }", data),
    ).toBe("<p>null</p><p>null</p><p>null</p><p>[null,null]</p>");
  });

  test("reports a wrong argument", () => {
    const codes = checkTemplate('p { ="hi" | json(2) }').diagnostics.map((d) => d.code);
    expect(codes).toEqual(["filter/type"]);
  });

  test("stops at a fixed depth for a value that contains itself", () => {
    const data: Record<string, unknown> = { a: 1 };
    data["self"] = data;
    const out = renderOf("p { =self | json }", data);
    expect(out.endsWith(`"self":null${"}".repeat(64)}</p>`)).toBe(true);
  });

  test("counts every value it writes toward the operation limit", () => {
    const result = compileTemplate("p { =list | json }");
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const list = Array.from({ length: 5_000 }, (_, i) => i);
    expect(() => render(result.program, { list }, { limit: 1_000 })).toThrow(RenderLimitError);
    expect(() => render(result.program, { list }, { maxOutput: 100 })).toThrow(RenderLimitError);
  });
});

describe("a template with a schema", () => {
  const schema = {
    type: "object",
    description: "page",
    properties: { title: { type: "string", description: "title" } },
  } as const;

  test("still reports a name that is not in the schema", () => {
    expect(codesOf("p { =missing }", { schema })).toEqual(["type/unknown-field"]);
  });
});
