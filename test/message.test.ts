import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  parse,
  render,
  RenderLimitError,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    name: str,
    count: { type: "number", description: "count" },
    open: { type: "boolean", description: "open" },
    note: { type: ["string", "null"], description: "note" },
    body: { type: "string", description: "body", contentMediaType: "text/html" },
    tags: { type: "array", description: "tags", items: str, maxItems: 5 },
  },
  required: ["name", "count", "open", "note", "body", "tags"],
};

const data = { name: "Ada", count: 3, open: true, note: null, body: "<b>x</b>", tags: ["a"] };

const messages = {
  greeting: "Hello, {name}!",
  items: "{count} items for {name}",
  plain: "No values",
  twice: "{name} and {name}",
};

const diagnosticsOf = (source: string, options: Partial<CheckOptions> = { messages }) =>
  checkTemplate(source, { schema, ...options }).diagnostics;

const codesOf = (source: string, options?: Partial<CheckOptions>): string[] =>
  diagnosticsOf(source, options).map((d) => d.code);

const renderOf = (
  source: string,
  translated: Readonly<Record<string, string>> = messages,
  input: unknown = data,
  maxOutput?: number,
): string => {
  const result = compileTemplate(source, { schema, messages });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return render(result.program, input, { context: { messages: translated }, maxOutput });
};

describe("values passed to a message", () => {
  test("a value replaces the placeholder of its name", () => {
    expect(renderOf('p { ="greeting" | t(name=name) }')).toBe("<p>Hello, Ada!</p>");
  });

  test("several values are passed in any order", () => {
    expect(renderOf('p { ="items" | t(name=name, count=count) }')).toBe("<p>3 items for Ada</p>");
  });

  test("a placeholder written twice is replaced twice", () => {
    expect(renderOf('p { ="twice" | t(name=name) }')).toBe("<p>Ada and Ada</p>");
  });

  test("a message without placeholders takes no values", () => {
    expect(renderOf('p { ="plain" | t }')).toBe("<p>No values</p>");
  });

  test("a value is an expression: a literal, a fallback, an inline if, or a filter result", () => {
    expect(renderOf('p { ="greeting" | t(name="you") }')).toBe("<p>Hello, you!</p>");
    expect(renderOf('p { ="greeting" | t(name=note ?? "guest") }')).toBe("<p>Hello, guest!</p>");
    expect(renderOf('p { ="greeting" | t(name=if open then "in" else "out") }')).toBe(
      "<p>Hello, in!</p>",
    );
    expect(renderOf('p { ="greeting" | t(name=name | upcase) }')).toBe("<p>Hello, ADA!</p>");
  });

  test("the values may span lines", () => {
    expect(renderOf('p { ="items" | t(\n  count=count,\n  name=name\n) }')).toBe(
      "<p>3 items for Ada</p>",
    );
  });

  test("the filled message is escaped as a whole", () => {
    const source = 'p(title="greeting" | t(name=name)) { ="greeting" | t(name=name) }';
    expect(renderOf(source, messages, { ...data, name: '<i>"&' })).toBe(
      '<p title="Hello, &lt;i&gt;&quot;&amp;!">Hello, &lt;i&gt;"&amp;!</p>',
    );
  });

  test("a value is not scanned for placeholders", () => {
    const source = 'p { ="items" | t(count=count, name=name) }';
    expect(renderOf(source, messages, { ...data, name: "{count}" })).toBe(
      "<p>3 items for {count}</p>",
    );
  });

  test("the message of another language may leave out or add a placeholder", () => {
    const source = 'p { ="greeting" | t(name=name) }';
    expect(renderOf(source, { greeting: "Welcome" })).toBe("<p>Welcome</p>");
    expect(renderOf(source, { greeting: "{name} ({since})" })).toBe("<p>Ada ({since})</p>");
  });

  test("a key without a message at render time is output as the key", () => {
    expect(renderOf('p { ="greeting" | t(name=name) }', {})).toBe("<p>greeting</p>");
  });

  test("a message named like an inherited property is not looked up", () => {
    const result = compileTemplate('p { ="constructor" | t(name=name) }', { schema });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(render(result.program, data)).toBe("<p>constructor</p>");
  });

  test("the result can be passed to a component and to another filter", () => {
    const source =
      'component Note(text) { em { =text } }\nNote(text="greeting" | t(name=name)) p { ="greeting" | t(name=name) | upcase }';
    expect(renderOf(source)).toBe("<em>Hello, Ada!</em><p>HELLO, ADA!</p>");
  });

  test("two uses with different values keep their own values", () => {
    const source = 'p { ="greeting" | t(name=name) } p { ="greeting" | t(name="Bo") }';
    expect(renderOf(source)).toBe("<p>Hello, Ada!</p><p>Hello, Bo!</p>");
  });

  test("rendering stops before building a message over the output limit", () => {
    const source = 'p { ="twice" | t(name=name) }';
    const long = { ...data, name: "x".repeat(600) };
    expect(() => renderOf(source, messages, long, 1000)).toThrow(RenderLimitError);
    expect(renderOf(source, messages, { ...data, name: "x".repeat(400) }, 1000)).toHaveLength(812);
  });

  test("the output is the same on every render", () => {
    const source = 'p { ="items" | t(name=name, count=count) }';
    expect(renderOf(source)).toBe(renderOf(source));
  });
});

describe("checking the values passed to a message", () => {
  test("a value the message has no placeholder for is an error with the closest name", () => {
    const [diagnostic] = diagnosticsOf('p { ="greeting" | t(nme=name) }');
    expect(diagnostic?.code).toBe("filter/unknown-placeholder");
    expect(diagnostic?.message).toContain("did you mean `name`?");
  });

  test("a placeholder without a value is an error that shows how to pass it", () => {
    const diagnostics = diagnosticsOf('p { ="items" | t(name=name) }');
    expect(diagnostics.map((d) => d.code)).toEqual(["filter/missing-placeholder"]);
    expect(diagnostics[0]?.message).toContain('"items" | t(count=...)');
    expect(codesOf('p { ="greeting" | t }')).toEqual(["filter/missing-placeholder"]);
  });

  test("a value passed to a message without placeholders is an error", () => {
    expect(codesOf('p { ="plain" | t(name=name) }')).toEqual(["filter/unknown-placeholder"]);
  });

  test("a value passed twice is an error", () => {
    expect(codesOf('p { ="greeting" | t(name=name, name=name) }')).toEqual(["filter/argument"]);
  });

  test("a value must be a string or a number", () => {
    expect(codesOf('p { ="greeting" | t(name=open) }')).toEqual(["filter/type"]);
    expect(codesOf('p { ="greeting" | t(name=tags) }')).toEqual(["filter/type"]);
  });

  test("a value that may be null needs a fallback or a check", () => {
    const [diagnostic] = diagnosticsOf('p { ="greeting" | t(name=note) }');
    expect(diagnostic?.code).toBe("type/nullable");
    expect(diagnostic?.message).toContain('name=note ?? "..."');
    expect(codesOf('if note { p { ="greeting" | t(name=note) } }')).toEqual([]);
  });

  test("an HTML value cannot be put in a message", () => {
    expect(codesOf('p { ="greeting" | t(name=body) }')).toEqual(["filter/type"]);
  });

  test("an unknown name in a value is reported", () => {
    expect(codesOf('p { ="greeting" | t(name=nam) }')).toEqual(["type/unknown-field"]);
  });

  test("the keys of the messages are known to t", () => {
    const [diagnostic] = diagnosticsOf('p { ="greting" | t(name=name) }');
    expect(diagnostic?.code).toBe("filter/unknown-message");
    expect(diagnostic?.message).toContain("did you mean `greeting`?");
  });

  test("a key listed in messageKeys only is known, and its values are not matched", () => {
    const options = { messages, messageKeys: ["extra"] };
    expect(codesOf('p { ="extra" | t(any=name) }', options)).toEqual([]);
    expect(codesOf('p { ="greeting" | t(nme=name) }', options)).toEqual([
      "filter/unknown-placeholder",
      "filter/missing-placeholder",
    ]);
    expect(codesOf('p { ="other" | t }', options)).toEqual(["filter/unknown-message"]);
  });

  test("without messages the values are still type-checked", () => {
    expect(codesOf('p { ="greeting" | t(name=name) }', {})).toEqual([]);
    expect(codesOf('p { ="greeting" | t(name=open) }', {})).toEqual(["filter/type"]);
  });

  test("only t takes values by name", () => {
    const [diagnostic] = diagnosticsOf("p { =name | upcase(to=name) }");
    expect(diagnostic?.code).toBe("filter/argument");
    expect(diagnostic?.message).toContain("only `t` does");
  });

  test("a value passed without a name shows how to name it", () => {
    const [diagnostic] = diagnosticsOf('p { ="greeting" | t(name) }');
    expect(diagnostic?.message).toContain("t(count=cart.count)");
    expect(codesOf('p { ="greeting" | t("Ada") }')).toEqual([
      "filter/missing-placeholder",
      "filter/type",
    ]);
  });

  test("a message key must be a string literal", () => {
    expect(codesOf("p { =name | t(name=name) }")).toEqual(["filter/argument"]);
  });

  test("an operator of another language in a value is reported", () => {
    const [diagnostic] = diagnosticsOf('p { ="greeting" | t(name=count + 1) }');
    expect(diagnostic?.code.startsWith("syntax/")).toBe(true);
  });

  test("a comparison is not a value", () => {
    expect(codesOf('p { ="greeting" | t(name=count == 1) }')).toContain("type/position");
  });
});

describe("a filtered string as an attribute value", () => {
  test("a quoted string followed by a filter is an expression", () => {
    expect(renderOf('p(title="plain" | t) { }')).toBe('<p title="No values"></p>');
    expect(renderOf('p(title="greeting" | t(name=name) class="x") { }')).toBe(
      '<p title="Hello, Ada!" class="x"></p>',
    );
  });

  test("a quoted string alone stays static text", () => {
    expect(renderOf('p(title="plain" class="x") { }')).toBe('<p title="plain" class="x"></p>');
  });

  test("a component takes a filtered string as a prop", () => {
    const source = 'component Note(text) { em { =text } }\nNote(text="plain" | t)';
    expect(renderOf(source)).toBe("<em>No values</em>");
  });
});

describe("parsing values passed to a filter", () => {
  test("a filter without named values has no named field", () => {
    const { nodes } = parse('="plain" | t');
    expect(JSON.stringify(nodes)).not.toContain("named");
  });

  test("named values keep their names in order", () => {
    const { nodes, diagnostics } = parse('="items" | t(count=count, name=name)');
    expect(diagnostics).toEqual([]);
    expect(JSON.stringify(nodes)).toContain('"name":"count"');
  });

  test("an unclosed list of values is an error", () => {
    expect(parse('="items" | t(count=count').diagnostics).toHaveLength(1);
  });
});
