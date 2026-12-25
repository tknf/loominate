import { describe, expect, test } from "vite-plus/test";
import {
  IR_VERSION,
  IrVersionError,
  checkTemplate,
  compileTemplate,
  render,
  type JsonSchema,
  type Program,
} from "../src/index.ts";

const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: { title: { type: "string", description: "title" } },
  required: ["title"],
};

const compileOf = (source: string): Program => {
  const result = compileTemplate(source, { schema });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.program;
};

describe("options with defaults", () => {
  test("a template is checked with the schema alone", () => {
    expect(checkTemplate("p { =title }", { schema }).diagnostics).toEqual([]);
  });

  test("a program is rendered without options", () => {
    expect(render(compileOf("p { =title }"), { title: "A" })).toBe("<p>A</p>");
  });

  test("an unknown component is reported without platform components", () => {
    const codes = checkTemplate("Card()", { schema }).diagnostics.map((d) => d.code);
    expect(codes).toEqual(["component/unknown"]);
  });

  test("the default operation limit applies when no limit is given", () => {
    const program = compileOf("p { =title }");
    expect(() => render(program, { title: "A" }, { limit: 1 })).toThrow(
      "render operation count exceeded the limit of 1",
    );
    expect(render(program, { title: "A" }, {})).toBe("<p>A</p>");
  });
});

describe("IR version", () => {
  test("a compiled program carries the IR version of the engine", () => {
    expect(compileOf("p { }").version).toBe(IR_VERSION);
  });

  test("a program of another IR version is rejected", () => {
    const stale: Program = { ...compileOf("p { }"), version: IR_VERSION + 1 };
    expect(() => render(stale, {})).toThrow(IrVersionError);
    expect(() => render(stale, {})).toThrow("compile the template again");
  });

  test("a stored program without a version is rejected", () => {
    const stored = { ...compileOf("p { }") };
    Reflect.deleteProperty(stored, "version");
    expect(() => render(stored, {})).toThrow(IrVersionError);
  });
});
