import { api, currentKey } from "../api.js";
import {
  el, arrow, fmt, axis, tableHead, expandToggle, detailBlock,
  label, empty, toast, copy, positioningMeta
} from "../ui.js";

const LENS_LABELS = { insiders: "informed holders", disclosures: "disclosure texture", positioning: "positioning", futures: "physical supply" };

export async function renderIssuer(ctx) {
  const ticker = ctx.params.ticker.toUpperCase();
  let dossier;
  try {
    dossier = await api.dossier(ticker);
  } catch (err) {
    return el("div", {}, empty(err.status === 404 ? `No ${ticker} in the universe` : "Dossier failed", err.message,
      el("a", { class: "act", href: "#/opportunities" }, "Back to the tape")));
  }

  const s = dossier.score;
  const lag = s.components?.lag_days ?? 0;
  const fiveDay = dossier.price / dossier.price_5d_ago - 1;
  const brief = dossier.brief;
  const top = dossier.signals[0] ?? null;
  const contract = dossier.contract ?? null;
  const owner = top?.actor?.name ?? "market";
  const role = top?.actor?.role ?? "structural";
  ctx.setCount(`${dossier.signals.length} signals`);

  const watchBtn = el("button", {
    class: "act", type: "button", "aria-pressed": String(dossier.watched),
    onclick: async () => {
      try {
        if (dossier.watched) await api.unwatch(dossier.ticker);
        else await api.watch(dossier.ticker);
        dossier.watched = !dossier.watched;
        watchBtn.textContent = dossier.watched ? "watching" : "watch";
        watchBtn.setAttribute("aria-pressed", String(dossier.watched));
        toast(dossier.watched ? `${dossier.ticker} watched` : `${dossier.ticker} removed`);
        ctx.refreshAlerts();
      } catch (err) { toast(err.message, "error"); }
    }
  }, dossier.watched ? "watching" : "watch");

  const poster = el("article", { class: "poster" },
    el("div", { class: "kicker" },
      el("span", { class: "tick" }, dossier.ticker),
      contract ? " / COMEX / delivery month" : ` / ${dossier.sector} / `,
      contract ? null : (top?.actor ? el("a", { href: `#/actor/${encodeURIComponent(top.actor.id)}` }, owner) : owner),
      contract ? null : ` / ${role}`),
    el("div", { class: "poster-grid" },
      el("div", {},
        el("h1", {}, dossier.name),
        el("p", { class: "signal" }, top?.title ?? "No current signal"),
        top?.detail ? el("p", { class: "detail" }, top.detail) : null),
      el("div", { class: "poster-scores" },
        el("div", { class: "blind", "aria-label": `${Math.round(lag)} days blind` },
          String(Math.round(lag)), el("small", {}, "days blind")),
        el("div", { class: `poster-aix tier-${s.tier}`, "aria-label": `AIX ${s.aix} of 100, ${s.tier}` },
          String(s.aix), el("small", {}, "AIX")))),
    axis(lag, 14, true));

  const fields = contract
    ? el("dl", { class: "fields" },
        field("delivery month", `${contract.root} ${contract.month}`),
        field("first notice day", contract.first_notice_day ?? "unknown"),
        field("registered cover", coverValue(contract)),
        field("registered", contract.registered == null ? "no report" : fmt.qty(contract.registered)),
        field("withdrawn", contract.withdrawn == null ? "no report" : fmt.qty(contract.withdrawn)),
        field("paper interest", contract.open_interest == null ? "unavailable" : fmt.qty(contract.open_interest)),
        field("dealers net short", cohortValue(contract.cohort, "swap")),
        field("money net long", cohortValue(contract.cohort, "money")),
        field("confidence", `${Math.round(s.confidence * 100)}%`),
        field("consensus gap", s.consensus_gap),
        field("conviction", Number(s.components?.conviction ?? 0).toFixed(2)),
        field("version", s.methodology_version))
    : el("dl", { class: "fields" },
        field("sector", dossier.sector),
        field("industry", dossier.industry),
        field("cik", dossier.cik),
        field("price", fmt.price(dossier.price)),
        field("5d", el("span", { class: fiveDay >= 0 ? "up" : "down" }, `${fmt.pct(fiveDay)}`)),
        field("avg volume", fmt.money(dossier.avg_volume)),
        field("market cap", fmt.money(dossier.market_cap)),
        field("confidence", `${Math.round(s.confidence * 100)}%`),
        field("consensus gap", s.consensus_gap),
        field("conviction", Number(s.components?.conviction ?? 0).toFixed(2)),
        field("edge left", `${Math.round((s.components?.edge ?? 0) * 100)}%`),
        field("crowding", `${Math.round((s.components?.crowding ?? 0) * 100)}%`),
        field("corroboration", `${s.components?.corroborating_actors ?? 0} actors`),
        field("version", s.methodology_version));

  const actions = el("div", { class: "actions", "aria-label": "Dossier actions" },
    watchBtn,
    el("button", { class: "act", type: "button", onclick: () => copy(JSON.stringify(brief, null, 2), "brief copied") }, "copy brief"),
    el("a", { class: "act", href: `/api/v1/issuers/${encodeURIComponent(dossier.ticker)}?key=${encodeURIComponent(currentKey())}`, target: "_blank", rel: "noopener" }, "raw JSON"),
    el("button", { class: "act", type: "button", onclick: () => copy(`#/issuer/${dossier.ticker}`, "link copied") }, "copy link"));

  const evidence = el("section", { "aria-label": "Evidence" },
    label(`evidence · ${dossier.signals.length}`),
    dossier.signals.length
      ? evidenceTable(dossier, dossier.signals, "Evidence")
      : empty("No evidence", "No signals survived the index window."));

  const physical = contract ? physicalSection(contract) : null;

  const counters = el("section", { "aria-label": "Counters" },
    label(`counters · ${dossier.counters.length}`),
    dossier.counters.length
      ? evidenceTable(dossier, dossier.counters, "Counter-evidence")
      : el("p", { class: "sub" }, "No opposing signals. That is itself a thinness signal."));

  const notes = el("section", { "aria-label": "Desk notes" },
    label(`notes · ${dossier.notes.length}`),
    el("div", { class: "notes", id: "notes" }, dossier.notes.length
      ? dossier.notes.map((note) => noteNode(note, ctx))
      : el("p", { class: "sub" }, "No notes yet.")),
    noteForm(dossier, ctx));

  return el("article", {},
    poster, fields, actions, physical, evidence, counters, notes,
    ctx.meta.demo ? el("p", { class: "sub" }, "Demo fixtures. Actor alpha is seeded history. Cross-check the source before risking capital.") : null);
}

function field(term, value) {
  return el("div", { class: "field" }, el("dt", {}, term), el("dd", {}, value));
}

/**
 * A cohort share with the baseline it is measured against, or `held` under the observation floor. Two
 * months of a root read the same, because the report is per metal.
 */
function cohortValue(cohort, side) {
  if (!cohort) return el("span", { class: "sub" }, "no report");
  if (cohort.held) return el("span", { class: "sub" }, `held, ${cohort.weeks} weeks`);
  const share = side === "swap" ? cohort.swap_share : cohort.money_share;
  const baseline = side === "swap" ? cohort.swap_baseline : cohort.money_baseline;
  if (share == null) return el("span", { class: "sub" }, "not reported");
  return el("span", {}, `${share.toFixed(1)}%`, baseline == null ? null : el("span", { class: "sub" }, ` vs ${baseline.toFixed(1)}%`));
}

/** Cover in days, or the named state when the report carries no paper interest to divide by. */
function coverValue(contract) {
  if (contract.cover_state !== "reported" || contract.cover_days == null) {
    return el("span", { class: "sub" }, "unavailable");
  }
  const days = contract.cover_days;
  if (days >= 3) return `${days.toFixed(2)} days`;
  return el("span", { class: "hot" }, `${days.toFixed(2)} days`);
}

/**
 * The physical tape: what is registered and what left, then what was served. Series are oldest
 * first. Numerals sit right, the way a paper delivery report sets them.
 */
function physicalSection(contract) {
  const seriesHead = tableHead(["session", { label: "registered", class: "num" }, { label: "withdrawn", class: "num" }]);
  const seriesBody = el("tbody");
  for (const row of contract.series) {
    seriesBody.append(el("tr", {},
      el("td", { class: "num" }, row.d),
      el("td", { class: "num" }, fmt.qty(row.registered)),
      el("td", { class: "num" }, fmt.qty(row.withdrawn ?? 0))));
  }

  const noticeBody = el("tbody");
  for (const row of contract.notices) {
    noticeBody.append(el("tr", {},
      el("td", { class: "num" }, row.d),
      el("td", { class: "num" }, fmt.qty(row.notices)),
      el("td", { class: "num" }, fmt.qty(row.stopped))));
  }

  return el("section", { "aria-label": "Physical" },
    label(`registered stock · ${contract.series.length}`),
    contract.series.length
      ? el("div", { class: "table-wrap" }, el("table", { class: "table" },
          el("caption", { class: "visually-hidden" }, `${contract.root} ${contract.month} registered stock`), seriesHead, seriesBody))
      : empty("No registered stock", "Nothing has been reported for this contract yet."),
    label(`delivery notices · ${contract.notices.length}`),
    contract.notices.length
      ? el("div", { class: "table-wrap" }, el("table", { class: "table" },
          el("caption", { class: "visually-hidden" }, `${contract.root} ${contract.month} delivery notices`),
          tableHead(["session", { label: "notices", class: "num" }, { label: "stopped", class: "num" }]), noticeBody))
      : empty("No notices", "No delivery notices have been filed for this contract."));
}

function sourceLink(dossier, signal) {
  // A House accession is a Clerk DocID, not an EDGAR accession: the PDF is the primary document.
  if (signal.source_kind === "house_stock_act") {
    return el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
      `${signal.source_ref ?? "PTR"} · ${/ptr-pdfs/.test(signal.source_url) ? "PDF" : "source"}`);
  }
  // A structural print has no EDGAR document: its source_ref is the attribution and the print page
  // is the link.
  if (signal.lens === "positioning") {
    return el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
      signal.source_ref ?? signal.source_kind);
  }
  const accession = signal.accession;
  const href = accession
    ? `https://www.sec.gov/Archives/edgar/data/${Number(dossier.cik)}/${String(accession).replace(/-/g, "")}/`
    : signal.source_url;
  const text = accession ?? signal.source_ref ?? signal.source_kind;
  return el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
}

function evidenceDetail(dossier, signal) {
  const congressional = signal.components?.strength_model === "band_midpoint";
  const positioning = signal.lens === "positioning";
  return detailBlock(
    el("div", {}, positioning ? "attribution " : "accession ", sourceLink(dossier, signal)),
    el("div", {}, "source ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" }, signal.source_ref || signal.source_kind),
      ` · ${signal.source_id ?? "unknown"} · q${Number(signal.provenance_quality).toFixed(2)}`),
    positioning ? positioningMeta(signal) : null,
    congressional
      ? el("div", { class: "evidence-assertion" },
          `assertion ${fmt.amountBand(signal.amount_low, signal.amount_high)} · ${signal.relationship ?? "self"} owner · `,
          signal.committee_fit ? el("span", { class: "fit" }, "committee fit") : el("span", { class: "nonfit" }, "non-fit"),
          signal.components?.priced === false ? " · unpriced" : "")
      : null,
    el("div", {}, `informed ${fmt.stamp(signal.informed_at)} · observed ${fmt.stamp(signal.observed_at)}`),
    signal.actor ? el("div", {}, "actor ", el("a", { href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name)) : null,
    el("blockquote", { class: "excerpt" }, `“${signal.excerpt}”`),
    ...(signal.reasons ?? []).map((reason) => el("div", {}, reason)));
}

function evidenceTable(dossier, signals, caption) {
  const body = el("tbody");
  for (const signal of signals) {
    const detail = el("tr", { class: "detail-row", hidden: true },
      el("td", { colspan: "6" }, evidenceDetail(dossier, signal)));
    body.append(
      el("tr", {},
        el("td", { class: "lens", "data-label": "lens" }, el("span", { class: "sub" }, LENS_LABELS[signal.lens] ?? signal.lens)),
        el("td", { "data-label": "signal" },
          el("div", { class: "evidence-title" }, signal.title),
          el("div", { class: "evidence-meta" },
            arrow(signal.direction),
            el("span", {}, "strength ", signal.strength, "/5"),
            el("span", {}, `${Number(signal.evidence?.lag_days ?? signal.lag_days ?? 0)}d lag`),
            signal.components?.strength_model === "band_midpoint"
              ? el("span", { class: signal.committee_fit ? "fit" : "nonfit" },
                  `${signal.source_ref ?? "PTR"} · ${signal.relationship ?? "self"} · assertion ${fmt.amountBand(signal.amount_low, signal.amount_high)} · ${signal.committee_fit ? "committee fit" : "non-fit"}`)
              : null,
            signal.lens === "positioning" ? positioningMeta(signal) : null)),
        el("td", { "data-label": "detail" }, el("div", { class: "evidence-detail" }, signal.detail)),
        el("td", { class: "num", "data-label": "strength" }, `${signal.strength}/5`),
        el("td", { class: "num", "data-label": "lag" }, `${Number(signal.evidence?.lag_days ?? signal.lag_days ?? 0)}d`),
        el("td", { class: "expand-cell", "data-label": "source" }, expandToggle(detail, "source"))),
      detail);
  }

  return el("div", { class: "table-wrap" },
    el("table", { class: "table evidence" },
      el("caption", { class: "visually-hidden" }, caption),
      tableHead([
        { label: "lens" },
        { label: "signal" },
        { label: "detail" },
        { label: "strength", class: "num" },
        { label: "lag", class: "num" },
        { label: "source", class: "expand-cell" }
      ]),
      body));
}

function noteNode(n, ctx) {
  const node = el("div", { class: "note" },
    el("p", {}, n.body),
    el("div", { class: "note-meta" },
      el("span", {}, n.author),
      el("span", {}, fmt.stamp(n.created_at)),
      el("span", {}, `confidence ${Math.round(n.confidence * 100)}%`),
      n.source_url ? el("a", { href: n.source_url, target: "_blank", rel: "noopener noreferrer" }, "source") : null,
      el("button", {
        type: "button",
        onclick: async () => {
          try { await api.deleteNote(n.id); node.remove(); toast("Note deleted"); ctx.refreshAlerts(); }
          catch (err) { toast(err.message, "error"); }
        }
      }, "delete")));
  return node;
}

function noteForm(dossier, ctx) {
  const body = el("textarea", {
    class: "field-input", rows: "3", placeholder: "What did you verify? Cite the artifact.",
    "aria-label": "Note body"
  });
  const source = el("input", { class: "field-input", type: "url", placeholder: "source URL (optional)", "aria-label": "Source URL" });
  const confidence = el("input", { type: "range", min: "0", max: "1", step: "0.05", value: "0.6", "aria-label": "Confidence" });
  const out = el("span", { class: "sub" }, "60%");
  confidence.addEventListener("input", () => { out.textContent = `${Math.round(confidence.value * 100)}%`; });
  const status = el("span", { class: "sub" }, "");
  const submit = el("button", { class: "act", type: "submit" }, "add note");

  const form = el("form", { class: "note-form" },
    body,
    el("div", { class: "form-row" },
      source, el("label", {}, "conf ", confidence, " ", out), submit, status));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (body.value.trim().length < 3) { status.textContent = "write a little more"; return; }
    submit.disabled = true;
    try {
      const note = await api.addNote({ ticker: dossier.ticker, body: body.value, source_url: source.value || null, confidence: Number(confidence.value) });
      document.getElementById("notes").append(noteNode(note, ctx));
      body.value = ""; source.value = ""; status.textContent = "saved";
      toast("Note saved");
      ctx.refreshAlerts();
    } catch (err) {
      status.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}
