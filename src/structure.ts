import type { BaseForm, Loc, Node } from "./ast.ts";
import { isComponentTag } from "./html.ts";

/** Where a node is written. Each context accepts a different set of nodes. */
type Context = "members" | "values" | "rows" | "cells" | "lines" | "parts";

type Report = (code: string, message: string, loc: Loc) => void;
type Component = Extract<Node, { kind: "component" }>;

const CONTEXT_NAMES: Readonly<Record<Context, string>> = {
  members: "an object",
  values: "an array",
  rows: "a table",
  cells: "a row",
  lines: "a text template",
  parts: "a line",
};

const nodeName = (node: Node): string => {
  switch (node.kind) {
    case "struct":
      return `\`${node.type}\``;
    case "entry":
      return "a member";
    case "output":
      return "a value";
    case "text":
      return "a string";
    case "element":
      return `<${node.tag}>`;
    default:
      return `\`${node.kind}\``;
  }
};

const isPlacement = (node: Node): node is Extract<Node, { kind: "element" }> =>
  node.kind === "element" && isComponentTag(node.tag);

const accepts = (context: Context, node: Node): boolean => {
  if (node.kind === "if" || node.kind === "let" || isPlacement(node)) return true;
  switch (context) {
    case "members":
      return node.kind === "entry";
    case "values":
      return (
        node.kind === "output" ||
        node.kind === "text" ||
        node.kind === "each" ||
        (node.kind === "struct" && (node.type === "object" || node.type === "array"))
      );
    case "rows":
      return node.kind === "each" || (node.kind === "struct" && node.type === "row");
    case "cells":
      return node.kind === "output" || node.kind === "text";
    case "lines":
      return node.kind === "each" || (node.kind === "struct" && node.type === "line");
    case "parts":
      return node.kind === "output" || node.kind === "text" || node.kind === "each";
  }
};

const innerContext = (type: Extract<Node, { kind: "struct" }>["type"]): Context =>
  type === "object" ? "members" : type === "array" ? "values" : type === "row" ? "cells" : "parts";

/** Infers the context of a component that is not placed, from the nodes of its body. */
const inferContext = (base: BaseForm, body: readonly Node[]): Context => {
  const has = (predicate: (node: Node) => boolean): boolean => body.some(predicate);
  if (base === "data") return has((n) => n.kind === "entry") ? "members" : "values";
  if (base === "table") {
    return has((n) => n.kind === "struct" && n.type === "row") ? "rows" : "cells";
  }
  return has((n) => n.kind === "struct" && n.type === "line") ? "lines" : "parts";
};

/**
 * Checks where the structure nodes of the data, table, and text forms are written. A component
 * is checked in the context of its first placement; every other placement must be in the same
 * context. Also checks that object keys are unique and that every row has the same number of
 * cells.
 */
export const checkStructure = (
  nodes: readonly Node[],
  base: Exclude<BaseForm, "tree">,
  report: Report,
): void => {
  const definitions = new Map<string, Component>();
  for (const node of nodes) if (node.kind === "component") definitions.set(node.name, node);
  const componentContexts = new Map<string, Context>();
  /** The number of cells of a row, from the first row. */
  let rowCells: number | undefined;
  /** The cell counts and object keys of component bodies, computed once per component. */
  const cellCounts = new Map<string, number | undefined>();
  const cyclicCellComponents = new Set<string>();
  const componentKeys = new Map<string, ReadonlySet<string>>();
  /** Worklist of component bodies to walk iteratively without cross-component stack growth. */
  const pendingWalks: { readonly list: readonly Node[]; readonly context: Context }[] = [];

  /** Collects component names placed in `list` (for cell/key dependency graphs, bounded AST depth). */
  const collectPlacementDeps = (list: readonly Node[], out: Set<string>): void => {
    for (const node of list) {
      if (node.kind === "if") {
        collectPlacementDeps(node.consequent, out);
        collectPlacementDeps(node.alternate, out);
      } else if (isPlacement(node) && definitions.has(node.tag)) {
        out.add(node.tag);
      }
    }
  };

  /** Computes `componentKeys` iteratively in post-order using an explicit DFS stack. */
  const keysOf = (start: string): ReadonlySet<string> => {
    const cached = componentKeys.get(start);
    if (cached !== undefined) return cached;
    if (!definitions.has(start)) return new Set();
    const inProgress = new Set<string>();
    const frames: { name: string; deps: readonly string[]; index: number }[] = [];
    const push = (name: string): void => {
      const def = definitions.get(name);
      if (def === undefined) return;
      inProgress.add(name);
      const deps = new Set<string>();
      collectPlacementDeps(def.body, deps);
      frames.push({ name, deps: [...deps], index: 0 });
    };
    const collectKeys = (list: readonly Node[], keys: Set<string>): void => {
      for (const node of list) {
        if (node.kind === "entry") keys.add(node.key);
        else if (node.kind === "if") {
          collectKeys(node.consequent, keys);
          collectKeys(node.alternate, keys);
        } else if (isPlacement(node)) {
          for (const key of componentKeys.get(node.tag) ?? []) keys.add(key);
        }
      }
    };
    push(start);
    for (let top = frames.at(-1); top !== undefined; top = frames.at(-1)) {
      const dep = top.deps[top.index];
      top.index += 1;
      if (dep === undefined) {
        frames.pop();
        inProgress.delete(top.name);
        const def = definitions.get(top.name);
        const keys = new Set<string>();
        if (def !== undefined) collectKeys(def.body, keys);
        componentKeys.set(top.name, keys);
        continue;
      }
      if (!componentKeys.has(dep) && !inProgress.has(dep)) push(dep);
    }
    return componentKeys.get(start) ?? new Set();
  };

  /** Reports a key written twice in one object. Keys in different branches of an `if` may repeat. */
  const checkKeys = (list: readonly Node[], seen: Set<string>): void => {
    const add = (key: string, loc: Loc): void => {
      if (seen.has(key)) report("structure/duplicate-key", `the key "${key}" is duplicated`, loc);
      seen.add(key);
    };
    for (const node of list) {
      if (node.kind === "entry") add(node.key, node.loc);
      else if (node.kind === "if") {
        const branches = [node.consequent, node.alternate].map((branch) => {
          const inner = new Set(seen);
          checkKeys(branch, inner);
          return inner;
        });
        for (const branch of branches) for (const key of branch) seen.add(key);
      } else if (isPlacement(node)) {
        for (const key of keysOf(node.tag)) add(key, node.loc);
      }
    }
  };

  /**
   * Returns the number of cells `list` outputs, or `undefined` if it cannot be determined.
   * Assumes non-cyclic callee component cell counts have already been computed in `cellCounts`.
   */
  const countCells = (list: readonly Node[], reportCyclic: boolean): number | undefined => {
    let total = 0;
    for (const node of list) {
      if (node.kind === "output" || node.kind === "text") total += 1;
      else if (node.kind === "if") {
        const consequent = countCells(node.consequent, reportCyclic);
        const alternate = countCells(node.alternate, reportCyclic);
        if (consequent === undefined || alternate === undefined) return undefined;
        if (consequent !== alternate) {
          report(
            "structure/cell-count",
            `the branches of this \`if\` output ${consequent} and ${alternate} cells; every branch must output the same number of cells`,
            node.loc,
          );
          return undefined;
        }
        total += consequent;
      } else if (isPlacement(node)) {
        if (reportCyclic && cyclicCellComponents.has(node.tag) && !cellCounts.has(node.tag)) {
          report(
            "structure/cell-count",
            `${node.tag} is a recursive component inside a row, so its cell count depends on the data`,
            node.loc,
          );
          return undefined;
        }
        const count = cellCounts.has(node.tag)
          ? cellCounts.get(node.tag)
          : componentCells(node.tag);
        if (count === undefined) return undefined;
        total += count;
      }
    }
    return total;
  };

  /** Computes `cellCounts` iteratively in post-order using an explicit DFS stack. */
  const componentCells = (start: string): number | undefined => {
    if (cellCounts.has(start)) return cellCounts.get(start);
    if (!definitions.has(start)) return undefined;
    const inProgress = new Set<string>();
    const frames: { name: string; deps: readonly string[]; index: number }[] = [];
    const push = (name: string): void => {
      const def = definitions.get(name);
      if (def === undefined) return;
      inProgress.add(name);
      const deps = new Set<string>();
      collectPlacementDeps(def.body, deps);
      frames.push({ name, deps: [...deps], index: 0 });
    };
    push(start);
    for (let top = frames.at(-1); top !== undefined; top = frames.at(-1)) {
      const dep = top.deps[top.index];
      top.index += 1;
      if (dep === undefined) {
        frames.pop();
        inProgress.delete(top.name);
        const def = definitions.get(top.name);
        const count = def === undefined ? undefined : countCells(def.body, true);
        cellCounts.set(top.name, count);
        continue;
      }
      if (inProgress.has(dep)) {
        cyclicCellComponents.add(dep);
      } else if (!cellCounts.has(dep)) {
        push(dep);
      }
    }
    return cellCounts.get(start);
  };

  const checkRow = (row: Extract<Node, { kind: "struct" }>): void => {
    const count = countCells(row.children, false);
    if (count === undefined) return;
    if (rowCells === undefined) rowCells = count;
    else if (count !== rowCells) {
      report(
        "structure/cell-count",
        `this row has ${count} cells, but the first row has ${rowCells}; every row must have the same number of cells`,
        row.loc,
      );
    }
  };

  const placeIn = (node: Extract<Node, { kind: "element" }>, context: Context): void => {
    const definition = definitions.get(node.tag);
    if (definition === undefined) return;
    const known = componentContexts.get(node.tag);
    if (known === undefined) {
      componentContexts.set(node.tag, context);
      if (context === "members") checkKeys(definition.body, new Set());
      pendingWalks.push({ list: definition.body, context });
    } else if (known !== context) {
      report(
        "structure/component-context",
        `${node.tag} is placed in ${CONTEXT_NAMES[known]} elsewhere, so it cannot be placed in ${CONTEXT_NAMES[context]}`,
        node.loc,
      );
    }
  };

  const walkNodes = (list: readonly Node[], context: Context): void => {
    for (const node of list) {
      if (node.kind === "component") continue;
      if (!accepts(context, node)) {
        report(
          "structure/context",
          `${nodeName(node)} cannot be written in ${CONTEXT_NAMES[context]}`,
          node.loc,
        );
        continue;
      }
      switch (node.kind) {
        case "struct":
          if (node.type === "row") checkRow(node);
          if (node.type === "object") checkKeys(node.children, new Set());
          walkNodes(node.children, innerContext(node.type));
          break;
        case "entry":
          if (node.value.kind === "struct") {
            if (node.value.type === "object") checkKeys(node.value.children, new Set());
            walkNodes(node.value.children, innerContext(node.value.type));
          }
          break;
        case "if":
          walkNodes(node.consequent, context);
          walkNodes(node.alternate, context);
          break;
        case "each":
          walkNodes(node.body, context);
          walkNodes(node.alternate, context);
          break;
        case "element":
          placeIn(node, context);
          break;
        default:
          break;
      }
    }
  };

  const walk = (list: readonly Node[], context: Context): void => {
    pendingWalks.push({ list, context });
    for (let item = pendingWalks.pop(); item !== undefined; item = pendingWalks.pop()) {
      walkNodes(item.list, item.context);
    }
  };

  if (base === "data") {
    const body = nodes.filter((node) => node.kind !== "component" && node.kind !== "let");
    const [only, ...others] = body;
    if (
      only === undefined ||
      others.length > 0 ||
      only.kind !== "struct" ||
      (only.type !== "object" && only.type !== "array")
    ) {
      report(
        "structure/data-root",
        "a data-format template must have a single top-level `object { }` or `array { }`",
        (others[0] ?? only)?.loc ?? { line: 1, column: 1 },
      );
    }
    walk(body, "values");
  } else {
    walk(nodes, base === "table" ? "rows" : "lines");
  }
  for (const definition of definitions.values()) {
    if (!componentContexts.has(definition.name)) {
      const context = inferContext(base, definition.body);
      componentContexts.set(definition.name, context);
      if (context === "members") checkKeys(definition.body, new Set());
      walk(definition.body, context);
    }
  }
};
