// Minimal CDP driver for layout/console checks. Run: node scripts/probe.js <url> [--screenshot out.png]
const url = process.argv[2];
const shotIdx = process.argv.indexOf("--screenshot");
const shot = shotIdx > -1 ? process.argv[shotIdx + 1] : null;

const target = await (await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
const vpIdx = process.argv.indexOf("--viewport");
const vp = vpIdx > -1 ? process.argv[vpIdx + 1].split("x").map(Number) : null;
const themeIdx = process.argv.indexOf("--theme");
const theme = themeIdx > -1 ? process.argv[themeIdx + 1] : null;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return; }
  if (msg.method === "Runtime.consoleAPICalled") logs.push(`[console.${msg.params.type}] ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  if (msg.method === "Runtime.exceptionThrown") logs.push(`[exception] ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === "Log.entryAdded") logs.push(`[log.${msg.params.entry.level}] ${msg.params.entry.text}`);
  if (msg.method === "Network.loadingFailed") logs.push(`[netfail] ${msg.params.errorText} ${msg.params.blockedReason ?? ""}`);
};
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

await send("Runtime.enable");
await send("Log.enable");
await send("Network.enable");
await send("Page.enable");
await send("Network.setCacheDisabled", { cacheDisabled: true });
if (vp) {
  await send("Emulation.setDeviceMetricsOverride", { width: vp[0], height: vp[1], deviceScaleFactor: 1, mobile: false, screenWidth: vp[0], screenHeight: vp[1] });
}
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, 3500));
if (theme) {
  await send("Runtime.evaluate", { expression: `localStorage.setItem('farout.theme', ${JSON.stringify(theme)}); location.reload()` });
  await new Promise((r) => setTimeout(r, 3500));
}
const metrics = await send("Runtime.evaluate", {
  expression: `JSON.stringify({ innerW: innerWidth, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, widest: [...document.querySelectorAll('body *')].map(e => [e.className || e.tagName, Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().left)]).sort((a,b)=>b[1]-a[1]).slice(0,8) })`,
  returnByValue: true
});
console.log("METRICS:", metrics.result?.value);
const ev = await send("Runtime.evaluate", {
  expression: `JSON.stringify({text: document.body.innerText.slice(0,1200), cards: document.querySelectorAll('.opp').length, errors: performance.getEntriesByType('resource').filter(r=>r.responseStatus>=400).map(r=>r.name+' '+r.responseStatus)})`,
  returnByValue: true
});
console.log("PAGE:", ev.result?.value);
console.log("LOGS:", logs.slice(0, 25).join("\n") || "none");
if (shot) {
  const png = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(shot, Buffer.from(png.data, "base64"));
}
ws.close();
process.exit(0);
