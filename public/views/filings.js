import { api } from "../api.js";
import { el, mount, empty, liveEmpty, fmt, dataTable, detailBlock, label, toast } from "../ui.js";

const STATES = [
  ["", "all states"],
  ["parsed", "parsed"],
  ["needs_ocr", "needs OCR"],
  ["rejected", "rejected"],
  ["fetched", "fetched"],
  ["superseded", "superseded"],
  ["deleted", "deleted"]
];

const REASONS = {
  unmatched: "no exact official match",
  ambiguous: "more than one official match",
  missing_filer: "no printed filer"
};

const STATE_LABELS = {
  needs_ocr: "needs OCR",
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
  const queueList = el("section", { class: "queue", "aria-live": "polite" });
  const list = el("div", { id: "filings" }, el("div", { class: "skeleton" }));

  async function promote(row, bioguideId) {
    try {
      await api.resolveQueueRow(row.id, bioguideId);
      toast(`Resolved ${row.filer.name ?? row.actor_name ?? "filer"} to ${bioguideId}.`);
      await Promise.all([loadQueue(), load()]);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function resolveControls(row) {
    const input = el("input", { class: "select-plain", type: "search", placeholder: "bioguide id", "aria-label": "Official bioguide id" });
    const button = el("button", {
      class: "act", type: "button",
      onclick: () => input.value.trim() ? promote(row, input.value.trim()) : input.focus()
    }, "Resolve");
    const candidates = row.candidates.map((candidate) => el("button", {
      class: "act", type: "button",
      onclick: () => promote(row, candidate.bioguide_id)
    }, `${candidate.bioguide_id} ${candidate.name}`));
    return el("div", { class: "queue-controls" }, input, button, ...candidates);
  }

  async function loadQueue() {
    try {
      const data = await api.filingsQueue();
      if (!data.items.length) return mount(queueList);
      mount(queueList,
        el("div", { class: "queue-head" },
          label(`${data.open} ${data.open === 1 ? "filer needs" : "filers need"} identity review`, "queue-label"),
          el("button", {
            class: "act", type: "button",
            onclick: async () => {
              try {
                const refreshed = await api.refreshMembers();
                toast(`Member list refreshed: ${refreshed.members} members.`);
                loadQueue();
              } catch (err) { toast(err.message, "error"); }
            }
          }, "Refresh member list")),
        el("p", { class: "sub" }, "An unresolved filer keeps its rows visible but out of AIX until promoted to the official member list."),
        ...data.items.map((row) => el("div", { class: "queue-row" },
          el("div", { class: "queue-filer" },
            el("b", {}, row.filer.name ?? row.actor_name ?? "Unknown filer"),
            el("span", { class: "sub" }, ` ${row.accession} · ${REASONS[row.reason] ?? row.reason}`),
            row.document_url
              ? el("a", { class: "sub", href: row.document_url, target: "_blank", rel: "noreferrer" }, " primary document")
              : null),
          el("div", { class: "sub" }, row.note ?? ""),
          resolveControls(row))));
    } catch (err) {
      mount(queueList, el("p", { class: "sub" }, `Identity queue failed: ${err.message}`));
    }
  }

  async function load() {
    const data = await api.filings(state);
    ctx.setCount(`${data.items.length} filings`);
    mount(counts, select,
      el("span", { class: "sub" }, `${data.counts.parsed} parsed · ${data.counts.needs_ocr} need OCR · ${data.counts.rejected} rejected · ${data.counts.superseded} superseded · ${data.counts.deleted} deleted · ${data.counts.fetched} pending · ${data.queue_count} queued`));
    mount(list);
    if (!data.items.length) {
      const emptyAll = data.counts.parsed + data.counts.needs_ocr + data.counts.rejected
        + data.counts.superseded + data.counts.deleted + data.counts.fetched === 0;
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
  loadQueue();
  return el("div", {}, queueList, counts, list);
}

/** Detail behind the row: rejection reason, notes and accession relationships. */
function filingDetail(item) {
  const parts = [];
  if (item.state === "rejected" || item.state === "needs_ocr") {
    parts.push(el("div", {}, item.reject_reason ?? (item.state === "needs_ocr" ? "needs OCR" : "rejected")));
  }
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
