import { bootstrap, api } from "./api.js";
import { el, mount, toast, footer, fmt } from "./ui.js";
import { renderOpportunities } from "./views/opportunities.js";
import { renderSignals } from "./views/signals.js";
import { renderIssuer } from "./views/issuer.js";
import { renderActors } from "./views/actors.js";
import { renderActor } from "./views/actor.js";
import { renderWatchlist } from "./views/watchlist.js";
import { renderAlerts } from "./views/alerts.js";
import { renderFilings } from "./views/filings.js";
import { renderLedger } from "./views/ledger.js";
import { renderMethodology } from "./views/methodology.js";
import { renderApiDocs } from "./views/api-docs.js";
import { renderAbout } from "./views/about.js";

const app = document.getElementById("app");
let meta = null;
let content = null;
let nav = null;
let alertDot = null;
let lastFocus = null;

const NAV = [
  ["Opportunities", "opportunities", "O"],
  ["Signals", "signals", "S"],
  ["Actors", "actors", "A"],
  ["Watchlist", "watchlist", "W"],
  ["Alerts", "alerts", "!"],
  ["Filings", "filings", "F"],
  ["Ledger", "ledger", "L"],
  ["Methodology", "methodology", "M"],
  ["API", "api", "{}"],
  ["About", "about", "?"]
];

function banner(data) {
  if (data.demo) return el("span", { class: "demo-banner" }, "Demo data · synthetic events");
  const asOf = data.as_of ? fmt.stamp(data.as_of) : "awaiting first ingest";
  return el("span", { class: "live-banner", title: "Live EDGAR Form 4 desk" },
    el("span", { class: "live-dot", "aria-hidden": "true" }), "Live · ", asOf);
}

function shell() {
  // Demo mode has no ledger page; hide its nav item by mode, not by whether the route resolves.
  const items = NAV.filter(([, route]) => !(meta.demo && route === "ledger"));
  nav = el("nav", { class: "nav", "aria-label": "Desk sections" },
    items.map(([label, route, key]) => el("a", {
      class: "nav-item", href: `#/${route}`, dataset: { route }, "data-key": key
    }, el("span", { class: "nav-key", "aria-hidden": "true" }, key), el("span", {}, label)))
  );

  alertDot = el("span", { class: "dot", hidden: true });
  const search = el("input", {
    class: "search", type: "search", placeholder: "Search ticker or company  ( / )",
    "aria-label": "Search issuers"
  });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const q = search.value.trim();
      location.hash = `#/opportunities${q ? `?q=${encodeURIComponent(q)}` : ""}`;
      search.blur();
    }
  });

  const top = el("header", { class: "topbar" },
    banner(meta),
    el("div", { class: "search-wrap" }, el("span", { class: "search-icon", "aria-hidden": "true" }, "⌕"), search),
    el("div", { class: "topbar-right" },
      el("a", { class: "icon-btn", href: "#/alerts", "aria-label": "Alerts" }, "!", alertDot),
      el("a", { class: "icon-btn", href: "#/api", "aria-label": "API and key" }, "{}")
    )
  );

  content = el("main", { id: "main", class: "content", tabindex: "-1" });

  const rail = el("aside", { class: "rail" },
    el("a", { class: "brand", href: "#/opportunities" },
      el("span", { class: "brand-word" }, "FAR", el("b", {}, "/"), "OUT"),
      el("span", { class: "brand-tag" }, "Who knew before the market did.")),
    el("div", { class: "pulse", id: "pulse", "aria-live": "polite" }, el("span", { class: "pulse-label" }, "Desk pulse")),
    nav,
    el("div", { class: "rail-foot" },
      el("div", {}, meta.counts.issuers, " issuers · ", meta.counts.signals, " signals"),
      meta.universe.total
        ? el("div", {}, meta.universe.active, " active · ", meta.universe.delisted, " delisted")
        : null,
      meta.universe.last_refresh_at
        ? el("div", {}, "universe refreshed ", fmt.stamp(meta.universe.last_refresh_at))
        : meta.source === "live" ? el("div", {}, "universe not refreshed") : null,
      meta.prices?.last_retrieved_at
        ? el("div", {}, "prices updated ", fmt.stamp(meta.prices.last_retrieved_at))
        : meta.source === "live" ? el("div", {}, "prices not fetched") : null,
      meta.prices?.unpriced_days
        ? el("div", { class: "unpriced" }, meta.prices.unpriced_days, " unpriced days")
        : null,
      meta.source === "live"
        ? el("div", { class: "ingest-health", id: "ingest-health", "aria-live": "polite" }, "checking ingest…")
        : null,
      el("div", { class: "demo-flag" }, meta.methodology_version, " · ", meta.source),
      meta.as_of ? el("div", {}, "as of ", fmt.stamp(meta.as_of)) : null,
      el("a", { href: "#/methodology" }, "How scoring works"))
  );

  mount(app, el("div", { class: "shell" }, rail, el("div", { class: "main" }, top, content)));
  refreshPulse();
  refreshAlerts();
  refreshIngestHealth();
  setInterval(refreshIngestHealth, 60_000);
}

async function refreshIngestHealth() {
  const node = document.getElementById("ingest-health");
  if (!node) return;
  try {
    const data = await api.ingestStatus();
    const last = data.last_run;
    let health = "none";
    let text = "no ingest yet";
    if (data.throttled) {
      health = "throttled";
      text = `EDGAR throttle · resume by ${fmt.stamp(data.throttle_until)}`;
    } else if (last?.status === "running") {
      health = data.stale_running ? "stale" : "running";
      text = data.stale_running ? `ingest stale since ${fmt.stamp(last.started_at)}` : "ingest running";
    } else if (last) {
      health = last.status === "failed" ? "failed" : last.status === "partial" ? "partial" : "ok";
      const rejects = last.rejects ? ` · ${last.rejects} reject${last.rejects === 1 ? "" : "s"}` : "";
      text = `ingest ${last.status} ${fmt.stamp(last.started_at)}${rejects}`;
    }
    if (last && last.status !== "ok" && data.last_success) {
      text += `; last ok ${fmt.stamp(data.last_success.started_at)}`;
    }
    if (data.running) {
      health = "running";
      text = "ingest running";
    }
    node.dataset.health = health;
    mount(node, el("a", { href: "#/filings", title: "Filing inbox and run health" }, text));
  } catch {
    node.dataset.health = "unknown";
    node.textContent = "ingest health unknown";
  }
}

async function refreshPulse() {
  try {
    const data = await api.opportunities({ limit: 100, sort: "freshness" });
    const pulse = document.getElementById("pulse");
    if (!pulse) return;
    const bull = data.items.filter((i) => i.direction === "bullish").length;
    const bear = data.items.filter((i) => i.direction === "bearish").length;
    const hot = data.items.filter((i) => i.aix >= 72).length;
    mount(pulse, el("span", { class: "pulse-label" }, "Desk pulse"),
      el("div", { class: "pulse-row" }, el("span", {}, "critical"), el("span", { class: "up" }, String(hot))),
      el("div", { class: "pulse-row" }, el("span", {}, "bull / bear"), el("span", {}, `${bull} / ${bear}`)),
      el("div", { class: "pulse-row" }, el("span", {}, "signals"), el("span", {}, String(meta.counts.signals))));
  } catch { /* pulse is decorative */ }
}

async function refreshAlerts() {
  try {
    const data = await api.alerts(true);
    if (alertDot) alertDot.hidden = data.unread === 0;
  } catch { /* ignore */ }
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart = ""] = raw.split("?");
  return {
    segments: pathPart.split("/").filter(Boolean).map(decodeURIComponent),
    query: Object.fromEntries(new URLSearchParams(queryPart))
  };
}

const ROUTES = [
  { pattern: [], view: renderOpportunities, title: "Opportunities" },
  { pattern: ["opportunities"], view: renderOpportunities, title: "Opportunities" },
  { pattern: ["signals"], view: renderSignals, title: "Signal feed" },
  { pattern: ["issuer", ":ticker"], view: renderIssuer, title: "Issuer" },
  { pattern: ["actors"], view: renderActors, title: "Actors" },
  { pattern: ["actor", ":id"], view: renderActor, title: "Actor" },
  { pattern: ["watchlist"], view: renderWatchlist, title: "Watchlist" },
  { pattern: ["alerts"], view: renderAlerts, title: "Alerts" },
  { pattern: ["filings"], view: renderFilings, title: "Filings inbox" },
  { pattern: ["ledger"], view: renderLedger, title: "Paper ledger" },
  { pattern: ["methodology"], view: renderMethodology, title: "Methodology" },
  { pattern: ["api"], view: renderApiDocs, title: "Agent API" },
  { pattern: ["about"], view: renderAbout, title: "About" }
];

function resolve(segments) {
  for (const route of ROUTES) {
    if (route.pattern.length !== segments.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < segments.length; i++) {
      const p = route.pattern[i];
      if (p.startsWith(":")) params[p.slice(1)] = segments[i];
      else if (p !== segments[i]) { ok = false; break; }
    }
    if (ok) return { route, params };
  }
  return null;
}

async function route() {
  lastFocus = document.activeElement;
  const { segments, query } = parseHash();
  const hit = resolve(segments);
  for (const link of nav.querySelectorAll(".nav-item")) {
    const active = hit && (`#/${hit.route.pattern[0] ?? "opportunities"}` === link.getAttribute("href"));
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = hit ? `${hit.route.title} · FarOut` : "Not found · FarOut";

  if (!hit) {
    mount(content,
      el("div", { class: "empty" },
        el("b", {}, "No such desk"),
        el("p", {}, `Nothing lives at ${location.hash || "#/"}.`),
        el("a", { class: "btn", href: "#/opportunities" }, "Back to opportunities")));
    return;
  }

  const ctx = { params: hit.params, query, meta, refreshAlerts, navigate: (hash) => { location.hash = hash; } };
  mount(content, el("div", { class: "skeleton", style: { height: "80px" } }));
  try {
    const view = await hit.route.view(ctx);
    mount(content, view, footer(meta));
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  } catch (err) {
    mount(content,
      el("div", { class: "empty" },
        el("b", {}, "The desk did not answer"),
        el("p", { class: "small" }, err.message),
        el("button", { class: "btn", onclick: () => route() }, "Retry")),
      footer(meta));
  }
  if (hit.route.pattern[0] !== "alerts") refreshAlerts();
}

async function main() {
  try {
    const boot = await bootstrap();
    meta = await api.meta();
    shell();
    document.documentElement.dataset.mode = boot.demo ? "demo" : "live";
    route();
    window.addEventListener("hashchange", route);
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
        e.preventDefault();
        document.querySelector(".search")?.focus();
      }
      if (e.key === "Escape" && document.activeElement === document.querySelector(".search")) {
        document.querySelector(".search").blur();
      }
    });
  } catch (err) {
    mount(app, el("div", { class: "empty", style: { margin: "10vh auto", maxWidth: "520px" } },
      el("b", {}, "Cannot open the desk"),
      el("p", { class: "small" }, err.message),
      el("p", { class: "small faint" }, "Is the server running? Start it with pnpm start."),
      el("button", { class: "btn", onclick: () => location.reload() }, "Reload")));
  }
}

main();
