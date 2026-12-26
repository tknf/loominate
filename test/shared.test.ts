import { describe, expect, test } from "vite-plus/test";
import {
  checkShared,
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
    count: { type: "number", description: "count" },
    tags: { type: "array", description: "tags", maxItems: 5, items: str },
  },
  required: ["title", "site", "count", "tags"],
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "Page",
  site: "Site",
  count: 3,
  tags: ["x", "y"],
  ...overrides,
});

const layout = [
  "// Parts every page uses.",
  "component Header(title) { header { h1 { =title } Brand() } }",
  "component Brand() { small { =site } }",
  "component Footer() { footer { =site } }",
].join("\n");
const shared = { "layout.loom": layout };

const optionsFor = (extra: Partial<CheckOptions> = {}): CheckOptions => ({
  schema,
  common: ["site"],
  shared,
  ...extra,
});

const diagnosticsOf = (source: string, extra: Partial<CheckOptions> = {}) =>
  checkTemplate(source, optionsFor(extra)).diagnostics;

const codesOf = (source: string, extra: Partial<CheckOptions> = {}): string[] =>
  diagnosticsOf(source, extra).map((d) => d.code);

const compileOf = (source: string, extra: Partial<CheckOptions> = {}) => {
  const result = compileTemplate(source, optionsFor(extra));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.program;
};

describe("shared components", () => {
  test("a template places a component of a shared source", () => {
    const program = compileOf("Header(title=title)\nmain { =count }\nFooter()");
    expect(render(program, makeData())).toBe(
      "<header><h1>Page</h1><small>Site</small></header><main>3</main><footer>Site</footer>",
    );
  });

  test("a component of the template places a shared component", () => {
    const program = compileOf("component Page(t) { Header(title=t) }\nPage(t=title)");
    expect(render(program, makeData())).toBe("<header><h1>Page</h1><small>Site</small></header>");
  });

  test("a shared component sees its props and the common values only", () => {
    const bad = { "bad.loom": "component Bad() { p { =title } }" };
    const diagnostics = diagnosticsOf("Bad()", { shared: bad });
    expect(diagnostics.map((d) => d.code)).toEqual(["type/unknown-field"]);
    expect(diagnostics[0]?.loc).toEqual({ line: 1, column: 24, file: "bad.loom" });
  });

  test("a shared component is checked with the types of the props it is placed with", () => {
    const list = { "list.loom": "component List(items) { ul { each i in items { li { =i } } } }" };
    expect(codesOf("List(items=tags)", { shared: list })).toEqual([]);
    const diagnostics = diagnosticsOf("List(items=title)", { shared: list });
    expect(diagnostics.map((d) => d.code)).toEqual(["type/not-list"]);
    expect(diagnostics[0]?.loc.file).toBe("list.loom");
  });

  test("the syntax tree of the result is the template alone", () => {
    const result = checkTemplate("Footer()", optionsFor());
    expect(result.diagnostics).toEqual([]);
    expect(result.nodes.map((node) => node.kind)).toEqual(["element"]);
  });

  test("a shared component that is not reached is not compiled and not counted", () => {
    const program = compileOf("Footer()");
    expect(program.components.length).toBe(1);
    const big = {
      "big.loom": `component Big() { ${"p { } ".repeat(50)} }\ncomponent Small() { p { } }`,
    };
    expect(codesOf("Small()", { shared: big, limits: { nodes: 10 } })).toEqual([]);
    expect(codesOf("Big()", { shared: big, limits: { nodes: 10 } })).toEqual(["limit/nodes"]);
  });

  test("the program does not depend on the order of placements", () => {
    const one = compileOf("Footer()\nHeader(title=title)");
    const two = compileOf("if count > 0 { Header(title=title) }\nFooter()");
    expect(one.components.length).toBe(3);
    expect(two.components.length).toBe(3);
  });

  test("a template cannot define a component with the name of a shared component", () => {
    const diagnostics = diagnosticsOf("component Footer() { p { } }\nFooter()");
    expect(diagnostics.map((d) => d.code)).toEqual(["component/duplicate"]);
    expect(diagnostics[0]?.message).toContain("already defined in the shared components");
    expect(diagnostics[0]?.loc.file).toBeUndefined();
    expect(codesOf("component Footer() { p { } }")).toEqual(["component/duplicate"]);
  });

  test("a name defined in two shared sources is reported in the second source", () => {
    const two = { "a.loom": "component A() { p { } }", "b.loom": "component A() { p { } }" };
    const diagnostics = diagnosticsOf("A()", { shared: two });
    expect(diagnostics.map((d) => d.code)).toEqual(["component/duplicate"]);
    expect(diagnostics[0]?.loc.file).toBe("b.loom");
  });

  test("a shared source can only define components", () => {
    const loose = { "loose.loom": 'p { "x" }\nlet a = "b"\ncomponent C() { p { } }' };
    const diagnostics = diagnosticsOf("C()", { shared: loose });
    expect(diagnostics.map((d) => d.code)).toEqual(["shared/top-level"]);
    expect(diagnostics[0]?.loc).toEqual({ line: 1, column: 1, file: "loose.loom" });
  });

  test("a syntax error in a shared source is reported with its name", () => {
    const broken = { "broken.loom": "component C() { p { }" };
    const diagnostics = diagnosticsOf("p { }", { shared: broken });
    expect(diagnostics.map((d) => d.code)).toEqual(["structure/unclosed"]);
    expect(diagnostics[0]?.loc.file).toBe("broken.loom");
  });

  test("an unknown component is reported with the closest shared name", () => {
    const diagnostics = diagnosticsOf("Heade(title=title)\nHeader(title=title)");
    expect(diagnostics.map((d) => d.code)).toEqual(["component/unknown"]);
    expect(diagnostics[0]?.message).toContain("did you mean `Header`?");
  });

  test("a recursive shared component keeps its depth limit", () => {
    const tree = {
      "tree.loom": "component Tree(n) depth 3 { ul { li { =n } Tree(n=n) } }",
    };
    const program = compileOf("Tree(n=count)", { shared: tree });
    expect(render(program, makeData())).toBe(
      "<ul><li>3</li><ul><li>3</li><ul><li>3</li></ul></ul></ul>",
    );
  });

  test("a required component may be placed inside a shared component", () => {
    const wrap = { "wrap.loom": "component Wrap() { Buy(id=site) }" };
    const options = {
      shared: wrap,
      platformComponents: { Buy: { props: ["id"] } },
      requiredComponents: ["Buy"],
    };
    expect(codesOf("Wrap()", options)).toEqual([]);
    expect(codesOf("p { }", options)).toEqual(["component/required-missing"]);
  });

  test("shared components work in the data form", () => {
    const data = { "data.loom": 'component Meta() { "site": =site }' };
    const program = compileOf('object { "n": =count Meta() }', { shared: data, format: "json" });
    expect(JSON.parse(render(program, makeData()))).toEqual({ n: 3, site: "Site" });
  });

  test("templates without shared sources behave as before", () => {
    expect(codesOf("Footer()", { shared: undefined })).toEqual(["component/unknown"]);
    expect(codesOf("p { }", { shared: {} })).toEqual([]);
  });
});

describe("checking shared sources on their own", () => {
  test("every component is checked without being placed", () => {
    expect(checkShared(shared, optionsFor()).diagnostics).toEqual([]);
    const bad = { "bad.loom": "component A() { p { } }\ncomponent B() { dvi { =missing } }" };
    const diagnostics = checkShared(bad, optionsFor()).diagnostics;
    expect(diagnostics.map((d) => d.code)).toEqual([
      "structure/unknown-element",
      "type/unknown-field",
    ]);
    expect(diagnostics.every((d) => d.loc.file === "bad.loom")).toBe(true);
  });

  test("required components of a view are not required of the shared sources", () => {
    const options = optionsFor({
      platformComponents: { Buy: { props: ["id"] } },
      requiredComponents: ["Buy"],
    });
    expect(checkShared(shared, options).diagnostics).toEqual([]);
  });

  test("syntax errors and an unknown format are reported", () => {
    expect(checkShared({ "a.loom": "component A() {" }, optionsFor()).diagnostics[0]?.code).toBe(
      "structure/unclosed",
    );
    expect(checkShared(shared, optionsFor({ format: "nope" })).diagnostics[0]?.code).toBe(
      "format/unknown",
    );
  });
});
