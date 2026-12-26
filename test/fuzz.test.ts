import { describe, expect, test } from "vite-plus/test";
import {
  checkTemplate,
  compile,
  parse,
  render,
  RenderLimitError,
  type BaseForm,
  type CheckOptions,
  type JsonSchema,
} from "../src/index.ts";

/**
 * Property tests with a seeded generator, so a failure reproduces with the same seed. Each test
 * generates templates and data and checks a property that must hold for every input.
 */
const createRandom = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    // Mulberry32.
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("empty choice");
    return item;
  };
  return { next, int, pick };
};
type Random = ReturnType<typeof createRandom>;

const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);

/** Strings that break HTML, JSON, CSV, or text output if a format forgets to escape them. */
const HOSTILE = [
  `<script>alert(1)</script>`,
  `"><img src=x onerror=alert(1)>`,
  `' onmouseover='x`,
  "javascript:alert(1)",
  " java\tscript:alert(1)",
  "a,b\r\nc",
  '{"x":1}',
  "&amp;&",
  "😀\u0000\u2028",
];

const str: JsonSchema = { type: "string", description: "s" };
const itemSchema: JsonSchema = {
  type: "object",
  description: "item",
  properties: {
    s: str,
    u: { type: "string", format: "uri", description: "u" },
    o: { type: ["string", "null"], description: "o" },
  },
  required: ["s", "u", "o"],
};
const schema: JsonSchema = {
  type: "object",
  description: "page",
  properties: {
    s: str,
    n: { type: "number", description: "n" },
    u: { type: "string", format: "uri", description: "u" },
    o: { type: ["string", "null"], description: "o" },
    l: { type: "array", description: "l", maxItems: 4, items: itemSchema },
  },
  required: ["s", "n", "u", "o", "l"],
};

const randomString = (r: Random): string =>
  r.next() < 0.5 ? r.pick(HOSTILE) : `text${r.int(100)}`;

const randomData = (r: Random) => ({
  s: randomString(r),
  n: r.pick([0, -1.5, 1e21, 42]),
  u: r.pick(["https://example.com/a", "/b", ...HOSTILE]),
  o: r.next() < 0.5 ? null : randomString(r),
  l: Array.from({ length: r.int(5) }, () => ({
    s: randomString(r),
    u: r.pick(["https://example.com/c", ...HOSTILE]),
    o: r.next() < 0.5 ? null : randomString(r),
  })),
});

/** Generates HTML templates from the grammar, mostly valid against `schema`. */
const htmlTemplate = (
  r: Random,
  depth: number,
  scope: "root" | "item",
  counter: { next: number } = { next: 0 },
): string => {
  const field = (): string => (scope === "item" ? r.pick(["i.s", "s", "n"]) : r.pick(["s", "n"]));
  const url = (): string => (scope === "item" ? r.pick(["i.u", "u"]) : "u");
  const nullable = (): string => (scope === "item" ? r.pick(["i.o", "o"]) : "o");
  const parts: string[] = [];
  const count = 1 + r.int(3);
  for (let k = 0; k < count; k++) {
    const choice = depth <= 0 ? r.int(3) : r.int(14);
    switch (choice) {
      case 0:
        parts.push(`=${field()}`);
        break;
      case 1:
        parts.push(`"${r.pick(["a", "<b>", "&", "x\\y"])}"`);
        break;
      case 2:
        parts.push(`=${nullable()} ?? "none"`);
        break;
      case 3:
        parts.push(`p.c(title=${field()}) { ${htmlTemplate(r, depth - 1, scope, counter)} }`);
        break;
      case 4:
        parts.push(`a(href=${url()}) { ${htmlTemplate(r, depth - 1, scope, counter)} }`);
        break;
      case 5:
        {
          const test = nullable();
          parts.push(
            `if ${test} { =${test} } else { ${htmlTemplate(r, depth - 1, scope, counter)} }`,
          );
        }
        break;
      case 6:
        parts.push(
          scope === "root"
            ? `each i in l${r.pick(["", " | take(2)", " | reverse"])} { ${htmlTemplate(r, depth - 1, "item", counter)} } else { "empty" }`
            : `span { =${r.pick(["i.s", "s"])} | ${r.pick(["upcase", "strip", "truncate(3)"])} }`,
        );
        break;
      case 7:
        {
          const test = nullable();
          parts.push(
            `span { =if ${test} then ${test} else if ${field()} then ${field()} else "none" }`,
          );
        }
        break;
      case 8:
        parts.push(`Card(x=${field()})`);
        break;
      case 10:
        parts.push(
          `p.c(class=${nullable()} class="d" if ${nullable()} title=${field()} if ${nullable()} data-x=${nullable()} hidden=(if ${nullable()} then true else false)) { ${htmlTemplate(r, depth - 1, scope, counter)} }`,
        );
        break;
      case 11:
        {
          const name = `v${counter.next++}`;
          parts.push(
            `div { let ${name} = array { each j in l { if j.o { =j } } } each w in ${name} { a(href=w.u) { =w.o ?? w.s } } }`,
          );
        }
        break;
      case 12:
        {
          const name = `v${counter.next++}`;
          parts.push(
            `div { let ${name} = object { "t": =${field()} "o": =${nullable()} } p(title=${name}.o) { =${name}.t } }`,
          );
        }
        break;
      case 9:
        parts.push(`Rec(x=${field()})`);
        break;
      default:
        parts.push(`img(src=${url()} alt=${field()})`);
    }
  }
  return parts.join(" ");
};

const options = (format = "html"): CheckOptions => ({
  schema,
  common: [],
  platformComponents: {},
  requiredComponents: [],
  format,
});

/** Renders twice and checks the result is the same, and that `maxOps` is enough. */
const renderChecked = (source: string, format: string, data: unknown): string => {
  const result = checkTemplate(source, options(format));
  expect(result.diagnostics, source).toEqual([]);
  const program = compile(result.nodes, options(format));
  const first = render(program, data, { platform: {}, limit: program.maxOps });
  const second = render(program, data, { platform: {}, limit: program.maxOps });
  expect(second).toBe(first);
  return first;
};

describe("parsing arbitrary input", () => {
  const ALPHABET = [
    "{",
    "}",
    "(",
    ")",
    '"',
    "=",
    " ",
    "\n",
    "p",
    "if",
    "each",
    "in",
    "else",
    "object",
    "row",
    "line",
    ":",
    "|",
    ".",
    "1",
    "x",
    "A",
    "component",
    "??",
    "..",
  ];
  test.each(SEEDS)("seed %i: parse and check never throw", (seed) => {
    const r = createRandom(seed);
    const source = Array.from({ length: r.int(60) }, () => r.pick(ALPHABET)).join(
      r.pick(["", " "]),
    );
    for (const base of ["tree", "data", "table", "text"] as const satisfies readonly BaseForm[]) {
      const parsed = parse(source, base);
      expect(Array.isArray(parsed.diagnostics)).toBe(true);
    }
    for (const format of ["html", "json", "csv", "text"]) {
      expect(() => checkTemplate(source, options(format))).not.toThrow();
    }
  });
});

describe("HTML output", () => {
  test.each(SEEDS)(
    "seed %i: escapes data, stays deterministic, and stays within maxOps",
    (seed) => {
      const r = createRandom(seed);
      const source = `component Card(x) { span.card { =x } }
      component Rec(x) depth 3 { b { =x } Rec(x=x) }
      ${htmlTemplate(r, 3, "root")}`;
      const output = renderChecked(source, "html", randomData(r));
      // No data value can open a tag or an attribute: every `<` in the output comes from the template.
      expect(output).not.toMatch(/<(script|img src=x)/);
      // Inside tags and outside quoted attribute values, no data value can add an attribute. A value contains
      // neither `"` nor `<` unescaped, so a quoted value ends where the template ends it.
      const tags = output.replace(/="[^"<]*"/g, "").match(/<[^>]*>/g) ?? [];
      expect(tags.join("")).not.toMatch(/\son(error|mouseover)=/);
      expect(output).not.toMatch(/href="\s*java\s*script:/i);
      expect(output).not.toMatch(/src="\s*java\s*script:/i);
    },
  );
});

describe("inline if and let", () => {
  test.each(SEEDS)("seed %i: an inline if outputs the same as an if block", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const inline = renderChecked("p { =if o then o else if n > 1 then n else s }", "html", data);
    const block = renderChecked(
      "p { if o { =o } else { if n > 1 { =n } else { =s } } }",
      "html",
      data,
    );
    expect(inline).toBe(block);
  });

  test.each(SEEDS)("seed %i: a list built by let outputs the same as its source", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const built = renderChecked(
      'let xs = array { each i in l { if i.o { object { "s": =i.s "o": =i.o } } } }\narray { each x in xs { array { =x.s =x.o } } }',
      "json",
      data,
    );
    const direct = renderChecked(
      "array { each i in l { if i.o { array { =i.s =i.o } } } }",
      "json",
      data,
    );
    expect(built).toBe(direct);
  });
});

describe("embedded values", () => {
  test.each(SEEDS)("seed %i: an embedded value outputs the same as a separate value", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const embedded = renderChecked('p { "a {s} b {n} c {o ?? "-"}" }', "html", data);
    const separate = renderChecked('p { "a " =s " b " =n " c " =o ?? "-" }', "html", data);
    expect(embedded).toBe(separate);
  });

  test.each(SEEDS)("seed %i: an embedded attribute value stays inside its quotes", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const output = renderChecked('p(id="x-{s}-{n}" title="{s}{s}") { }', "html", data);
    const match = /^<p id="([^"]*)" title="([^"]*)"><\/p>$/.exec(output);
    expect(match, output).not.toBeNull();
    const built = renderChecked('let v = "x-{s}-{n}"\np(id=v title="{s}{s}") { }', "html", data);
    expect(built).toBe(output);
  });
});

describe("JSON output", () => {
  const value = (r: Random, depth: number, scope: "root" | "item"): string => {
    const fields = scope === "item" ? ["i.s", "i.u", "i.o", "s", "n", "o"] : ["s", "n", "u", "o"];
    const choice = depth <= 0 ? r.int(2) : r.int(4);
    if (choice === 0) return `=${r.pick(fields)}`;
    if (choice === 1) return `"${r.pick(["a", "x\\y", "<b>&", "'"])}"`;
    if (choice === 2) return object(r, depth - 1, scope);
    return scope === "root"
      ? `array { each i in l { ${value(r, depth - 1, "item")} } ${value(r, depth - 1, "root")} }`
      : `array { ${value(r, depth - 1, scope)} }`;
  };
  const object = (r: Random, depth: number, scope: "root" | "item"): string => {
    const members = Array.from({ length: r.int(4) }, (_, k) =>
      r.next() < 0.3
        ? `if o { "c${k}": ${value(r, depth, scope)} } else { "c${k}": "none" }`
        : `"k${k}": ${value(r, depth, scope)}`,
    );
    return `object { ${members.join(" ")} }`;
  };

  test.each(SEEDS)("seed %i: output parses as JSON and keeps the data", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const output = renderChecked(object(r, 3, "root"), "json", data);
    expect(() => JSON.parse(output), output).not.toThrow();
    const strict = renderChecked(`object { "s": =s "o": =o }`, "json", data);
    expect(JSON.parse(strict)).toEqual({ s: data.s, o: data.o });
  });
});

/** Parses RFC 4180 CSV where every cell is quoted. */
const parseCsv = (csv: string): string[][] => {
  const rows: string[][] = [];
  let p = 0;
  while (p < csv.length) {
    const row: string[] = [];
    for (;;) {
      expect(csv[p]).toBe('"');
      let cell = "";
      p++;
      for (;;) {
        const close = csv.indexOf('"', p);
        expect(close).toBeGreaterThanOrEqual(0);
        cell += csv.slice(p, close);
        p = close + 1;
        if (csv[p] === '"') {
          cell += '"';
          p++;
        } else break;
      }
      row.push(cell);
      if (csv[p] === ",") p++;
      else break;
    }
    expect(csv.slice(p, p + 2)).toBe("\r\n");
    p += 2;
    rows.push(row);
  }
  return rows;
};

/** The text of a cell: a text that would start a formula follows a quote mark. */
const cellOf = (text: string): string =>
  /^[=+\-@\t\r\n＝＋－＠][\s\S]/.test(text) ? `'${text}` : text;

describe("CSV and text output", () => {
  test.each(SEEDS)("seed %i: every CSV row has the same cells and round-trips", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const source = `row { "s" "o" "n" } each i in l { row { =i.s =i.o ?? "-" =n } }`;
    const rows = parseCsv(renderChecked(source, "csv", data));
    expect(rows).toEqual([
      ["s", "o", "n"],
      ...data.l.map((i) => [cellOf(i.s), cellOf(i.o ?? "-"), String(data.n)]),
    ]);
  });

  test.each(SEEDS)("seed %i: every text line is one line", (seed) => {
    const r = createRandom(seed);
    const data = randomData(r);
    const output = renderChecked(`line { =s } each i in l { line { "- " =i.s } }`, "text", data);
    expect(output.split("\n").length - 1).toBe(1 + data.l.length);
  });
});

describe("limits", () => {
  test("rendering stops at the operation limit", () => {
    const result = checkTemplate("each i in l { p { =i.s } }", options());
    const program = compile(result.nodes, options());
    const data = {
      s: "",
      n: 0,
      u: "/",
      o: null,
      l: Array.from({ length: 4 }, () => ({ s: "x", u: "/", o: null })),
    };
    expect(() => render(program, data, { platform: {}, limit: 3 })).toThrow(RenderLimitError);
  });

  test("rendering stops at the output limit", () => {
    const result = checkTemplate("p { =s }", options());
    const program = compile(result.nodes, options());
    const data = { s: "x".repeat(100), n: 0, u: "/", o: null, l: [] };
    expect(() => render(program, data, { platform: {}, limit: 100, maxOutput: 50 })).toThrow(
      RenderLimitError,
    );
  });
});
