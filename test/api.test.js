import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey, resetRateLimit } from "../src/auth.js";

const NOW = new Date("2026-12-10T00:00:00Z");
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
let db, server, base;

async function call(path, { method = "GET", body, key = currentKey(), headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(key ? { "X-API-Key": key } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

before(async () => {
  loadOrCreateKey(keyPath);
  db = openDb(":memory:");
  seed(db, { now: NOW });
  server = createApp({ db });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  if (existsSync(keyPath)) unlinkSync(keyPath);
});

test("API requires a key", async () => {
  const r = await call("/api/v1/meta", { key: "" });
  assert.equal(r.status, 401);
  assert.equal(r.json.error.code, "unauthorized");
});

test("wrong key is rejected", async () => {
  const r = await call("/api/v1/meta", { key: "nope" });
  assert.equal(r.status, 401);
});

test("meta carries lenses, tiers and demo flag", async () => {
  const r = await call("/api/v1/meta");
  assert.equal(r.status, 200);
  assert.equal(r.json.demo, true);
  assert.equal(r.json.methodology_version, "aix-1");
  assert.equal(r.json.lenses.length, 4);
  assert.ok(r.json.lenses.some((lens) => lens.id === "futures" || lens.key === "futures" || lens === "futures"));
  assert.ok(r.json.disclaimers.length >= 2);
});

test("opportunities are ranked and bounded", async () => {
  const r = await call("/api/v1/opportunities?limit=5");
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 5);
  const scores = r.json.items.map((i) => i.aix);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.equal(r.json.methodology_version, "aix-1");
});

test("opportunity filters narrow results", async () => {
  const bear = await call("/api/v1/opportunities?direction=bearish&limit=100");
  assert.ok(bear.json.items.every((i) => i.direction === "bearish"));
  const lens = await call("/api/v1/opportunities?lens=positioning&limit=100");
  assert.ok(lens.json.items.every((i) => i.lenses.includes("positioning")));
  const min = await call("/api/v1/opportunities?min_aix=60&limit=100");
  assert.ok(min.json.items.every((i) => i.aix >= 60));
});

test("limit clamps and offset pages", async () => {
  const a = await call("/api/v1/opportunities?limit=1000");
  assert.equal(a.json.limit, 100);
  const p1 = await call("/api/v1/opportunities?limit=2&offset=0");
  const p2 = await call("/api/v1/opportunities?limit=2&offset=2");
  assert.notEqual(p1.json.items[0].ticker, p2.json.items[0].ticker);
});

test("dossier contains components, provenance and brief", async () => {
  const r = await call("/api/v1/issuers/VST");
  assert.equal(r.status, 200);
  assert.equal(r.json.ticker, "VST");
  assert.ok(r.json.score.components);
  assert.equal(r.json.score.methodology_version, "aix-1");
  assert.ok(r.json.signals.length > 0);
  assert.ok(r.json.signals.every((s) => s.source_url.startsWith("https://")));
  assert.ok(r.json.brief.unknowns.length > 0);
});

test("brief keeps demo and uncertainty fields", async () => {
  const r = await call("/api/v1/issuers/NVDA/brief");
  assert.equal(r.status, 200);
  assert.equal(r.json.demo, true);
  assert.ok(Array.isArray(r.json.unknowns));
  assert.ok(r.json.provenance.every((p) => p.source_url));
});

test("unknown ticker is 404 JSON", async () => {
  const r = await call("/api/v1/issuers/ZZZZ");
  assert.equal(r.status, 404);
  assert.equal(r.json.error.code, "issuer_not_found");
});

test("signals filter by lens and kind", async () => {
  const r = await call("/api/v1/signals?lens=positioning&min_strength=4");
  assert.ok(r.json.items.every((s) => s.lens === "positioning" && s.strength >= 4));
  assert.ok(r.json.items.every((s) => s.evidence.weight >= 0));
});

test("actors are ordered by alpha", async () => {
  const r = await call("/api/v1/actors?limit=10");
  const alphas = r.json.items.map((a) => a.alpha);
  assert.deepEqual(alphas, [...alphas].sort((a, b) => b - a));
});

test("watchlist add and remove round-trip", async () => {
  const add = await call("/api/v1/watchlist", { method: "POST", body: { ticker: "geV", note: "test" } });
  assert.equal(add.status, 201);
  const list = await call("/api/v1/watchlist");
  assert.ok(list.json.items.some((i) => i.ticker === "GEV"));
  const del = await call("/api/v1/watchlist/GEV", { method: "DELETE" });
  assert.equal(del.status, 204);
  const gone = await call("/api/v1/watchlist/GEV", { method: "DELETE" });
  assert.equal(gone.status, 404);
});

test("watchlist rejects unknown tickers", async () => {
  const r = await call("/api/v1/watchlist", { method: "POST", body: { ticker: "NOPE" } });
  assert.equal(r.status, 404);
});

test("notes validate and delete", async () => {
  const bad = await call("/api/v1/notes", { method: "POST", body: { ticker: "VST", body: "x" } });
  assert.equal(bad.status, 400);
  const ok = await call("/api/v1/notes", { method: "POST", body: { ticker: "VST", body: "Checked the queue.", confidence: 0.7, source_url: "https://example.com" } });
  assert.equal(ok.status, 201);
  const del = await call(`/api/v1/notes/${ok.json.id}`, { method: "DELETE" });
  assert.equal(del.status, 204);
});

test("invalid JSON body is 400", async () => {
  const r = await call("/api/v1/watchlist", { method: "POST", body: "{oops" });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "bad_body");
});

test("alerts can be marked read", async () => {
  const before = await call("/api/v1/alerts");
  assert.ok(before.json.unread > 0);
  const r = await call("/api/v1/alerts/read", { method: "POST", body: { all: true } });
  assert.ok(r.json.marked > 0);
  const after = await call("/api/v1/alerts?unread_only=true");
  assert.equal(after.json.items.length, 0);
});

test("security headers are present", async () => {
  const r = await call("/api/v1/meta");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("static files and SPA shell serve", async () => {
  const css = await fetch(`${base}/styles.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);
  const shell = await fetch(`${base}/opportunities`, { headers: { Accept: "text/html" } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /FarOut/);
});

test("path traversal does not escape public", async () => {
  const outside = await fetch(`${base}/%2e%2e/%2e%2e/package.json`, { headers: { Accept: "application/json" } });
  assert.equal(outside.status, 404);
  const css = await fetch(`${base}/styles.css`);
  assert.equal(css.status, 200);
  const text = await css.text();
  assert.match(text, /--cobalt/);
});

test("the shell boots the saved theme before paint and carries the measured tape system", async () => {
  const theme = await fetch(`${base}/theme.js`);
  assert.equal(theme.status, 200);
  assert.match(theme.headers.get("content-type"), /javascript/);
  const js = await theme.text();
  assert.match(js, /farout\.theme/);
  assert.match(js, /data-theme|dataset\.theme/);
  assert.match(js, /"day"/);

  const shell = await fetch(`${base}/opportunities`, { headers: { Accept: "text/html" } });
  const html = await shell.text();
  const boot = html.indexOf("/theme.js");
  const css = html.indexOf("/styles.css");
  assert.ok(boot > -1 && css > -1 && boot < css, "theme.js must load before the stylesheet");

  const styles = await (await fetch(`${base}/styles.css`)).text();
  assert.match(styles, /\[data-theme="night"\]/);
  assert.match(styles, /--field/);
  assert.match(styles, /--ember/);
  assert.match(styles, /prefers-reduced-motion/);
  assert.doesNotMatch(styles, /\.rail\b/);
  assert.doesNotMatch(styles, /\.opp-card\b/);
  // The front door is the one page allowed a sentence, so `.lede` exists once and only there.
  assert.match(styles, /\.lede\b/);
  assert.doesNotMatch(styles, /\.standfirst\b/);

  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /theme-toggle/);
  assert.match(app, /aria-pressed/);
  assert.match(app, /setCount/);

  const ui = await (await fetch(`${base}/ui.js`)).text();
  assert.match(ui, /export function axis/);
  assert.match(ui, /export function arrow/);
  assert.match(ui, /export function drift/);
  assert.match(ui, /export function tableHead/);
  assert.doesNotMatch(ui, /function pageHead/);
  assert.doesNotMatch(ui, /function aixMark/);
});

test("the ranked columns are glossed in the header slot, not in a tooltip", async () => {
  const view = await (await fetch(`${base}/views/opportunities.js`)).text();
  assert.match(view, /how long it stayed quiet/);
  assert.match(view, /signal score/);
  assert.match(view, /move since public/);
  // The axis keeps its plain words; the gloss names the column above them.
  assert.match(view, /informed/);
  const row = await (await fetch(`${base}/views/tape-row.js`)).text();
  assert.match(row, /band\(item\.tier\)/);
  assert.match(row, /item\.sector/);
});

test("unknown API route is JSON 404", async () => {
  const r = await call("/api/v1/nope");
  assert.equal(r.status, 404);
  assert.equal(r.json.error.code, "not_found");
});

test("bootstrap is available on loopback", async () => {
  const r = await call("/api/bootstrap", { key: "" });
  assert.equal(r.status, 200);
  assert.ok(r.json.api_key.length > 20);
});

test("rate limit returns 429 after the window budget", async () => {
  resetRateLimit();
  let last;
  for (let i = 0; i < 122; i++) last = await call("/api/v1/meta");
  assert.equal(last.status, 429);
  assert.ok(last.headers.get("retry-after"));
  resetRateLimit();
});
