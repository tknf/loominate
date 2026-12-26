import { describe, expect, test } from "vite-plus/test";
import { checkTemplate, fixTemplate, type Diagnostic, type JsonSchema } from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    work: {
      type: "object",
      description: "work",
      properties: {
        title: str,
        author: {
          type: "object",
          description: "author",
          properties: { name: str },
          required: ["name"],
        },
      },
      required: ["title", "author"],
    },
  },
  required: ["title", "work"],
};

const diagnosticsOf = (source: string): readonly Diagnostic[] =>
  checkTemplate(source, { schema, messages: { hello: "Hi {name}" } }).diagnostics;

/** The source with the suggestion of its first diagnostic written in. */
const accepted = (source: string): string | undefined => {
  const suggestion = diagnosticsOf(source)[0]?.suggestion;
  if (suggestion === undefined) return undefined;
  const lines = source.split("\n");
  const index = suggestion.loc.line - 1;
  const line = lines[index] ?? "";
  const start = suggestion.loc.column - 1;
  lines[index] = line.slice(0, start) + suggestion.text + line.slice(start + suggestion.length);
  return lines.join("\n");
};

describe("the closest name as a suggestion", () => {
  test.each([
    ["p { =titel }", "p { =title }"],
    ["p { =work.titel | upcase }", "p { =work.title | upcase }"],
    ["p { =work.author.nmae }", "p { =work.author.name }"],
    ["p {\n  =work.author.nmae\n}", "p {\n  =work.author.name\n}"],
    ['p(title="by {work.author.nmae}") { }', 'p(title="by {work.author.name}") { }'],
    ["p { =title | upcsae }", "p { =title | upcase }"],
    ["p { =title |   upcsae }", "p { =title |   upcase }"],
    ['p { ="helo" | t(name=title) }', 'p { ="hello" | t(name=title) }'],
    ['p { ="hello" | t(nmae=title) }', 'p { ="hello" | t(name=title) }'],
    ['p { ="""helo""" | t(name=title) }', 'p { ="""hello""" | t(name=title) }'],
    ["dvi { }", "div { }"],
    ["  sectoin.card { }", "  section.card { }"],
    ["component Card() { p { } }\nCrad()", "component Card() { p { } }\nCard()"],
  ])("%s becomes %s", (source, expected) => {
    expect(accepted(source)).toBe(expected);
    expect(diagnosticsOf(expected).filter((d) => d.suggestion !== undefined)).toEqual([]);
  });

  test("a name with no close name has no suggestion", () => {
    expect(diagnosticsOf("p { =zzzzzzzz }")[0]?.code).toBe("type/unknown-field");
    expect(accepted("p { =zzzzzzzz }")).toBeUndefined();
  });

  test("a word of another language keeps its hint and has no suggestion", () => {
    expect(accepted("p { =title | length }")).toBeUndefined();
    expect(accepted("end { }")).toBeUndefined();
  });

  test("a suggestion is never applied by fixTemplate", () => {
    const source = "p { =titel }";
    expect(diagnosticsOf(source)[0]?.fix).toBeUndefined();
    expect(fixTemplate(source)).toBe(source);
  });

  test("a diagnostic without a closest name has no suggestion field", () => {
    const [diagnostic] = diagnosticsOf("p { =work }");
    expect(diagnostic !== undefined && "suggestion" in diagnostic).toBe(false);
  });
});
