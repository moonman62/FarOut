// Dev check: day/night contrast, scoped headers, toggle state, duplicate ids and overflow.
// Needs Chrome on :9222 and the demo server on :8795.
const base = "http://127.0.0.1:8795";
const target = await (await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(`${base}/#/issuer/VST`)}`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Runtime.enable");
await send("Page.enable");

const expression = `(() => {
  const lum = (rgb) => {
    const [r,g,b] = rgb.match(/\\d+/g).slice(0,3).map(Number).map(v => { v/=255; return v <= 0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); });
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  const bg = getComputedStyle(document.body).backgroundColor;
  const field = lum(bg);
  const ratio = (sel) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const fg = lum(getComputedStyle(node).color);
    const hi = Math.max(fg, field), lo = Math.min(fg, field);
    return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
  };
  const ids = [...document.querySelectorAll('[id]')].map(e => e.id);
  return JSON.stringify({
    contrast: {
      body: ratio('body'),
      sub: ratio('.sub'),
      label: ratio('.label'),
      tick: ratio('.tick'),
      meta: ratio('.meta-line span'),
      criticalText: ratio('.tier-critical'),
      emberFigure: ratio('.blind'),
      field: bg
    },
    thScopes: [...document.querySelectorAll('th')].every(th => th.getAttribute('scope') === 'col'),
    togglesPressed: [...document.querySelectorAll('.text-toggle')].every(b => b.hasAttribute('aria-pressed')),
    emptyButtons: [...document.querySelectorAll('button')].filter(b => !(b.textContent.trim() || b.getAttribute('aria-label'))).length,
    duplicateIds: ids.filter((x, i) => ids.indexOf(x) !== i),
    captions: [...document.querySelectorAll('table')].every(t => t.querySelector('caption')),
    skip: document.querySelector('.skip')?.getAttribute('href'),
    focusedOutline: (() => { const a = document.querySelector('.section-link'); a.focus(); return getComputedStyle(a).outlineWidth; })()
  });
})()`;

await sleep(2200);
for (const theme of ["day", "night"]) {
  await evalJs(`localStorage.setItem('farout.theme', ${JSON.stringify(theme)}); location.reload()`);
  await sleep(1800);
  console.log(theme, await evalJs(expression));
}
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 844 });
await sleep(400);
console.log(await evalJs(`JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`));
ws.close();
process.exit(0);
