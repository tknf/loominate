/**
 * Shared diagram rendering and interaction module for the playground and `loominate view`.
 * Runs as a classic browser script so standalone HTML files work over `file://` without a server.
 */
globalThis.LoominateDiagram = (() => {
  const KINDS = {
    element: ["Element", "var(--foreground)"],
    block: ["if / each / let", "var(--info)"],
    component: ["Component", "var(--chart-4)"],
    value: ["Value", "var(--success)"],
    text: ["Text", "var(--muted-foreground)"],
  };

  const ROW = 24;
  const LEFT = 268;
  const RIGHT = 356;
  const WIDTH = 800;

  const escapeHtml = (s) =>
    s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  const exprText = (e) => {
    switch (e.kind) {
      case "path":
        return e.segments.join(".");
      case "literal":
        return typeof e.value === "string" ? JSON.stringify(e.value) : String(e.value);
      case "not":
        return `not ${exprText(e.operand)}`;
      case "binary":
        return `${exprText(e.left)} ${e.op} ${exprText(e.right)}`;
      case "filter": {
        const args = [
          ...e.args.map((a) => JSON.stringify(a)),
          ...(e.named ?? []).map((v) => `${v.name}=${exprText(v.value)}`),
        ];
        return `${exprText(e.input)} | ${e.name}${args.length ? `(${args.join(", ")})` : ""}`;
      }
      case "cond":
        return `if ${exprText(e.test)} then ${exprText(e.consequent)}${e.alternate ? ` else ${exprText(e.alternate)}` : ""}`;
      case "concat":
        return `"${e.parts
          .map((p) =>
            p.kind === "literal" && typeof p.value === "string" ? p.value : `{${exprText(p)}}`,
          )
          .join("")}"`;
      case "range":
        return `${e.from}..${e.to}`;
    }
    return "";
  };

  const pathsOf = (e, out = []) => {
    switch (e.kind) {
      case "path":
        out.push(e.segments);
        break;
      case "not":
        pathsOf(e.operand, out);
        break;
      case "binary":
        pathsOf(e.left, out);
        pathsOf(e.right, out);
        break;
      case "filter":
        pathsOf(e.input, out);
        for (const v of e.named ?? []) pathsOf(v.value, out);
        break;
      case "cond":
        pathsOf(e.test, out);
        pathsOf(e.consequent, out);
        if (e.alternate) pathsOf(e.alternate, out);
        break;
      case "concat":
        for (const p of e.parts) pathsOf(p, out);
        break;
    }
    return out;
  };

  /** Flattens a JSON Schema into diagram rows (`works`, `works[].title`, ...). */
  const fieldRows = (schema, getTypeLabel) => {
    const rows = [];
    const visit = (name, s, path, depth) => {
      const object = s.anyOf ? s.anyOf.find((m) => m.type === "object") : s;
      const list = s.type === "array" ? s.items : undefined;
      rows.push({
        path,
        depth,
        name,
        label: getTypeLabel(s, path),
        description: s.description ?? "",
      });
      const inner = list ?? object;
      const prefix = list ? `${path}[]` : path;
      for (const [key, child] of Object.entries(inner?.properties ?? {})) {
        visit(key, child, `${prefix}.${key}`, depth + 1);
      }
    };
    for (const [key, child] of Object.entries(schema.properties ?? {})) visit(key, child, key, 0);
    return rows;
  };

  /** Flattens a template AST into diagram rows, each recording the schema paths it reads. */
  const templateRows = (nodes, rootKeys) => {
    const propPaths = new Map();
    const resolve = (segments, env) => {
      const base = env.get(segments[0]);
      return base == null ? undefined : [base, ...segments.slice(1)].join(".");
    };
    const listOf = (e, env) => {
      while (e.kind === "filter" && ["take", "skip", "reverse", "where"].includes(e.name)) {
        e = e.input;
      }
      const path = e.kind === "path" ? resolve(e.segments, env) : undefined;
      return path === undefined ? null : `${path}[]`;
    };
    const build = (collect) => {
      const rows = [];
      const add = (node, depth, label, kind, exprs, env) => {
        const refs = new Set();
        for (const e of exprs) {
          for (const p of pathsOf(e)) {
            const path = resolve(p, env);
            if (path !== undefined) refs.add(path.replace(/\[\]$/, ""));
          }
        }
        rows.push({
          depth,
          label: clip(label, 52),
          kind,
          refs: [...refs],
          loc: node.loc,
          errors: [],
        });
      };
      const attrText = (a) => {
        const value =
          a.value.kind === "expr"
            ? `=${exprText(a.value.expr)}`
            : a.value.bare
              ? ""
              : `="${a.value.value}"`;
        return `${a.name}${value}${a.when ? ` if ${exprText(a.when)}` : ""}`;
      };
      const walk = (list, depth, envIn) => {
        let env = envIn;
        for (const n of list) {
          switch (n.kind) {
            case "text":
              add(n, depth, JSON.stringify(n.value), "text", [], env);
              break;
            case "output":
              add(n, depth, `=${exprText(n.expr)}`, "value", [n.expr], env);
              break;
            case "let": {
              const isExpr = n.value.kind === "output";
              add(
                n,
                depth,
                `let ${n.name} = ${isExpr ? exprText(n.value.expr) : `${n.value.type} { }`}`,
                "block",
                isExpr ? [n.value.expr] : [],
                env,
              );
              if (!isExpr) walk(n.value.children, depth + 1, env);
              env = new Map(env);
              env.set(
                n.name,
                isExpr && n.value.expr.kind === "path"
                  ? (resolve(n.value.expr.segments, env) ?? null)
                  : null,
              );
              break;
            }
            case "if": {
              add(
                n,
                depth,
                `${n.elseIf ? "else if" : "if"} ${exprText(n.test)}`,
                "block",
                [n.test],
                env,
              );
              walk(n.consequent, depth + 1, env);
              const [only] = n.alternate;
              if (n.alternate.length === 1 && only.kind === "if" && only.elseIf) {
                walk(n.alternate, depth, env);
              } else if (n.alternate.length > 0) {
                rows.push({
                  depth,
                  label: "else",
                  kind: "block",
                  refs: [],
                  loc: only.loc,
                  errors: [],
                  pseudo: true,
                });
                walk(n.alternate, depth + 1, env);
              }
              break;
            }
            case "each": {
              add(n, depth, `each ${n.item} in ${exprText(n.list)}`, "block", [n.list], env);
              const inner = new Map(env);
              inner.set(n.item, listOf(n.list, env));
              walk(n.body, depth + 1, inner);
              if (n.alternate.length > 0) {
                rows.push({
                  depth,
                  label: "else",
                  kind: "block",
                  refs: [],
                  loc: n.alternate[0].loc,
                  errors: [],
                  pseudo: true,
                });
                walk(n.alternate, depth + 1, env);
              }
              break;
            }
            case "struct":
              add(n, depth, `${n.type} { }`, "element", [], env);
              walk(n.children, depth + 1, env);
              break;
            case "entry":
              add(n, depth, `${JSON.stringify(n.key)}:`, "text", [], env);
              walk([n.value], depth + 1, env);
              break;
            case "component": {
              add(n, depth, `component ${n.name}(${n.props.join(", ")})`, "component", [], env);
              const inner = new Map();
              for (const prop of n.props) inner.set(prop, propPaths.get(n.name)?.get(prop) ?? null);
              walk(n.body, depth + 1, inner);
              break;
            }
            case "element": {
              const exprs = n.attrs.flatMap((a) => [
                ...(a.value.kind === "expr" ? [a.value.expr] : []),
                ...(a.when ? [a.when] : []),
              ]);
              if (/^[A-Z]/.test(n.tag)) {
                add(
                  n,
                  depth,
                  `${n.tag}(${n.attrs.map(attrText).join(" ")})`,
                  "component",
                  exprs,
                  env,
                );
                if (collect && !propPaths.has(n.tag)) {
                  propPaths.set(
                    n.tag,
                    new Map(
                      n.attrs.map((a) => [
                        a.name,
                        a.value.kind === "expr" && a.value.expr.kind === "path"
                          ? (resolve(a.value.expr.segments, env) ?? null)
                          : null,
                      ]),
                    ),
                  );
                }
              } else {
                const classes = n.attrs
                  .filter((a) => a.name === "class" && a.value.kind === "static" && !a.when)
                  .flatMap((a) => a.value.value.split(/\s+/))
                  .filter(Boolean);
                const rest = n.attrs.filter(
                  (a) => !(a.name === "class" && a.value.kind === "static" && !a.when),
                );
                add(
                  n,
                  depth,
                  `${n.tag}${classes.map((c) => `.${c}`).join("")}${rest.length ? `(${rest.map(attrText).join(" ")})` : ""}`,
                  "element",
                  exprs,
                  env,
                );
              }
              walk(n.children, depth + 1, env);
              break;
            }
          }
        }
      };
      walk(nodes, 0, new Map(rootKeys.map((key) => [key, key])));
      return rows;
    };
    build(true);
    return build(false);
  };

  /** Attaches diagnostics belonging to the template itself to their nearest preceding AST row. */
  const attachDiagnostics = (rows, diagnostics) => {
    for (const d of diagnostics) {
      if (d.loc.file !== undefined) continue;
      let target;
      for (const row of rows) {
        if (row.pseudo) continue;
        if (
          row.loc.line < d.loc.line ||
          (row.loc.line === d.loc.line && row.loc.column <= d.loc.column)
        ) {
          if (
            target === undefined ||
            row.loc.line > target.loc.line ||
            (row.loc.line === target.loc.line && row.loc.column >= target.loc.column)
          ) {
            target = row;
          }
        }
      }
      target?.errors.push(`${d.code}: ${d.message}`);
    }
  };

  /** Converts a 1-based `{ line, column }` position to a UTF-16 offset in `source`. */
  const offsetOf = (source, loc) => {
    let offset = 0;
    for (let line = 1; line < loc.line; line++) {
      const next = source.indexOf("\n", offset);
      if (next === -1) return source.length;
      offset = next + 1;
    }
    return Math.min(source.length, offset + Math.max(0, loc.column - 1));
  };

  /**
   * Mounts an interactive SVG diagram controller with pan, zoom, fit, and hover highlighting.
   * When `fields` is `null`, the data-definition column is omitted and only the template tree is drawn.
   */
  const createDiagram = ({
    canvas,
    svg,
    viewGroup,
    legend,
    zoomIn,
    zoomOut,
    zoomFit,
    onSelectRow,
  }) => {
    if (legend) {
      legend.innerHTML = Object.values(KINDS)
        .map(([label, color]) => `<span><i style="background:${color}"></i>${label}</span>`)
        .join("");
    }
    let fit = true;
    const view = { k: 1, x: 0, y: 0 };
    let contentHeight = 0;
    let rowsNow = [];

    const applyView = () => {
      const width = canvas.clientWidth;
      if (width <= 0) return;
      if (fit) Object.assign(view, { k: width / WIDTH, x: 0, y: 0 });
      canvas.style.height = `${Math.round(Math.min(900, Math.max(160, contentHeight * (fit ? view.k : 1) + 8)))}px`;
      viewGroup.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.k})`);
    };

    const render = (fields, rows, options = {}) => {
      rowsNow = rows;
      const showFields = fields !== null;
      const rightX = showFields ? RIGHT : 14;
      const y = (i) => 34 + i * ROW;
      const parts = [];
      if (showFields) {
        const heading = options.schemaHeading ?? "DATA DEFINITION";
        parts.push(
          `<text class="colhead" x="10" y="16">${escapeHtml(heading)}</text><text class="colhead" x="${rightX}" y="16">TEMPLATE</text>`,
        );
        const fieldIndex = new Map(fields.map((f, i) => [f.path, i]));
        rows.forEach((row, i) => {
          for (const ref of row.refs) {
            const f = fieldIndex.get(ref);
            if (f === undefined) continue;
            const x2 = rightX - 10;
            parts.push(
              `<path class="link" data-row="${i}" data-field="${f}" d="M${LEFT} ${y(f)} C${LEFT + 50} ${y(f)},${x2 - 50} ${y(i)},${x2} ${y(i)}"/>`,
            );
          }
        });
        fields.forEach((f, i) => {
          const x = 10 + f.depth * 14;
          parts.push(
            `<g class="row field" data-field="${i}"><title>${escapeHtml(f.description)}</title><rect class="hit" x="4" y="${y(i) - ROW / 2}" width="${LEFT - 2}" height="${ROW}" rx="4"/><text x="${x}" y="${y(i) + 4}">${escapeHtml(f.name)}</text><text class="dim small" x="${LEFT - 6}" y="${y(i) + 4}" text-anchor="end">${escapeHtml(clip(f.label, 30 - f.depth * 2))}</text></g>`,
          );
        });
      } else {
        parts.push(`<text class="colhead" x="${rightX}" y="16">TEMPLATE</text>`);
      }
      rows.forEach((row, i) => {
        const x = rightX + row.depth * 16;
        for (let d = 0; d < row.depth; d++) {
          parts.push(
            `<line class="guide" x1="${rightX + d * 16 + 3}" y1="${y(i) - ROW / 2}" x2="${rightX + d * 16 + 3}" y2="${y(i) + ROW / 2}"/>`,
          );
        }
        const title = row.errors.length
          ? `<title>${escapeHtml(row.errors.join("\n"))}</title>`
          : "";
        const mark = row.errors.length
          ? `<text x="${WIDTH - 22}" y="${y(i) + 4}" font-weight="700">!</text>`
          : "";
        parts.push(
          `<g class="row node${row.errors.length ? " error" : ""}" data-row="${i}">${title}<rect class="hit" x="${rightX - 6}" y="${y(i) - ROW / 2}" width="${WIDTH - rightX}" height="${ROW}" rx="4"/><rect x="${x}" y="${y(i) - 4}" width="8" height="8" rx="2" fill="${row.errors.length ? "var(--destructive)" : KINDS[row.kind][1]}"/><text x="${x + 14}" y="${y(i) + 4}">${escapeHtml(row.label)}</text>${mark}</g>`,
        );
      });
      viewGroup.innerHTML = parts.join("");
      contentHeight = 34 + Math.max(showFields ? fields.length : 0, rows.length) * ROW;
      applyView();
    };

    const highlight = (selector) => {
      svg.classList.add("hover");
      const fields = new Set();
      const rows = new Set();
      for (const link of svg.querySelectorAll(selector)) {
        link.classList.add("on");
        fields.add(link.dataset.field);
        rows.add(link.dataset.row);
      }
      for (const g of svg.querySelectorAll(".row")) {
        if (fields.has(g.dataset.field) || rows.has(g.dataset.row)) g.classList.add("on");
      }
    };
    svg.addEventListener("pointerover", (event) => {
      const row = event.target.closest(".row");
      for (const el of svg.querySelectorAll(".on")) el.classList.remove("on");
      svg.classList.remove("hover");
      if (!row) return;
      highlight(
        row.dataset.row !== undefined
          ? `.link[data-row="${row.dataset.row}"]`
          : `.link[data-field="${row.dataset.field}"]`,
      );
      row.classList.add("on");
    });
    svg.addEventListener("pointerleave", () => {
      for (const el of svg.querySelectorAll(".on")) el.classList.remove("on");
      svg.classList.remove("hover");
    });

    let drag;
    svg.addEventListener("pointerdown", (event) => {
      drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      fit = false;
      canvas.classList.add("drag");
      Object.assign(view, { x: drag.vx + dx, y: drag.vy + dy });
      applyView();
    });
    svg.addEventListener("pointerup", (event) => {
      const moved = drag?.moved;
      drag = undefined;
      canvas.classList.remove("drag");
      if (moved) return;
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".node");
      if (row && onSelectRow) {
        const picked = rowsNow[Number(row.dataset.row)];
        if (picked) onSelectRow(picked);
      }
    });
    svg.addEventListener("pointercancel", () => {
      drag = undefined;
      canvas.classList.remove("drag");
    });

    const zoom = (factor) => {
      if (view.k <= 0) return;
      fit = false;
      const cx = canvas.clientWidth / 2;
      const cy = canvas.clientHeight / 2;
      const k = Math.min(3, Math.max(0.4, view.k * factor));
      Object.assign(view, {
        x: cx - ((cx - view.x) * k) / view.k,
        y: cy - ((cy - view.y) * k) / view.k,
        k,
      });
      applyView();
    };
    svg.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoom(event.deltaY < 0 ? 1.1 : 1 / 1.1);
      },
      { passive: false },
    );
    if (zoomIn) zoomIn.onclick = () => zoom(1.25);
    if (zoomOut) zoomOut.onclick = () => zoom(0.8);
    if (zoomFit)
      zoomFit.onclick = () => {
        fit = true;
        applyView();
      };
    addEventListener("resize", applyView);

    return {
      render,
      resetFit: () => {
        fit = true;
      },
      applyView,
    };
  };

  return {
    KINDS,
    escapeHtml,
    clip,
    exprText,
    pathsOf,
    fieldRows,
    templateRows,
    attachDiagnostics,
    offsetOf,
    createDiagram,
  };
})();
