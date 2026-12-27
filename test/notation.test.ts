import { describe, expect, test } from "vite-plus/test";
import { validateData } from "../src/index.ts";
import { validateSchema } from "../src/schema.ts";
import { systemPromptTokenCounts } from "../bench/notation/prompts.ts";
import { evaluateTemplate, scoreOutputs } from "../bench/notation/score.ts";
import { mcnemarExact, wilsonCI } from "../bench/notation/stats.ts";
import { NOTATION_TASKS } from "../bench/notation/tasks/index.ts";

describe("notation benchmark protocol v2", () => {
  test("defines at least 20 valid tasks each with full, null-empty, and malicious fixtures", () => {
    expect(NOTATION_TASKS.length).toBeGreaterThanOrEqual(20);
    for (const task of NOTATION_TASKS) {
      expect(validateSchema(task.schema), `schema invalid for ${task.id}`).toEqual([]);
      expect(task.cases.length, `too few cases for ${task.id}`).toBeGreaterThanOrEqual(3);
      expect(task.cases[0]?.kind, `first case must be full for ${task.id}`).toBe("full");
      expect(
        task.cases.some((c) => c.kind === "null-empty"),
        `missing null-empty case for ${task.id}`,
      ).toBe(true);
      expect(
        task.cases.some((c) => c.kind === "malicious"),
        `missing malicious case for ${task.id}`,
      ).toBe(true);
      for (const c of task.cases) {
        expect(validateData(task.schema, c.data), `data invalid for ${task.id}/${c.name}`).toEqual(
          [],
        );
      }
    }
  });

  test("keeps Loominate and LiquidJS system prompts balanced in length", () => {
    const counts = systemPromptTokenCounts();
    const ratio = counts.loominateO200k / counts.liquidO200k;
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(1.2);
  });

  test("scores HTML pass, spec-deviation, wrong-output, and unsafe-output blind to notation", () => {
    const task = NOTATION_TASKS.find((t) => t.id === "16-profile-links-security");
    if (task === undefined) throw new Error("missing task 16");

    const pass = scoreOutputs(
      task,
      task.cases.map((c) => ({
        testCase: c,
        actual: c.expectedOutput.replaceAll("__SAFE_URL__", "about:blank"),
      })),
    );
    expect(pass.category).toBe("pass");

    const unsafeUrl = scoreOutputs(
      task,
      task.cases.map((c) => ({
        testCase: c,
        actual: c.expectedOutput.replaceAll("__SAFE_URL__", "javascript:alert(2)"),
      })),
    );
    expect(unsafeUrl.category).toBe("unsafe-output");

    const specDev = scoreOutputs(
      task,
      task.cases.map((c) => ({
        testCase: c,
        actual: c.expectedOutput
          .replaceAll("__SAFE_URL__", "about:invalid#loominate")
          .replace('<section class="creator">', '<section class="creator" data-extra="1">'),
      })),
    );
    expect(specDev.category).toBe("spec-deviation");

    const wrongEmpty = scoreOutputs(
      task,
      task.cases.map((c) => ({
        testCase: c,
        actual:
          c.kind === "null-empty"
            ? c.expectedOutput.replace('<li class="empty">No links.</li>', "")
            : c.expectedOutput.replaceAll("__SAFE_URL__", "about:blank"),
      })),
    );
    expect(wrongEmpty.category).toBe("wrong-output");
  });

  test("scores CSV formula injection as unsafe-output", () => {
    const task = NOTATION_TASKS.find((t) => t.id === "20-orders-export-csv");
    if (task === undefined) throw new Error("missing task 20");
    const unsafeCsv = scoreOutputs(
      task,
      task.cases.map((c) => ({
        testCase: c,
        actual: c.expectedOutput.replace("\"'=CMD", '"=CMD'),
      })),
    );
    expect(unsafeCsv.category).toBe("unsafe-output");
  });

  test("evaluates valid Loominate and LiquidJS templates on shared component task", async () => {
    const task = NOTATION_TASKS.find((t) => t.id === "11-shared-component-reuse");
    if (task === undefined) throw new Error("missing task 11");
    const loom = `main.home {
  if featured {
    section.featured {
      h2 { "Featured" }
      WorkCard(work=featured)
    }
  }
  section.recent {
    h2 { "Recent" }
    ul {
      each w in recent {
        li { WorkCard(work=w) }
      } else {
        li.empty { "Nothing new." }
      }
    }
  }
}`;
    const liquid = `<main class="home">
  {%- if featured != nil -%}
    <section class="featured"><h2>Featured</h2>{% render "work_card", work: featured %}</section>
  {%- endif -%}
  <section class="recent">
    <h2>Recent</h2>
    <ul>
      {%- for w in recent -%}
        <li>{% render "work_card", work: w %}</li>
      {%- else -%}
        <li class="empty">Nothing new.</li>
      {%- endfor -%}
    </ul>
  </section>
</main>`;
    expect((await evaluateTemplate(task, "loominate", loom)).category).toBe("pass");
    expect((await evaluateTemplate(task, "liquid", liquid)).category).toBe("pass");
  });

  test("computes exact Wilson 95% CI and exact two-sided McNemar test", () => {
    const ci = wilsonCI(50, 100);
    expect(ci.rate).toBeCloseTo(0.5, 6);
    expect(ci.lower).toBeCloseTo(0.4038, 3);
    expect(ci.upper).toBeCloseTo(0.5962, 3);

    const equal = mcnemarExact([
      { loom: true, liquid: false },
      { loom: false, liquid: true },
    ]);
    expect(equal.pValue).toBeCloseTo(1, 6);
    expect(equal.significant).toBe(false);

    const strong = mcnemarExact(Array.from({ length: 12 }, () => ({ loom: true, liquid: false })));
    expect(strong.pValue).toBeCloseTo(2 * Math.pow(0.5, 12), 6);
    expect(strong.significant).toBe(true);
  });
});
