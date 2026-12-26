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

/** True if `=slot` appears in `list`, including inside content passed on to another component. */
export const usesSlot = (list: readonly Node[]): boolean =>
  list.some((node) => {
    switch (node.kind) {
      case "output":
        return isSlotOutput(node);
      case "element":
      case "struct":
        return usesSlot(node.children);
      case "entry":
      case "let":
        return usesSlot([node.value]);
      case "if":
        return usesSlot(node.consequent) || usesSlot(node.alternate);
      case "each":
        return (node.item !== SLOT && usesSlot(node.body)) || usesSlot(node.alternate);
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
 * Sizes of node lists after expansion. A placement with slot content inlines the component body
 * with the content expanded at each `=slot`, so the expanded size can be far larger than the
 * template. Computed iteratively in post-order from definitions without expanding anything or
 * recursing across component boundaries. `weight` is the size of one node on its own.
 */
export const createExpansion = (
  definitions: ReadonlyMap<string, Component>,
  weight: (node: Node) => number,
) => {
  const bodies = new Map<string, Linear>();

  /** Collects component names placed with slot content directly within `list` (bounded AST depth). */
  const collectSlotDeps = (list: readonly Node[], out: Set<string>): void => {
    for (const node of list) {
      switch (node.kind) {
        case "element":
          if (isComponentTag(node.tag) && node.children.length > 0 && definitions.has(node.tag)) {
            out.add(node.tag);
          }
          collectSlotDeps(node.children, out);
          break;
        case "if":
          collectSlotDeps(node.consequent, out);
          collectSlotDeps(node.alternate, out);
          break;
        case "each":
          collectSlotDeps(node.body, out);
          collectSlotDeps(node.alternate, out);
          break;
        case "struct":
          collectSlotDeps(node.children, out);
          break;
        case "entry":
        case "let":
          collectSlotDeps([node.value], out);
          break;
        case "component":
        case "output":
        case "text":
          break;
      }
    }
  };

  /** Computes the linear expansion size of `list` assuming all non-cyclic callee components are in `bodies`. */
  const ofList = (list: readonly Node[], shadowed = false): Linear => {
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
          const content = ofList(node.children, shadowed);
          if (isComponentTag(node.tag) && node.children.length > 0 && definitions.has(node.tag)) {
            const body = bodies.get(node.tag) ?? NONE;
            base += body.base + times(body.perSlot, content.base);
            perSlot += times(body.perSlot, content.perSlot);
          } else add(content);
          break;
        }
        case "output":
          if (!shadowed && isSlotOutput(node)) perSlot += 1;
          break;
        case "if":
          add(ofList(node.consequent, shadowed));
          add(ofList(node.alternate, shadowed));
          break;
        case "each":
          add(ofList(node.body, shadowed || node.item === SLOT));
          add(ofList(node.alternate, shadowed));
          break;
        case "struct":
          add(ofList(node.children, shadowed));
          break;
        case "entry":
        case "let":
          add(ofList([node.value], shadowed));
          break;
        case "component":
        case "text":
          break;
      }
    }
    return { base, perSlot };
  };

  /** Computes `bodies` iteratively in post-order using an explicit DFS stack. */
  const ensureComponent = (start: string): Linear => {
    const existing = bodies.get(start);
    if (existing !== undefined) return existing;
    if (!definitions.has(start)) return NONE;
    const inProgress = new Set<string>();
    const frames: { name: string; deps: readonly string[]; index: number }[] = [];
    const push = (name: string): void => {
      const def = definitions.get(name);
      if (def === undefined) return;
      inProgress.add(name);
      const deps = new Set<string>();
      collectSlotDeps(def.body, deps);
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
        if (def !== undefined) bodies.set(top.name, ofList(def.body));
        continue;
      }
      // Recursive components are not expanded because they cannot use `=slot`.
      if (!bodies.has(dep) && !inProgress.has(dep)) push(dep);
    }
    return bodies.get(start) ?? NONE;
  };

  for (const name of definitions.keys()) ensureComponent(name);

  return {
    /** Size of the body of a component placed without content. */
    ofComponent: (name: string): number => (bodies.get(name) ?? NONE).base,
    /** Size of a list outside any component, where `=slot` outputs nothing. */
    ofList: (list: readonly Node[]): number => ofList(list).base,
  };
};
