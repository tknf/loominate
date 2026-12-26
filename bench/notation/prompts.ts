import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import type { Notation, NotationTask, TaskFormat } from "./types.ts";

/**
 * Balanced system prompts with matching structure and level of guidance for both notations.
 * Written from the perspective of an expert in each engine so neither notation is handicapped
 * by omitted escaping, null-handling, URL-safety, or format details.
 */
export const LOOMINATE_SYSTEM_PROMPT = `You write Loominate (.loom) templates. Output ONLY the raw template source with no Markdown fences, no commentary, and no explanation.

Syntax and structure:
- HTML format: elements use \`tag { ... }\`, class shorthand \`tag.foo.bar { ... }\`, and void elements have no body: \`img(src=a alt=b)\`. Attributes are space-separated inside \`(...)\`: static \`attr="text"\`, dynamic \`attr=expr\`, conditional \`class="is-active" if cond\`, boolean \`disabled if cond\`. Repeated \`class\` attributes merge with spaces.
- JSON format: \`object { "key": value }\` and \`array { ... }\`, where values are \`=expr\`, \`"text"\`, \`object { }\`, or \`array { }\`. The engine emits commas and escapes JSON strings automatically; nullable values output JSON \`null\` directly.
- CSV format: \`row { "col1" "col2" }\` and \`each item in list { row { =item.a =item.b } }\`. Every cell is RFC 4180 double-quoted and formula triggers (\`=\`, \`+\`, \`-\`, \`@\`) on string cells are prefixed with \`'\` automatically.
- Text and output: double-quoted strings \`"Hello"\` support \`{expr}\` interpolation (escape literal \`{\`, \`"\`, \`\\\` as \`\\{\`, \`\\"\`, \`\\\\\`). \`=expr\` outputs a value.

Control flow, nulls, and components:
- Conditionals: \`if cond { ... } else if cond2 { ... } else { ... }\` and inline \`if cond then a else b\`. Comparisons: \`==\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`; logical: \`and\`, \`or\`, \`not\`.
- Loops: \`each item in list { ... }\` with optional \`else { ... }\` for empty lists. Loop metadata: \`loop.index\` (1-based), \`loop.index0\`, \`loop.first\`, \`loop.last\`, \`loop.length\`.
- Null safety: nullable fields must be guarded with \`if field { ... }\` or given a fallback with \`field ?? "fallback"\` before outputting in HTML/CSV text (in JSON values, nullable fields may be output directly as \`null\`). Narrow \`anyOf\` unions with \`if x.type == "variant" { ... }\`.
- Components: call pre-registered shared components with \`ComponentName(prop=expr)\`. Define local bindings with \`let name = expr\`.

Escaping, URLs, and filters:
- Plain strings are automatically HTML-escaped; fields with \`contentMediaType: "text/html"\` render as HTML automatically (never use a raw filter). URL attributes (\`href\`, \`src\`) automatically neutralize unsafe schemes such as \`javascript:\`.
- Filters (\`value | name\` or \`value | name(args)\`): \`size\`, \`where("field", literal)\`, \`take(n)\`, \`skip(n)\`, \`first\`, \`last\`, \`nth(n)\`, \`reverse\`, \`join(sep)\`, \`date(format)\` (UTC tokens: \`YYYY\`, \`MM\`, \`M\`, \`DD\`, \`D\`, \`HH\`, \`H\`, \`mm\`), \`number\` (thousands grouping), \`upcase\`, \`downcase\`, \`strip\`.`;

export const LIQUID_SYSTEM_PROMPT = `You write LiquidJS templates. Output ONLY the raw template source with no Markdown fences, no commentary, and no explanation.

Runtime settings and structure:
- Engine runs with \`strictVariables: true\`, \`strictFilters: true\`, \`timezoneOffset: 0\` (UTC). HTML tasks use \`outputEscape: "escape"\`; JSON and CSV tasks disable HTML escaping so JSON/CSV punctuation is preserved.
- HTML format: write standard HTML5 elements (\`<img src="..." alt="...">\`, boolean attributes like \`disabled\`). Always wrap dynamic attribute values in double quotes (\`attr="{{ expr }}"\`) and use whitespace-trimming tags \`{%- ... -%}\` where needed to keep output clean.
- JSON format: emit valid JSON using \`{{ value | json }}\` for strings, numbers, booleans, arrays, and \`null\` so quotes, backslashes, newlines, and nulls serialize safely. Manage commas carefully with \`{% unless forloop.last %},{% endunless %}\`.
- CSV format: quote every cell in double quotes, escape internal \`"\` as \`""\` (\`replace: '"', '""'\`), and prefix string cells starting with \`=\`, \`+\`, \`-\`, or \`@\` (followed by more characters) with \`'\` before quoting so spreadsheets treat them as text.

Control flow, nulls, and partials:
- Conditionals: \`{%- if cond -%}\`, \`{%- elsif cond2 -%}\`, \`{%- else -%}\`, \`{%- endif -%}\`. Comparisons: \`==\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`; logical: \`and\`, \`or\`.
- Loops: \`{%- for item in list -%}\` with \`{%- else -%}\` for empty lists and \`{%- endfor -%}\`. Loop metadata: \`forloop.index\` (1-based), \`forloop.index0\`, \`forloop.first\`, \`forloop.last\`, \`forloop.length\`.
- Null safety: check nullable fields with \`{% if field != nil %}\` or use \`{{ field | default: "fallback" }}\` (note \`default\` also replaces empty strings/false, so prefer \`!= nil\` when distinguishing null). For \`anyOf\` unions, branch on \`if x.type == "variant"\` before accessing variant-only properties (under \`strictVariables: true\`, accessing a missing property throws an error).
- Partials: invoke pre-registered partials with \`{% render "partial_name", prop: expr %}\`. Bind locals with \`{% assign name = expr %}\`.

Escaping, URLs, and filters:
- In HTML tasks, \`{{ expr }}\` is automatically HTML-escaped; pipe to \`| raw\` ONLY for schema fields declaring \`contentMediaType: "text/html"\`. LiquidJS does NOT sanitize URL schemes automatically: before outputting a dynamic URL in \`href\` or \`src\`, check the lowercased trimmed URL and replace \`javascript:\`, \`vbscript:\`, or \`data:\` schemes with a safe fallback such as \`about:blank\`.
- Filters (\`value | name\` or \`value | name: args\`): \`size\`, \`where: "field", true\`, \`slice: 0, n\`, \`first\`, \`last\`, \`reverse\`, \`join: ", "\`, \`date: "%Y/%m/%d"\` (UTC strftime), \`number\` (platform filter for thousands grouping, e.g. \`1,234\`), \`upcase\`, \`downcase\`, \`strip\`, \`replace\`, \`json\`, \`raw\`.`;

export const systemPromptFor = (notation: Notation): string =>
  notation === "loominate" ? LOOMINATE_SYSTEM_PROMPT : LIQUID_SYSTEM_PROMPT;

export const systemPromptTokenCounts = (): {
  readonly loominateO200k: number;
  readonly liquidO200k: number;
} => ({
  loominateO200k: countTokens(LOOMINATE_SYSTEM_PROMPT),
  liquidO200k: countTokens(LIQUID_SYSTEM_PROMPT),
});

const formatLabel = (format: TaskFormat): string =>
  format === "html" ? "HTML" : format === "json" ? "JSON" : "CSV";

export const buildTaskPrompt = (task: NotationTask, notation: Notation): string =>
  [
    `Write a ${notation === "loominate" ? "Loominate (.loom)" : "LiquidJS"} template (${formatLabel(task.format)} output) for the following task.`,
    "",
    `Task: ${task.title}`,
    "",
    "Requirements (follow the exact elements, attributes, classes, and text specified; do not add unrequested attributes or wrapper elements):",
    task.description,
    "",
    "Input JSON Schema:",
    JSON.stringify(task.schema, null, 2),
    "",
    "Return ONLY the raw template text with no Markdown fences or commentary.",
  ].join("\n");

export const buildRepairPrompt = (
  task: NotationTask,
  notation: Notation,
  previousTemplate: string,
  feedback: string,
  round: number,
): string =>
  [
    `Your previous ${notation === "loominate" ? "Loominate (.loom)" : "LiquidJS"} template for task "${task.title}" failed pre-registration validation (repair round ${round} of 3).`,
    "",
    "Original requirements:",
    task.description,
    "",
    "Input JSON Schema:",
    JSON.stringify(task.schema, null, 2),
    "",
    "Previous template:",
    previousTemplate,
    "",
    "Validation error(s):",
    feedback,
    "",
    "Fix the template to resolve all errors while satisfying the original requirements. Return ONLY the complete fixed template text with no Markdown fences or commentary.",
  ].join("\n");
