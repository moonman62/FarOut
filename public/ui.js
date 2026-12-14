// DOM helpers and the measured-tape vocabulary. No data access here.

let detailSeq = 0;

const TZ = "America/New_York";

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  apply(node, attrs);
  append(node, children);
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

const stampFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false
});
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
const etDayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
});

/** The ISO day of an instant in New York, where a disclosure's acceptance day is judged. */
function etDay(iso) {
  const at = iso.length === 10 ? `${iso}T12:00:00Z` : iso;
  const parts = Object.fromEntries(etDayFmt.formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const fmt = {
  date: (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
  dateFull: (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }),
  stamp: (iso) => stampFmt.format(new Date(iso)),
  time: (iso) => timeFmt.format(new Date(iso)),
  day: (iso) => dayFmt.format(new Date(iso)),
  pct: (n, digits = 1) => `${n > 0 ? "+" : ""}${(n * 100).toFixed(digits)}%`,
  money: (n) => n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${n.toFixed(2)}`,
  /** Tonnage and contract counts: grouped, no currency mark. */
  qty: (n) => (n == null ? "—" : Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 })),
  amountBand: (low, high) => {
    const part = (n) => n >= 1e6 ? `$${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
    if (low == null && high == null) return "amount not printed";
    if (high == null) return `${part(low)}+`;
    if (low == null) return `up to ${part(high)}`;
    return `${part(low)}–${part(high)}`;
  },
  price: (n) => `$${Number(n).toFixed(2)}`,
  ago: (days) => days === 0 ? "today" : days === 1 ? "1d ago" : `${days}d ago`
};

/* The acceptance wire: one day, then one group per event. A congressional trade and its
   late-disclosure sibling are the same accession, so they stay in one group with the trade first. */

const LATE_KIND = "late_disclosure";

export function acceptanceGroups(signals) {
  const days = [];
  for (const signal of signals) {
    const day = etDay(signal.observed_at);
    let bucket = days.at(-1);
    if (!bucket || bucket.day !== day) {
      bucket = { day, groups: [] };
      days.push(bucket);
    }
    const congressional = signal.source_kind === "house_stock_act" && Boolean(signal.accession);
    const key = congressional ? `acc:${signal.accession}` : `sig:${signal.id ?? signal.external_id}`;
    let group = bucket.groups.find((candidate) => candidate.key === key);
    if (!group) {
      group = { key, accession: congressional ? signal.accession : null, signals: [] };
      bucket.groups.push(group);
    }
    group.signals.push(signal);
  }
  for (const bucket of days) {
    for (const group of bucket.groups) {
      group.signals.sort((a, b) => Number(a.kind === LATE_KIND) - Number(b.kind === LATE_KIND));
    }
  }
  return days;
}

/* The latency axis: informed â†’ accepted â†’ now. The only signature. */

export function axis(lag, max = 14, labels = false) {
  const days = Number(lag || 0);
  const ratio = Math.min(1, Math.max(0.03, days / max));
  const pct = (ratio * 100).toFixed(1);
  return el("div", {
    class: "axis", role: "img", "aria-label": `${days.toFixed(1)} days between informed and accepted`
  },
    el("div", { class: "track", "aria-hidden": "true" },
      el("span", { class: "span", style: { width: `${pct}%` } }),
      el("span", { class: `mark${days >= 7 ? " hot" : ""}`, style: { left: `${pct}%` } }),
      el("span", { class: "now" })),
    labels ? el("div", { class: "axis-labels", "aria-hidden": "true" },
      el("span", {}, "informed"), el("span", {}, "accepted"), el("span", {}, "now")) : null,
    el("div", { class: "lagline", "aria-hidden": "true" }, `${days.toFixed(1)}d`));
}

/* Tier, direction and drift. Colour is data. */

export function tier(value) {
  return el("span", { class: `tier tier-${value}` }, value);
}

/** The tier as a word a stranger can weigh. Ids stay in the URL and the API. */
const BAND = { critical: "strongest", high: "strong", watch: "worth a look", ambient: "faint" };

export function band(tierId) {
  return el("span", { class: "band" }, BAND[tierId] ?? "");
}

export function aix(value, tierId) {
  const width = Math.max(0, Math.min(100, Number(value)));
  return el("span", { class: `aix tier-${tierId}`, "aria-label": `Asymmetry index ${value} of 100, ${tierId}` },
    el("b", { "aria-hidden": "true" }, String(value)),
    el("i", { class: "ai-bar", "aria-hidden": "true", style: { width: `${width}%` } }));
}

const ARROW = { bullish: "â†‘", bearish: "â†“", neutral: "·" };
const SIDE = { bullish: "up", bearish: "down", neutral: "" };

export function arrow(direction) {
  return el("span", { class: `arrow ${SIDE[direction] ?? ""}`, "aria-label": direction },
    el("span", { "aria-hidden": "true" }, ARROW[direction] ?? "·"));
}

export function drift(value, direction) {
  return el("span", { class: `drift ${SIDE[direction] ?? ""}` }, fmt.pct(Number(value)));
}

/* Positioning fields are structural: the two dates read apart, the ratio is its own figure and
   the source_ref is the attribution. The title and detail already carry the sentence, so this is
   compact data, never a repeated sentence. Dossier text imports the same formatters, so a cover
   state cannot read one way in the brief and another on the wire. */

const isOcc = (signal) => signal.source_id === "occ-options" || signal.source_kind === "occ_options";

const COVER_TEXT = {
  reported: (signal) => `days to cover ${Number(signal.days_to_cover)}`,
  sentinel: () => "days to cover N/A (999.99 sentinel)",
  no_adv: () => "days to cover N/A (no average volume)",
  unavailable: () => "days to cover unavailable"
};

export function coverText(signal) {
  const state = COVER_TEXT[signal.days_to_cover_state] ? signal.days_to_cover_state : "unavailable";
  return COVER_TEXT[state](signal);
}

/** A threshold multiple as a compact figure; unknown and null both read as unavailable. */
export function ratioText(value) {
  return value != null && Number.isFinite(Number(value)) ? `${Number(value)}×` : "ratio unavailable";
}

export function positioningMeta(signal) {
  return el("span", { class: "positioning-meta" },
    el("span", {}, "published ", signal.publication_date ?? "unknown"),
    el("span", {}, isOcc(signal) ? "report session " : "settlement ", signal.settlement_date ?? "unknown"),
    signal.ratio != null && Number.isFinite(Number(signal.ratio))
      ? el("span", {}, ratioText(signal.ratio))
      : el("span", { class: "sub" }, ratioText(null)),
    el("span", {
      class: signal.days_to_cover_state === "unavailable" || signal.days_to_cover_state === "no_adv" ? "sub" : null
    }, coverText(signal)),
    signal.source_ref
      ? el("a", { class: "attr", href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
          signal.source_ref)
      : el("span", { class: "sub" }, "attribution unavailable"));
}

/* Labels, figures and bars. */

export function label(text, cls) {
  return el("h2", { class: cls ? `label ${cls}` : "label" }, text);
}

export function figure(term, ...value) {
  return el("div", { class: "figure" }, el("dt", {}, term), el("dd", {}, ...value));
}

export function bar(value, { met = false } = {}) {
  return el("span", { class: `bar${met ? " met" : ""}`, "aria-hidden": "true" },
    el("i", { style: { width: `${Math.round(Math.max(0, Math.min(1, value ?? 0)) * 100)}%` } }));
}

/* Tables: scoped headers, definition data labels, optional detail rows. */

export function tableHead(columns) {
  return el("thead", {}, el("tr", {}, columns.map((column) => {
    const col = typeof column === "string" ? { label: column } : column;
    return el("th", { scope: "col", class: col.class ?? null }, col.node ?? col.label);
  })));
}

export function detailBlock(...nodes) {
  return el("div", { class: "detail-block" }, ...nodes);
}

export function expandToggle(detailRow, labelText = "Detail") {
  if (!detailRow.id) detailRow.id = `detail-${++detailSeq}`;
  const btn = el("button", {
    class: "toggle", type: "button", "aria-expanded": "false", "aria-controls": detailRow.id
  }, labelText);
  btn.addEventListener("click", () => {
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    detailRow.hidden = !open;
  });
  return btn;
}

export function dataTable(caption, columns, rows, { expandLabel = "Detail", className = "" } = {}) {
  const needsExpand = rows.some((row) => row?.detail);
  const cols = needsExpand ? [...columns, { label: expandLabel, class: "expand-cell" }] : columns;
  const body = el("tbody");

  for (const entry of rows) {
    const row = Array.isArray(entry) ? { cells: entry } : entry;
    const tr = el("tr", row.className ? { class: row.className } : {});
    row.cells.forEach((cell, i) => {
      tr.append(el("td", {
        class: [cols[i]?.class, row.cellClass?.[i]].filter(Boolean).join(" ") || null,
        "data-label": cols[i]?.label ?? ""
      }, cell));
    });
    if (!needsExpand) { body.append(tr); continue; }
    if (row.detail) {
      const detail = el("tr", { class: "detail-row", hidden: true },
        el("td", { colspan: String(cols.length) }, row.detail));
      tr.append(el("td", { class: "expand-cell", "data-label": expandLabel }, expandToggle(detail, expandLabel)));
      body.append(tr, detail);
    } else {
      tr.append(el("td", { class: "expand-cell", "data-label": expandLabel }, ""));
      body.append(tr);
    }
  }

  return el("div", { class: "table-wrap" },
    el("table", { class: `table${className ? ` ${className}` : ""}` },
      el("caption", { class: "visually-hidden" }, caption), tableHead(cols), body));
}

export function skeletonRows(count = 4) {
  return el("div", { class: "skeleton-stack" },
    Array.from({ length: count }, () => el("div", { class: "skeleton" })));
}

/* States and chrome. */

export function empty(title, body, action) {
  return el("div", { class: "empty" }, el("b", {}, title), el("p", { class: "sub" }, body), action ?? null);
}

export function liveEmpty(meta, title = "The live desk is empty") {
  return empty(title, meta.ingest_hint ?? "Run `pnpm ingest` to poll EDGAR, then reload.",
    el("a", { class: "act", href: "#/how-it-works" }, "Read the live method"));
}

export function toast(message, kind = "info") {
  const node = el("div", { class: "toast", dataset: { kind }, role: "status" }, message);
  document.getElementById("toasts").append(node);
  setTimeout(() => node.remove(), 5200);
}

export async function copy(text, labelText = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(labelText);
  } catch {
    toast("Clipboard blocked; select and copy manually.", "error");
  }
}

/* The footer is the second rank of navigation, visible on every page. NN/g's finding
   against hiding navigation is why these are not behind a menu. Track record stays in
   demo too: that page explains itself there. The method version and the disclaimers
   keep the right-hand end. */

const FOOTER_LINKS = [
  ["filings", "Filing inbox"],
  ["track-record", "Track record"],
  ["how-it-works", "How it works"],
  ["api", "Agent API"],
  ["about", "About"]
];

export function footer(meta = { demo: true }) {
  const links = FOOTER_LINKS.map(([route, label]) => el("a", { href: `#/${route}` }, label));

  return el("footer", { class: "footer" },
    el("span", { class: "footer-mark" }, "FarOut · asymmetry desk"),
    el("nav", { class: "footer-nav", "aria-label": "Desk reference" }, links),
    el("span", { class: "footer-note" }, "AIX is a comparative research score, not a forecast."),
    el("span", { class: "footer-note" }, meta.demo
      ? "Demo data: synthetic events on real tickers."
      : "Live EDGAR Form 4 filings. Verify the primary document."),
    el("a", { href: "#/how-it-works" }, "Methodology"));
}



