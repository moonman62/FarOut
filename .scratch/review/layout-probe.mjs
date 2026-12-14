// Throwaway reviewer probe: DOM geometry/styles/focus order for one URL at one width.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url = process.argv[2];
const width = Number(process.argv[3] || 1440);
const theme = process.argv[4] || "day";

const profile = mkdtempSync(join(tmpdir(), "rev-"));
const port = 9800 + Math.floor(Math.random() * 150);
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars",
  `--user-data-dir=${join(profile, "c")}`, `--remote-debugging-port=${port}`, "about:blank"], { stdio: "ignore" });

for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch { /* wait */ }
  await new Promise((r) => setTimeout(r, 100));
}

const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); } };
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: 1000 });
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, 500));
if (theme === "night") { await send("Runtime.evaluate", { expression: "localStorage.setItem('farout.theme','night'); location.reload()" }); }
await new Promise((r) => setTimeout(r, 2200));

const expr = `(() => {
  const q = (s) => [...document.querySelectorAll(s)];
  const box = (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + window.scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  const focusables = q('a[href],button,input,select,[tabindex]:not([tabindex="-1"])')
    .filter((n) => n.offsetParent !== null || n.getClientRects().length)
    .map((n) => (n.className && typeof n.className === 'string' ? n.className.split(' ')[0] : n.tagName) + ':' + (n.textContent || n.getAttribute('aria-label') || n.placeholder || '').trim().slice(0, 40));
  const heads = q('h1,h2,h3,h4').map((n) => n.tagName + ' ' + n.textContent.trim().slice(0, 40));
  const styled = q('.lede,.door,.map,.map a,.map h3,.now-head,.tape tr,.tape td.score,.table').slice(0, 14).map((n) => {
    const c = getComputedStyle(n);
    return { cls: n.className, radius: c.borderRadius, shadow: c.boxShadow, bg: c.backgroundColor, border: c.borderTopWidth + ' ' + c.borderTopColor, font: c.fontFamily + ' ' + c.fontSize + ' ' + c.fontWeight, color: c.color };
  });
  const tabs = q('.tape .tick, .tape .watch, .door, .map a, .section-link, .footer-nav a').map((n) => ({ cls: n.className, h: Math.round(n.getBoundingClientRect().height), w: Math.round(n.getBoundingClientRect().width) }));
  return JSON.stringify({
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    docH: document.documentElement.scrollHeight,
    lede: q('.lede').map(box), doors: q('.door').map(box), map: q('.map').map(box),
    rows: q('.tape tbody tr').length, heads, focusables, styled, targets: tabs,
    h1: q('h1').length
  });
})()`;
const out = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
const data = JSON.parse(out.result.value);
const show = { ...data };
console.log(JSON.stringify(show, null, 1));
ws.close();
chrome.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* linger */ }
