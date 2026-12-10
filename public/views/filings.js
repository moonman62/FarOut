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

const CHIP_TONE = { rejected: "warn", superseded: "warn", deleted: "" };

export async function renderFilings(ctx) {
  const state = { state: ctx.query.state ?? "", limit: 50 };

  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Ingest evidence"),
      el("h1", { class: "display" }, "Filings inbox."),
      el("p", { class: "lede" }, "Every fetched accession, parsed or rejected. A rejection keeps its reason so silence is explainable; a parsed filing keeps a link to the primary document. An amendment names the filing it supersedes, and the superseded filing names its amendment."))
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
      chip(`${data.counts.superseded} superseded`),
      chip(`${data.counts.deleted} deleted`),
      chip(`${data.counts.fetched} pending`));
    mount(list);
    if (!data.items.length) {
      const view = data.counts.parsed + data.counts.rejected + data.counts.superseded
        + data.counts.deleted + data.counts.fetched === 0;
      return mount(list, view && ctx.meta.empty
        ? liveEmpty(ctx.meta, "No filings fetched yet")
        : empty("No filings in this state", "Clear the filter or run an ingest pass."));
    }
    for (const item of data.items) list.append(row(item));
  }

  load().catch((err) => mount(list, empty("Inbox failed", err.message)));
  return el("div", {}, head, counts, list);
}

/** Directory link for a related accession, shown beside the accession itself. */
function related(item, accession) {
  const cik = Number(item.cik);
  const href = `https://www.sec.gov/Archives/edgar/data/${cik}/${String(accession).replace(/-/g, "")}/`;
  return el("a", { href, target: "_blank", rel: "noreferrer" }, accession);
}

function row(item) {
  const rejected = item.state === "rejected";
  const amendmentOf = item.amendment_of ? related(item, item.amendment_of) : null;
  const supersededBy = item.superseded_by ? related(item, item.superseded_by) : null;
  const detail = rejected
    ? item.reject_reason ?? "Rejected"
    : item.note ?? null;

  return el("div", { class: "row-item" },
    el("div", {},
      el("div", {},
        el("b", {}, `Form ${item.form_type}`), " ", item.ticker ? chip(item.ticker) : null),
      el("div", { class: "row-sub" },
        el("a", { href: item.provenance_url, target: "_blank", rel: "noreferrer" }, item.accession),
        " · filed ", item.filed_at ? fmt.stamp(item.filed_at) : "unrecorded",
        " · fetched ", fmt.stamp(item.fetched_at)),
      detail ? el("p", { class: "small", style: { "margin-top": "6px" } }, detail) : null,
      amendmentOf
        ? el("p", { class: "small" }, "Amends ", amendmentOf,
          item.original_submission_date ? ` submitted ${fmt.date(item.original_submission_date)}` : "",
          ". Both accessions are kept.")
        : null,
      supersededBy ? el("p", { class: "small" }, "Superseded by ", supersededBy, ".") : null,
      item.state === "deleted" && item.deleted_at
        ? el("p", { class: "small" }, "Deleted ", fmt.stamp(item.deleted_at), "; rows withdrawn from the index.")
        : null),
    el("div", {}, el("span", { class: `chip ${CHIP_TONE[item.state] ?? ""}` }, stateLabel(item.state)))
  );
}

function stateLabel(value) {
  return REASON_LABELS[value] ?? value;
}
