// Dev check: theme persistence, search, toggles, filters, 390px targets and axis width.
// Needs Chrome on :9222 and the demo server on :8795.
const base = "http://127.0.0.1:8795";
const target = await (await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(`${base}/#/issuer/VST`)}`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return; }
  if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(msg.params.entry.text);
};
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");

const result = {};

// theme toggle + persistence
await sleep(2200);
result.themeStart = await evalJs(`document.documentElement.dataset.theme`);
result.themePressedStart = await evalJs(`document.querySelector('.theme-toggle').getAttribute('aria-pressed')`);
await evalJs(`document.querySelector('.theme-toggle').click()`);
await sleep(200);
result.themeAfter = await evalJs(`document.documentElement.dataset.theme`);
result.themePressedAfter = await evalJs(`document.querySelector('.theme-toggle').getAttribute('aria-pressed')`);
await evalJs(`location.reload()`);
await sleep(1800);
result.themeReloaded = await evalJs(`document.documentElement.dataset.theme`);
await evalJs(`if (document.documentElement.dataset.theme === 'night') document.querySelector('.theme-toggle').click()`);
await sleep(300);

// search focuses on /
await send("Page.bringToFront");
await evalJs(`document.body.focus()`);
await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
await sleep(150);
result.searchFocused = await evalJs(`document.activeElement?.className`);

// expand provenance/evidence toggle
result.expandBefore = await evalJs(`document.querySelector('.evidence .toggle')?.getAttribute('aria-expanded')`);
await evalJs(`document.querySelector('.evidence .toggle')?.click()`);
await sleep(100);
result.expandAfter = await evalJs(`document.querySelector('.evidence .toggle')?.getAttribute('aria-expanded')`);
result.detailShown = await evalJs(`!document.querySelector('.evidence .detail-row')?.hidden`);

// watch toggle
result.watchBefore = await evalJs(`[...document.querySelectorAll('.actions .act')].find(b => /watch/i.test(b.textContent))?.getAttribute('aria-pressed')`);
await evalJs(`[...document.querySelectorAll('.actions .act')].find(b => /watch/i.test(b.textContent))?.click()`);
await sleep(400);
result.watchAfter = await evalJs(`[...document.querySelectorAll('.actions .act')].find(b => /watch/i.test(b.textContent))?.getAttribute('aria-pressed')`);

// alerts dot visible (6 seeded)
result.alertDotHidden = await evalJs(`document.querySelector('.dot')?.hidden`);

// filters
await send("Page.navigate", { url: `${base}/#/opportunities` });
await sleep(1600);
await evalJs(`[...document.querySelectorAll('.text-toggle')].find(b => b.textContent === 'Positioning')?.click()`);
await sleep(500);
result.filterHash = await evalJs(`location.hash`);
result.filterPressed = await evalJs(`document.querySelector('.text-toggle[aria-pressed="true"]')?.textContent`);

// mobile targets and axis width
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 844 });
await send("Page.navigate", { url: `${base}/#/opportunities` });
await sleep(1600);
result.targets = await evalJs(`JSON.stringify([...document.querySelectorAll('.theme-toggle, .section-link, .text-toggle, .select-plain, .act, .toggle')].map(e => Math.round(e.getBoundingClientRect().height)))`);
result.axisWidths = await evalJs(`JSON.stringify([...document.querySelectorAll('.tape .axis')].slice(0,3).map(a => [Math.round(a.getBoundingClientRect().width), Math.round(a.parentElement.getBoundingClientRect().width)]))`);
result.rowDisplay = await evalJs(`getComputedStyle(document.querySelector('.tape tbody tr')).display`);
result.scroll = await evalJs(`JSON.stringify([document.documentElement.scrollWidth, document.documentElement.clientWidth])`);
result.errors = errors;
console.log(JSON.stringify(result, null, 2));
ws.close();
process.exit(0);
