import type { BaseForm, Diagnostic, Node, ParseResult } from "./ast.ts";
import { placementsIn } from "./nesting.ts";
import { parse } from "./parse.ts";

type Component = Extract<Node, { kind: "component" }>;

/** Shared sources by name. Each source defines components that templates can place. */
export type SharedSources = Readonly<Record<string, string>>;

/**
 * Parses the shared sources and returns their components by name. A shared source can only
 * define components, and a name can be defined once across all sources.
 */
const parseShared = (
  shared: SharedSources,
  base: BaseForm,
  diagnostics: Diagnostic[],
): Map<string, Component> => {
  const definitions = new Map<string, Component>();
  for (const [file, source] of Object.entries(shared)) {
    const parsed = parse(source, base, file);
    diagnostics.push(...parsed.diagnostics);
    let reported = false;
    for (const node of parsed.nodes) {
      if (node.kind !== "component") {
        // One report per source is enough to name the rule.
        if (!reported) {
          diagnostics.push({
            code: "shared/top-level",
            message:
              "a shared source can only define components; move this into `component Name(props) { }`",
            loc: node.loc,
          });
        }
        reported = true;
      } else if (definitions.has(node.name)) {
        diagnostics.push({
          code: "component/duplicate",
          message: `duplicate component ${node.name} in the shared sources`,
          loc: node.loc,
        });
      } else {
        definitions.set(node.name, node);
      }
    }
  }
  return definitions;
};

/**
 * Adds the shared components a template reaches to its nodes. A component of a shared source
 * that the template does not place, directly or through another component, is left out, so it is
 * neither checked nor counted toward the limits of the template.
 */
export const linkShared = (
  nodes: readonly Node[],
  shared: SharedSources | undefined,
  base: BaseForm,
): ParseResult => {
  if (shared === undefined) return { nodes, diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const definitions = parseShared(shared, base, diagnostics);
  const own = new Set<string>();
  const pending = [...placementsIn(nodes, new Set())];
  for (const node of nodes) {
    if (node.kind !== "component") continue;
    own.add(node.name);
    pending.push(...placementsIn(node.body, new Set()));
    if (definitions.has(node.name)) {
      diagnostics.push({
        code: "component/duplicate",
        message: `component ${node.name} is already defined in the shared components; choose another name`,
        loc: node.loc,
      });
    }
  }
  const reached = new Set<string>();
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const definition = definitions.get(name);
    if (definition === undefined || reached.has(name) || own.has(name)) continue;
    reached.add(name);
    pending.push(...placementsIn(definition.body, new Set()));
  }
  // Keep the order of the sources so the compiled program does not depend on placement order.
  const linked = [...definitions.values()].filter((definition) => reached.has(definition.name));
  return { nodes: [...linked, ...nodes], diagnostics };
};

/** Parses the shared sources on their own and returns every component they define. */
export const parseSharedSources = (shared: SharedSources, base: BaseForm): ParseResult => {
  const diagnostics: Diagnostic[] = [];
  const definitions = parseShared(shared, base, diagnostics);
  return { nodes: [...definitions.values()], diagnostics };
};
