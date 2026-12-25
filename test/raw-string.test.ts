import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  formatTemplate,
  render,
  scan,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: { title: { type: "string", description: "title" } },
  required: ["title"],
};

const Q = '"""';

const codesOf = (source: string, extra: Partial<CheckOptions> = {}) =>
  checkTemplate(source, { schema, ...extra }).diagnostics.map((d) => d.code);

const renderOf = (source: string, extra: Partial<CheckOptions> = {}) => {
  const result = compileTemplate(source, { schema, ...extra });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  return render(result.program, { title: "T" });
};

describe("a raw string", () => {
  test("its text is taken as written: braces, backslashes, and quotes", () => {
    expect(renderOf(`pre { ${Q}a { b } \\{ \\n "c" {title}${Q} }`)).toBe(
      '<pre>a { b } \\{ \\n "c" {title}</pre>',
    );
  });

  test("it is escaped for its place like any other text", () => {
    expect(renderOf(`p { ${Q}a < b & c${Q} }`)).toBe("<p>a &lt; b &amp; c</p>");
    expect(renderOf(`p(title=${Q}a "b" <c>${Q}) { }`)).toBe(
      '<p title="a &quot;b&quot; &lt;c&gt;"></p>',
    );
  });

  test("it spans lines and keeps them", () => {
    expect(renderOf(`pre { ${Q}\n  a\n    b\n${Q} }`)).toBe("<pre>\n  a\n    b\n</pre>");
  });

  test("it is the text of style and script without a backslash before a brace", () => {
    const source = `style { ${Q}
  body { margin: 0 }
  a > b { color: red }
${Q} }
script { ${Q}if (a < b) { go({ x: 1 }) }${Q} }`;
    expect(renderOf(source, { security: false })).toBe(
      "<style>\n  body { margin: 0 }\n  a > b { color: red }\n</style>" +
        "<script>if (a < b) { go({ x: 1 }) }</script>",
    );
  });

  test("the end of the element is still refused in style and script", () => {
    expect(codesOf(`script { ${Q}a = '</script>'${Q} }`, { security: false })).toEqual([
      "structure/raw-text",
    ]);
  });

  test("it is a string in an expression", () => {
    expect(renderOf(`p { =${Q}{x}${Q} } p(class=${Q}a{b}${Q}) { }`)).toBe(
      '<p>{x}</p><p class="a{b}"></p>',
    );
    expect(renderOf(`let a = ${Q}x{y}${Q}\np { =a }`)).toBe("<p>x{y}</p>");
  });

  test("an empty raw string is empty text", () => {
    expect(renderOf(`p { ${Q}${Q} }`)).toBe("<p></p>");
  });

  test("an empty string followed by a string after a space is unchanged", () => {
    expect(renderOf('p { "" "a" }')).toBe("<p>a</p>");
  });

  test("a raw string that is not closed is reported", () => {
    expect(codesOf(`p { ${Q}abc }`)).toContain("syntax/string");
    expect(codesOf(`p(title=${Q}abc) { }`)).toContain("syntax/unclosed-string");
  });

  test("in an expression it cannot span lines", () => {
    expect(codesOf(`p { =${Q}a\nb${Q} }`)).not.toEqual([]);
  });
});

describe("tools on a raw string", () => {
  test("the scanner stays in the string until the closing quotes", () => {
    const source = `style { ${Q}a { "b" } // c${Q} } p { }`;
    expect(scan(source, source.indexOf("// c")).context).toBe("string");
    expect(scan(source, source.indexOf('"b"') + 1).context).toBe("string");
    expect(scan(source, source.length)).toEqual({ context: "code", brackets: [] });
  });

  test("the formatter leaves its lines as written", () => {
    const source = `style {\n${Q}\n      a {\n  b: c\n      }\n${Q}\n}\n`;
    expect(formatTemplate(source)).toBe(`style {\n  ${Q}\n      a {\n  b: c\n      }\n${Q}\n}\n`);
  });

  test("the formatter indents the code after it", () => {
    const source = `div {\nstyle { ${Q}a { }${Q} }\np { }\n}\n`;
    expect(formatTemplate(source)).toBe(`div {\n  style { ${Q}a { }${Q} }\n  p { }\n}\n`);
  });
});
