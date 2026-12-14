import { bootstrap, api } from "./api.js";
import { el, mount, footer, fmt } from "./ui.js";
import { renderHome } from "./views/home.js";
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
const THEME_KEY = "farout.theme";
let meta = null;
let content = null;
let nav = null;
let alertDot = null;
let alertCount = null;
let themeBtn = null;
let countSlot = null;
let clockEl = null;

// Five primary destinations plus the wordmark as Home. The rest of the map lives in
// the footer of every page (n2, n2.1) — not behind a menu.
const NAV = [
  ["Home", "home"],
  ["Ranked", "ranked"],
  ["Latest", "latest"],
  ["Watchlist", "watchlist"],
  ["Alerts", "alerts"]
];

function currentTheme() {
  return document.documentElement.dataset.theme === "night" ? "night" : "day";
}

function syncTheme() {
  if (!themeBtn) return;
  const night = currentTheme() === "night";
  themeBtn.textContent = night ? "Day" : "Night";
  themeBtn.setAttribute("aria-pressed", String(night));
  const label = night ? "Switch to the day theme" : "Switch to the night theme";
  themeBtn.title = label;
  themeBtn.setAttribute("aria-label", label);
}

function setTheme(next) {
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* storage blocked */ }
  syncTheme();
}

function metaItem(label, value, title) {
  return el("span", { title: title ?? null }, label ? `${label} ` : "", value);
}

function shell() {
  // Five primary links. The reference pages live in the footer, which every page carries.
  nav = el("nav", { class: "sections", "aria-label": "Desk sections" },
    NAV.map(([label, route]) => {
      if (route !== "alerts") {
        return el("a", { class: "section-link", href: `#/${route}`, dataset: { route } }, label);
      }
      alertDot = el("span", { class: "dot", hidden: true, "aria-hidden": "true" });
      alertCount = el("span", { class: "alert-count", hidden: true });
      return el("a", {
        class: "section-link alert-wrap", href: "#/alerts", dataset: { route },
        title: "Watchlist alerts", "aria-label": "Alerts"
      }, label, alertDot, alertCount);
    }));

  themeBtn = el("button", {
    class: "theme-toggle", type: "button",
    onclick: () => setTheme(currentTheme() === "night" ? "day" : "night")
  });
  syncTheme();

  const search = el("input", {
    class: "search", type: "search", placeholder: "search company or ticker  /",
    "aria-label": "Search companies"
  });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const q = search.value.trim();
      location.hash = `#/ranked${q ? `?q=${encodeURIComponent(q)}` : ""}`;
      search.blur();
    }
  });

  countSlot = el("span", { class: "count", id: "result-count", "aria-live": "polite" });
  clockEl = el("span", { class: "clock", "aria-label": "New York time" });
  tickClock();
  setInterval(tickClock, 1000);

  const top = el("header", { class: "top" },
    el("a", { class: "mark", href: "#/home" }, "FarOut"),
    nav,
    countSlot,
    el("div", { class: "search-wrap" }, search),
    clockEl,
    themeBtn);

  const universe = meta.universe.total
    ? `universe ${meta.universe.active} active · ${meta.universe.delisted} delisted`
    : `universe ${meta.counts.issuers} issuers`;

  const parts = [
    el("span", {
      title: meta.universe.last_refresh_at
        ? `universe refreshed ${fmt.stamp(meta.universe.last_refresh_at)}`
        : "Universe size"
    }, universe)
  ];
  if (!meta.demo) {
    parts.push(
      el("span", { class: "sep" }, " / "),
      el("span", { class: "ingest-health", id: "ingest-health", "aria-live": "polite" }, "ingest checking"),
      el("span", { class: "sep" }, " / "),
      metaItem("prices", meta.prices?.last_retrieved_at ? fmt.stamp(meta.prices.last_retrieved_at) : "not fetched",
        meta.prices?.last_retrieved_at
          ? `prices updated ${fmt.stamp(meta.prices.last_retrieved_at)}${meta.prices.unpriced_days ? `; ${meta.prices.unpriced_days} unpriced days` : ""}`
          : "Price freshness"),
      el("span", { class: "sep" }, " / "),
      el("span", {}, "as of ", meta.as_of ? fmt.stamp(meta.as_of) : "awaiting first ingest")
    );
  }
  parts.push(
    el("span", { class: "sep" }, " / "),
    el("span", {}, meta.methodology_version),
    el("span", { class: "spacer" }),
    meta.demo
      ? el("span", { class: "mode demo", title: "Synthetic demo fixtures on real tickers" }, "demo")
      : el("span", { class: "mode live live-banner", title: "Live EDGAR Form 4 desk" }, el("span", { class: "live-dot", "aria-hidden": "true" }), " live")
  );

  const metaLine = el("div", { class: "meta-line" }, parts);

  content = el("main", { id: "main", class: "content", tabindex: "-1" });

  mount(app, top, metaLine, content);
  refreshAlerts();
  refreshIngestHealth();
  setInterval(refreshIngestHealth, 60_000);
}

function tickClock() {
  const now = new Date();
  clockEl.textContent = `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  }).format(now)} ET`;
}

async function refreshIngestHealth() {
  const node = document.getElementById("ingest-health");
  if (!node) return;
  try {
    const data = await api.ingestStatus();
    const last = data.last_run;
    // The server owns the status→health mapping; the shell only prints what it says.
    let health = data.health ?? "none";
    let text = "ingest none";
    if (health === "throttled") {
      text = `ingest throttled · resume by ${fmt.stamp(data.throttle_until)}`;
    } else if (last?.status === "running") {
      text = data.stale_running ? `ingest stale since ${fmt.stamp(last.started_at)}` : "ingest running";
    } else if (last) {
      const rejects = last.rejects ? ` · ${last.rejects} reject${last.rejects === 1 ? "" : "s"}` : "";
      text = `ingest ${last.status} ${fmt.stamp(last.started_at)}${rejects}`;
    }
    if (last && last.status !== "ok" && data.last_success) {
      text += `; last ok ${fmt.stamp(data.last_success.started_at)}`;
    }
    // Each source is its own health line: a House outage must not read as an EDGAR one.
    const notable = (data.sources ?? []).filter((source) => !["ok", "never"].includes(source.health));
    if (notable.length) {
      text += ` · ${notable.map((source) => `${source.label ?? source.source_id} ${source.health}`).join(", ")}`;
    }
    if (data.running) {
      health = "running";
      text = "ingest running";
    }
    node.dataset.health = health;
    mount(node, el("a", { href: "#/filings", title: "Filing inbox and run health" }, text));
  } catch {
    node.dataset.health = "unknown";
    node.textContent = "ingest unknown";
  }
}

async function refreshAlerts() {
  try {
    const data = await api.alerts(true);
    if (alertDot) alertDot.hidden = data.unread === 0;
    if (alertCount) {
      alertCount.textContent = String(data.unread);
      alertCount.hidden = data.unread === 0;
      alertCount.parentElement?.setAttribute("aria-label", data.unread ? `Alerts, ${data.unread} unread` : "Alerts");
    }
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

/* Canonical routes and the old hashes they absorb. A rename may not 404 a pasted link,
   so every retired route keeps an alias that resolves to the same view. */
const ROUTES = [
  { pattern: ["home"], aliases: [[]], view: renderHome, title: "Home" },
  { pattern: ["ranked"], aliases: [["opportunities"]], view: renderOpportunities, title: "Ranked" },
  { pattern: ["latest"], aliases: [["signals"]], view: renderSignals, title: "Latest" },
  { pattern: ["company", ":ticker"], aliases: [["issuer", ":ticker"]], view: renderIssuer, title: "Company" },
  { pattern: ["people"], aliases: [["actors"]], view: renderActors, title: "People" },
  { pattern: ["person", ":id"], aliases: [["actor", ":id"]], view: renderActor, title: "Person" },
  { pattern: ["watchlist"], view: renderWatchlist, title: "Watchlist" },
  { pattern: ["alerts"], view: renderAlerts, title: "Alerts" },
  { pattern: ["filings"], view: renderFilings, title: "Filing inbox" },
  { pattern: ["track-record"], aliases: [["ledger"]], view: renderLedger, title: "Track record" },
  { pattern: ["how-it-works"], aliases: [["methodology"]], view: renderMethodology, title: "How it works" },
  { pattern: ["api"], view: renderApiDocs, title: "Agent API" },
  { pattern: ["about"], view: renderAbout, title: "About" }
];

function match(pattern, segments) {
  if (pattern.length !== segments.length) return null;
  const params = {};
  for (let i = 0; i < segments.length; i++) {
    const part = pattern[i];
    if (part.startsWith(":")) params[part.slice(1)] = segments[i];
    else if (part !== segments[i]) return null;
  }
  return params;
}

function resolve(segments) {
  for (const route of ROUTES) {
    for (const pattern of [route.pattern, ...(route.aliases ?? [])]) {
      const params = match(pattern, segments);
      if (params) return { route, params };
    }
  }
  return null;
}

function setCount(text) {
  if (countSlot) countSlot.textContent = text ?? "";
}

async function route() {
  const { segments, query } = parseHash();
  let hit = resolve(segments);
  // The skip link targets #main, which is not a route: keep the view and move focus.
  if (!hit && segments[0] === "main") {
    if (content?.firstChild) {
      content.focus({ preventScroll: true });
      return;
    }
    hit = resolve([]);
  }
  setCount("");
  for (const link of nav.querySelectorAll(".section-link")) {
    const active = hit && (`#/${hit.route.pattern[0]}` === link.getAttribute("href"));
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = hit ? `${hit.route.title} · FarOut` : "Not found · FarOut";

  if (!hit) {
    mount(content,
      el("div", { class: "empty" },
        el("b", {}, "No such page"),
        el("p", { class: "sub" }, `Nothing lives at ${location.hash || "#/"}.`),
        el("a", { class: "act", href: "#/home" }, "Back to the front door")),
      footer(meta));
    return;
  }

  const ctx = {
    params: hit.params, query, meta, setCount,
    refreshAlerts,
    navigate: (hash) => { location.hash = hash; }
  };
  mount(content, el("div", { class: "skeleton" }));
  try {
    const view = await hit.route.view(ctx);
    mount(content, view, footer(meta));
    content.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  } catch (err) {
    mount(content,
      el("div", { class: "empty" },
        el("b", {}, "The desk did not answer"),
        el("p", { class: "sub" }, err.message),
        el("button", { class: "act", onclick: () => route() }, "Retry")),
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
        document.querySelector(".search")?.blur();
      }
    });
  } catch (err) {
    mount(app, el("div", { class: "empty", style: { margin: "10vh auto", maxWidth: "520px" } },
      el("b", {}, "Cannot open the desk"),
      el("p", { class: "sub" }, err.message),
      el("p", { class: "sub" }, "Is the server running? Start it with pnpm start."),
      el("button", { class: "act", onclick: () => location.reload() }, "Reload")));
  }
}

main();
