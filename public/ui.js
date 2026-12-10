// DOM helpers and presentational components. No data access here.

const SVG_NS = "http://www.w3.org/2000/svg";
let detailSeq = 0;

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  apply(node, attrs);
  append(node, children);
  return node;
}

export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function apply(node, attrs) {
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "checked" || key === "selected" || key === "disabled") node[key] = Boolean(value);
    else node.setAttribute(key, String(value));
  }
}

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
  return node;
}

export function mount(root, ...nodes) {
  clear(root);
  for (const node of nodes.flat(Infinity)) {
    if (node == null || node === false) continue;
    root.append(node.nodeType ? node : document.createTextNode(String(node)));
  }
  return root;
}

export const fmt = {
  date: (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
  dateFull: (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }),
  stamp: (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
  pct: (n, digits = 1) => `${n > 0 ? "+" : ""}${(n * 100).toFixed(digits)}%`,
  money: (n) => n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${n.toFixed(2)}`,
  price: (n) => `$${n.toFixed(2)}`,
  ago: (days) => days === 0 ? "today" : days === 1 ? "1d ago" : `${days}d ago`
};

export function tone(value) {
  return value > 0 ? "positive" : value < 0 ? "negative" : "muted";
}

/* Headings */

export function pageHead({ eyebrow, title, standfirst, meta }) {
  return el("header", { class: "page-head" },
    eyebrow ? el("p", { class: "eyebrow" }, eyebrow) : null,
    el("h1", { class: "display" }, title),
    standfirst ? el("p", { class: "standfirst" }, standfirst) : null,
    meta ? el("p", { class: "head-meta" }, meta) : null
  );
}

export function sectionHead(title, hint) {
  return el("div", { class: "section-head" }, el("h2", { title: hint ?? null }, title));
}

/* Score numerals and text labels */

export function aixMark(aix, tier, { large = false, caption } = {}) {
  const width = Math.max(0, Math.min(100, aix));
  return el("div", {
    class: `aix-mark${large ? " large" : ""}`, dataset: { tier },
    "aria-label": `Asymmetry index ${aix} of 100, ${tier}`
  },
    el("span", { class: "aix-numeral", "aria-hidden": "true" }, String(aix)),
    el("span", { class: "aix-bar", "aria-hidden": "true" }, el("i", { style: { width: `${width}%` } })),
    caption ? el("span", { class: "aix-cap", "aria-hidden": "true" }, caption) : null
  );
}

export function tierLabel(tier) {
  return el("span", { class: `text-label tier tier-${tier}` }, tier);
}

const DIR_GLYPH = { bullish: "↑", bearish: "↓", neutral: "→" };

export function dirLabel(direction) {
  return el("span", { class: `dir dir-${direction}` },
    el("span", { "aria-hidden": "true" }, `${DIR_GLYPH[direction] ?? ""} `), direction);
}

/* Tables: every header scoped, every cell labelled for definition rows. */

export function detailBlock(...nodes) {
  return el("div", { class: "detail-block" }, ...nodes);
}

export function expandToggle(detailRow, label = "Detail") {
  if (!detailRow.id) detailRow.id = `detail-${++detailSeq}`;
  const btn = el("button", {
    class: "expand", type: "button", "aria-expanded": "false", "aria-controls": detailRow.id
  }, label);
  btn.addEventListener("click", () => {
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    detailRow.hidden = !open;
  });
  return btn;
}

export function dataTable(caption, columns, rows, { expandLabel = "Detail" } = {}) {
  const needsExpand = rows.some((row) => row?.detail);
  const cols = needsExpand ? [...columns, { label: expandLabel }] : columns;
  const head = el("thead", {},
    el("tr", {}, cols.map((col) => el("th", {
      scope: "col", class: col.numeric ? "num" : null
    }, col.label))));
  const body = el("tbody");

  for (const entry of rows) {
    const row = Array.isArray(entry) ? { cells: entry } : entry;
    const tr = el("tr", row.className ? { class: row.className } : {});
    row.cells.forEach((cell, i) => {
      tr.append(el("td", {
        "data-label": cols[i]?.label ?? "", class: cols[i]?.numeric ? "num" : null
      }, cell));
    });
    if (!needsExpand) { body.append(tr); continue; }
    if (row.detail) {
      const detail = el("tr", { class: "detail-row", hidden: true },
        el("td", { colspan: String(cols.length) }, row.detail));
      tr.append(el("td", { "data-label": expandLabel }, expandToggle(detail, expandLabel)));
      body.append(tr, detail);
    } else {
      tr.append(el("td", { "data-label": expandLabel }, ""));
      body.append(tr);
    }
  }

  return el("div", { class: "table-wrap" },
    el("table", { class: "data-table" },
      el("caption", { class: "visually-hidden" }, caption), head, body));
}

export function skeletonRows(count = 4) {
  return el("div", { class: "table-wrap" },
    Array.from({ length: count }, () => el("div", { class: "skeleton", style: { height: "42px" } })));
}

/* Components */

export function componentBars(components) {
  const rows = [
    ["Conviction", Math.min(1, (components.conviction ?? 0) / 2.2)],
    ["Freshness", components.freshness ?? 0],
    ["Edge left", components.edge ?? 0],
    ["Uncrowded", 1 - (components.crowding ?? 0)],
    ["Corroboration", Math.min(1, (components.corroborating_actors ?? 0) / 3)]
  ];
  return el("div", { class: "bars", role: "img", "aria-label": "Score components" },
    rows.map(([label, value]) => el("div", { class: "bar-row" },
      el("span", {}, label),
      el("span", { class: "bar" }, el("i", { style: { width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` } })),
      el("b", {}, `${Math.round(Math.max(0, Math.min(1, value)) * 100)}`)
    ))
  );
}

export function sparkline(points, { width = 280, height = 56 } = {}) {
  if (!points?.length) return el("div", { class: "spark sub" }, "No price history.");
  const closes = points.map((p) => p.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const step = width / Math.max(1, closes.length - 1);
  const coords = closes.map((c, i) => `${(i * step).toFixed(1)},${(height - 6 - ((c - min) / span) * (height - 12)).toFixed(1)}`).join(" ");
  const up = closes.at(-1) >= closes[0];
  return el("div", { class: "spark" },
    svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, "aria-label": "Price trend over the last 40 sessions", role: "img" },
      svg("polyline", { points: coords, fill: "none", stroke: up ? "#2c664b" : "#a13a2c", "stroke-width": 1.4 })
    )
  );
}

export function empty(title, body, action) {
  return el("div", { class: "empty" }, el("b", {}, title), el("p", { class: "sub" }, body), action ?? null);
}

export function liveEmpty(meta, title = "The live desk is empty") {
  return empty(title, meta.ingest_hint ?? "Run `pnpm ingest` to poll EDGAR, then reload.",
    el("a", { class: "btn", href: "#/methodology" }, "Read the live method"));
}

export function toast(message, kind = "info") {
  const node = el("div", { class: "toast", dataset: { kind }, role: "status" }, message);
  document.getElementById("toasts").append(node);
  setTimeout(() => node.remove(), 5200);
}

export async function copy(text, label = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast("Clipboard blocked; select and copy manually.", "error");
  }
}

export function footer(meta = { demo: true }) {
  return el("footer", { class: "footer" },
    el("span", {}, "FarOut · asymmetry desk"),
    el("span", {}, "AIX is a comparative research score, not a forecast."),
    meta.demo
      ? el("span", {}, "Demo data: synthetic events on real tickers.")
      : el("span", {}, "Live EDGAR Form 4 filings. Verify the primary document."),
    el("a", { href: "#/methodology" }, "Methodology")
  );
}
