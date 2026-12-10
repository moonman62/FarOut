// Interaction smoke test over CDP. Requires Chrome on :9222 and the server on :8787.
const base = "http://127.0.0.1:8787";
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
const evalJs = async (expression) => {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return res.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.navigate", { url: `${base}/#/issuer/VST` });
await sleep(2500);

const watchLabel = await evalJs(`document.querySelector('.dossier-actions .btn-primary').textContent`);
await evalJs(`document.querySelector('.dossier-actions .btn-primary').click()`);
await sleep(600);
const watchAfter = await evalJs(`document.querySelector('.dossier-actions .btn-primary').textContent`);

const provBefore = await evalJs(`document.querySelector('.prov').hidden`);
await evalJs(`document.querySelector('.prov-toggle').click()`);
const provAfter = await evalJs(`document.querySelector('.prov').hidden`);

await evalJs(`document.querySelector('textarea[aria-label="Note body"]').value = 'Interaction test note.'`);
await evalJs(`document.querySelector('form button[type=submit]').click()`);
await sleep(800);
const noteText = await evalJs(`[...document.querySelectorAll('#notes .note p')].map(n => n.textContent).join(' | ')`);
const noteCount = await evalJs(`document.querySelectorAll('#notes .note').length`);
await evalJs(`[...document.querySelectorAll('#notes .note')].find(n => n.textContent.includes('Interaction test note')).querySelector('button').click()`);
await sleep(500);
const noteAfter = await evalJs(`document.querySelectorAll('#notes .note').length`);

await evalJs(`document.querySelector('.dossier-actions .btn-primary').click()`);
await sleep(500);
const watchRestored = await evalJs(`document.querySelector('.dossier-actions .btn-primary').textContent`);

await send("Page.navigate", { url: `${base}/#/opportunities` });
await sleep(1800);
await evalJs(`[...document.querySelectorAll('.seg button')].find(b => b.textContent.includes('Informed')).click()`);
await sleep(400);
const filterHash = await evalJs(`location.hash`);
const pressed = await evalJs(`document.querySelector('.seg button[aria-pressed="true"]')?.textContent`);

console.log(JSON.stringify({ watchLabel, watchAfter, provBefore, provAfter, noteText, noteAfter, watchRestored, filterHash, pressed, errors }, null, 2));
ws.close();
process.exit(0);
