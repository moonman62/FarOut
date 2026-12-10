// DOM helpers and presentational components. No data access here.

const SVG_NS = "http://www.w3.org/2000/svg";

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
    else if (key === "html") node.innerHTML = value;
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
  clear(root).append(...nodes);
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

const TIER_COLORS = { critical: "#e8b04b", high: "#d7c27a", watch: "#9fb7a8", ambient: "#77857c" };

export function aixDial(aix, tier, size = 58) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const dash = (aix / 100) * c;
  const color = TIER_COLORS[tier] ?? TIER_COLORS.ambient;
  const dial = el("div", { class: "aix", style: { width: `${size}px`, height: `${size}px` }, "aria-label": `Asymmetry index ${aix} of 100, ${tier}` },
    svg("svg", { width: size, height: size, viewBox: `0 0 ${size} ${size}`, "aria-hidden": "true" },
      svg("circle", { cx: size / 2, cy: size / 2, r, fill: "none", stroke: "#27312c", "stroke-width": 4 }),
      svg("circle", {
        cx: size / 2, cy: size / 2, r, fill: "none", stroke: color, "stroke-width": 4,
        "stroke-dasharray": `${dash} ${c - dash}`, "stroke-linecap": "butt", transform: `rotate(-90 ${size / 2} ${size / 2})`
      })
    ),
    el("span", { class: "aix-num", "aria-hidden": "true" }, String(aix))
  );
  return el("div", { class: "aix-box" }, dial, el("div", { class: "aix-cap" }, "AIX"));
}

export function tierBadge(tier) {
  return el("span", { class: `tier tier-${tier}` }, tier);
}

export function dirChip(direction) {
  return el("span", { class: `dir dir-${direction}` }, direction);
}

export function chip(text, cls = "") {
  return el("span", { class: `chip ${cls}` }, text);
}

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
  if (!points?.length) return el("div", { class: "spark faint small" }, "No price history.");
  const closes = points.map((p) => p.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const step = width / Math.max(1, closes.length - 1);
  const coords = closes.map((c, i) => `${(i * step).toFixed(1)},${(height - 6 - ((c - min) / span) * (height - 12)).toFixed(1)}`).join(" ");
  const up = closes.at(-1) >= closes[0];
  return el("div", { class: "spark" },
    svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, "aria-label": "Price trend over the last 40 sessions", role: "img" },
      svg("polyline", { points: coords, fill: "none", stroke: up ? "#64c295" : "#d76f63", "stroke-width": 1.6 })
    )
  );
}

export function sectionHead(title, hint) {
  return el("div", { class: "section-head" }, el("h2", {}, title), hint ? el("span", { class: "hint" }, hint) : null);
}

export function empty(title, body, action) {
  return el("div", { class: "empty" }, el("b", {}, title), el("p", { class: "small" }, body), action ?? null);
}

export function liveEmpty(meta, title = "The live desk is empty") {
  return empty(title, meta.ingest_hint ?? "Run `pnpm ingest` to poll EDGAR, then reload.",
    el("a", { class: "btn", href: "#/methodology" }, "Read the live method"));
}

export function skeletonCards(count = 6) {
  return el("div", { class: "grid opp-grid" }, Array.from({ length: count }, () => el("div", { class: "skeleton", style: { height: "190px" } })));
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
