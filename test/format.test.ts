import { describe, expect, test } from "vite-plus/test";
import { formatTemplate, parse, scan, type Node } from "../src/index.ts";

/** A syntax tree without positions, to compare a template before and after formatting. */
const withoutLoc = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutLoc);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "loc")
      .map(([key, item]) => [key, withoutLoc(item)]),
  );
};

const treeOf = (source: string): unknown => {
  const result = parse(source);
  expect(result.diagnostics).toEqual([]);
  const nodes: readonly Node[] = result.nodes;
  return withoutLoc(nodes);
};

describe("formatTemplate", () => {
  test("indents by two spaces for each open brace", () => {
    const source = "ul.list {\neach t in tags {\n      li { =t }\n}\n   }\n";
    expect(formatTemplate(source)).toBe("ul.list {\n  each t in tags {\n    li { =t }\n  }\n}\n");
  });

  test("indents the lines of an attribute list and a parenthesized expression", () => {
    const source = 'a(\nhref=url\nclass=(\nif open then "a"\nelse "b"\n)\n) {\n=title\n}';
    expect(formatTemplate(source)).toBe(
      'a(\n  href=url\n  class=(\n    if open then "a"\n    else "b"\n  )\n) {\n  =title\n}\n',
    );
  });

  test("a line that starts with closing brackets is indented for what stays open", () => {
    expect(formatTemplate("div {\np {\n=a\n} }\n")).toBe("div {\n  p {\n    =a\n} }\n");
    expect(formatTemplate("if a {\n=a\n} else {\n=b\n}")).toBe("if a {\n  =a\n} else {\n  =b\n}\n");
  });

  test("removes trailing spaces and extra blank lines", () => {
    expect(formatTemplate("\n\np { }   \n\n\n\nh1 { }\t\n\n\n")).toBe("p { }\n\nh1 { }\n");
  });

  test("keeps the inside of a string that spans lines as written", () => {
    const source = 'p {\n"first  \n      second {\n   }  "   \n}\n';
    expect(formatTemplate(source)).toBe('p {\n  "first  \n      second {\n   }  "\n}\n');
  });

  test("braces in strings, embedded values, and comments do not change the indent", () => {
    const source = 'p {\n"a \\{ b"\n"{if x then "}" else "{"}"\n// } } }\n=x // {\n}\n';
    expect(formatTemplate(source)).toBe(
      'p {\n  "a \\{ b"\n  "{if x then "}" else "{"}"\n  // } } }\n  =x // {\n}\n',
    );
  });

  test("converts line endings of code to line feeds", () => {
    expect(formatTemplate("p {\r\n=a\r\n}\r\n")).toBe("p {\n  =a\n}\n");
  });

  test("an empty template and a template of blank lines format to nothing", () => {
    expect(formatTemplate("")).toBe("");
    expect(formatTemplate("  \n\n\t\n")).toBe("");
  });

  test("a comment on the last line without a line feed is kept", () => {
    expect(formatTemplate("p { }\n  // end  ")).toBe("p { }\n// end\n");
  });

  test("formatting twice gives the same text, and the syntax tree does not change", () => {
    const sources = [
      'component Card(work) {\narticle.card(id="w-{work.id}"\n  class="x" if work.on) {\nh2 { =work.title }\n}\n}\n\n\neach w in works { Card(work=w) } else { p { "none\n   yet" } }',
      'let menu = array {\nobject { "label": "Home" "url": "/" }\n// more\nobject { "label": "Books"\n"url": "/books" }\n}\nnav { each m in menu { a(href=m.url) { =m.label } } }',
      'p(title=(if a then "x"\nelse if b then "y"\n     else "z")) { "{a ?? "-"} and \\{" }',
    ];
    for (const source of sources) {
      const formatted = formatTemplate(source);
      expect(formatTemplate(formatted)).toBe(formatted);
      expect(treeOf(formatted)).toEqual(treeOf(source));
    }
  });

  test("a template that does not parse is still formatted", () => {
    expect(formatTemplate("p {\n=a\n")).toBe("p {\n  =a\n");
    expect(formatTemplate("}\n}\np { }")).toBe("}\n}\np { }\n");
  });
});

describe("formatting deep nesting", () => {
  test("indentation stops growing at 100 levels, so the output stays near the input in size", () => {
    const depth = 20_000;
    const formatted = formatTemplate("p {\n".repeat(depth) + "}\n".repeat(depth));
    const lines = formatted.split("\n");
    expect(lines[99]).toBe(`${"  ".repeat(99)}p {`);
    expect(lines[100]).toBe(`${"  ".repeat(100)}p {`);
    expect(lines[depth - 1]).toBe(`${"  ".repeat(100)}p {`);
    expect(lines[depth]).toBe(`${"  ".repeat(100)}}`);
    expect(lines[2 * depth - 1]).toBe("}");
    expect(formatTemplate(formatted)).toBe(formatted);
  });
});

describe("scan", () => {
  test("tells code, comments, strings, and embedded values apart", () => {
    const source = 'p(a="x {y ?? "z"} w") { =a } // c';
    const at = (text: string): string => scan(source, source.indexOf(text) + 1).context;
    expect(at("p(")).toBe("code");
    expect(at("x {")).toBe("string");
    expect(at("y ??")).toBe("embed");
    expect(at("z")).toBe("inner-string");
    expect(at("w")).toBe("string");
    expect(at("=a")).toBe("code");
    expect(at("c")).toBe("comment");
  });

  test("reports the open brackets around a position", () => {
    const source = 'div {\n  a(href=url class="x"';
    expect(scan(source).brackets).toEqual([
      { open: "{", offset: 4 },
      { open: "(", offset: 9 },
    ]);
    expect(scan(source, 4).brackets).toEqual([]);
  });

  test("an escaped quote and brace stay inside the string", () => {
    expect(scan('"a \\" b').context).toBe("string");
    expect(scan('"a \\{ b').context).toBe("string");
    expect(scan('"a { b').context).toBe("embed");
  });
});
