import type { Node, ParseResult } from "./ast.ts";
import { isComponentTag } from "./html.ts";
import { PARSE_LIMITS } from "./limits.ts";

const childrenOf = (node: Node): readonly (readonly Node[])[] => {
  switch (node.kind) {
    case "element":
      return [node.children];
    case "if":
    case "each":
      return [node.kind === "if" ? node.consequent : node.body, node.alternate];
    case "component":
      return [node.body];
    case "struct":
      return [node.children];
    case "entry":
    case "let":
      return [[node.value]];
    case "text":
    case "output":
      return [];
  }
};

/**
 * Returns the first node where AST nesting exceeds the parse limit. Walks iteratively
 * so it runs before recursive passes such as the checker.
 */
const tooDeep = (nodes: readonly Node[]): Node | undefined => {
  const pending: { readonly list: readonly Node[]; readonly depth: number }[] = [
    { list: nodes, depth: 1 },
  ];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    for (const node of item.list) {
      if (item.depth > PARSE_LIMITS.nesting) return node;
      for (const list of childrenOf(node)) pending.push({ list, depth: item.depth + 1 });
    }
  }
  return undefined;
};

/**
 * Returns an error without an AST if nesting exceeds the parse limit. The checker, compiler,
 * and renderer walk the AST recursively, so they never receive an overly nested tree.
 */
export const limitNesting = (result: ParseResult): ParseResult => {
  const deep = tooDeep(result.nodes);
  if (deep === undefined) return result;
  const reported = result.diagnostics.some((d) => d.code === "limit/depth");
  return {
    nodes: [],
    diagnostics: reported
      ? result.diagnostics
      : [
          ...result.diagnostics,
          {
            code: "limit/depth",
            message: `nesting and \`else if\` chains are limited to ${PARSE_LIMITS.nesting} levels`,
            loc: deep.loc,
          },
        ],
  };
};

/** Collects the names of components placed inside `list`. */
export const placementsIn = (list: readonly Node[], out: Set<string>): Set<string> => {
  for (const node of list) {
    switch (node.kind) {
      case "element":
        if (isComponentTag(node.tag)) out.add(node.tag);
        placementsIn(node.children, out);
        break;
      case "if":
        placementsIn(node.consequent, out);
        placementsIn(node.alternate, out);
        break;
      case "each":
        placementsIn(node.body, out);
        placementsIn(node.alternate, out);
        break;
      case "struct":
        placementsIn(node.children, out);
        break;
      case "entry":
      case "let":
        placementsIn([node.value], out);
        break;
      case "component":
      case "text":
      case "output":
        break;
    }
  }
  return out;
};
