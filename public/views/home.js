// The front door: one sentence, three doors, the strongest names, the map.
// Order chosen from three mocks (intent/SLICES/01/MOCK/b.html); the sentence is the
// one place DESIGN.md allows page copy.
import { api } from "../api.js";
import { el, mount, empty, skeletonRows, tableHead } from "../ui.js";
import { tapeRow } from "./tape-row.js";

const STRONGEST = 3;

const SENTENCE = "FarOut ranks companies by what insiders, funds and exchange records reveal before the price catches up.";

const DOORS = [
  ["#/ranked", "what ranks today", "the full ranked list"],
  ["#/latest", "what just became public", "filings as they land"]
];

const MAP = [
  ["read", [["#/ranked", "Ranked", "the names, strongest first"], ["#/latest", "Latest", "every filing and print, today"], ["#/people", "People", "insiders, funds, members"]]],
  ["yours", [["#/watchlist", "Watchlist", "names you follow"], ["#/alerts", "Alerts", "what moved on them"]]],
  ["reference", [["#/filings", "Filing inbox", "what came in, what failed to parse"], ["#/track-record", "Track record", "the paper ledger and its thresholds"], ["#/how-it-works", "How it works", "what every number means"], ["#/api", "Agent API", "the same data, for a program"], ["#/about", "About", "what the desk is for"]]]
];

export async function renderHome(ctx) {
  const rowsSlot = el("div", {}, skeletonRows(STRONGEST));

  const door = ([href, title, small]) => el("a", { class: "door", href }, title, el("small", {}, small));
  const lookup = el("a", {
    class: "door", href: "#/ranked",
    onclick: (event) => {
      const input = document.querySelector(".search");
      if (!input) return;
      event.preventDefault();
      input.focus();
    }
  }, "look up a company", el("small", {}, "by name or ticker"));

  const mapSlot = el("div", { class: "map" }, MAP.map(([heading, links]) =>
    el("div", {},
      el("h3", {}, heading),
      links.flatMap(([href, title, note]) => [el("a", { href }, title), el("span", {}, note)]))));

  async function load() {
    const data = await api.opportunities({ limit: STRONGEST });
    ctx.setCount(data.total ? `${data.total} ranked` : "");
    if (!data.items.length) {
      mount(rowsSlot, ctx.meta.empty
        ? empty("Nothing ranks yet",
            "The desk has no filing to weigh. Start the poll from the desk, then reload. On this machine that is `pnpm ingest` in a terminal.")
        : empty("Nothing ranks yet", "The desk has no filing to weigh. Check the filing inbox for rejected documents.",
            el("a", { class: "act", href: "#/filings" }, "Open the filing inbox")));
      return;
    }

    mount(rowsSlot,
      el("div", { class: "now-head" },
        el("h2", { class: "label" }, "strongest now"),
        el("span", { class: "sub" }, `${STRONGEST} of ${data.total}`)),
      el("div", { class: "table-wrap" },
        el("table", { class: "table tape" },
          el("caption", { class: "visually-hidden" }, "The three strongest names right now"),
          tableHead([
            { label: "company and filing" },
            { label: "how long it stayed quiet", class: "axis-col" },
            { label: "signal score", class: "score" },
            { label: "move since public", class: "facts" }
          ]),
          el("tbody", {}, data.items.slice(0, STRONGEST).map((item) => tapeRow(item, ctx, { labels: true }))))));
  }

  load().catch((err) => mount(rowsSlot, empty("Could not load", err.message,
    el("button", { class: "act", onclick: load }, "Retry"))));

  return el("div", { class: "home" },
    el("h1", { class: "lede" }, SENTENCE),
    el("div", { class: "door-row" }, DOORS.map(door), lookup),
    rowsSlot,
    mapSlot);
}
