import { el } from "../ui.js";

export async function renderAbout(ctx) {
  const demo = ctx.meta.demo;
  const p = (text) => el("p", {}, text);
  return el("div", { class: "prose" },
    el("p", { class: "eyebrow" }, "Why this exists"),
    el("h1", { class: "display" }, "Prices are the last place information shows up."),
    p("Most market tools answer what the price already did. FarOut answers a different question: who knew what before the market did, and does the market know yet? Between an informed decision and the crowd's repricing there is a window — a disclosure lag, a filing nobody read, an options book leaning one way. That window is the product."),
    p("The desk is built for two readers at once: a human who wants a sourced shortlist, and an agent that wants a provenance-rich substrate it can reason over. They use the same API."),

    el("h2", {}, "Three lenses"),
    el("ul", {},
      el("li", {}, el("b", {}, "Informed holders"), " — insider open-market buys, 13F conviction changes, congressional trades on committee-relevant names."),
      el("li", {}, el("b", {}, "Disclosure texture"), " — risk factors, guidance language, customer concentration and segment reporting, diffed between filings."),
      el("li", {}, el("b", {}, "Positioning"), " — short-interest surges, skew flips, unusual directional volume.")),
    p("Cross-lens corroboration is the strongest state: independent, differently-motivated actors pointing the same way."),

    el("h2", {}, "Principles"),
    el("ul", {},
      el("li", {}, "Provenance over prediction. Every claim links to an artifact and a timestamp."),
      el("li", {}, "Asymmetry decays. Age and realized drift are scored, not ignored."),
      el("li", {}, "Explainable before clever. A documented formula with visible components."),
      el("li", {}, "Absence is data. Missing lenses and thin corroboration lower confidence."),
      el("li", {}, "Agent parity. No private endpoints; the UI is a view of the API."),
      el("li", {}, "Local first. One process, one SQLite file, no cloud account.")),

    el("h2", {}, "Non-goals, for now"),
    p("No execution, no charting suite, no intraday ticks, no portfolio P&L, no learned ranker. One sparkline is enough; the model stays auditable."),

    el("h2", {}, "The data"),
    p(demo
      ? "This build ships a deterministic synthetic universe over real US tickers, real form types and plausible SEC permalinks. Every payload says demo: true. Actor alpha is seeded history. The adapter contract in docs/DATA.md is what a live provider must satisfy; nothing in the schema or scoring assumes fixtures."
      : "This build reads live EDGAR Form 4 and 4/A filings for a committed liquid universe plus the watchlist. Signals link their accession and raw filing. Actor alpha starts at a role prior and learns from the paper ledger; early briefs say so in `unknowns`."),
    el("div", { style: { "margin-top": "18px" } },
      el("a", { class: "btn", href: "#/methodology" }, "Read the model"),
      " ",
      el("a", { class: "btn btn-ghost", href: "#/api" }, "Use the API")),
    el("p", { class: "small faint", style: { "margin-top": "22px" } }, "Research assistance only. Not investment advice.")
  );
}
