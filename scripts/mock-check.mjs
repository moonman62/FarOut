// Throwaway: layout checks for the mock HTML (no vision available on this route).
// Reports horizontal overflow and the text each mock would show, at two widths.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const files = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), "mock-"));
const port = 9500 + Math.floor(Math.random() * 200);
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars",
  `--user-data-dir=${join(profile, "c")}`, `--remote-debugging-port=${port}`, "about:blank"
], { stdio: "ignore" });

for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch { /* wait */ }
  await new Promise((r) => setTimeout(r, 100));
}

let bad = 0;
for (const width of [1440, 390]) {
  for (const file of files) {
    const url = `file:///${resolve(file).replace(/\\/g, "/")}`;
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); } };
    const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url });
    await new Promise((r) => setTimeout(r, 600));
    const out = await send("Runtime.evaluate", {
      expression: "JSON.stringify({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,text:document.body.innerText.length})",
      returnByValue: true
    });
    const m = JSON.parse(out.result.value);
    const over = m.sw > m.cw + 1;
    if (over) bad++;
    console.log(`${width}px ${file.split(/[\\/]/).pop()}: ${over ? `OVERFLOW ${m.sw}>${m.cw}` : "ok"} text ${m.text}`);
    ws.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
  }
}

chrome.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* linger */ }
process.exit(bad ? 1 : 0);
