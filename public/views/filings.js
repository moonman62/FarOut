import { api } from "../api.js";
import { el, mount, empty, liveEmpty, fmt, dataTable, detailBlock, pageHead } from "../ui.js";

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

  const head = pageHead({
    eyebrow: "Ingest evidence",
    title: "Filings inbox.",
    standfirst: "Every fetched accession, parsed or rejected. A rejection keeps its reason; a parsed filing keeps a link to the primary document."
  });

  const select = el("select", { class: "select-plain", "aria-label": "Parse state" },
    STATES.map(([value, label]) => el("option", { value, selected: state.state === value }, label)));
  select.addEventListener("change", () => {
    state.state = select.value;
    location.hash = state.state ? `#/filings?state=${state.state}` : "#/filings";
  });

  const counts = el("div", { class: "filters" }, el("span", { class: "filter-label" }, "State"), select);
  const list = el("div", { id: "filings" }, el("div", { class: "skeleton", style: { height: "90px" } }));

  async function load() {
    const data = await api.filings(state);
    mount(counts, el("span", { class: "filter-label" }, "State"), select,
      el("span", { class: "sub" }, `${data.counts.parsed} parsed · ${data.counts.rejected} rejected · ${data.counts.superseded} superseded · ${data.counts.deleted} deleted · ${data.counts.fetched} pending`));
    mount(list);
    if (!data.items.length) {
      const emptyAll = data.counts.parsed + data.counts.rejected + data.counts.superseded
        + data.counts.deleted + data.counts.fetched === 0;
      return mount(list, emptyAll && ctx.meta.empty
        ? liveEmpty(ctx.meta, "No filings fetched yet")
        : empty("No filings in this state", "Clear the filter or run an ingest pass."));
    }
    mount(list, dataTable("Filings inbox", [
      { label: "Accession" },
      { label: "Form" },
      { label: "Ticker" },
      { label: "Filed" },
      { label: "Fetched" },
      { label: "State" }
    ], data.items.map((item) => ({
      cells: [
        el("a", { href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.accession),
        item.form_type,
        item.ticker ?? "—",
        item.filed_at ? fmt.stamp(item.filed_at) : "unrecorded",
        fmt.stamp(item.fetched_at),
        REASON_LABELS[item.state] ?? item.state
      ],
      detail: filingDetail(item)
    }))));
  }

  load().catch((err) => mount(list, empty("Inbox failed", err.message)));
  return el("div", {}, head, counts, list);
}

/** Detail behind the row: rejection reason, notes and accession relationships. */
function filingDetail(item) {
  const parts = [];
  if (item.state === "rejected") parts.push(el("div", {}, item.reject_reason ?? "Rejected"));
  else if (item.note) parts.push(el("div", {}, item.note));
  if (item.amendment_of) {
    parts.push(el("div", {}, "Amends ", accessionLink(item, item.amendment_of),
      item.original_submission_date ? ` submitted ${fmt.date(item.original_submission_date)}` : "",
      ". Both accessions are kept."));
  }
  if (item.superseded_by) parts.push(el("div", {}, "Superseded by ", accessionLink(item, item.superseded_by), "."));
  if (item.state === "deleted" && item.deleted_at) {
    parts.push(el("div", {}, "Deleted ", fmt.stamp(item.deleted_at), "; rows withdrawn from the index."));
  }
  if (item.provenance_url) parts.push(el("div", {}, "Primary document: ", el("a", { href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.provenance_url)));
  return detailBlock(...parts);
}

function accessionLink(item, accession) {
  const href = `https://www.sec.gov/Archives/edgar/data/${Number(item.cik)}/${String(accession).replace(/-/g, "")}/`;
  return el("a", { href, target: "_blank", rel: "noreferrer" }, accession);
}
