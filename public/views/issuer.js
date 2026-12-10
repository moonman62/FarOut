import { api, currentKey } from "../api.js";
import { el, mount, aixDial, tierBadge, dirChip, chip, componentBars, sparkline, sectionHead, empty, toast, copy, fmt } from "../ui.js";
import { signalCard } from "./signal-card.js";

export async function renderIssuer(ctx) {
  const ticker = ctx.params.ticker.toUpperCase();
  let dossier;
  try {
    dossier = await api.dossier(ticker);
  } catch (err) {
    return el("div", {}, el("div", { class: "empty" },
      el("b", {}, err.status === 404 ? `No ${ticker} in the universe` : "Dossier failed"),
      el("p", {}, err.message),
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

  const head = el("div", { class: "dossier-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, dossier.sector, " · ", dossier.industry, " · CIK ", dossier.cik),
      el("h1", { class: "display" }, dossier.name, " ", el("span", { class: "mono faint", style: { "font-size": "0.5em" } }, dossier.ticker)),
      el("p", { class: "lede" }, dossier.description),
      el("div", { class: "price-row" },
        el("span", { class: "price" }, fmt.price(dossier.price)),
        el("span", { class: fiveDay >= 0 ? "positive" : "negative" }, `${fmt.pct(fiveDay)} 5d`),
        el("span", { class: "faint" }, "avg vol ", fmt.money(dossier.avg_volume)),
        el("span", { class: "faint" }, "mkt cap ", fmt.money(dossier.market_cap))),
      el("div", { style: { display: "flex", gap: "6px", "flex-wrap": "wrap", "margin-top": "10px" } },
        dossier.tags.map((t) => chip(t)))),
    el("div", { class: "dossier-actions" },
      watchBtn,
      el("button", { class: "btn", onclick: () => copy(`#/issuer/${dossier.ticker}`, "Link copied") }, "Copy link"),
      el("a", { class: "btn btn-ghost", href: `/api/v1/issuers/${dossier.ticker}?key=${encodeURIComponent(currentKey())}`, target: "_blank", rel: "noopener" }, "Raw JSON"))
  );

  const scorePanel = el("div", { class: "score-panel" },
    el("div", { style: { display: "flex", gap: "14px", "align-items": "center" } },
      aixDial(s.aix, s.tier, 96),
      el("div", {},
        el("div", { style: { display: "flex", gap: "7px", "margin-bottom": "8px" } }, tierBadge(s.tier), dirChip(s.direction)),
        el("div", { class: "mono small muted" }, "confidence ", Math.round(s.confidence * 100), "% · consensus gap ", s.consensus_gap),
        el("div", { class: "mono small faint" }, "AIX ", s.aix, " / 100 · ", s.methodology_version))),
    el("div", {},
      el("ul", { class: "reasons" }, s.reasons.map((r) => el("li", {}, r))),
      el("div", { style: { "margin-top": "14px" } }, componentBars(s.components)))
  );

  const priceSection = el("section", { class: "section" },
    sectionHead("Price context", "40 sessions — one sparkline, not a chart suite"),
    sparkline(dossier.price_history),
    el("p", { class: "small faint", style: { "margin-top": "6px" } },
      `Realized drift since first disclosure: ${fmt.pct(s.priced_since)}. Edge left: ${Math.round((s.components.edge ?? 0) * 100)}%.`)
  );

  const lensLabels = { insiders: "Informed holders", disclosures: "Disclosure texture", positioning: "Positioning" };
  const grouped = ["insiders", "disclosures", "positioning"].map((lens) => ({
    lens,
    items: dossier.signals.filter((x) => x.lens === lens)
  })).filter((g) => g.items.length);

  const signalsSection = el("section", { class: "section" },
    sectionHead(`Evidence (${dossier.signals.length})`, "newest first, decay-adjusted"),
    grouped.length ? grouped.map((g) => el("div", { style: { "margin-bottom": "18px" } },
      el("h3", { class: "mono small", style: { "letter-spacing": "0.08em", color: "var(--muted)", "text-transform": "uppercase" } }, lensLabels[g.lens], ` · ${g.items.length}`),
      el("div", { style: { "margin-top": "8px" } }, g.items.map((sig) => signalCard(sig, { showTicker: false })))
    )) : empty("No evidence", "No signals survived the index window.")
  );

  const countersSection = el("section", { class: "section" },
    sectionHead(`Counter-signals (${dossier.counters.length})`, "the other side of the book"),
    dossier.counters.length
      ? dossier.counters.map((sig) => signalCard(sig, { showTicker: false }))
      : el("p", { class: "small muted" }, "No opposing signals. That is itself a thinness signal.")
  );

  const notesSection = el("section", { class: "section" },
    sectionHead(`Desk notes (${dossier.notes.length})`, "your provenance, your confidence"),
    el("div", { id: "notes" }, dossier.notes.length
      ? dossier.notes.map((n) => noteNode(n, ctx))
      : el("p", { class: "small muted" }, "No notes yet.")
    ),
    noteForm(dossier, ctx)
  );

  const briefPanel = el("aside", { class: "brief" },
    el("div", { class: "brief-head" },
      el("h3", {}, "Agent brief"),
      el("span", { class: "spacer", style: { flex: "1" } }),
      el("button", { class: "btn btn-sm", onclick: () => copy(JSON.stringify(brief, null, 2), "Brief JSON copied") }, "Copy JSON")),
    el("div", { class: "brief-body" },
      el("p", { class: "small muted", style: { margin: 0 } }, brief.thesis),
      el("div", {},
        el("h4", {}, "Facts"),
        el("ul", {}, brief.facts.map((f) => el("li", {}, f)))),
      el("div", { class: "unknowns" },
        el("h4", {}, "Unknowns — read first"),
        el("ul", {}, brief.unknowns.map((u) => el("li", {}, u)))),
      brief.counters.length ? el("div", {}, el("h4", {}, "Counters"), el("ul", {}, brief.counters.map((c) => el("li", {}, c)))) : null,
      el("div", {},
        el("h4", {}, "Questions for an agent"),
        el("ul", {}, brief.questions_for_agent.map((q) => el("li", {}, q)))),
      el("div", {},
        el("h4", {}, "Provenance"),
        el("ul", {}, brief.provenance.map((p) => el("li", {},
          el("a", { href: p.source_url, target: "_blank", rel: "noopener noreferrer" }, p.source_ref),
          ` · ${fmt.dateFull(p.observed_at)} · q${p.provenance_quality.toFixed(2)}`)))),
      el("p", { class: "faint", style: { "font-size": "10.5px", margin: 0 } }, brief.disclaimer)
    )
  );

  const main = el("div", {},
    priceSection,
    signalsSection,
    countersSection,
    notesSection,
    el("p", { class: "small faint", style: { "margin-top": "26px" } },
      "Demo fixtures. Actor α is seeded history. Cross-check the source before risking capital."));

  return el("div", {}, head, scorePanel,
    el("div", { class: "two-col", style: { "margin-top": "22px" } }, main, el("div", { class: "sticky" }, briefPanel)));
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
        class: "prov-toggle", type: "button",
        onclick: async () => {
          try { await api.deleteNote(n.id); node.remove(); toast("Note deleted"); ctx.refreshAlerts(); }
          catch (err) { toast(err.message, "error"); }
        }
      }, "delete")));
  n.el = node;
  return node;
}

function noteForm(dossier, ctx) {
  const body = el("textarea", {
    class: "select", rows: "3", placeholder: "What did you verify? Cite the artifact.",
    style: { width: "100%", resize: "vertical", "margin-bottom": "8px" }, "aria-label": "Note body"
  });
  const source = el("input", { class: "select", type: "url", placeholder: "Source URL (optional)", style: { flex: "1", "min-width": "180px" }, "aria-label": "Source URL" });
  const confidence = el("input", { type: "range", min: "0", max: "1", step: "0.05", value: "0.6", "aria-label": "Confidence" });
  const out = el("span", { class: "mono small faint" }, "60%");
  confidence.addEventListener("input", () => { out.textContent = `${Math.round(confidence.value * 100)}%`; });
  const status = el("span", { class: "small faint" }, "");
  const submit = el("button", { class: "btn btn-primary btn-sm", type: "submit" }, "Add note");

  const form = el("form", { style: { "margin-top": "12px" } },
    body,
    el("div", { style: { display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center" } },
      source, el("label", { class: "mono small faint" }, "conf ", confidence, " ", out), submit, status),
    el("p", { class: "faint", style: { "font-size": "10.5px" } }, "Notes are stored locally and appear in the dossier only. They do not yet feed AIX.")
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
