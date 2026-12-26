import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  parse,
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
    count: { type: "number", description: "count" },
    open: { type: "boolean", description: "open" },
  },
  required: ["title", "count", "open"],
};

const data = { title: "Page", count: 3, open: true };

const codesOf = (source: string, options: Partial<CheckOptions> = {}): string[] =>
  checkTemplate(source, { schema, ...options }).diagnostics.map((d) => d.code);

const messageOf = (source: string): string =>
  checkTemplate(source, { schema }).diagnostics[0]?.message ?? "";

const renderOf = (source: string, options: Partial<CheckOptions> = {}): string => {
  const result = compileTemplate(source, { schema, ...options });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, data);
};

describe("default values of props", () => {
  test("a prop left out takes its default", () => {
    const source =
      'component Badge(label, tone = "plain") { span(class="badge is-{tone}") { =label } }\nBadge(label=title) Badge(label=title tone="hot")';
    expect(renderOf(source)).toBe(
      '<span class="badge is-plain">Page</span><span class="badge is-hot">Page</span>',
    );
  });

  test("a default may be a string, a number, a boolean, or null", () => {
    const source =
      'component C(a = "s", b = 2, c = true, d = false, e = null, f = -1.5) { =a =b if c { "T" } if d { "F" } if e { =e } else { "N" } =f }\nC()';
    expect(renderOf(source)).toBe("s2TN-1.5");
  });

  test("a null default makes the prop optional content", () => {
    const source =
      'component Card(heading, note = null) { h2 { =heading } if note { p { =note } } }\nCard(heading=title) Card(heading=title note="n")';
    expect(renderOf(source)).toBe("<h2>Page</h2><h2>Page</h2><p>n</p>");
    expect(codesOf("component Card(note = null) { p { =note } }\nCard()")).toContain(
      "type/nullable",
    );
    // A use inside the check is not reached when the prop is left out, so it is not reported.
    const guarded =
      "component Card(by = null) { if by { p(title=by.name) { =by.name | upcase } each x in by.tags { =x } } }\nCard()";
    expect(codesOf(guarded)).toEqual([]);
  });

  test("a default that is a relative URL can be used as a URL", () => {
    const source = 'component Link(to = "/") { a(href=to) { "Home" } }\nLink() Link(to="/books")';
    expect(renderOf(source)).toBe('<a href="/">Home</a><a href="/books">Home</a>');
  });

  test("a prop without a default is still required", () => {
    const source = 'component Badge(label, tone = "plain") { =label =tone }\nBadge(tone="x")';
    expect(codesOf(source)).toContain("component/missing-prop");
    expect(messageOf(source)).toContain("missing prop `label`");
  });

  test("a prop with a default may come before a prop without one", () => {
    expect(renderOf('component C(a = "x", b) { =a =b }\nC(b=title)')).toBe("xPage");
  });

  test("the body is checked with the type of the default", () => {
    expect(codesOf('component C(n = 1) { if n > 0 { "p" } }\nC()')).toEqual([]);
    expect(codesOf('component C(n = "a") { if n > 0 { "p" } }\nC()')).not.toEqual([]);
    expect(codesOf('component C(n = "a") { if n > 0 { "p" } }\nC(n=count)')).toEqual([]);
  });

  test("a default may contain commas, parentheses, and escapes", () => {
    const source = 'component C(a = "x, (y) \\"z\\" \\{w}", b = 1) { =a =b }\nC()';
    expect(renderOf(source)).toBe('x, (y) "z" {w}1');
  });

  test("the props may span lines, with comments", () => {
    const source =
      'component C(\n  a, // first\n  b = "x" // second\n) depth 2 { =a =b }\nC(a=title)';
    expect(renderOf(source)).toBe("Pagex");
  });

  test("defaults work in shared components and with content", () => {
    const shared = { "box.loom": 'component Box(tone = "plain") { div(class=tone) { =slot } }' };
    expect(renderOf("Box { =title }", { shared })).toBe('<div class="plain">Page</div>');
  });

  test("a recursive component keeps its default at every level", () => {
    const source =
      'component Chain(left, mark = "-") depth 3 { =mark Chain(left=left) }\nChain(left=count)';
    expect(renderOf(source)).toBe("---");
  });

  test("the syntax tree lists the defaults", () => {
    const [node] = parse('component C(a, b = "x", c = null) { }', "tree").nodes;
    expect(node).toMatchObject({
      props: ["a", "b", "c"],
      defaults: [
        { name: "b", value: "x" },
        { name: "c", value: null },
      ],
    });
    const [plain] = parse("component C(a) { }", "tree").nodes;
    expect(plain).not.toHaveProperty("defaults");
  });
});

describe("default values of props: errors", () => {
  test("a default must be a literal", () => {
    expect(codesOf("component C(a = title) { =a }\nC()")).toContain("syntax/default");
    expect(codesOf('component C(a = "x {title}") { =a }\nC()')).toContain("syntax/default");
    expect(codesOf("component C(a = count | number) { =a }\nC()")).toContain("syntax/default");
    expect(messageOf("component C(a = title) { =a }\nC()")).toContain("default value for prop `a`");
  });

  test("a default that does not parse is reported", () => {
    expect(codesOf("component C(a = ) { =a }\nC(a=title)")).toContain("syntax/expression");
    expect(codesOf('component C(a = "x) { =a }\nC()')).not.toEqual([]);
  });

  test("props that are not closed are reported", () => {
    expect(codesOf("component C(a, b")).toContain("syntax/block");
  });

  test("an unknown prop is still reported", () => {
    expect(codesOf('component C(a = "x") { =a }\nC(b=title)')).toEqual(["component/unknown-prop"]);
  });
});
