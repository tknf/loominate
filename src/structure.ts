import type { BaseForm, Loc, Node } from "./ast.ts";
import { isComponentTag } from "./html.ts";

/** Where a node is written. Each context accepts a different set of nodes. */
type Context = "members" | "values" | "rows" | "cells" | "lines" | "parts";

type Report = (code: string, message: string, loc: Loc) => void;
type Component = Extract<Node, { kind: "component" }>;

const CONTEXT_NAMES: Readonly<Record<Context, string>> = {
  members: "an object",
  values: "an array",
  rows: "the rows of a table",
  cells: "a row",
  lines: "the lines of a text",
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
  const componentKeys = new Map<string, ReadonlySet<string>>();
  const visiting = new Set<string>();

  const placeIn = (node: Extract<Node, { kind: "element" }>, context: Context): void => {
    const definition = definitions.get(node.tag);
    if (definition === undefined) return;
    const known = componentContexts.get(node.tag);
    if (known === undefined) {
      componentContexts.set(node.tag, context);
      walk(definition.body, context);
    } else if (known !== context) {
      report(
        "structure/component-context",
        `${node.tag} is placed in ${CONTEXT_NAMES[known]} elsewhere, so it cannot be placed in ${CONTEXT_NAMES[context]}`,
        node.loc,
      );
    }
  };

  const walk = (list: readonly Node[], context: Context): void => {
    if (context === "members") checkKeys(list, new Set());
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
          walk(node.children, innerContext(node.type));
          break;
        case "entry":
          if (node.value.kind === "struct")
            walk(node.value.children, innerContext(node.value.type));
          break;
        case "if":
          walk(node.consequent, context);
          walk(node.alternate, context);
          break;
        case "each":
          walk(node.body, context);
          walk(node.alternate, context);
          break;
        case "element":
          placeIn(node, context);
          break;
        default:
          break;
      }
    }
  };

  /** Returns the number of cells `list` outputs, or `undefined` if it cannot be determined. */
  const countCells = (list: readonly Node[]): number | undefined => {
    let total = 0;
    for (const node of list) {
      if (node.kind === "output" || node.kind === "text") total += 1;
      else if (node.kind === "if") {
        const consequent = countCells(node.consequent);
        const alternate = countCells(node.alternate);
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
        if (visiting.has(node.tag)) {
          report(
            "structure/cell-count",
            `${node.tag} places itself in a row, so its number of cells depends on the data`,
            node.loc,
          );
          return undefined;
        }
        const count = componentCells(node.tag);
        if (count === undefined) return undefined;
        total += count;
      }
    }
    return total;
  };

  const componentCells = (name: string): number | undefined => {
    if (cellCounts.has(name)) return cellCounts.get(name);
    const definition = definitions.get(name);
    // A recursive component outputs a number of cells that depends on the data.
    if (definition === undefined || visiting.has(name)) return undefined;
    visiting.add(name);
    const count = countCells(definition.body);
    visiting.delete(name);
    cellCounts.set(name, count);
    return count;
  };

  const checkRow = (row: Extract<Node, { kind: "struct" }>): void => {
    const count = countCells(row.children);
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

  const keysOf = (name: string): ReadonlySet<string> => {
    const known = componentKeys.get(name);
    if (known !== undefined) return known;
    const definition = definitions.get(name);
    if (definition === undefined || visiting.has(name)) return new Set();
    visiting.add(name);
    const keys = new Set<string>();
    // Duplicates inside the body are reported when the body is walked.
    const collect = (list: readonly Node[]): void => {
      for (const node of list) {
        if (node.kind === "entry") keys.add(node.key);
        else if (node.kind === "if") {
          collect(node.consequent);
          collect(node.alternate);
        } else if (isPlacement(node)) for (const key of keysOf(node.tag)) keys.add(key);
      }
    };
    collect(definition.body);
    visiting.delete(name);
    componentKeys.set(name, keys);
    return keys;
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
        "a template of the data form must consist of exactly one `object { }` or `array { }`",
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
      walk(definition.body, context);
    }
  }
};
