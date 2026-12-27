import { describe, expect, test } from "vite-plus/test";
import { applyFixes, compileTemplate, fixTemplate, parse, render } from "../src/index.ts";

/** The source after one pass of the fixes of the parser's diagnostics. */
const fixedOnce = (source: string): string => applyFixes(source, parse(source).diagnostics);

describe("fixes of diagnostics", () => {
  test.each([
    ["if a && b { }", "if a and b { }"],
    ["if a&&b { }", "if a and b { }"],
    ["if a || b { }", "if a or b { }"],
    ["if !a { }", "if not a { }"],
    ["if ! a { }", "if not a { }"],
    ["if a === b { }", "if a == b { }"],
    ["if a !== b { }", "if a != b { }"],
    ["if a = b { }", "if a == b { }"],
    ["=$title", "=title"],
    ['p(title="{title}") { }', "p(title=title) { }"],
    ['p(class="{if a then "x" else "y"}") { }', 'p(class=(if a then "x" else "y")) { }'],
    ["if a { } elsif b { }", "if a { } else if b { }"],
    ["if a { } elif b { }", "if a { } else if b { }"],
    ["if a { } elseif b { }", "if a { } else if b { }"],
    ["<!-- note -->", "// note"],
    ["/* note */", "// note"],
    ["<!---->", "//"],
    ["p { } <!-- note -->", "p { } // note"],
    ["{{ work.title }}", "=work.title"],
    ["{{title}}", "=title"],
    ["$title", "title"],
    ['p { "a {x && y}" }', 'p { "a {x and y}" }'],
    ['p(title="a {!x}") { }', 'p(title="a {not x}") { }'],
    ['h1 "Hello"', 'h1 { "Hello" }'],
    ["p.customer =order.x", "p.customer { =order.x }"],
    ['li.empty(x=1) "None"', 'li.empty(x=1) { "None" }'],
    ['h1 "Order #{order.id}"', 'h1 { "Order #{order.id}" }'],
    ['p """raw { ok }"""', 'p { """raw { ok }""" }'],
    ['p "Hello" // note', 'p { "Hello" } // note'],
  ])("%s becomes %s", (source, expected) => {
    expect(fixedOnce(source)).toBe(expected);
  });

  test("fixing inline element content compiles and renders the expected HTML", () => {
    const source = ['h1 "Hello"', "p.customer =order.x", 'ul { li.empty(data-x="1") "None" }'].join(
      "\n",
    );
    const fixed = fixTemplate(source);
    expect(fixed).toBe(
      ['h1 { "Hello" }', "p.customer { =order.x }", 'ul { li.empty(data-x="1") "None" }'].join(
        "\n",
      ),
    );
    const single = [
      'h1 "Hello"',
      "p.customer =order.x",
      "ul {",
      '  li.empty(data-x="1") "None"',
      "}",
    ].join("\n");
    const fixedSingle = fixTemplate(single);
    const compiled = compileTemplate(fixedSingle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(render(compiled.program, { order: { x: "Alice" } })).toBe(
      '<h1>Hello</h1><p class="customer">Alice</p><ul><li class="empty" data-x="1">None</li></ul>',
    );
  });

  test.each([
    ["<!-- a --> p { }"],
    ["<!-- a\nb -->"],
    ['{{ a | date: "%Y" }}'],
    ["{{ a + 1 }}"],
    ["if a ? b : c { }"],
    ["unless a { }"],
    ["for item in list { }"],
    ["p { =missing +  1 }"],
    ['div { h1 "Hello" }'],
    ['p "hi" span { "there" }'],
  ])("%s has no certain correction", (source) => {
    expect(parse(source).diagnostics.length).toBeGreaterThan(0);
    expect(fixedOnce(source)).toBe(source);
  });

  test("a diagnostic carries the range and the text of its fix", () => {
    const [diagnostic] = parse("if a && b { }").diagnostics;
    expect(diagnostic?.fix).toEqual({ start: 5, end: 7, text: "and" });
  });

  test("a diagnostic without a certain correction has no fix field", () => {
    const [diagnostic] = parse("p { =a + 1 }").diagnostics;
    expect(diagnostic !== undefined && "fix" in diagnostic).toBe(false);
  });

  test("fixTemplate corrects every problem of an expression", () => {
    expect(fixTemplate("if a && b || !c && $d === e { }")).toBe(
      "if a and b or not c and d == e { }",
    );
  });

  test("a fixed template has no problems left", () => {
    const source = [
      "<!-- list -->",
      "if items && !empty {",
      '  p(title="{title}") { {{ title }} }',
      "} elsif other {",
      "  =$other",
      "}",
    ].join("\n");
    const fixed = fixTemplate(source);
    expect(parse(fixed).diagnostics).toEqual([]);
    expect(fixed).toBe(
      [
        "// list",
        "if items and not empty {",
        "  p(title=title) { =title }",
        "} else if other {",
        "  =other",
        "}",
      ].join("\n"),
    );
  });

  test("a template without problems is returned as it is", () => {
    const source = 'p(title="a") { =title }';
    expect(fixTemplate(source)).toBe(source);
  });

  test("a template is fixed by the base shape of its format", () => {
    const source = 'object { "a": { "b": =x } }';
    expect(fixTemplate(source)).toBe(source);
    expect(fixTemplate(source, "data")).toBe('object { "a": object { "b": =x } }');
  });

  test("fixing a fixed template changes nothing", () => {
    const fixed = fixTemplate("if a && b { } elsif !c { }");
    expect(fixTemplate(fixed)).toBe(fixed);
  });

  test("fixTemplate stops after a bounded number of passes", () => {
    const source = `if ${Array.from({ length: 200 }, () => "a").join(" && ")} { }`;
    const fixed = fixTemplate(source);
    expect(fixed.split(" and ").length - 1).toBe(50);
    expect(fixTemplate(fixTemplate(fixTemplate(fixed)))).not.toContain("&&");
  });
});

describe("applying fixes", () => {
  const at = (start: number, end: number, text: string) => ({
    code: "x",
    message: "x",
    loc: { line: 1, column: 1 },
    fix: { start, end, text },
  });

  test("fixes are applied in the order of their positions", () => {
    expect(applyFixes("abcdef", [at(4, 5, "E"), at(0, 1, "A")])).toBe("AbcdEf");
  });

  test("a fix that overlaps an applied one is left out", () => {
    expect(applyFixes("abcdef", [at(0, 3, "X"), at(2, 4, "Y")])).toBe("Xdef");
  });

  test("a fix outside the source is left out", () => {
    expect(applyFixes("abc", [at(2, 9, "X"), at(-1, 1, "Y"), at(2, 1, "Z")])).toBe("abc");
  });

  test("a fix whose offsets are not whole numbers is left out", () => {
    expect(applyFixes("abc", [at(1.5, 2, "X"), at(Number.NaN, 2, "Y"), at(0, 2.5, "Z")])).toBe(
      "abc",
    );
  });

  test("a fix can insert and delete", () => {
    expect(applyFixes("abc", [at(1, 1, "-"), at(2, 3, "")])).toBe("a-b");
  });
});
