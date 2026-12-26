import type { NotationTask } from "./tasks.ts";

export const LOOMINATE_SYSTEM_PROMPT = `You write Loominate (.loom) HTML templates. Output ONLY the raw template source with no Markdown fences, no commentary, and no explanation.

Loominate syntax summary:
- Elements: \`tag { ... }\`, class shorthand \`tag.foo.bar { ... }\`, void elements have no body: \`img(src=a alt=b)\`.
- Attributes: space-separated inside \`(...)\`, static string \`attr="text"\`, dynamic \`attr=expr\`, conditional \`class="is-active" if item.active\`.
- Text literals: double-quoted strings \`"Hello"\`, supporting \`{expr}\` interpolation (e.g. \`"Order #{order.id}"\`, \`"{items | size} items"\`).
- Value output: \`=expr\`. Plain strings are automatically HTML-escaped; fields with \`contentMediaType: "text/html"\` are output as HTML automatically.
- Conditionals: \`if cond { ... } else if cond2 { ... } else { ... }\`. Inline: \`if cond then a else b\`. Comparisons: \`==\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`, logical: \`and\`, \`or\`, \`not\`.
- Loops: \`each item in list { ... }\` with optional \`else { ... }\` for empty lists. Inside a loop, \`loop.index\` is 1-based, \`loop.index0\` is 0-based, \`loop.first\`, \`loop.last\`, \`loop.length\`.
- Null handling: nullable fields must be guarded with \`if field { ... }\` or given a fallback with \`field ?? "fallback"\` before outputting in text.
- Discriminated unions: narrow with \`if block.type == "heading" { ... }\` before accessing variant-only fields.
- Filters: \`value | name\` or \`value | name(args)\`. Built-ins: \`size\`, \`where("field", literal)\`, \`take(n)\`, \`skip(n)\`, \`first\`, \`last\`, \`nth(n)\`, \`reverse\`, \`join(sep)\`, \`date(format)\` (tokens: \`YYYY\`, \`MM\`, \`M\`, \`DD\`, \`D\`, \`HH\`, \`H\`, \`mm\`), \`upcase\`, \`downcase\`, \`strip\`, \`truncate(n)\`, \`number\`.
- Local bindings: \`let name = expr\`.`;

export const LIQUID_SYSTEM_PROMPT = `You write LiquidJS HTML templates. Output ONLY the raw template source with no Markdown fences, no commentary, and no explanation.

LiquidJS runtime settings:
- \`strictVariables: true\`, \`strictFilters: true\`, \`outputEscape: "escape"\`, \`timezoneOffset: 0\` (UTC).
- All \`{{ expr }}\` outputs are automatically HTML-escaped unless piped to \`| raw\` (use \`| raw\` ONLY for schema fields with \`contentMediaType: "text/html"\`).
- Standard LiquidJS syntax: \`{%- if ... %}\`, \`{%- elsif ... %}\`, \`{%- else %}\`, \`{%- endif %}\`, \`{%- for item in list %}\`, \`{%- else %}\`, \`{%- endfor %}\`, \`{%- assign x = ... %}\`, \`forloop.index\` (1-based).
- Standard filters include: \`date: "%Y/%m/%d"\` (strftime), \`size\`, \`where: "field", true\`, \`slice: 0, 2\`, \`default: "Free"\`, \`join: ", "\`, \`upcase\`, \`downcase\`, \`strip\`, \`raw\`.
- Void HTML elements use HTML5 syntax such as \`<img src="..." alt="...">\`.`;

export const buildTaskPrompt = (task: NotationTask, notation: "loominate" | "liquid"): string =>
  [
    `Write a ${notation === "loominate" ? "Loominate (.loom)" : "LiquidJS"} template for the following task.`,
    "",
    `Task: ${task.title}`,
    "",
    "Requirements:",
    task.description,
    "",
    "Input JSON Schema:",
    JSON.stringify(task.schema, null, 2),
    "",
    "Return ONLY the template text.",
  ].join("\n");
