import { describe, expect, test } from "vite-plus/test";
import {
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
    site: str,
    note: { type: ["string", "null"], description: "note" },
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
  },
  required: ["title", "site", "note", "tags"],
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "Page",
  site: "Site",
  note: null,
  tags: ["x", "y"],
  ...overrides,
});

const codesOf = (source: string, options: Partial<CheckOptions> = {}): string[] =>
  checkTemplate(source, { schema, ...options }).diagnostics.map((d) => d.code);

const messageOf = (source: string, options: Partial<CheckOptions> = {}): string =>
  checkTemplate(source, { schema, ...options }).diagnostics[0]?.message ?? "";

const renderOf = (
  source: string,
  data: unknown = makeData(),
  options: Partial<CheckOptions> = {},
): string => {
  const result = compileTemplate(source, { schema, ...options });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data);
};

const card = "component Card(heading) { section { h2 { =heading } div { =slot } } }\n";

describe("content passed to a component", () => {
  test("the content is output where =slot stands", () => {
    expect(renderOf(`${card}Card(heading=title) { p { "Body" } }`)).toBe(
      "<section><h2>Page</h2><div><p>Body</p></div></section>",
    );
  });

  test("a component without props takes content without parentheses", () => {
    expect(renderOf('component Box() { div.box { =slot } }\nBox { "a" } Box() { "b" }')).toBe(
      '<div class="box">a</div><div class="box">b</div>',
    );
  });

  test("a placement without content outputs nothing at =slot", () => {
    expect(renderOf(`${card}Card(heading=title)`)).toBe(
      "<section><h2>Page</h2><div></div></section>",
    );
  });

  test("the content sees the names of the place it is written in", () => {
    const source = `${card}each tag in tags { let label = "#{tag}"\nCard(heading=tag) { a(href=label) { =loop.index ": " =title } } }`;
    expect(renderOf(source)).toBe(
      '<section><h2>x</h2><div><a href="#x">1: Page</a></div></section>' +
        '<section><h2>y</h2><div><a href="#y">2: Page</a></div></section>',
    );
  });

  test("the content does not see the props of the component", () => {
    expect(codesOf(`${card}Card(heading=title) { =heading }`)).toEqual(["type/unknown-field"]);
  });

  test("a check made around the placement holds inside the content", () => {
    expect(
      renderOf(`${card}if note { Card(heading=title) { =note } }`, makeData({ note: "n" })),
    ).toBe("<section><h2>Page</h2><div>n</div></section>");
    expect(codesOf(`${card}Card(heading=title) { =note }`)).toEqual(["type/nullable"]);
  });

  test("the content is escaped like any other output", () => {
    const data = makeData({ title: "<b>&" });
    expect(renderOf("component Box() { div { =slot } }\nBox { =title }", data)).toBe(
      "<div>&lt;b&gt;&amp;</div>",
    );
  });

  test("=slot written twice outputs the content twice", () => {
    expect(renderOf('component Twice() { =slot "-" =slot }\nTwice { =title }')).toBe("Page-Page");
  });

  test("=slot inside if and each follows the block", () => {
    const source =
      'component Maybe(show) { if show { b { =slot } } }\ncomponent Each(list) { each x in list { i { =slot } } }\nMaybe(show=true) { "a" } Maybe(show=false) { "b" } Each(list=tags) { =title }';
    expect(renderOf(source)).toBe("<b>a</b><i>Page</i><i>Page</i>");
  });

  test("content may place components, with content of their own", () => {
    const source =
      'component Box(name) { div(class=name) { =slot } }\nBox(name="a") { Box(name="b") { Box(name="c") { =title } } "!" }';
    expect(renderOf(source)).toBe(
      '<div class="a"><div class="b"><div class="c">Page</div></div>!</div>',
    );
  });

  test("a component passes its content on to another component", () => {
    const source =
      'component Inner() { em { =slot } }\ncomponent Outer(label) { p { =label Inner { "[" =slot "]" } } }\nOuter(label=site) { =title }';
    expect(renderOf(source)).toBe("<p>Site<em>[Page]</em></p>");
  });

  test("each placement keeps its own props while the content is output", () => {
    const source =
      'component Box(name) { =name "(" =slot ")" =name }\nBox(name="a") { Box(name="b") { "x" } }';
    expect(renderOf(source)).toBe("a(b(x)b)a");
  });

  test("a recursive component places a component with content", () => {
    const source =
      "component Box() { b { =slot } }\ncomponent Chain(tag) depth 3 { Box { =tag Chain(tag=tag) } }\nChain(tag=title)";
    expect(renderOf(source)).toBe("<b>Page<b>Page<b>Page</b></b></b>");
  });

  test("the output does not depend on whether a component is placed elsewhere without content", () => {
    const source = 'component Box() { div { =slot } }\nBox() Box { "a" } Box()';
    expect(renderOf(source)).toBe("<div></div><div>a</div><div></div>");
  });

  test("shared components take content", () => {
    const shared = { "box.loom": "component Box() { div { =slot } }" };
    expect(renderOf("Box { =title }", makeData(), { shared })).toBe("<div>Page</div>");
  });
});

describe("content: errors", () => {
  test("content passed to a component without =slot is reported", () => {
    const source = 'component Plain() { p { "x" } }\nPlain { "lost" }';
    expect(codesOf(source)).toEqual(["component/no-slot"]);
    expect(messageOf(source)).toContain("write `=slot` in its body");
  });

  test("slot is only the content: it is not a value", () => {
    expect(codesOf("component A() { if slot { =slot } }\nA()")).toEqual(["component/slot-use"]);
    expect(codesOf("component A() { p(title=slot) { } }\nA()")).toEqual(["component/slot-use"]);
    expect(codesOf('component A() { p { "{slot}" } }\nA()')).toEqual(["component/slot-use"]);
    expect(codesOf("component A() { let x = array { =slot } }\nA()")).toEqual([
      "component/slot-use",
    ]);
    expect(messageOf("component A() { =slot | upcase }\nA()")).toContain(
      "write `=slot` on its own",
    );
  });

  test("slot cannot be the name of a prop", () => {
    expect(codesOf("component A(slot) { =slot }\nA(slot=title)")).toContain(
      "component/reserved-prop",
    );
  });

  test("outside a component, slot is an ordinary name", () => {
    expect(codesOf("=slot")).toEqual(["type/unknown-field"]);
    const withSlot: JsonSchema = {
      type: "object",
      description: "p",
      properties: { slot: str },
      required: ["slot"],
    };
    const result = compileTemplate("p { =slot }", { schema: withSlot });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(render(result.program, { slot: "s" })).toBe("<p>s</p>");
  });

  test("children and content name the way to write it", () => {
    expect(messageOf("component A() { =children }\nA()")).toContain("written as `=slot`");
    expect(messageOf("component A() { =content }\nA()")).toContain("written as `=slot`");
  });

  test("a component that places itself cannot output content", () => {
    const source = "component Tree(tag) depth 3 { =slot Tree(tag=tag) }\nTree(tag=title)";
    expect(codesOf(source)).toContain("component/recursive-slot");
  });

  test("a platform component cannot take content", () => {
    const options = { platformComponents: { Cart: { props: [] } } };
    expect(codesOf('Cart { "x" }', options)).toEqual(["component/children"]);
  });

  test("content is available only in the element tree form", () => {
    const source = 'component Wrap() { object { "a": "b" } }\narray { Wrap { "x" } }';
    expect(codesOf(source, { format: "json" })).toContain("component/slot-form");
    expect(codesOf("component Wrap() { =slot }\narray { Wrap() }", { format: "json" })).toContain(
      "component/slot-form",
    );
  });
});

describe("content: limits", () => {
  test("content counts toward the operation bound where it is output", () => {
    const source =
      "component Each(list) { each x in list { =slot } }\nEach(list=tags) { each t in tags { =t } }";
    const result = compileTemplate(source, { schema });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const once = compileTemplate("each t in tags { =t }", { schema });
    if (!once.ok) throw new Error(JSON.stringify(once.diagnostics));
    expect(result.program.maxOps).toBeGreaterThan(once.program.maxOps * 5);
    expect(codesOf(source, { limits: { ops: 20 } })).toContain("limit/ops");
  });

  test("content doubled at every level is refused without being written out", () => {
    const twice = "component Twice() { div { =slot } div { =slot } }\n";
    const nest = (levels: number): string =>
      levels === 0 ? "p { =title }" : `Twice { ${nest(levels - 1)} }`;
    expect(codesOf(twice + nest(3))).toEqual([]);
    expect(codesOf(twice + nest(28))).toContain("limit/nodes");
  });

  test("content passed on twice by each component of a chain is refused", () => {
    const names = Array.from({ length: 30 }, (_, i) => `C${i}`);
    const chain = names
      .map((name, i) => {
        const next = names[i + 1];
        return next === undefined
          ? `component ${name}() { b { =slot } }`
          : `component ${name}() { ${next} { =slot } ${next} { =slot } }`;
      })
      .join("\n");
    expect(codesOf(`${chain}\nC0 { =title }`)).toContain("limit/nodes");
  });

  test("content without elements written out many times is refused", () => {
    const many = `component Many() { ${"=slot ".repeat(400)} }\n`;
    const source = `${many}Many { ${"=title ".repeat(400)} }`;
    expect(codesOf(source)).toEqual(["limit/ops"]);
    expect(messageOf(source)).toContain("expanding component slot content");
  });
});
