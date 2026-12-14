// Headless UI probe: boots a demo desk and Chrome, walks routes, themes and widths.
// Fails on console errors, exceptions or horizontal overflow; writes screenshots.
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { openDb } from "../src/db.js";
import { seed } from "./seed.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, resetRateLimit } from "../src/auth.js";

const CHROME = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].find((p) => existsSync(p));

if (!CHROME) {
  console.error("Chrome not found. Set CHROME_PATH.");
  process.exit(1);
}

const ROUTES = [
  "", "home", "ranked", "latest", "latest?lens=insiders", "latest?lens=positioning", "people", "watchlist", "alerts", "filings",
  "how-it-works", "api", "about", "company/VST", "company/WAL", "person/fund-halcyon", "person/pol-raman",
  "person/pol-unresolved", "track-record", "company/SIF27", "company/GCF27",
  // Retired hashes: an alias that 404s or renders nothing fails here.
  "opportunities", "signals?lens=insiders", "issuer/VST", "actors", "actor/pol-raman", "methodology", "ledger",
  "nope"
];
const EXPECT = {
  "": ["FarOut ranks companies", "what ranks today"],
  home: ["FarOut ranks companies", "strongest now", "what ranks today", "How it works"],
  ranked: ["sort AIX"],
  "latest?lens=insiders": ["spouse owner", "committee fit", "non-fit", "late disclosure"],
  "latest?lens=positioning": ["source health", "FINRA consolidated short interest", "OCC options positioning", "published", "report session", "days to cover"],
  "company/VST": ["assertion", "committee fit", "transaction report", "published", "report session", "days to cover"],
  "person/pol-raman": ["relationship mix", "Financial Services", "CA"],
  "person/pol-unresolved": ["unresolved filer", "identity queue", "no exact official match"],
  "company/SIF27": ["first notice day", "registered cover", "paper interest", "delivery notices", "unmatched"],
  "company/GCF27": ["first notice day", "No notices", "registered stock"],
  // The alias has to land on the renamed route, not on the not-found page.
  opportunities: ["reset"],
  "issuer/VST": ["committee fit"],
  actors: ["politicians"],
  "actor/pol-raman": ["relationship mix"],
  methodology: ["AIX"],
  ledger: ["Demo mode has no ledger"],
  nope: ["No such page", "Back to the front door"]
};
const THEMES = ["day", "night"];
const WIDTHS = [1440, 390];
const SHOTS = new URL("../shots/probe/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const profile = mkdtempSync(join(tmpdir(), "farout-probe-"));
const keyPath = join(profile, "api-key.txt");
loadOrCreateKey(keyPath);
const db = openDb(":memory:");
seed(db);
const app = createApp({ db });
await new Promise((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${app.address().port}`;
mkdirSync(SHOTS, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 200);
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
  `--user-data-dir=${join(profile, "chrome")}`, `--remote-debugging-port=${port}`, "about:blank"
], { stdio: "ignore" });

async function waitForChrome() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Chrome did not expose the debug port");
}
await waitForChrome();

const failures = [];
const shots = [];

async function openPage(url) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return; }
    if (msg.method === "Runtime.exceptionThrown") logs.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") logs.push(msg.params.entry.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") logs.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  return { target, ws, logs, send };
}

try {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const route of ROUTES) {
        const url = `${base}/#/${route}`;
        resetRateLimit();
        const page = await openPage(url);
        await page.send("Runtime.enable");
        await page.send("Log.enable");
        await page.send("Page.enable");
        await page.send("Network.setCacheDisabled", { cacheDisabled: true });
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: 1000 });
        await page.send("Page.navigate", { url });
        await new Promise((r) => setTimeout(r, 900));
        if (theme === "night") {
          await page.send("Runtime.evaluate", { expression: `localStorage.setItem('farout.theme','night'); location.reload()` });
          await new Promise((r) => setTimeout(r, 1200));
        } else {
          await page.send("Runtime.evaluate", { expression: `localStorage.setItem('farout.theme','day')` });
        }
        const metrics = await page.send("Runtime.evaluate", {
          expression: `JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, text: document.body.innerText })`,
          returnByValue: true
        });
        const m = JSON.parse(metrics.result?.value ?? "{}");
        const slug = route.replace(/[\\/?=&]/g, "-");
        const file = join(SHOTS, `${theme}-${width}-${slug}.png`);
        const shot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        try { writeFileSync(file, Buffer.from(shot.data, "base64")); shots.push(file); } catch { /* ignore */ }

        if ((m.scrollW ?? 0) > (m.clientW ?? 0) + 1) failures.push(`${theme}/${width}/${route}: overflow ${m.scrollW}>${m.clientW}`);
        if (!m.text?.trim()) failures.push(`${theme}/${width}/${route}: blank page`);
        for (const phrase of EXPECT[route] ?? []) {
          if (!m.text.includes(phrase)) failures.push(`${theme}/${width}/${route}: missing "${phrase}"`);
        }
        if (page.logs.length) failures.push(`${theme}/${width}/${route}: ${page.logs[0]}`);
        page.ws.close();
        await fetch(`http://127.0.0.1:${port}/json/close/${page.target.id}`);
      }
    }
  }
} finally {
  chrome.kill();
  await new Promise((r) => app.close(r));
  db.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may linger */ }
}

console.log(`${shots.length} screenshots in ${SHOTS}`);
if (failures.length) {
  console.error(`ui:probe failed (${failures.length})`);
  for (const f of failures.slice(0, 40)) console.error(`  ${f}`);
  process.exit(1);
}
console.log("ui:probe passed");



