/**
 * Writes the playground as one HTML file: the page with the engine and the examples in it.
 *
 * Usage:
 *   vp run playground     bundle the engine and write playground/dist/index.html
 */
import { readFileSync, writeFileSync } from "node:fs";

type Example = {
  readonly name: string;
  readonly file: string;
  readonly format: string;
  /** `"off"` checks the example with the rules of the HTML format turned off. */
  readonly rules?: string;
  /** `false` checks the example without the data definition. */
  readonly schema?: boolean;
  /** True for an example that shows the problems the checker reports. */
  readonly problems?: boolean;
};

const isExamples = (value: unknown): value is Example[] =>
  Array.isArray(value) &&
  value.every(
    (v) => typeof v === "object" && v !== null && "name" in v && "file" in v && "format" in v,
  );

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const readJson = (name: string): unknown => JSON.parse(read(name));

const examples = readJson("examples/examples.json");
if (!isExamples(examples)) throw new Error("examples/examples.json must list the examples");

/** JSON for a `script` element: the text can then not end the element. */
const inline = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

const content = inline({
  SCHEMA: readJson("examples/schema.json"),
  DATA: readJson("examples/data.json"),
  MESSAGES: readJson("examples/messages.json"),
  EXAMPLES: examples.map((example) => ({
    ...example,
    source: read(`examples/${example.file}`),
  })),
});
const engine = read("dist/engine.iife.js").replaceAll("</script", "<\\/script");
// A function as the replacement keeps `$` in the inserted text as it is.
const page = read("page.html")
  .replace("/*THEME*/", () => read("theme.css"))
  .replace("/*ENGINE*/", () => engine)
  .replace("/*CONTENT*/", () => content);
writeFileSync(new URL("dist/index.html", import.meta.url), page);
console.log(`playground/dist/index.html: ${(page.length / 1000).toFixed(1)} kB`);
