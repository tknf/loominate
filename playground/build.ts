/**
 * Bundles the playground into a single standalone HTML file containing the engine and examples.
 *
 * Usage:
 *   vp run playground     bundle the engine and write playground/dist/index.html
 */
import { readFileSync, writeFileSync } from "node:fs";

type Example = {
  readonly name: string;
  readonly file: string;
  readonly format: string;
  /** `"off"` checks the example with security rules disabled. */
  readonly rules?: string;
  /** `false` checks the example without a schema. */
  readonly schema?: boolean;
  /** True for an example that demonstrates checker diagnostics. */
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

/** Serializes JSON safely for embedding inside a `<script>` element. */
const inline = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

const content = inline({
  SCHEMA: readJson("examples/schema.json"),
  DATA: readJson("examples/data.json"),
  MESSAGES: readJson("examples/messages.json"),
  EXAMPLES: examples.map((example) => ({
    ...example,
    source: read(`examples/${example.file}`),
  })),
});
// Neutralize both `</script` (case-insensitive) and `<!--` (HTML script-data-escaped state).
const safeScript = (code: string): string =>
  code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
const engine = safeScript(read("dist/engine.iife.js"));
const diagramJs = safeScript(read("../diagram/diagram.js"));
// Using a replacement function preserves `$` sequences in the inserted content.
const page = read("page.html")
  .replace("/*DIAGRAM_CSS*/", () => read("../diagram/diagram.css"))
  .replace("/*THEME*/", () => read("../diagram/theme.css"))
  .replace("/*ENGINE*/", () => engine)
  .replace("/*DIAGRAM_JS*/", () => diagramJs)
  .replace("/*CONTENT*/", () => content);
writeFileSync(new URL("dist/index.html", import.meta.url), page);
console.log(`playground/dist/index.html: ${(page.length / 1000).toFixed(1)} kB`);
