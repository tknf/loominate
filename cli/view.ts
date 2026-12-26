import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import {
  checkTemplate,
  compileTemplate,
  DEFAULT_LIMITS,
  typeLabel,
  type Diagnostic,
  type JsonSchema,
  type Node,
} from "../src/index.ts";
import type { ResolvedView } from "./config.ts";

const DIAGRAM_DIR = new URL("../diagram/", import.meta.url);

type ViewEntry = {
  readonly label: string;
  readonly format: string;
  readonly source: string;
  readonly nodes: readonly Node[];
  readonly diagnostics: readonly Diagnostic[];
  readonly schema: JsonSchema | null;
  readonly schemaLabel?: string;
  readonly typeLabels: Readonly<Record<string, string>>;
  readonly maxOps: number | null;
  readonly opsLimit: number;
};

/** Serializes JSON safely for embedding inside a `<script>` element. */
const inlineJson = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/** Neutralizes `</script` and `<!--` inside inline JavaScript blocks. */
const inlineScript = (code: string): string =>
  code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");

/**
 * Computes human-readable type labels for each field path walked by the shared diagram module,
 * using the engine's `typeLabel`. Guards against cyclic object references.
 */
const collectTypeLabels = (schema: JsonSchema): Record<string, string> => {
  const labels: Record<string, string> = {};
  const seen = new Set<JsonSchema>();
  const visit = (s: JsonSchema, path: string): void => {
    labels[path] = typeLabel(s);
    if (seen.has(s)) return;
    seen.add(s);
    const object = s.anyOf?.find((m) => m.type === "object") ?? s;
    const list = s.type === "array" ? s.items : undefined;
    const inner = list ?? object;
    const prefix = list === undefined ? path : `${path}[]`;
    for (const [key, child] of Object.entries(inner.properties ?? {})) {
      visit(child, `${prefix}.${key}`);
    }
    seen.delete(s);
  };
  for (const [key, child] of Object.entries(schema.properties ?? {})) visit(child, key);
  return labels;
};

const relativizeDiagnostics = (
  diagnostics: readonly Diagnostic[],
  file: string,
  cwd: string,
): Diagnostic[] =>
  diagnostics.map((d) => {
    if (d.loc.file === undefined || d.loc.file === file) return d;
    return { ...d, loc: { ...d.loc, file: relative(cwd, d.loc.file) } };
  });

/**
 * Checks every template across `views` and produces a standalone HTML document showing the
 * data definition (omitted when schemaless), template tree diagram, diagnostics, and operation
 * bound for each template.
 */
export const buildViewHtml = async (
  views: readonly ResolvedView[],
  cwd = process.cwd(),
): Promise<{ readonly html: string; readonly count: number }> => {
  const seenLabels = new Map<string, number>();
  const entries: ViewEntry[] = [];
  for (const view of views) {
    const format = view.options.format ?? "html";
    const schema = view.options.schema ?? null;
    const schemaLabel = view.schemaPath === undefined ? undefined : relative(cwd, view.schemaPath);
    const typeLabels = schema === null ? {} : collectTypeLabels(schema);
    const opsLimit = view.options.limits?.ops ?? DEFAULT_LIMITS.ops;
    for (const file of view.files) {
      const source = await readFile(file, "utf8");
      const checked = checkTemplate(source, view.options);
      let maxOps: number | null = null;
      if (checked.diagnostics.length === 0) {
        const compiled = compileTemplate(source, view.options);
        if (compiled.ok && Number.isFinite(compiled.program.maxOps)) {
          maxOps = compiled.program.maxOps;
        }
      }
      const baseLabel = relative(cwd, file);
      const count = (seenLabels.get(baseLabel) ?? 0) + 1;
      seenLabels.set(baseLabel, count);
      const label = count === 1 ? baseLabel : `${baseLabel} (${format}, #${count})`;
      entries.push({
        label,
        format,
        source,
        nodes: checked.nodes,
        diagnostics: relativizeDiagnostics(checked.diagnostics, file, cwd),
        schema,
        schemaLabel,
        typeLabels,
        maxOps,
        opsLimit,
      });
    }
  }

  const [templateHtml, diagramCss, themeCss, diagramJs] = await Promise.all([
    readFile(new URL("view.html", DIAGRAM_DIR), "utf8"),
    readFile(new URL("diagram.css", DIAGRAM_DIR), "utf8"),
    readFile(new URL("theme.css", DIAGRAM_DIR), "utf8"),
    readFile(new URL("diagram.js", DIAGRAM_DIR), "utf8"),
  ]);

  const payload = inlineJson({ templates: entries });
  const html = templateHtml
    .replace("/*DIAGRAM_CSS*/", () => diagramCss)
    .replace("/*THEME*/", () => themeCss)
    .replace("/*DIAGRAM_JS*/", () => inlineScript(diagramJs))
    .replace("/*DATA*/", () => payload);

  return { html, count: entries.length };
};
