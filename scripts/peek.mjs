// Throwaway: render one URL headless and print its visible text length and markers.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url = process.argv[2];
const width = Number(process.argv[3] ?? 1440);
const profile = mkdtempSync(join(tmpdir(), "peek-"));
const port = 9700 + Math.floor(Math.random() * 200);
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
await send("Emulation.setDeviceMetricsOverride", { width, height: 1200, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, 2500));
const out = await send("Runtime.evaluate", {
  expression: `JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,
    foot:document.querySelectorAll("footer a").length,
    map:[...document.querySelectorAll(".map a,.tape .tick,.tape .ev .watch,footer a")].map(n=>Math.round(n.getBoundingClientRect().height)).slice(0,12),
    text:document.body.innerText})`,
  returnByValue: true
});
const m = JSON.parse(out.result.value);
console.log(`overflow ${m.sw > m.cw + 1 ? `YES ${m.sw}>${m.cw}` : "no"} · ${m.text.length} chars · footer links ${m.foot} · targets ${m.map.join(",")}`);
console.log("---");
console.log(m.text);
ws.close();
chrome.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* linger */ }
