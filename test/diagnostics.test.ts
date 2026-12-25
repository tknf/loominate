import { describe, expect, test } from "vite-plus/test";
import {
  check,
  checkTemplate,
  type CheckOptions,
  type JsonSchema,
  type Node,
} from "../src/index.ts";

/**
 * Every diagnostic code has a template that reports it and a close template that does not.
 * The pair shows that the check reports the mistake and nothing more.
 */
const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    url: { type: "string", format: "uri", description: "url" },
    body: { type: "string", contentMediaType: "text/html", description: "html" },
    optBody: {
      type: ["string", "null"],
      contentMediaType: "text/html",
      description: "html or null",
    },
    optTitle: { type: ["string", "null"], description: "string or null" },
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
    count: { type: "number", description: "count" },
  },
  required: ["title", "url", "body", "optBody", "optTitle", "tags", "count"],
};

const codesOf = (source: string, options: Partial<CheckOptions> = {}): string[] =>
  checkTemplate(source, {
    schema,
    common: [],
    platformComponents: {},
    requiredComponents: [],
    ...options,
  }).diagnostics.map((d) => d.code);

type Case = {
  readonly code: string;
  readonly bad: string;
  readonly good: string;
  readonly options?: Partial<CheckOptions>;
};

const widget = { platformComponents: { Widget: { props: ["id"] } } };

const CASES: readonly Case[] = [
  // Syntax
  { code: "syntax/string", bad: 'p { "open }', good: 'p { "closed" }' },
  { code: "syntax/brace", bad: "if title p", good: "if title { p { } }" },
  { code: "syntax/block", bad: "each tags { }", good: "each t in tags { =t }" },
  { code: "syntax/block", bad: "component { }", good: "component C() { } C()" },
  { code: "syntax/depth", bad: "component C() depth 99 { }", good: "component C() depth 3 { }" },
  { code: "syntax/attribute", bad: "a(=title) { }", good: "a(title=title) { }" },
  {
    code: "syntax/entry",
    bad: 'object { "a": p }',
    good: 'object { "a": "1" }',
    options: { format: "json" },
  },
  {
    code: "syntax/quoted-expression",
    bad: 'a(title="{title}") { }',
    good: "a(title=title) { }",
  },
  { code: "syntax/embed", bad: 'p(data-x="{ a: 1 }") { }', good: 'p(data-x="\\{ a: 1 }") { }' },
  { code: "syntax/embed", bad: 'p { "a {title b" }', good: 'p { "a {title} b" }' },
  {
    code: "syntax/embed",
    bad: 'object { "k{count}": "v" }',
    good: 'object { "k": "v{count}" }',
    options: { format: "json" },
  },
  { code: "type/embed", bad: 'p(title="tags: {tags}") { }', good: 'p(title="n: {count}") { }' },
  { code: "type/embed", bad: 'p { "body: {body}" }', good: 'p { "body: " =body }' },
  {
    code: "type/nullable",
    bad: 'p(title="t: {optTitle}") { }',
    good: 'p(title="t: {optTitle ?? "-"}") { }',
  },
  {
    code: "type/url-required",
    bad: 'a(href="/tags/{title}") { }',
    good: 'a(href="#tag-{title}") { }',
  },
  { code: "syntax/foreign", bad: "for t in tags { }", good: "each t in tags { }" },
  { code: "syntax/foreign", bad: "p { {{ title }} }", good: "p { =title }" },
  { code: "syntax/foreign", bad: "<p>", good: "p { }" },
  { code: "syntax/foreign", bad: "<!-- note -->", good: "// note" },
  { code: "syntax/expression", bad: "p { =count + 1 }", good: 'p { "{count}1" }' },
  {
    code: "syntax/expression",
    bad: "if title && count > 0 { }",
    good: "if title and count > 0 { }",
  },
  { code: "structure/unknown-element", bad: "dvi { }", good: "div { }" },
  { code: "structure/unknown-element", bad: "card { }", good: "my-card { }" },
  // Structure
  { code: "structure/unclosed", bad: "p { ", good: "p { }" },
  { code: "structure/stray-close", bad: "p { } }", good: "p { }" },
  { code: "structure/else", bad: "p { } else { }", good: "if title { } else { }" },
  {
    code: "structure/component-position",
    bad: "p { component C() { } }",
    good: "component C() { } p { C() }",
  },
  { code: "security/forbidden-element", bad: 'plaintext { "x" }', good: 'pre { "x" }' },
  { code: "security/forbidden-element", bad: 'xmp { "x" }', good: 'pre { "x" }' },
  { code: "security/forbidden-element", bad: 'noscript { "x" }', good: 'div { "x" }' },
  { code: "structure/void-children", bad: 'br { "x" }', good: "br" },
  {
    code: "structure/component-context",
    bad: 'component C() { "x" } object { "a": array { C() } "b": object { C() } }',
    good: 'component C() { "x" } object { "a": array { C() } "b": array { C() } }',
    options: { format: "json" },
  },
  // Components
  {
    code: "component/duplicate",
    bad: "component C() { } component C() { }",
    good: "component C() { }",
  },
  { code: "component/unknown", bad: "Card()", good: "component Card() { } Card()" },
  {
    code: "component/unknown-prop",
    bad: "component C(a) { } C(a=title b=title)",
    good: "component C(a) { } C(a=title)",
  },
  {
    code: "component/unknown-prop",
    bad: "Widget(id=title x=title)",
    good: "Widget(id=title)",
    options: widget,
  },
  {
    code: "component/missing-prop",
    bad: "component C(a) { } C()",
    good: "component C(a) { } C(a=title)",
  },
  { code: "component/missing-prop", bad: "Widget()", good: "Widget(id=title)", options: widget },
  // Types
  { code: "type/html-in-attribute", bad: "p(title=body) { }", good: "p(title=title) { }" },
  { code: "type/not-object", bad: "=title.length", good: "=title" },
  { code: "type/position", bad: "=not title", good: "if not title { }" },
  { code: "type/range", bad: "each n in 3..1 { =n }", good: "each n in 1..3 { =n }" },
  {
    code: "type/coalesce-html",
    bad: "p(title=optBody ?? title) { }",
    good: "p { =optBody ?? title }",
  },
  {
    code: "filter/argument",
    bad: "=title | t",
    good: '="hello" | t',
    options: { messageKeys: ["hello"] },
  },
  // Schema
  {
    code: "schema/items",
    bad: "p { }",
    good: "p { }",
    options: {
      schema: {
        type: "object",
        description: "d",
        properties: { l: { type: "array", description: "l" } },
      },
    },
  },
  // Inline `if`, conditional attributes, and `let`
  { code: "syntax/let", bad: "let = title", good: "let t = title\np { =t }" },
  {
    code: "syntax/expression",
    bad: "p { =if count > 0 title }",
    good: 'p { =if count > 0 then title else "none" }',
  },
  {
    code: "syntax/expression",
    bad: 'p { =if count > 0 then if count > 1 then "a" else "b" }',
    good: 'p { =if count > 0 then (if count > 1 then "a" else "b") }',
  },
  { code: "let/duplicate", bad: "let title = count", good: "let n = count" },
  {
    code: "let/duplicate",
    bad: "each t in tags { let t = title }",
    good: "each t in tags { let u = t\np { =u } }",
  },
  {
    code: "let/item-type",
    bad: 'let xs = array { "a" =count }',
    good: 'let xs = array { "a" =title }',
  },
  {
    code: "let/item-type",
    bad: 'let xs = array { object { "a": "x" } object { "b": "y" } }',
    good: 'let xs = array { object { "a": "x" } object { "a": "y" } }',
  },
  {
    code: "let/context",
    bad: "component Card() { }\nlet xs = array { Card() }",
    good: 'component Card() { }\nlet xs = array { "card" }\nCard()',
  },
  { code: "syntax/item", bad: "let xs = array { p { } }", good: 'let xs = array { "p" }' },
  {
    code: "structure/context",
    bad: 'let xs = array { "a": "b" }',
    good: 'let xs = array { object { "a": "b" } }',
  },
  {
    code: "structure/duplicate-key",
    bad: 'let o = object { "a": "x" "a": "y" }',
    good: 'let o = object { "a": "x" "b": "y" }',
  },
  {
    code: "type/conditional-kind",
    bad: "p(title=(if title then title else count)) { }",
    good: 'p(title=(if title then title else "none")) { }',
  },
  {
    code: "type/conditional-html",
    bad: "component C(x) { p { =x } }\nC(x=(if count > 0 then body else title))",
    good: "component C(x) { p { =x } }\nC(x=(if count > 0 then body else body))",
  },
  {
    code: "component/conditional-prop",
    bad: "component C(x) { p { =x } }\nC(x=title if count > 0)",
    good: 'component C(x) { p { =x } }\nC(x=(if count > 0 then title else ""))',
  },
  {
    code: "component/conditional-prop",
    bad: "Widget(id=title if count > 0)",
    good: "Widget(id=title)",
    options: widget,
  },
];

describe("each diagnostic code is reported for its mistake only", () => {
  test.each(CASES.map((c) => [c.code, c.bad, c] as const))("%s: %s", (code, _, c) => {
    expect(codesOf(c.bad, c.options)).toContain(code);
    if (code !== "schema/items") expect(codesOf(c.good, c.options)).not.toContain(code);
  });
});

describe("checks of syntax trees built without the parser", () => {
  const loc = { line: 1, column: 1 };
  const options: CheckOptions = {
    schema,
    common: [],
    platformComponents: {},
    requiredComponents: [],
  };

  test("syntax/unknown-directive: an attribute name that starts with a colon", () => {
    const nodes: Node[] = [
      {
        kind: "element",
        tag: "p",
        attrs: [{ name: ":if", value: { kind: "static", value: "x" }, loc }],
        children: [],
        loc,
      },
    ];
    expect(check(nodes, options).map((d) => d.code)).toEqual(["syntax/unknown-directive"]);
  });

  test("type/position: a range outside the list of each", () => {
    const nodes: Node[] = [{ kind: "output", expr: { kind: "range", from: 1, to: 3, loc }, loc }];
    expect(check(nodes, options).map((d) => d.code)).toContain("type/position");
  });
});
