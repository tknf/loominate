import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";

const EDITOR = join(import.meta.dirname, "..", "editors", "vscode");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = async (path: string): Promise<unknown> => {
  const parsed: unknown = JSON.parse(await readFile(join(EDITOR, path), "utf8"));
  return parsed;
};

/** Collects every pattern of a grammar with the scope name it gives. */
const patternsOf = (value: unknown, out: { name: string; pattern: string }[] = []) => {
  if (Array.isArray(value)) {
    for (const item of value) patternsOf(item, out);
  } else if (isRecord(value)) {
    for (const key of ["match", "begin", "end"]) {
      const pattern = value[key];
      const name = typeof value["name"] === "string" ? value["name"] : "";
      if (typeof pattern === "string") out.push({ name, pattern });
    }
    for (const item of Object.values(value)) patternsOf(item, out);
  }
  return out;
};

describe("editor grammar", () => {
  test("every pattern is a valid regular expression", async () => {
    const patterns = patternsOf(await readJson("syntaxes/loom.tmLanguage.json"));
    expect(patterns.length).toBeGreaterThan(15);
    for (const { pattern } of patterns) expect(() => new RegExp(pattern)).not.toThrow();
  });

  test("comments, escapes, and keywords are matched", async () => {
    const patterns = patternsOf(await readJson("syntaxes/loom.tmLanguage.json"));
    const matchOf = (name: string, text: string): string | undefined => {
      const found = patterns.find((p) => p.name === name);
      return found === undefined ? undefined : new RegExp(found.pattern).exec(text)?.[0];
    };
    expect(matchOf("comment.line.double-slash.loom", "p { } // note")).toBe("// note");
    expect(matchOf("string.quoted.triple.loom", 'style { """a { }""" }')).toBe('"""');
    expect(matchOf("constant.character.escape.loom", "a \\{ b")).toBe("\\{");
    expect(matchOf("keyword.control.loom", "each w in works {")).toBe("each");
    expect(matchOf("constant.language.loom", "=x ?? null")).toBe("null");
  });

  test("the extension manifest points to the grammar and the configuration", async () => {
    const manifest = await readJson("package.json");
    expect(manifest).toMatchObject({
      contributes: {
        languages: [
          { id: "loom", extensions: [".loom"], configuration: "./language-configuration.json" },
        ],
        grammars: [{ scopeName: "source.loom", path: "./syntaxes/loom.tmLanguage.json" }],
      },
    });
    expect(await readJson("language-configuration.json")).toMatchObject({
      comments: { lineComment: "//" },
    });
    expect(await readJson("syntaxes/loom.tmLanguage.json")).toMatchObject({
      scopeName: "source.loom",
    });
  });
});
