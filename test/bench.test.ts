import { readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { createCases } from "../bench/cases.ts";

const read = (name: string): string =>
  readFileSync(new URL(`../bench/templates/${name}.loom`, import.meta.url), "utf8");

/** Normalizes whitespace between tags, which differs between the two engines. */
const normalize = (html: string): string => html.replace(/>\s+</g, "><").trim();

describe("benchmark cases", () => {
  const cases = createCases({ list: read("list"), detail: read("detail"), top: read("top") });
  test.each(cases.map((c) => [c.name, c] as const))(
    "LiquidJS outputs the same HTML as Loominate for %s",
    (_, c) => {
      expect(normalize(c.liquid())).toBe(normalize(c.loominate()));
    },
  );
});
