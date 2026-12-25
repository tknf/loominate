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
