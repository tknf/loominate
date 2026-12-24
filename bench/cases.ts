/**
 * The benchmark cases. Used on both Node.js and workerd, so this module uses no Node.js API.
 */
import { Liquid } from "liquidjs";
import { compileTemplate, render } from "../src/index.ts";
import {
  COMMON,
  detailData,
  detailPage,
  listData,
  listPage,
  platformComponents,
  platformRenderers,
  topData,
  topPage,
  type ListData,
  type PageFixture,
} from "./fixtures.ts";
import { liquidPartials, liquidTemplates } from "./liquid.ts";

export type PageName = "list" | "detail" | "top";

/** The Loominate templates of the three pages (`bench/templates/*.loom`). */
export type Sources = Readonly<Record<PageName, string>>;

export type BenchCase = {
  readonly name: string;
  readonly loominate: () => string;
  readonly liquid: () => string;
  /** Parses, checks, and compiles the Loominate template. */
  readonly loominateCompile: () => unknown;
  /** Parses the LiquidJS template. */
  readonly liquidParse: () => unknown;
  /** The size of the compiled program as JSON, in bytes. */
  readonly irBytes: number;
};

/** The numbers of items of the list page. */
export const LIST_SIZES = [10, 50, 1000] as const;

/** Repeats the fixture items to make list data with `size` items. */
const listDataOf = (size: number): ListData => ({
  ...listData,
  works: Array.from({ length: size }, (_, index) => {
    const sample = listData.works[index % listData.works.length] ?? listData.works[0];
    if (sample === undefined) throw new Error("the fixture has no items");
    return {
      ...sample,
      id: `w${index}`,
      title: `${sample.title} ${index}`,
      url: `https://example.com/works/w${index}`,
    };
  }),
});

const listPageOf = (size: number): PageFixture => {
  const properties = listPage.schema.properties ?? {};
  const worksSchema = properties["works"] ?? {};
  return {
    ...listPage,
    schema: {
      ...listPage.schema,
      properties: { ...properties, works: { ...worksSchema, maxItems: size } },
    },
    data: listDataOf(size),
  };
};

const createLiquid = (): Liquid => {
  const engine = new Liquid({ outputEscape: "escape", templates: liquidPartials, cache: true });
  engine.registerFilter(
    "purchase_form",
    (id: unknown) => platformRenderers["PurchaseForm"]?.({ work: id }) ?? "",
  );
  return engine;
};

const createCase = (
  name: string,
  page: PageName,
  source: string,
  fixture: PageFixture,
  data: object,
  engine: Liquid,
): BenchCase => {
  const options = {
    schema: fixture.schema,
    common: COMMON,
    platformComponents,
    requiredComponents: fixture.requiredComponents,
  };
  const toProgram = () => {
    const result = compileTemplate(source, options);
    if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.diagnostics)}`);
    return result.program;
  };
  const program = toProgram();
  const liquidTemplate = engine.parse(liquidTemplates[page]);
  const renderOptions = { platform: platformRenderers, limit: program.maxOps };
  return {
    name,
    loominate: () => render(program, data, renderOptions),
    liquid: () => String(engine.renderSync(liquidTemplate, data)),
    loominateCompile: toProgram,
    liquidParse: () => engine.parse(liquidTemplates[page]),
    irBytes: new TextEncoder().encode(JSON.stringify(program)).length,
  };
};

export const createCases = (sources: Sources): BenchCase[] => {
  const engine = createLiquid();
  return [
    ...LIST_SIZES.map((size) =>
      createCase(`list-${size}`, "list", sources.list, listPageOf(size), listDataOf(size), engine),
    ),
    createCase("detail", "detail", sources.detail, detailPage, detailData, engine),
    createCase("top", "top", sources.top, topPage, topData, engine),
  ];
};

export type Stats = {
  /** The mean time of one run, in milliseconds. */
  readonly mean: number;
  /** The 99th percentile of the per-run time of the samples, in milliseconds. */
  readonly p99: number;
};

/**
 * Measures `fn`. `performance.now()` in local workerd has a resolution of 1 ms, so each sample
 * runs `fn` enough times to take at least `sampleMs`, and the per-run time is computed per sample.
 */
export const measure = (fn: () => unknown, samples = 100, sampleMs = 10): Stats => {
  let batch = 1;
  for (;;) {
    const start = performance.now();
    for (let i = 0; i < batch; i++) fn();
    if (performance.now() - start >= sampleMs || batch >= 1 << 20) break;
    batch *= 2;
  }
  const times = Array.from({ length: samples }, () => {
    const start = performance.now();
    for (let i = 0; i < batch; i++) fn();
    return (performance.now() - start) / batch;
  }).sort((a, b) => a - b);
  return {
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    p99: times[Math.min(times.length - 1, Math.floor(times.length * 0.99))] ?? 0,
  };
};

export type BenchResult = {
  readonly name: string;
  readonly loominate: Stats;
  readonly liquid: Stats;
  readonly loominateCompile: Stats;
  readonly liquidParse: Stats;
  readonly irBytes: number;
  readonly htmlBytes: number;
};

export const runAll = (sources: Sources): BenchResult[] =>
  createCases(sources).map((c) => ({
    name: c.name,
    loominate: measure(c.loominate),
    liquid: measure(c.liquid),
    loominateCompile: measure(c.loominateCompile, 50),
    liquidParse: measure(c.liquidParse, 50),
    irBytes: c.irBytes,
    htmlBytes: new TextEncoder().encode(c.loominate()).length,
  }));
