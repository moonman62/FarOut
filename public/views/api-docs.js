import { currentKey } from "../api.js";
import { el, mount, copy, chip, toast } from "../ui.js";

export async function renderApiDocs(ctx) {
  const key = currentKey();
  let revealed = false;
  const keyOut = el("code", { id: "keyout" }, mask(key));
  const reveal = el("button", {
    class: "btn btn-sm", type: "button",
    onclick: () => {
      revealed = !revealed;
      keyOut.textContent = revealed ? key : mask(key);
      reveal.textContent = revealed ? "Hide" : "Reveal";
    }
  }, "Reveal");

  const endpoints = [
    ["GET", "/api/v1/meta", "Universe, lenses, kinds, tiers, disclaimers."],
    ["GET", "/api/v1/opportunities", "Ranked opportunities. lens, tier, direction, q, min_aix, sort, limit, offset."],
    ["GET", "/api/v1/issuers/{ticker}", "Full dossier with components and evidence."],
    ["GET", "/api/v1/issuers/{ticker}/brief", "Agent brief: facts, counters, unknowns, provenance."],
    ["GET", "/api/v1/signals", "Filtered feed: lens, kind, ticker, since, min_strength."],
    ["GET", "/api/v1/actors", "Reliability leaderboard."],
    ["GET", "/api/v1/watchlist", "Tracked issuers with live scores."],
    ["POST", "/api/v1/watchlist", "Body { ticker, note? }."],
    ["POST", "/api/v1/notes", "Body { ticker, body, source_url?, confidence? }."],
    ["POST", "/api/v1/alerts/read", "Body { ids } or { all: true }."],
    ["GET", "/api/v1/ledger", "Paper ledger: rules version, counts, metrics, five 60-day thresholds, kill clock."],
    ["GET", "/api/v1/ledger/books", "Long and short books with entry, outcome and unpriced state. side, state, limit."],
    ["GET", "/api/v1/ledger/cohorts", "Cohorts with horizon, state, outcome and unpriced reason. horizon, state, limit."],
    ["GET", "/api/v1/ingest/status", "Ingest health: last run, last ok, last bad night, rejects."]
  ];

  const curl = `curl -s http://127.0.0.1:8787/api/v1/opportunities?min_aix=58 \\
  -H "X-API-Key: ${key}" | jq '.items[] | {ticker, aix, tier}'

curl -s http://127.0.0.1:8787/api/v1/issuers/VST/brief \\
  -H "X-API-Key: ${key}" | jq '{thesis, unknowns, provenance}'`;

  return el("div", { class: "prose" },
    el("p", { class: "eyebrow" }, "Agent interface"),
    el("h1", { class: "display" }, "The same desk, machine-readable."),
    el("p", {}, "Humans and agents share one contract. Every UI datum comes from these endpoints, and every response carries `source`, `as_of` and the methodology version. Loopback only by default."),

    el("h2", {}, "API key"),
    el("div", { class: "api-key" }, keyOut, reveal,
      el("button", { class: "btn btn-sm", type: "button", onclick: () => copy(key, "Key copied") }, "Copy"),
      el("button", { class: "btn btn-sm", type: "button", onclick: () => copy(`http://127.0.0.1:8787`, "Base URL copied") }, "Copy base URL")),
    el("p", { class: "small muted" }, "Send it as ", el("code", {}, "X-API-Key"), " or ", el("code", {}, "?key="), ". The file is ", el("code", {}, "data/api-key.txt"), ". Bootstrap at ", el("code", {}, "/api/bootstrap"), " is loopback-gated."),

    el("h2", {}, "Machines"),
    el("p", {}, el("a", { href: "/openapi.json", target: "_blank", rel: "noopener" }, "OpenAPI 3.1 schema"), " · ",
      el("a", { href: "/llms.txt", target: "_blank", rel: "noopener" }, "llms.txt"), " · ",
      el("a", { href: "#/methodology" }, "scoring model")),
    el("pre", {}, curl),
    el("p", { class: "small faint" }, "Rate limit: 120 requests/minute per key. 429 carries Retry-After. Errors are ", el("code", {}, "{ error: { code, message } }"), "."),

    el("h2", {}, "Endpoints"),
    el("div", {}, endpoints.map(([method, path, desc]) =>
      el("div", { class: "endpoint" },
        el("span", { class: `method ${method.toLowerCase()}` }, method),
        el("div", {}, el("code", {}, path), el("p", {}, desc))))),

    el("h2", {}, "Live mode and the ledger"),
    el("p", {}, "In live mode every payload says ", el("code", {}, "demo: false"), " and ", el("code", {}, "source: \"live\""), ", and dates itself with ", el("code", {}, "as_of"), ". A live brief names the ingest run that stored its evidence in ", el("code", {}, "ingest_run"), "; a ", el("code", {}, "partial"), " run is cited as partial so an interrupted night is visible. A brief never cites demo rows: rows from the other mode are counted in ", el("code", {}, "unknowns"), "."),
    el("p", {}, "Live briefs also state unpriced days, superseded or withdrawn filings and actors below the five-cohort floor. Calibration rows from the pre-go-live backfill inform priors and half-lives, and never open a forward-ledger cohort or an alert."),
    el("p", {}, "The paper ledger is forward-only and pre-registered in ADR-0006: two unlevered books, next-close entries, 5- and 20-day cohorts, 15 bps costs, excess against SPY and a sector ETF. ", el("code", {}, "/api/v1/ledger"), " carries the rules version, counts and metrics with the 60-day success read and 120-day kill clock; books and cohorts are readable separately. Results arrive only once a horizon closes, so a young ledger is labelled thin."),
    el("p", {}, "Raw XML is pruned after 90 days. Signals, bars, inbox and ledger remain, and every signal keeps its accession and SEC URL. A document still cited by an open pick or cohort is never pruned."),

    el("h2", {}, "Agent etiquette"),
    el("ul", {},
      el("li", {}, "Start from opportunities with ", el("code", {}, "min_aix=58"), "; do not walk the universe."),
      el("li", {}, "Read ", el("code", {}, "unknowns"), " before ", el("code", {}, "facts"), ", then cite ", el("code", {}, "provenance[].source_url"), "."),
      el("li", {}, "Re-fetch before acting. Age and price drift reduce AIX between calls."),
      el("li", {}, "Treat ", el("code", {}, "demo: true"), " as synthetic events, not live disclosure."),
      el("li", {}, "Treat the ledger as paper: read ", el("code", {}, "success_read"), " and ", el("code", {}, "kill_clock"), " before any metric, and carry ", el("code", {}, "n"), " beside IC or drawdown."),
      el("li", {}, "In live mode read ", el("code", {}, "as_of"), " and ", el("code", {}, "ingest_run"), " before trusting a score; together they date the evidence and say whether the night was clean."),
      el("li", {}, "Read the scoreboard through ", el("code", {}, "/api/v1/ledger"), " rather than re-deriving it; the thresholds are pre-registered and the rules version is on every response.")),

    el("p", { class: "small faint" }, "The key lives in this browser's sessionStorage only; it is never logged by the server."),
    el("div", { style: { "margin-top": "18px" } }, chip("No cloud dependency"), " ", chip("No execution"), " ", chip("JSON only"))
  );
}

function mask(key) {
  return `${key.slice(0, 4)}${"•".repeat(18)}${key.slice(-4)}`;
}
