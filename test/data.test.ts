import { describe, expect, test } from "vite-plus/test";
import { validateData, type JsonSchema } from "../src/index.ts";

const str: JsonSchema = { type: "string", description: "string" };
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    title: str,
    count: { type: "integer", description: "count" },
    price: { type: "number", description: "price" },
    open: { type: "boolean", description: "open" },
    note: { type: ["string", "null"], description: "note" },
    day: { type: "string", format: "date", description: "day" },
    at: { type: "string", format: "date-time", description: "at" },
    tags: { type: "array", description: "tags", maxItems: 2, items: str },
    cover: {
      description: "cover",
      anyOf: [
        { type: "null" },
        { type: "object", properties: { src: str, alt: str }, required: ["src"] },
      ],
    },
    sections: {
      type: "array",
      description: "sections",
      maxItems: 5,
      items: {
        description: "section",
        anyOf: [
          {
            type: "object",
            properties: { kind: { const: "text" }, body: str },
            required: ["kind", "body"],
          },
          {
            type: "object",
            properties: { kind: { const: "image" }, src: str, width: { type: "number" } },
            required: ["kind", "src", "width"],
          },
        ],
      },
    },
    tree: { $ref: "#/$defs/node" },
    "odd key": str,
  },
  required: ["title", "count"],
  $defs: {
    node: {
      type: "object",
      description: "node",
      properties: {
        name: str,
        children: {
          type: "array",
          description: "children",
          maxItems: 3,
          items: { $ref: "#/$defs/node" },
        },
      },
      required: ["name", "children"],
    },
  },
};

const makeData = (overrides: Record<string, unknown> = {}) => ({
  title: "Page",
  count: 3,
  ...overrides,
});

const problemsOf = (overrides: Record<string, unknown>, limit?: number) =>
  validateData(schema, makeData(overrides), limit).map((p) => `${p.path} ${p.message}`);

describe("data that matches its definition", () => {
  test("required fields alone", () => {
    expect(problemsOf({})).toEqual([]);
  });

  test("every kind of field", () => {
    expect(
      problemsOf({
        price: 1.5,
        open: false,
        note: null,
        day: "2026-12-01",
        at: "2026-12-01T10:00:00+09:00",
        tags: ["a", "b"],
        cover: { src: "/a.png" },
        sections: [
          { kind: "text", body: "x" },
          { kind: "image", src: "/a.png", width: 3 },
        ],
        tree: { name: "a", children: [{ name: "b", children: [] }] },
        "odd key": "x",
        extra: 1,
      }),
    ).toEqual([]);
  });

  test("a field that may be null", () => {
    expect(problemsOf({ note: null, cover: null })).toEqual([]);
  });
});

describe("data that does not match its definition", () => {
  test.each([
    [{ title: 3 }, "$.title must be string, but is number"],
    [{ title: null }, "$.title must be string, but is null"],
    [{ count: 1.5 }, "$.count must be integer, but is number"],
    [{ count: "3" }, "$.count must be integer, but is string"],
    [{ open: "yes" }, "$.open must be boolean, but is string"],
    [{ note: 1 }, "$.note must be string or null, but is number"],
    [{ tags: "a" }, "$.tags must be array, but is string"],
    [{ tags: [1] }, "$.tags[0] must be string, but is number"],
    [{ tags: ["a", "b", "c"] }, "$.tags has 3 items, but the definition allows at most 2"],
    [{ day: "12/01/2026" }, "$.day must be a date like 2026-12-01"],
    [{ at: "yesterday" }, "$.at must be a date-time like 2026-12-01T10:00:00Z"],
    [{ cover: {} }, "$.cover.src is missing"],
    [{ cover: "x" }, "$.cover must be null or object, but is string"],
    [{ "odd key": 1 }, '$["odd key"] must be string, but is number'],
  ])("%j", (overrides, problem) => {
    expect(problemsOf(overrides)).toEqual([problem]);
  });

  test("a missing required field", () => {
    expect(validateData(schema, { title: "x" })).toEqual([
      { path: "$.count", message: "is missing" },
    ]);
  });

  test("data of another shape than the definition", () => {
    expect(validateData(schema, [])).toEqual([
      { path: "$", message: "must be object, but is array" },
    ]);
    expect(validateData(schema, null)).toEqual([
      { path: "$", message: "must be object, but is null" },
    ]);
  });

  test("an object of several kinds is checked as the kind it names", () => {
    expect(problemsOf({ sections: [{ kind: "image", src: 1 }] })).toEqual([
      "$.sections[0].width is missing",
      "$.sections[0].src must be string, but is number",
    ]);
    expect(problemsOf({ sections: [{ kind: "video" }] })).toEqual([
      '$.sections[0].kind must be "text"',
    ]);
  });

  test("a value deep in a recursive definition", () => {
    const tree = { name: "a", children: [{ name: "b", children: [{ name: 3, children: [] }] }] };
    expect(problemsOf({ tree })).toEqual([
      "$.tree.children[0].children[0].name must be string, but is number",
    ]);
  });

  test("a field outside a closed definition", () => {
    const closed: JsonSchema = {
      type: "object",
      description: "closed",
      properties: { a: str },
      additionalProperties: false,
    };
    expect(validateData(closed, { a: "x", b: 1 })).toEqual([
      { path: "$.b", message: "is not in the definition" },
    ]);
  });

  test("a key such as __proto__ is a key", () => {
    const data: unknown = JSON.parse('{"title":"x","count":1,"__proto__":{"a":1}}');
    expect(validateData(schema, data)).toEqual([]);
  });
});

describe("limits of the check", () => {
  test("at most the given number of problems", () => {
    const wide: JsonSchema = {
      type: "array",
      description: "list",
      maxItems: 1000,
      items: str,
    };
    const data = Array.from({ length: 500 }, () => 1);
    expect(validateData(wide, data)).toHaveLength(20);
    expect(validateData(wide, data, 3)).toHaveLength(3);
  });

  test("data nested deeper than the check follows is reported", () => {
    let tree: unknown = { name: "leaf", children: [] };
    for (let i = 0; i < 300; i++) tree = { name: "n", children: [tree] };
    const [problem] = problemsOf({ tree });
    expect(problem).toMatch(/is nested too deeply to check$/);
  });

  test("data nested less deeply is checked through its kinds", () => {
    const union: JsonSchema = {
      description: "node",
      anyOf: [
        {
          type: "object",
          properties: { kind: { const: "a" }, child: { $ref: "#/$defs/node" } },
          required: ["kind"],
        },
        {
          type: "object",
          properties: { kind: { const: "b" }, child: { $ref: "#/$defs/node" } },
          required: ["kind"],
        },
      ],
    };
    const root: JsonSchema = {
      type: "object",
      description: "root",
      properties: { node: { $ref: "#/$defs/node" } },
      $defs: { node: union },
    };
    let node: unknown = { kind: "a" };
    for (let i = 0; i < 150; i++) node = { kind: i % 2 === 0 ? "b" : "a", child: node };
    expect(validateData(root, { node })).toEqual([]);
  });

  test("a choice that includes itself is not followed without end", () => {
    const loop: JsonSchema = {
      type: "object",
      description: "root",
      properties: { a: { $ref: "#/$defs/loop" } },
      $defs: { loop: { description: "loop", anyOf: [{ $ref: "#/$defs/loop" }] } },
    };
    expect(validateData(loop, { a: 1 })).toEqual([
      { path: "$.a", message: "is nested too deeply to check" },
    ]);
  });

  test("a definition the checker rejects gives no problems", () => {
    const broken: unknown = { type: 3 };
    expect(validateData(broken as JsonSchema, { a: 1 })).toEqual([]);
  });

  test("distinguishes date vs date-time, rejects invalid calendar dates, and clamps negative limits", () => {
    expect(problemsOf({ day: "2026-12-01T10:00:00Z" })).toEqual([
      "$.day must be a date like 2026-12-01",
    ]);
    expect(problemsOf({ at: "2026-12-01" })).toEqual([
      "$.at must be a date-time like 2026-12-01T10:00:00Z",
    ]);
    expect(problemsOf({ day: "2026-02-30" })).toEqual(["$.day must be a date like 2026-12-01"]);
    expect(problemsOf({ at: "2026-12-01T25:00:00Z" })).toEqual([
      "$.at must be a date-time like 2026-12-01T10:00:00Z",
    ]);
    expect(problemsOf({ title: 3 }, -5)).toEqual([]);
    expect(problemsOf({ title: 3 }, 0)).toEqual([]);
  });

  test("caps additionalProperties: false errors at limit", () => {
    const strict: JsonSchema = {
      type: "object",
      description: "strict",
      properties: {},
      additionalProperties: false,
    };
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
    expect(validateData(strict, many, 5)).toHaveLength(5);
  });
});
