import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTool } from "./src/ocr.js";
const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "t-"));
writeFileSync(join(dir, "s.pdf"), readFileSync("test/fixtures/house/ptr-scan.pdf"));
await run(findTool("pdftoppm"), ["-r", "400", "-png", join(dir, "s.pdf"), join(dir, "p")]);
for (const args of [
  ["--psm", "6", "-c", "textord_tablefind_recognize_tables=1"],
  ["--psm", "3"],
  ["--psm", "6", "-c", "tessedit_char_whitelist=0123456789/"]
]) {
  try {
    const { stdout } = await run(findTool("tesseract"), [join(dir, "p-1.png"), "stdout", "-l", "eng", ...args, "tsv"]);
    const dates = stdout.split(/\r?\n/).filter((r) => r.startsWith("5")).map((r) => r.split("\t")[11]).filter((t) => /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(t));
    console.log(args.join(" "), "->", dates.length, dates.slice(0, 5).join(","));
  } catch (e) { console.log(args.join(" "), "ERR", e.message.slice(0, 80)); }
}
