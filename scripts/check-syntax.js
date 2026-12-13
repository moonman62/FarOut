// Syntax-check served/test modules and reject encoding noise. Run by `pnpm check` and the hook.
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";

const ROOTS = ["src", "public", "scripts", "test"];
const SKIP = new Set(["node_modules", "data", "shots", "prototype", ".git", ".scratch"]);
const MOJIBAKE = /â€|Â·|Â |â€™|â€œ/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, out);
    else if ([".js", ".mjs"].includes(extname(name))) out.push(path);
  }
  return out;
}

const files = ROOTS.flatMap((root) => {
  try { return walk(root); } catch { return []; }
});

let failed = 0;
for (const file of files) {
  const run = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (run.status !== 0) {
    failed++;
    console.error(`syntax: ${file}\n${run.stderr}`);
  }
  if (file.replace(/\\/g, "/") === "scripts/check-syntax.js") continue;
  const bytes = readFileSync(file);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    failed++;
    console.error(`encoding: ${file} starts with a BOM`);
  }
  if (MOJIBAKE.test(bytes.toString("utf8"))) {
    failed++;
    console.error(`encoding: ${file} carries double-encoded punctuation`);
  }
}

// Markdown carries the same encoding risk but no syntax step.
function walkDocs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walkDocs(path, out);
    else if (extname(name) === ".md") out.push(path);
  }
  return out;
}
for (const file of ["README.md", "AGENTS.md", "CODING_STANDARDS.md", "GLOSSARY.md"].map((f) => f).filter((f) => { try { statSync(f); return true; } catch { return false; } }).concat(walkDocs("docs"))) {
  if (MOJIBAKE.test(readFileSync(file, "utf8"))) {
    failed++;
    console.error(`encoding: ${file} carries double-encoded punctuation`);
  }
}

if (failed) {
  console.error(`${failed} problem(s) found`);
  process.exit(1);
}
console.log(`syntax ok: ${files.length} files`);


