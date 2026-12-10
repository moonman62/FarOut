import { api } from "../api.js";
import { el, mount, chip, empty, liveEmpty, fmt } from "../ui.js";

const STATES = [
  ["", "All states"],
  ["parsed", "Parsed"],
  ["rejected", "Rejected"],
  ["fetched", "Fetched"],
  ["superseded", "Superseded"],
  ["deleted", "Deleted"]
];

const REASON_LABELS = {
  absent_xml: "No raw XML",
  malformed_xml: "Malformed XML",
  not_form4: "Not a Form 4",
  missing_issuer: "No issuer CIK",
  missing_symbol: "No trading symbol",
  missing_owners: "No reporting owner",
  malformed_row: "Incomplete transaction row",
  unknown_code: "Unknown transaction code",
  no_supported_rows: "No P/S rows"
};

export async function renderFilings(ctx) {
  const state = { state: ctx.query.state ?? "", limit: 50 };

  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Ingest evidence"),
      el("h1", { class: "display" }, "Filings inbox."),
      el("p", { class: "lede" }, "Every fetched accession, parsed or rejected. A rejection keeps its reason so silence is explainable; a parsed filing keeps a link to the primary document."))
  );

  const select = el("select", { class: "select", "aria-label": "Parse state" },
    STATES.map(([value, label]) => el("option", { value, selected: state.state === value }, label)));
  select.addEventListener("change", () => {
    state.state = select.value;
    location.hash = state.state ? `#/filings?state=${state.state}` : "#/filings";
  });

  const counts = el("div", { class: "filterbar" }, select);
  const list = el("div", { class: "list", id: "filings" }, el("div", { class: "skeleton", style: { height: "90px" } }));

  async function load() {
    const data = await api.filings(state);
    mount(counts, select,
      chip(`${data.counts.parsed} parsed`),
      chip(`${data.counts.rejected} rejected`, data.counts.rejected ? "warn" : ""),
      chip(`${data.counts.deleted} deleted`),
      chip(`${data.counts.fetched} pending`));
    mount(list);
    if (!data.items.length) {
      const view = data.counts.parsed + data.counts.rejected + data.counts.deleted + data.counts.fetched === 0;
      return mount(list, view && ctx.meta.empty
        ? liveEmpty(ctx.meta, "No filings fetched yet")
        : empty("No filings in this state", "Clear the filter or run an ingest pass."));
    }
    for (const item of data.items) list.append(row(item));
  }

  load().catch((err) => mount(list, empty("Inbox failed", err.message)));
  return el("div", {}, head, counts, list);
}

function row(item) {
  const rejected = item.state === "rejected";
  const detail = rejected
    ? item.reject_reason ?? "Rejected"
    : item.note ?? (item.amendment_of ? `Amendment of the ${fmt.date(item.amendment_of)} filing.` : null);

  return el("div", { class: "row-item" },
    el("div", {},
      el("div", {},
        el("b", {}, `Form ${item.form_type}`), " ", item.ticker ? chip(item.ticker) : null),
      el("div", { class: "row-sub" },
        el("a", { href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.accession),
        " · filed ", item.filed_at ? fmt.stamp(item.filed_at) : "unrecorded",
        " · fetched ", fmt.stamp(item.fetched_at)),
      detail ? el("p", { class: "small", style: { "margin-top": "6px" } }, detail) : null),
    el("div", {}, el("span", { class: `chip ${item.state === "rejected" ? "warn" : ""}` }, stateLabel(item.state)))
  );
}

function stateLabel(value) {
  return REASON_LABELS[value] ?? value;
}
