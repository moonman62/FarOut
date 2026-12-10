import { api, currentKey } from "../api.js";
import {
  el, aixMark, tierLabel, dirLabel, componentBars, sparkline,
  sectionHead, empty, toast, copy, fmt
} from "../ui.js";

const LENS_LABELS = { insiders: "Informed holders", disclosures: "Disclosure texture", positioning: "Positioning" };

export async function renderIssuer(ctx) {
  const ticker = ctx.params.ticker.toUpperCase();
  let dossier;
  try {
    dossier = await api.dossier(ticker);
  } catch (err) {
    return el("div", {}, empty(err.status === 404 ? `No ${ticker} in the universe` : "Dossier failed", err.message,
      el("a", { class: "btn", href: "#/opportunities" }, "Back to opportunities")));
  }

  const s = dossier.score;
  const fiveDay = dossier.price / dossier.price_5d_ago - 1;
  const brief = dossier.brief;

  const watchBtn = el("button", {
    class: "btn btn-primary", type: "button", "aria-pressed": String(dossier.watched),
    onclick: async () => {
      try {
        if (dossier.watched) await api.unwatch(dossier.ticker);
        else await api.watch(dossier.ticker);
        dossier.watched = !dossier.watched;
        watchBtn.textContent = dossier.watched ? "Tracking" : "Track issuer";
        watchBtn.setAttribute("aria-pressed", String(dossier.watched));
        toast(dossier.watched ? `${dossier.ticker} added to watchlist` : `${dossier.ticker} removed`);
        ctx.refreshAlerts();
      } catch (err) { toast(err.message, "error"); }
    }
  }, dossier.watched ? "Tracking" : "Track issuer");

  const head = el("header", { class: "dossier-head" },
    el("p", { class: "eyebrow" }, dossier.sector, " · ", dossier.industry, " · CIK ", dossier.cik),
    el("h1", { class: "display" }, dossier.name, " ", el("span", { class: "ticker-mark" }, dossier.ticker)),
    el("p", { class: "standfirst" }, dossier.description),
    el("p", { class: "facts-line" },
      el("b", {}, fmt.price(dossier.price)),
      el("span", { class: fiveDay >= 0 ? "positive" : "negative" }, `${fmt.pct(fiveDay)} 5d`),
      "avg vol ", el("b", {}, fmt.money(dossier.avg_volume)),
      "mkt cap ", el("b", {}, fmt.money(dossier.market_cap))),
    dossier.tags.length ? el("p", { class: "tag-list" }, dossier.tags.join(" · ")) : null
  );

  const scoreBand = el("div", { class: "score-band" },
    aixMark(s.aix, s.tier, { large: true, caption: "AIX / 100" }),
    el("div", {},
      el("div", { class: "score-labels" }, tierLabel(s.tier), dirLabel(s.direction)),
      el("div", { class: "score-facts" },
        el("span", {}, "confidence ", Math.round(s.confidence * 100), "%"),
        el("span", {}, "consensus gap ", s.consensus_gap),
        el("span", {}, s.methodology_version, " · AIX ", s.aix, " / 100")),
      el("ul", { class: "reasons" }, s.reasons.map((reason) => el("li", {}, reason))),
      el("div", { style: { "margin-top": "14px" } }, componentBars(s.components)))
  );

  const priceSection = el("section", { class: "section" },
    sectionHead("Price context", "40 sessions — one sparkline, not a chart suite"),
    sparkline(dossier.price_history),
    el("p", { class: "facts-line", style: { "margin-top": "6px" } },
      "realized drift since first disclosure ", el("b", { class: toneClass(s.priced_since) }, fmt.pct(s.priced_since)),
      " · edge left ", el("b", {}, `${Math.round((s.components.edge ?? 0) * 100)}%`))
  );

  const grouped = ["insiders", "disclosures", "positioning"].map((lens) => ({
    lens,
    items: dossier.signals.filter((x) => x.lens === lens)
  })).filter((g) => g.items.length);

  let exhibitNo = 0;
  const exhibits = [];
  for (const group of grouped) {
    exhibits.push(el("p", { class: "filter-label", style: { "margin-top": "14px" } }, LENS_LABELS[group.lens], ` · ${group.items.length}`));
    for (const signal of group.items) exhibits.push(exhibit(signal, ++exhibitNo));
  }

  const signalsSection = el("section", { class: "section" },
    sectionHead(`Exhibits (${dossier.signals.length})`, "newest first, decay-adjusted; source line in the margin"),
    exhibits.length ? exhibits : empty("No evidence", "No signals survived the index window.")
  );

  const counterSection = el("section", { class: "section" },
    sectionHead(`Counter-exhibits (${dossier.counters.length})`, "the other side of the book"),
    dossier.counters.length
      ? dossier.counters.map((signal) => exhibit(signal, ++exhibitNo, { counter: true }))
      : el("p", { class: "sub" }, "No opposing signals. That is itself a thinness signal.")
  );

  const notesSection = el("section", { class: "section" },
    sectionHead(`Desk notes (${dossier.notes.length})`, "your provenance, your confidence"),
    el("div", { class: "notes", id: "notes" }, dossier.notes.length
      ? dossier.notes.map((note) => noteNode(note, ctx))
      : el("p", { class: "sub" }, "No notes yet.")),
    noteForm(dossier, ctx)
  );

  const margin = el("aside", { class: "dossier-margin", "aria-label": "Dossier actions and agent brief" },
    el("div", { class: "margin-panel" },
      el("div", { class: "panel-block" },
        el("h3", {}, "Watch"),
        el("div", { class: "actions" },
          watchBtn,
          el("button", { class: "btn", type: "button", onclick: () => copy(`#/issuer/${dossier.ticker}`, "Link copied") }, "Copy link")),
        el("p", { class: "sub", style: { "margin-top": "6px" } }, `${dossier.signals.length} exhibits · AIX ${s.aix}`)),
      el("div", { class: "panel-block" },
        el("h3", {}, "Agent brief"),
        el("p", {}, brief.thesis),
        el("div", { class: "actions" },
          el("button", { class: "btn btn-sm", type: "button", onclick: () => copy(JSON.stringify(brief, null, 2), "Brief JSON copied") }, "Copy JSON")),
        el("h3", { style: { "margin-top": "12px" } }, "Facts"),
        el("ul", {}, brief.facts.map((fact) => el("li", {}, fact))),
        el("h3", { class: "unknowns", style: { "margin-top": "12px" } }, "Unknowns — read first"),
        el("ul", { class: "unknowns" }, brief.unknowns.map((unknown) => el("li", {}, unknown))),
        brief.counters.length ? el("div", {}, el("h3", { style: { "margin-top": "12px" } }, "Counters"), el("ul", {}, brief.counters.map((c) => el("li", {}, c)))) : null,
        el("h3", { style: { "margin-top": "12px" } }, "Questions for an agent"),
        el("ul", {}, brief.questions_for_agent.map((q) => el("li", {}, q))),
        el("h3", { style: { "margin-top": "12px" } }, "Provenance"),
        el("ul", {}, brief.provenance.map((p) => el("li", {},
          el("a", { href: p.source_url, target: "_blank", rel: "noopener noreferrer" }, p.source_ref),
          ` · ${fmt.dateFull(p.observed_at)} · q${p.provenance_quality.toFixed(2)}`))),
        el("p", { class: "disclaimer" }, brief.disclaimer)),
      el("div", { class: "panel-block" },
        el("h3", {}, "Raw JSON"),
        el("a", { href: `/api/v1/issuers/${dossier.ticker}?key=${encodeURIComponent(currentKey())}`, target: "_blank", rel: "noopener" }, "Open the dossier payload"))
    )
  );

  return el("article", { class: "dossier" },
    head, scoreBand,
    el("div", { class: "dossier-grid" },
      el("div", { class: "dossier-main" },
        priceSection, signalsSection, counterSection, notesSection,
        ctx.meta.demo ? el("p", { class: "disclaimer" }, "Demo fixtures. Actor α is seeded history. Cross-check the source before risking capital.") : null),
      margin)
  );
}

function toneClass(value) {
  return value > 0 ? "positive" : value < 0 ? "negative" : "";
}

/** One numbered exhibit: body on the page, source line in the right margin. */
function exhibit(signal, number, { counter = false } = {}) {
  return el("figure", { class: "exhibit" },
    el("div", { class: "exhibit-body" },
      el("p", { class: `exhibit-no${counter ? " counter-mark" : ""}` }, `${counter ? "Counter-exhibit" : "Exhibit"} ${number}`),
      el("figcaption", { class: "exhibit-title" }, signal.title),
      el("p", { class: "exhibit-detail" }, signal.detail),
      el("p", { class: "exhibit-meta" },
        dirLabel(signal.direction),
        el("span", {}, `strength ${signal.strength}/5`),
        el("span", {}, `lag ${signal.lag_days}d`),
        signal.components?.crowding != null ? el("span", {}, `${Math.round(signal.components.crowding * 100)}% public`) : null,
        signal.components?.priced === false || signal.priced === false ? el("span", { class: "positive" }, "unpriced") : null,
        signal.actor ? el("a", { href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name, signal.actor.alpha != null ? ` · α${signal.actor.alpha.toFixed(2)}` : "") : null)),
    el("div", { class: "exhibit-source" },
      el("span", { class: "source-label" }, "Source"),
      el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" }, signal.source_ref || signal.source_kind),
      el("div", {}, "observed ", fmt.dateFull(signal.observed_at)),
      el("div", {}, "signal #", String(signal.id)),
      el("div", {}, `q${Number(signal.provenance_quality).toFixed(2)}`))
  );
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
    class: "field", rows: "3", placeholder: "What did you verify? Cite the artifact.",
    "aria-label": "Note body"
  });
  const source = el("input", { class: "field", type: "url", placeholder: "Source URL (optional)", "aria-label": "Source URL" });
  const confidence = el("input", { type: "range", min: "0", max: "1", step: "0.05", value: "0.6", "aria-label": "Confidence" });
  const out = el("span", { class: "sub" }, "60%");
  confidence.addEventListener("input", () => { out.textContent = `${Math.round(confidence.value * 100)}%`; });
  const status = el("span", { class: "sub" }, "");
  const submit = el("button", { class: "btn btn-primary btn-sm", type: "submit" }, "Add note");

  const form = el("form", { class: "note-form", title: "Notes stay local and do not feed AIX yet" },
    body,
    el("div", { class: "form-row" },
      source, el("label", {}, "conf ", confidence, " ", out), submit, status)
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (body.value.trim().length < 3) { status.textContent = "Write a little more."; return; }
    submit.disabled = true;
    try {
      const note = await api.addNote({ ticker: dossier.ticker, body: body.value, source_url: source.value || null, confidence: Number(confidence.value) });
      document.getElementById("notes").append(noteNode(note, ctx));
      body.value = ""; source.value = ""; status.textContent = "Saved.";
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
