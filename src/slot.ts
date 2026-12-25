import type { Node } from "./ast.ts";
import { isComponentTag } from "./html.ts";

type Component = Extract<Node, { kind: "component" }>;

/** The name that stands for the content passed to a component, written as `=slot`. */
export const SLOT = "slot";

/** True for `=slot`, the place where a component outputs the content it is placed with. */
export const isSlotOutput = (node: Node): boolean =>
  node.kind === "output" &&
  node.expr.kind === "path" &&
  node.expr.segments.length === 1 &&
  node.expr.segments[0] === SLOT;

/** True if `=slot` is written in `list`, including inside content passed on to another component. */
export const usesSlot = (list: readonly Node[]): boolean =>
  list.some((node) => {
    switch (node.kind) {
      case "output":
        return isSlotOutput(node);
      case "element":
        return usesSlot(node.children);
      case "if":
        return usesSlot(node.consequent) || usesSlot(node.alternate);
      case "each":
        return usesSlot(node.body) || usesSlot(node.alternate);
      default:
        return false;
    }
  });

/** A size that grows with the size of the content passed to the component: `base + perSlot * s`. */
type Linear = { readonly base: number; readonly perSlot: number };

const NONE: Linear = { base: 0, perSlot: 0 };

/** Multiplies sizes. A size can overflow to infinity, and zero times infinity must stay zero. */
const times = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : a * b);

/**
 * Sizes of node lists after expansion. A placement with content writes the body of the component
 * once more, with the content at each `=slot`, so the expanded size can be far larger than the
 * template. The size is computed from the definitions without expanding anything.
 * `weight` is the size of one node on its own.
 */
export const createExpansion = (
  definitions: ReadonlyMap<string, Component>,
  weight: (node: Node) => number,
) => {
  const bodies = new Map<string, Linear>();
  const active = new Set<string>();

  const ofComponent = (name: string): Linear => {
    const known = bodies.get(name);
    if (known !== undefined) return known;
    const definition = definitions.get(name);
    // A component that places itself is not expanded: it cannot output content.
    if (definition === undefined || active.has(name)) return NONE;
    active.add(name);
    const size = ofList(definition.body);
    active.delete(name);
    bodies.set(name, size);
    return size;
  };

  const ofList = (list: readonly Node[]): Linear => {
    let base = 0;
    let perSlot = 0;
    const add = (size: Linear): void => {
      base += size.base;
      perSlot += size.perSlot;
    };
    for (const node of list) {
      base += weight(node);
      switch (node.kind) {
        case "element": {
          const content = ofList(node.children);
          if (isComponentTag(node.tag) && node.children.length > 0 && definitions.has(node.tag)) {
            const body = ofComponent(node.tag);
            base += body.base + times(body.perSlot, content.base);
            perSlot += times(body.perSlot, content.perSlot);
          } else add(content);
          break;
        }
        case "output":
          if (isSlotOutput(node)) perSlot += 1;
          break;
        case "if":
          add(ofList(node.consequent));
          add(ofList(node.alternate));
          break;
        case "each":
          add(ofList(node.body));
          add(ofList(node.alternate));
          break;
        case "struct":
          add(ofList(node.children));
          break;
        case "entry":
        case "let":
          add(ofList([node.value]));
          break;
        case "component":
        case "text":
          break;
      }
    }
    return { base, perSlot };
  };

  return {
    /** Size of the body of a component placed without content. */
    ofComponent: (name: string): number => ofComponent(name).base,
    /** Size of a list outside any component, where `=slot` outputs nothing. */
    ofList: (list: readonly Node[]): number => ofList(list).base,
  };
};
