import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compileTemplate,
  render,
  RenderLimitError,
  type JsonSchema,
} from "../src/index.ts";
import { BUILTIN_FILTERS, type FilterRunContext } from "../src/filters.ts";

const context: FilterRunContext = {
  timeZoneOffset: 0,
  plural: () => "other",
  messages: { hello: "Hello" },
  maxOutput: 1000,
};
const run = (
  name: string,
  input: unknown,
  args: readonly (string | number | boolean | null)[] = [],
) => {
  const filter = BUILTIN_FILTERS[name];
  if (filter === undefined) throw new Error(`no filter ${name}`);
  return filter.run(input, args, context);
};

describe("string filters", () => {
  test("upcase, downcase, and strip", () => {
    expect(run("upcase", "aBc")).toBe("ABC");
    expect(run("downcase", "aBc")).toBe("abc");
    expect(run("strip", "  a b \n")).toBe("a b");
  });

  test("truncate counts code points and appends an ellipsis only when it cuts", () => {
    expect(run("truncate", "abcdef", [3])).toBe("abc…");
    expect(run("truncate", "abc", [3])).toBe("abc");
    expect(run("truncate", "😀😀😀", [2])).toBe("😀😀…");
    expect(run("truncate", "abc", [0])).toBe("…");
  });

  test("size counts code points of a string and items of a list", () => {
    expect(run("size", "😀a")).toBe(2);
    expect(run("size", [1, 2, 3])).toBe(3);
  });
});

describe("list filters", () => {
  test("first and last return null for an empty list", () => {
    expect(run("first", [1, 2])).toBe(1);
    expect(run("last", [1, 2])).toBe(2);
    expect(run("first", [])).toBeNull();
    expect(run("last", [])).toBeNull();
  });

  test("take, skip, and reverse do not change the input", () => {
    const list = [1, 2, 3];
    expect(run("take", list, [2])).toEqual([1, 2]);
    expect(run("skip", list, [2])).toEqual([3]);
    expect(run("reverse", list)).toEqual([3, 2, 1]);
    expect(list).toEqual([1, 2, 3]);
  });

  test("where compares own properties only", () => {
    const inherited = Object.create({ kind: "a" });
    const list = [{ kind: "a" }, { kind: "b" }, inherited];
    expect(run("where", list, ["kind", "a"])).toEqual([{ kind: "a" }]);
  });

  test("join aborts before building a string longer than the output limit", () => {
    expect(run("join", ["a", "b"], [", "])).toBe("a, b");
    expect(() => run("join", ["x".repeat(600), "y".repeat(600)], [""])).toThrow(RenderLimitError);
  });
});

describe("date and number filters", () => {
  test("date formats a date and converts a date-time to the time zone", () => {
    expect(run("date", "2026-12-01", ["YYYY/MM/DD"])).toBe("2026/12/01");
    expect(run("date", "2026-12-01", ["M/D"])).toBe("12/1");
    const tokyo = { ...context, timeZoneOffset: 540 };
    const filter = BUILTIN_FILTERS["date"];
    expect(filter?.run("2026-12-31T20:30:00Z", ["YYYY-MM-DD HH:mm"], tokyo)).toBe(
      "2027-01-01 05:30",
    );
    expect(filter?.run("2026-12-01T10:00:00+09:00", ["H:mm"], context)).toBe("1:00");
  });

  test("date returns a value that is not ISO 8601 unchanged", () => {
    expect(run("date", "December 1", ["YYYY"])).toBe("December 1");
  });

  test("number groups the integer part in threes", () => {
    expect(run("number", 1234567)).toBe("1,234,567");
    expect(run("number", -1234.5)).toBe("-1,234.5");
    expect(run("number", 999)).toBe("999");
  });
});

describe("message filter", () => {
  test("t replaces a known key and keeps an unknown key", () => {
    expect(run("t", "hello")).toBe("Hello");
    expect(run("t", "bye")).toBe("bye");
    expect(run("t", "toString")).toBe("toString");
  });
});

describe("filter checks in templates", () => {
  const str: JsonSchema = { type: "string", description: "s" };
  const schema: JsonSchema = {
    type: "object",
    description: "page",
    properties: {
      title: str,
      count: { type: "number", description: "n" },
      day: { type: "string", format: "date", description: "d" },
      tags: { type: "array", description: "l", maxItems: 5, items: str },
      optTags: {
        type: "array",
        description: "l",
        maxItems: 5,
        items: { type: ["string", "null"], description: "s" },
      },
      items: {
        type: "array",
        description: "l",
        maxItems: 5,
        items: {
          type: "object",
          description: "o",
          properties: { kind: str, n: { type: "number", description: "n" } },
          required: ["kind", "n"],
        },
      },
    },
    required: ["title", "count", "day", "tags", "optTags", "items"],
  };
  const codes = (source: string) =>
    checkTemplate(source, {
      schema,
      common: [],
      platformComponents: {},
      requiredComponents: [],
    }).diagnostics.map((d) => d.code);

  test.each([
    ["=count | upcase", "filter/type"],
    ["=title | truncate", "filter/type"],
    ["=title | truncate(-1)", "filter/type"],
    ["=count | size", "filter/type"],
    ['=title | date("YYYY")', "filter/type"],
    ["=title | number", "filter/type"],
    ['=optTags | join(",")', "filter/type"],
    ['each i in items | where("kind", 1) { }', "filter/type"],
    ['each i in items | where("missing", "a") { }', "filter/type"],
    ["each t in tags | take(1.5) { }", "filter/type"],
    ["=title | nope", "filter/unknown"],
  ])("%s reports %s", (source, code) => {
    expect(codes(source)).toContain(code);
  });

  test.each([
    "=count | number",
    '=day | date("YYYY")',
    '=tags | join(", ")',
    'each i in items | where("kind", "a") { =i.n }',
    "each t in tags | take(2) | reverse { =t }",
    "=tags | size",
  ])("%s has no diagnostics", (source) => {
    expect(codes(source)).toEqual([]);
  });

  test("t reports a key that is not in the messages", () => {
    const diagnostics = checkTemplate('="bye" | t', {
      schema,
      common: [],
      platformComponents: {},
      requiredComponents: [],
      messageKeys: ["hello"],
    }).diagnostics;
    expect(diagnostics.map((d) => d.code)).toEqual(["filter/unknown-message"]);
  });

  test("take lowers the bound of the operation count", () => {
    const options = { schema, common: [], platformComponents: {}, requiredComponents: [] };
    const all = compileTemplate("each t in tags { p { =t } span { =t } }", options);
    const two = compileTemplate("each t in tags | take(2) { p { =t } span { =t } }", options);
    if (!all.ok || !two.ok) throw new Error("unexpected diagnostics");
    expect(two.program.maxOps).toBeLessThan(all.program.maxOps);
    const data = {
      title: "",
      count: 0,
      day: "2026-01-01",
      tags: ["a", "b", "c"],
      optTags: [],
      items: [],
    };
    expect(render(two.program, data, { platform: {}, limit: two.program.maxOps })).toBe(
      "<p>a</p><span>a</span><p>b</p><span>b</span>",
    );
  });

  test("date formats years 0000-0099 without mapping them to 1900s and zero-pads YYYY", () => {
    expect(run("date", "0050-01-01", ["YYYY-MM-DD"])).toBe("0050-01-01");
    expect(run("date", "0050-01-01T00:00:00Z", ["YYYY-MM-DD"])).toBe("0050-01-01");
    expect(run("date", "2026-02-31", ["YYYY-MM-DD"])).toBe("2026-02-31");
  });

  test("truncate clamps negative counts to 0 in schemaless mode", () => {
    expect(run("truncate", "hello", [-1])).toBe("…");
    expect(run("truncate", "", [0])).toBe("");
  });
});
