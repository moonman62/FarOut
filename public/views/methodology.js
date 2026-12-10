import { el, mount } from "../ui.js";

export async function renderMethodology(ctx) {
  const meta = ctx.meta;
  const halfLives = meta.kinds.map((k) => [k.label, k.half_life_days, k.lens]);

  const p = (...nodes) => el("p", {}, ...nodes);
  const h2 = (text) => el("h2", {}, text);
  const h3 = (text) => el("h3", {}, text);
  const code = (text) => el("code", {}, text);

  return el("div", { class: "prose" },
    el("p", { class: "eyebrow" }, "Model ", meta.methodology_version),
    el("h1", { class: "display" }, "The index, in the open."),
    p("AIX answers one question: how much credible, still-unexploited asymmetry exists in this issuer right now? It is comparative, bounded and fully reported. It is not a price forecast."),

    h2("Per-signal weight"),
    p("Every signal first earns a quality, then decays."),
    el("div", { class: "formula" },
      "reliability = 0.35 + 0.65 × actor.alpha   (structural signals: 0.55)\n",
      "quality     = (strength / 5) × provenance_quality × reliability\n",
      "lag_value   = clamp(ln(1 + lag_days) / ln(61), 0, 1)\n",
      "recency     = 0.5 ^ (age_days / half_life[kind])\n",
      el("b", {}, "weight      = quality × recency × (0.80 + 0.20 × lag_value)")),
    p("A signal older than three half-lives is excluded from the index but stays visible in history."),

    h3("Half-lives"),
    p("Short half-lives mean perishable evidence. A positioning print expires in a week; a filing change lasts six."),
    el("div", { class: "list" }, halfLives.map(([label, days, lens]) =>
      el("div", { class: "row-item" },
        el("div", {}, el("span", {}, label), el("div", { class: "row-sub" }, lens)),
        el("span", { class: "mono" }, `${days}d`)))),

    h2("Aggregation"),
    p("Signals are bucketed by direction; the dominant bucket contributes its top three weights."),
    el("div", { class: "formula" },
      "corroboration_bonus = 0.12 × min(3, distinct_same_way_actors − 1)\n",
      "freshness  = 0.5 ^ (age_of_newest_signal / 14)\n",
      "crowding   = weighted mean of signal crowding\n",
      "edge       = weighted mean of clamp(1 − realized_drift / expected_move, 0, 1)\n",
      "raw        = conviction × (1 + corroboration_bonus) × 100 / 2.2\n",
      el("b", {}, "AIX        = 100 × tanh(raw / 2.4) × (0.40 + 0.60 × (1 − crowding)) × (0.45 + 0.55 × edge) × (0.75 + 0.25 × freshness)")),
    p("Tiers: ", el("b", {}, "critical ≥ 72 · high ≥ 58 · watch ≥ 42 · ambient below 42", ), ". Confidence is separate: 0.5 × provenance + 0.3 × actor breadth + 0.2 × lens completeness."),
    p("Every score ships with ", code("components"), " and human-readable ", code("reasons"), ", so a rank can be argued with."),

    h2("Deliberate properties"),
    el("ul", {},
      el("li", {}, "Bounded: tanh stops weak-signal pileups from producing 100s."),
      el("li", {}, "Monotone: reliability, strength, corroboration and freshness can only help; crowding and drift can only hurt."),
      el("li", {}, "Versioned: ", code(meta.methodology_version), " travels with every payload.")),

    h2("Known limits"),
    el("ul", {},
      el("li", {}, meta.demo ? "Actor α is seeded fixture history, not a live track record." : "Actor α is shrunk toward a role prior and is thin until cohorts accumulate."),
      el("li", {}, "Expected-move constants are coarse and not sector-adjusted."),
      el("li", {}, meta.demo ? "Crowding is assigned by the fixtures or adapter, not measured from coverage feeds." : "Crowding is inferred from realized drift and repeat filings, not a coverage feed."),
      el("li", {}, "Three funds in the same name count as three actors; no correlation clustering yet."),
      el("li", {}, "Scores compare within this universe only.")),
    p("The full weight table lives in ", code("src/config.js"), "; the prose here is generated from the same constants you see at runtime."),
    el("p", { class: "mono small" }, "Methodology version: ", meta.methodology_version,
      " · source: ", meta.source, " · as of: ", meta.as_of ?? "awaiting first ingest")
  );
}
