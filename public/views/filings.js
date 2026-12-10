import { api } from "../api.js";
import { el, mount, empty, liveEmpty, fmt, dataTable, detailBlock } from "../ui.js";

const STATES = [
  ["", "all states"],
  ["parsed", "parsed"],
  ["rejected", "rejected"],
  ["fetched", "fetched"],
  ["superseded", "superseded"],
  ["deleted", "deleted"]
];

const STATE_LABELS = {
  absent_xml: "no raw XML",
  malformed_xml: "malformed XML",
  not_form4: "not a Form 4",
  missing_issuer: "no issuer CIK",
  missing_symbol: "no trading symbol",
  missing_owners: "no reporting owner",
  malformed_row: "incomplete transaction row",
  unknown_code: "unknown transaction code",
  no_supported_rows: "no P/S rows"
};

export async function renderFilings(ctx) {
  const state = { state: ctx.query.state ?? "", limit: 50 };

  const select = el("select", { class: "select-plain", "aria-label": "Parse state" },
    STATES.map(([value, text]) => el("option", { value, selected: state.state === value }, text)));
  select.addEventListener("change", () => {
    state.state = select.value;
    location.hash = state.state ? `#/filings?state=${state.state}` : "#/filings";
  });

  const counts = el("div", { class: "filters" }, select);
  const list = el("div", { id: "filings" }, el("div", { class: "skeleton" }));

  async function load() {
    const data = await api.filings(state);
    ctx.setCount(`${data.items.length} filings`);
    mount(counts, select,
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
      { label: "accession" },
      { label: "form" },
      { label: "ticker" },
      { label: "filed" },
      { label: "fetched" },
      { label: "state" }
    ], data.items.map((item) => ({
      cells: [
        el("a", { class: "tick", href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.accession),
        item.form_type,
        item.ticker ?? "—",
        item.filed_at ? fmt.stamp(item.filed_at) : "unrecorded",
        fmt.stamp(item.fetched_at),
        STATE_LABELS[item.state] ?? item.state
      ],
      detail: filingDetail(item)
    }))));
  }

  load().catch((err) => mount(list, empty("Inbox failed", err.message)));
  return el("div", {}, counts, list);
}

/** Detail behind the row: rejection reason, notes and accession relationships. */
function filingDetail(item) {
  const parts = [];
  if (item.state === "rejected") parts.push(el("div", {}, item.reject_reason ?? "rejected"));
  else if (item.note) parts.push(el("div", {}, item.note));
  if (item.amendment_of) {
    parts.push(el("div", {}, "amends ", accessionLink(item, item.amendment_of),
      item.original_submission_date ? ` submitted ${fmt.date(item.original_submission_date)}` : "",
      ". Both accessions are kept."));
  }
  if (item.superseded_by) parts.push(el("div", {}, "superseded by ", accessionLink(item, item.superseded_by), "."));
  if (item.state === "deleted" && item.deleted_at) {
    parts.push(el("div", {}, "deleted ", fmt.stamp(item.deleted_at), "; rows withdrawn from the index."));
  }
  if (item.provenance_url) parts.push(el("div", {}, "primary document: ",
    el("a", { href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.provenance_url)));
  return detailBlock(...parts);
}

function accessionLink(item, accession) {
  const href = `https://www.sec.gov/Archives/edgar/data/${Number(item.cik)}/${String(accession).replace(/-/g, "")}/`;
  return el("a", { href, target: "_blank", rel: "noreferrer" }, accession);
}
