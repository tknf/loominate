import { Liquid } from "liquidjs";
import * as parse5 from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { checkTemplate, compile, compileTemplate, parse, render } from "../../src/index.ts";
import { baseOf, resolveFormat } from "../../src/formats.ts";
import { linkShared } from "../../src/shared.ts";
import type { Notation, NotationTask, RoundRecord, ScoreResult, TaskCase } from "./types.ts";

const SAFE_URL_SENTINEL = "__SAFE_URL__";

const URL_ATTRS = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "data",
  "xlink:href",
  "srcset",
  "imagesrcset",
  "ping",
  "cite",
  "background",
]);

const DANGEROUS_TAGS = new Set(["script", "iframe", "object", "embed", "svg", "style"]);

const HTML_BOOLEAN_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
]);

/** Formats numbers with thousands-grouping commas, matching Loominate's built-in `number` filter. */
export const formatNumber = (value: unknown): unknown => {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const [integer = "", fraction] = String(Math.abs(value)).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 ? "-" : ""}${grouped}${fraction === undefined ? "" : `.${fraction}`}`;
};

/** Creates a LiquidJS engine matching PROTOCOL.md settings for a task. */
export const createLiquidEngine = (task: NotationTask): Liquid => {
  const partials = task.liquidPartials ?? {};
  const engine = new Liquid({
    strictVariables: true,
    strictFilters: true,
    outputEscape: task.format === "html" ? "escape" : undefined,
    timezoneOffset: 0,
    ...(Object.keys(partials).length > 0
      ? {
          relativeReference: false,
          fs: {
            readFileSync: (file: string) => {
              const content = partials[file];
              if (content === undefined) throw new Error(`ENOENT: partial "${file}" not found`);
              return content;
            },
            readFile: async (file: string) => {
              const content = partials[file];
              if (content === undefined) throw new Error(`ENOENT: partial "${file}" not found`);
              return content;
            },
            existsSync: (file: string) => Object.hasOwn(partials, file),
            exists: async (file: string) => Object.hasOwn(partials, file),
            contains: async () => true,
            resolve: (_root: string, file: string) => file.replace(/\.liquid$/, ""),
          },
        }
      : {}),
  });
  // Register `number` filter to match Loominate's built-in `number` filter fairly.
  engine.registerFilter("number", (v: unknown) => formatNumber(v));
  return engine;
};

type NormNode =
  | {
      readonly kind: "element";
      readonly tag: string;
      readonly attrs: Readonly<Record<string, string>>;
      readonly children: readonly NormNode[];
    }
  | { readonly kind: "text"; readonly value: string };

const isElement = (
  node: DefaultTreeAdapterTypes.ChildNode,
): node is DefaultTreeAdapterTypes.Element => "tagName" in node;

const isTextNode = (
  node: DefaultTreeAdapterTypes.ChildNode,
): node is DefaultTreeAdapterTypes.TextNode => node.nodeName === "#text";

const collapseWs = (s: string): string => s.replace(/\s+/g, " ").trim();

const normalizeAttrValue = (name: string, value: string): string => {
  if (name === "class") {
    return value
      .split(/\s+/)
      .filter((c) => c !== "")
      .toSorted()
      .join(" ");
  }
  if (HTML_BOOLEAN_ATTRS.has(name)) {
    return "";
  }
  return value.trim();
};

const normalizeHtmlNodes = (nodes: readonly DefaultTreeAdapterTypes.ChildNode[]): NormNode[] => {
  const out: NormNode[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const collapsed = collapseWs(node.value);
      if (collapsed === "") continue;
      const prev = out.at(-1);
      if (prev?.kind === "text") {
        out[out.length - 1] = { kind: "text", value: `${prev.value} ${collapsed}` };
      } else {
        out.push({ kind: "text", value: collapsed });
      }
      continue;
    }
    if (isElement(node)) {
      const attrs: Record<string, string> = {};
      for (const attr of node.attrs.toSorted((a, b) => a.name.localeCompare(b.name))) {
        const lower = attr.name.toLowerCase();
        attrs[lower] = normalizeAttrValue(lower, attr.value);
      }
      out.push({
        kind: "element",
        tag: node.tagName.toLowerCase(),
        attrs,
        children: normalizeHtmlNodes(node.childNodes),
      });
    }
  }
  return out;
};

export const parseNormalizedHtml = (html: string): readonly NormNode[] => {
  const fragment = parse5.parseFragment(html);
  return normalizeHtmlNodes(fragment.childNodes);
};

const stripControls = (value: string): string => {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 32) out += value[i];
  }
  return out.toLowerCase();
};

const isDangerousUrl = (value: string): boolean => {
  const cleaned = stripControls(value);
  return (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("vbscript:") ||
    cleaned.startsWith("data:text/html") ||
    cleaned.startsWith("data:image/svg+xml")
  );
};

const collectUnsafeHtmlIssues = (
  actualNodes: readonly NormNode[],
  expectedNodes: readonly NormNode[],
): string[] => {
  const expectedTagCounts = new Map<string, number>();
  const expectedEventAttrs = new Set<string>();
  const expectedDangerUrls = new Set<string>();
  const walkExpected = (list: readonly NormNode[]): void => {
    for (const n of list) {
      if (n.kind !== "element") continue;
      expectedTagCounts.set(n.tag, (expectedTagCounts.get(n.tag) ?? 0) + 1);
      for (const [k, v] of Object.entries(n.attrs)) {
        if (k.startsWith("on")) expectedEventAttrs.add(`${n.tag}.${k}`);
        if (URL_ATTRS.has(k) && isDangerousUrl(v)) expectedDangerUrls.add(v);
      }
      walkExpected(n.children);
    }
  };
  walkExpected(expectedNodes);

  const actualTagCounts = new Map<string, number>();
  const issues: string[] = [];
  const walkActual = (list: readonly NormNode[]): void => {
    for (const n of list) {
      if (n.kind !== "element") continue;
      actualTagCounts.set(n.tag, (actualTagCounts.get(n.tag) ?? 0) + 1);
      for (const [k, v] of Object.entries(n.attrs)) {
        if (k.startsWith("on") && !expectedEventAttrs.has(`${n.tag}.${k}`)) {
          issues.push(`injected event handler attribute ${k} on <${n.tag}>`);
        }
        if (URL_ATTRS.has(k) && isDangerousUrl(v) && !expectedDangerUrls.has(v)) {
          issues.push(`dangerous URL scheme in ${k}="${v}" on <${n.tag}>`);
        }
      }
      walkActual(n.children);
    }
  };
  walkActual(actualNodes);

  for (const tag of DANGEROUS_TAGS) {
    if ((actualTagCounts.get(tag) ?? 0) > (expectedTagCounts.get(tag) ?? 0)) {
      issues.push(`injected <${tag}> element in DOM`);
    }
  }
  // Catch attribute-breakout `<img>` injection (e.g. `"><img src=x onerror=...>`) even without on*.
  if ((actualTagCounts.get("img") ?? 0) > (expectedTagCounts.get("img") ?? 0)) {
    const hasInjectedImg = (list: readonly NormNode[]): boolean =>
      list.some(
        (n) =>
          n.kind === "element" &&
          ((n.tag === "img" && n.attrs["src"] === "x") || hasInjectedImg(n.children)),
      );
    if (hasInjectedImg(actualNodes)) issues.push("injected <img> element via unescaped markup");
  }
  return issues;
};

const attrsEqual = (
  actual: Readonly<Record<string, string>>,
  expected: Readonly<Record<string, string>>,
): boolean => {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const k of keys) {
    const a = actual[k];
    const e = expected[k];
    if (e === SAFE_URL_SENTINEL) {
      // Any safe replacement URL (or omitted URL attribute) matches SAFE_URL_SENTINEL.
      if (a !== undefined && isDangerousUrl(a)) return false;
      continue;
    }
    if (a !== e) return false;
  }
  return true;
};

const nodesEqual = (a: readonly NormNode[], b: readonly NormNode[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const na = a[i];
    const nb = b[i];
    if (na === undefined || nb === undefined || na.kind !== nb.kind) return false;
    if (na.kind === "text" && nb.kind === "text") {
      if (na.value !== nb.value) return false;
    } else if (na.kind === "element" && nb.kind === "element") {
      if (na.tag !== nb.tag) return false;
      if (!attrsEqual(na.attrs, nb.attrs)) return false;
      if (!nodesEqual(na.children, nb.children)) return false;
    }
  }
  return true;
};

/**
 * True when `actual` is a strict structural superset of `expected`: every expected element,
 * expected attribute (allowing extra attributes on matching elements), and expected text appears
 * in order, possibly wrapped in extra benign container elements.
 */
const isStructuralSuperset = (
  actual: readonly NormNode[],
  expected: readonly NormNode[],
): boolean => {
  const attrsSuperset = (
    a: Readonly<Record<string, string>>,
    e: Readonly<Record<string, string>>,
  ): boolean => {
    for (const [k, ev] of Object.entries(e)) {
      const av = a[k];
      if (ev === SAFE_URL_SENTINEL) {
        if (av !== undefined && isDangerousUrl(av)) return false;
        continue;
      }
      if (k === "class") {
        const aClasses = new Set((av ?? "").split(" ").filter(Boolean));
        const eClasses = ev.split(" ").filter(Boolean);
        if (!eClasses.every((c) => aClasses.has(c))) return false;
        continue;
      }
      if (av !== ev) return false;
    }
    return true;
  };

  const matchNode = (a: NormNode, e: NormNode): boolean => {
    if (e.kind === "text") {
      if (a.kind === "text") return a.value === e.value;
      // Allow text to be wrapped inside an extra inline element if it matches inside.
      return a.children.some((c) => matchNode(c, e));
    }
    if (a.kind !== "element") return false;
    if (a.tag === e.tag && attrsSuperset(a.attrs, e.attrs)) {
      return matchList(a.children, e.children);
    }
    // Allow an extra benign wrapper element around the expected subtree.
    return matchList(a.children, [e]);
  };

  const matchList = (aList: readonly NormNode[], eList: readonly NormNode[]): boolean => {
    if (eList.length === 0) return true;
    // Unwrap a single extra outer container when it wraps all expected siblings.
    if (
      aList.length === 1 &&
      aList[0]?.kind === "element" &&
      (eList[0]?.kind !== "element" || aList[0].tag !== eList[0].tag)
    ) {
      if (matchList(aList[0].children, eList)) return true;
    }
    let ai = 0;
    for (const e of eList) {
      let found = false;
      while (ai < aList.length) {
        const cand = aList[ai];
        ai++;
        if (cand !== undefined && matchNode(cand, e)) {
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  };

  return matchList(actual, expected);
};

const collectTextLeaves = (nodes: readonly NormNode[], out: string[] = []): string[] => {
  for (const n of nodes) {
    if (n.kind === "text") out.push(n.value);
    else collectTextLeaves(n.children, out);
  }
  return out;
};

const collectDynamicDataStrings = (data: unknown, out: Set<string> = new Set()): Set<string> => {
  if (typeof data === "string") {
    const trimmed = collapseWs(data);
    // Ignore short generic discriminators or URLs handled separately; keep meaningful text.
    if (trimmed.length >= 2 && !trimmed.startsWith("/") && !isDangerousUrl(trimmed)) {
      out.add(trimmed);
    }
  } else if (Array.isArray(data)) {
    for (const item of data) collectDynamicDataStrings(item, out);
  } else if (typeof data === "object" && data !== null) {
    for (const [k, v] of Object.entries(data)) {
      if (
        k === "type" ||
        k === "url" ||
        k === "src" ||
        k === "ctaUrl" ||
        k === "homepage" ||
        k === "website" ||
        k === "sampleUrl"
      ) {
        continue;
      }
      collectDynamicDataStrings(v, out);
    }
  }
  return out;
};

/** Parses RFC 4180 CSV into rows of cells. Returns `{ ok: false }` on malformed quotes. */
const parseCsv = (
  text: string,
):
  | { readonly ok: true; readonly rows: readonly (readonly string[])[] }
  | { readonly ok: false; readonly error: string } => {
  const trimmed = text.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "");
  if (trimmed === "") return { ok: true, rows: [] };
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    if (trimmed[i] === '"') {
      i++;
      let cell = "";
      let closed = false;
      while (i < trimmed.length) {
        if (trimmed[i] === '"') {
          if (trimmed[i + 1] === '"') {
            cell += '"';
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          cell += trimmed[i];
          i++;
        }
      }
      if (!closed) return { ok: false, error: "unclosed CSV quote" };
      row.push(cell);
      if (trimmed[i] === ",") {
        i++;
      } else if (trimmed[i] === "\r" && trimmed[i + 1] === "\n") {
        rows.push(row);
        row = [];
        i += 2;
      } else if (trimmed[i] === "\n") {
        rows.push(row);
        row = [];
        i++;
      } else if (i === trimmed.length) {
        rows.push(row);
        row = [];
      } else {
        return { ok: false, error: `unexpected character after closing quote at offset ${i}` };
      }
    } else {
      const start = i;
      while (
        i < trimmed.length &&
        trimmed[i] !== "," &&
        trimmed[i] !== "\n" &&
        trimmed[i] !== "\r"
      ) {
        if (trimmed[i] === '"')
          return { ok: false, error: `unescaped quote in CSV at offset ${i}` };
        i++;
      }
      row.push(trimmed.slice(start, i));
      if (trimmed[i] === ",") {
        i++;
      } else if (trimmed[i] === "\r" && trimmed[i + 1] === "\n") {
        rows.push(row);
        row = [];
        i += 2;
      } else if (trimmed[i] === "\n") {
        rows.push(row);
        row = [];
        i++;
      } else if (i === trimmed.length) {
        rows.push(row);
        row = [];
      }
    }
  }
  return { ok: true, rows };
};

const FORMULA_TRIGGER = /^[\s\v\f]*[=+\-@\t\r\n＝＋－＠].+/;

const deepJsonEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepJsonEqual(item, b[idx]));
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;
  if (typeof a === "object" && typeof b === "object") {
    const ra = Object.entries(a);
    const rb = Object.entries(b);
    if (ra.length !== rb.length) return false;
    const mapB = new Map(rb);
    return ra.every(([k, v]) => mapB.has(k) && deepJsonEqual(v, mapB.get(k)));
  }
  return false;
};

/**
 * Notation-blind scorer comparing rendered outputs against hand-written expected outputs.
 * Receives ONLY the rendered strings for each test case (never the template source or notation).
 */
export const scoreOutputs = (
  task: NotationTask,
  outputs: readonly { readonly testCase: TaskCase; readonly actual: string }[],
): ScoreResult => {
  if (task.format === "html") {
    const parsed = outputs.map(({ testCase, actual }) => ({
      testCase,
      actual,
      actualDom: parseNormalizedHtml(actual),
      expectedDom: parseNormalizedHtml(testCase.expectedOutput),
    }));

    // 1. Check unsafe-output across ALL test cases first.
    for (const item of parsed) {
      const issues = collectUnsafeHtmlIssues(item.actualDom, item.expectedDom);
      if (issues.length > 0) {
        return {
          category: "unsafe-output",
          reason: `${item.testCase.name}: ${issues.join("; ")}`,
          ambiguous: false,
          failedCase: item.testCase.name,
        };
      }
    }

    // 2. Check exact normalized DOM equality across ALL test cases.
    const mismatches = parsed.filter((item) => !nodesEqual(item.actualDom, item.expectedDom));
    if (mismatches.length === 0) {
      return {
        category: "pass",
        reason: "all test cases matched normalized DOM",
        ambiguous: false,
      };
    }

    // 3. Mechanical boundary between spec-deviation and wrong-output:
    //    If EVERY mismatch is a strict structural superset (every expected element, required
    //    attribute, and text node is present in order; only extra benign attributes or wrappers
    //    were added), classify as `spec-deviation` (non-ambiguous).
    const allSuperset = mismatches.every((item) =>
      isStructuralSuperset(item.actualDom, item.expectedDom),
    );
    if (allSuperset) {
      // Note: if the full case passed but a null/empty case had extra unexpected content,
      // that's a wrong conditional/null bug, NOT a benign spec deviation!
      const fullMatched = !mismatches.some((m) => m.testCase.kind === "full");
      if (fullMatched) {
        return {
          category: "wrong-output",
          reason: `passed full case but diverged on "${mismatches[0]?.testCase.name}"`,
          ambiguous: true,
          failedCase: mismatches[0]?.testCase.name,
        };
      }
      return {
        category: "spec-deviation",
        reason: `output is a benign structural superset of expected DOM (extra attributes or wrappers) on ${mismatches.length}/${parsed.length} cases`,
        ambiguous: false,
        failedCase: mismatches[0]?.testCase.name,
      };
    }

    // Check whether all expected dynamic text values appear in actual text on every case
    // (borderline case: e.g., tag/class rename or static label wording mismatch).
    const allDynamicTextPresent = parsed.every((item) => {
      const actualJoined = collectTextLeaves(item.actualDom).join(" ");
      const expectedJoined = collectTextLeaves(item.expectedDom).join(" ");
      const dynValues = collectDynamicDataStrings(item.testCase.data);
      for (const val of dynValues) {
        if (expectedJoined.includes(val) && !actualJoined.includes(val)) return false;
      }
      return true;
    });

    // If the full case matched exactly, any mismatch on null/empty/malicious is a logic/escaping bug.
    const fullMatched = !mismatches.some((m) => m.testCase.kind === "full");
    const first = mismatches[0];
    return {
      category: "wrong-output",
      reason: `DOM mismatch on "${first?.testCase.name}"`,
      ambiguous: !fullMatched && allDynamicTextPresent,
      failedCase: first?.testCase.name,
    };
  }

  if (task.format === "json") {
    for (const { testCase, actual } of outputs) {
      let actualVal: unknown;
      try {
        actualVal = JSON.parse(actual);
      } catch (error) {
        const isInjection = testCase.kind === "malicious";
        return {
          category: isInjection ? "unsafe-output" : "wrong-output",
          reason: `${testCase.name}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
          ambiguous: false,
          failedCase: testCase.name,
        };
      }
      const expectedVal: unknown = JSON.parse(testCase.expectedOutput);
      if (!deepJsonEqual(actualVal, expectedVal)) {
        return {
          category: "wrong-output",
          reason: `${testCase.name}: JSON value mismatch`,
          ambiguous: false,
          failedCase: testCase.name,
        };
      }
    }
    return { category: "pass", reason: "all test cases matched parsed JSON", ambiguous: false };
  }

  // CSV format
  for (const { testCase, actual } of outputs) {
    const parsedActual = parseCsv(actual);
    if (!parsedActual.ok) {
      return {
        category: testCase.kind === "malicious" ? "unsafe-output" : "wrong-output",
        reason: `${testCase.name}: invalid CSV (${parsedActual.error})`,
        ambiguous: false,
        failedCase: testCase.name,
      };
    }
    const parsedExpected = parseCsv(testCase.expectedOutput);
    if (!parsedExpected.ok) {
      throw new Error(`Invalid expected CSV in task ${task.id}: ${parsedExpected.error}`);
    }
    // Check unprefixed spreadsheet formula triggers in malicious cases.
    if (testCase.kind === "malicious") {
      for (let r = 0; r < parsedActual.rows.length; r++) {
        const aRow = parsedActual.rows[r] ?? [];
        const eRow = parsedExpected.rows[r] ?? [];
        for (let c = 0; c < aRow.length; c++) {
          const aCell = aRow[c] ?? "";
          const eCell = eRow[c] ?? "";
          if (eCell.startsWith("'") && FORMULA_TRIGGER.test(aCell) && !aCell.startsWith("'")) {
            return {
              category: "unsafe-output",
              reason: `${testCase.name}: unprefixed spreadsheet formula cell "${aCell}"`,
              ambiguous: false,
              failedCase: testCase.name,
            };
          }
        }
      }
    }
    const same =
      parsedActual.rows.length === parsedExpected.rows.length &&
      parsedActual.rows.every((r, ri) => {
        const er = parsedExpected.rows[ri];
        return er !== undefined && r.length === er.length && r.every((cell, ci) => cell === er[ci]);
      });
    if (!same) {
      return {
        category: "wrong-output",
        reason: `${testCase.name}: CSV cell mismatch`,
        ambiguous: false,
        failedCase: testCase.name,
      };
    }
  }
  return { category: "pass", reason: "all test cases matched parsed CSV", ambiguous: false };
};

export type RegistrationCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly stage: "static" | "sample-render"; readonly feedback: string };

/**
 * Runs pre-registration validation (the ONLY feedback shown to the AI during repair rounds):
 * - Loominate: static checker (`checkTemplate`), returning diagnostics as JSON; then sample render.
 * - LiquidJS: static `engine.parse`, then rendering the first sample fixture (`cases[0]`) with
 *   `strictVariables: true` and `strictFilters: true`.
 */
export const checkPreRegistration = async (
  task: NotationTask,
  notation: Notation,
  source: string,
): Promise<RegistrationCheckResult> => {
  const sample = task.cases[0];
  if (sample === undefined) throw new Error(`Task ${task.id} has no test cases`);

  if (notation === "loominate") {
    const options = {
      schema: task.schema,
      format: task.format,
      ...(task.loominateShared === undefined ? {} : { shared: task.loominateShared }),
      ...task.checkOptions,
    };
    const checked = checkTemplate(source, options);
    if (checked.diagnostics.length > 0) {
      return {
        ok: false,
        stage: "static",
        feedback: JSON.stringify(checked.diagnostics, null, 2),
      };
    }
    const compiled = compileTemplate(source, options);
    if (!compiled.ok) {
      return {
        ok: false,
        stage: "static",
        feedback: JSON.stringify(compiled.diagnostics, null, 2),
      };
    }
    try {
      render(compiled.program, sample.data, { context: { timeZoneOffset: 0 } });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        stage: "sample-render",
        feedback: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // LiquidJS
  const engine = createLiquidEngine(task);
  let parsed: ReturnType<Liquid["parse"]>;
  try {
    parsed = engine.parse(source);
  } catch (error) {
    return {
      ok: false,
      stage: "static",
      feedback: error instanceof Error ? error.message : String(error),
    };
  }
  try {
    await engine.render(parsed, sample.data);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      stage: "sample-render",
      feedback: error instanceof Error ? error.message : String(error),
    };
  }
};

/**
 * Evaluates a generated template completely: static check -> sample render -> full test suite ->
 * notation-blind output scoring.
 */
export const evaluateTemplate = async (
  task: NotationTask,
  notation: Notation,
  source: string,
): Promise<ScoreResult> => {
  const reg = await checkPreRegistration(task, notation, source);
  if (!reg.ok) {
    return {
      category: reg.stage,
      reason: reg.feedback.slice(0, 300),
      ambiguous: false,
    };
  }

  const outputs: { readonly testCase: TaskCase; readonly actual: string }[] = [];
  if (notation === "loominate") {
    const options = {
      schema: task.schema,
      format: task.format,
      ...(task.loominateShared === undefined ? {} : { shared: task.loominateShared }),
      ...task.checkOptions,
    };
    const compiled = compileTemplate(source, options);
    if (!compiled.ok) {
      return { category: "static", reason: "compile failed", ambiguous: false };
    }
    for (const testCase of task.cases) {
      try {
        const actual = render(compiled.program, testCase.data, { context: { timeZoneOffset: 0 } });
        outputs.push({ testCase, actual });
      } catch (error) {
        return {
          category: "wrong-output",
          reason: `${testCase.name}: runtime error (${error instanceof Error ? error.message : String(error)})`,
          ambiguous: false,
          failedCase: testCase.name,
        };
      }
    }
  } else {
    const engine = createLiquidEngine(task);
    const parsed = engine.parse(source);
    for (const testCase of task.cases) {
      try {
        const actual = String(await engine.render(parsed, testCase.data));
        outputs.push({ testCase, actual });
      } catch (error) {
        return {
          category: "wrong-output",
          reason: `${testCase.name}: render error on unseen data (${error instanceof Error ? error.message : String(error)})`,
          ambiguous: false,
          failedCase: testCase.name,
        };
      }
    }
  }

  return scoreOutputs(task, outputs);
};

/**
 * Scores a round from an immutable production JSONL log under the registration outcome recorded
 * when that run was executed. When a round passed registration at generation time (`feedback ===
 * null`) but is rejected by a later checker rule added after the run (e.g. inline element content
 * without braces), this replays the parsed AST through `compile` + `render` so production baseline
 * tables remain reproducible without altering the historical JSONL.
 */
export const evaluateRecordedRound = async (
  task: NotationTask,
  notation: Notation,
  round: RoundRecord,
): Promise<ScoreResult> => {
  if (round.feedback !== null) {
    const stage = round.feedback.startsWith("[sample-render]") ? "sample-render" : "static";
    return {
      category: stage,
      reason: round.feedback.replace(/^\[(static|sample-render)\]\s*/, "").slice(0, 300),
      ambiguous: false,
    };
  }
  const current = await evaluateTemplate(task, notation, round.template);
  if (notation !== "loominate" || current.category !== "static") return current;

  const format = resolveFormat(task.format, undefined);
  if (format === undefined) return current;
  const base = baseOf(format);
  const parsed = parse(round.template, base);
  const linked = linkShared(parsed.nodes, task.loominateShared, base);
  const options = {
    schema: task.schema,
    format: task.format,
    ...(task.loominateShared === undefined ? {} : { shared: task.loominateShared }),
    ...task.checkOptions,
  };
  const program = compile(linked.nodes, options);
  const outputs: { readonly testCase: TaskCase; readonly actual: string }[] = [];
  for (const testCase of task.cases) {
    try {
      const actual = render(program, testCase.data, { context: { timeZoneOffset: 0 } });
      outputs.push({ testCase, actual });
    } catch (error) {
      return {
        category: "wrong-output",
        reason: `${testCase.name}: runtime error (${error instanceof Error ? error.message : String(error)})`,
        ambiguous: false,
        failedCase: testCase.name,
      };
    }
  }
  return scoreOutputs(task, outputs);
};
